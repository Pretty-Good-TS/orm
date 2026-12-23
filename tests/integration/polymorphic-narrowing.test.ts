import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";
import { Bookable, BookableTemplate, narrowingModels, narrowingSeed, narrowingTables } from "../helpers/narrowing.js";
import { filterCases, scalarCases } from "../helpers/narrowing-cases.js";
import { includeCases, mergeDoors, merges, observe } from "../helpers/narrowing-include-cases.js";

// The reads of tests/runtime/polymorphic-narrowing.test.ts and
// polymorphic-includes.test.ts on real SQL. The
// expected answers are the same objects, so PGlite and the in-memory
// adapter cannot drift apart; the direct comparison below also covers the
// rows as the database hands them back.

let db: Kysely<any>;
let adapter: KyselyAdapter<any, "postgres">;
let fake: FakeAdapter;

beforeAll(async () => {
  db = new Kysely({ dialect: pgliteDialect(pgliteClient()) });
  adapter = new KyselyAdapter(db, { dialect: "postgres" });
  for (const table of [
    sql`create table studios (id integer primary key, name text not null)`,
    sql`create table teachers (id integer primary key, name text not null)`,
    sql`create table class_tags (id integer primary key, name text not null)`,
    sql`create table bookable_templates (
      id integer primary key, studio_id integer not null, name text not null, price_cents integer
    )`,
    sql`create table services (
      id integer primary key, teacher_id integer, name text not null, status text not null, online boolean not null
    )`,
    sql`create table bookables (id integer primary key, template_type text, template_id integer, title text not null)`,
    sql`create table class_tag_links (
      id integer primary key, class_tag_id integer not null, template_type text not null, template_id integer not null
    )`,
    sql`create table enrollments (id integer primary key, bookable_id integer)`,
  ])
    await table.execute(db);
  const seeded: { readonly [table: string]: readonly object[] } = narrowingSeed();
  const stored: { [table: string]: { [column: string]: unknown }[] } = {};
  for (const table of narrowingTables) {
    await db.insertInto(table).values(seeded[table]!).execute();
    stored[table] = (await db.selectFrom(table).selectAll().execute()) as { [column: string]: unknown }[];
  }
  fake = new FakeAdapter(stored, { models: narrowingModels });
}, 60000);

afterAll(async () => {
  await db?.destroy();
});

describe("is(Target) in filters and scalars on real SQL", () => {
  test.each([...filterCases, ...scalarCases])("$name", async ({ read, expected }) => {
    const fromSql = await read(adapter);
    expect(fromSql).toEqual(expected);
    expect(fromSql).toEqual(await read(fake));
  });

  test("filterAs: the outer condition follows the alias", async () => {
    const yoga = Bookable.where((b) => b.template.is(BookableTemplate).name.eq("Yoga"));
    const query = db.selectFrom("bookables as k").select("k.id").where(adapter.filter(yoga, "k") as never);
    expect(await query.execute()).toEqual([{ id: 1 }]);
    expect(query.compile().sql).toContain('"k"."template_type" = ');
  });
});

describe("Preload.is(Target, …) on real SQL", () => {
  test.each(includeCases)("$name", async ({ read, expected }) => {
    expect(await read(adapter)).toEqual(expected);
  });

  describe.each(merges)("merging: $name", ({ parts, expected }) => {
    test.each(mergeDoors)("through $name", async ({ load }) => {
      const rows = await load(adapter, parts());
      expect(observe(rows)).toEqual(expected);
    });
  });
});
