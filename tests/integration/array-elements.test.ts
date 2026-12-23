import type { PGlite } from "@electric-sql/pglite";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { agreeingIds } from "../helpers/parity.js";
import { capturingDialect, pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";

// The elements of an array column (array-columns.md, slice 2) on Postgres
// and in the matcher over the same driver rows.

class Doc extends Model.define("ElementDoc", "element_docs", {
  id: Column.Int32.pipe(Column.primaryKey),
  ownerId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Owner))),
  parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))),
  // named as the element's own column inside the SQL and the matcher
  value: Column.Nullable(Column.String),
  at: Column.Nullable(Column.Instant),
  tags: Column.Array(Column.String),
  opt: Column.Nullable(Column.Array(Column.Nullable(Column.String))),
  scores: Column.Array(Column.Nullable(Column.Int32)),
  amounts: Column.Array(Column.Numeric(12, 2)),
  ranks: Column.Array(Column.Literal("low", "high", "top").pipe(Column.declarationOrder)),
  instants: Column.Array(Column.Instant),
})
  .associations(
    (Base) =>
      class extends Base {
        owner = Association.belongsTo(Owner);
        parent = Association.belongsTo(Doc, { foreignKey: () => this.parentId });
        children = Association.hasMany(Doc, { inverse: (d) => d.parent });
      },
  )
  .base() {}

class Owner extends Model.define("ElementOwner", "element_owners", {
  id: Column.Int32.pipe(Column.primaryKey),
  label: Column.String,
  tags: Column.Nullable(Column.Array(Column.String)),
})
  .associations(
    (Base) =>
      class extends Base {
        docs = Association.hasMany(Doc, { inverse: (d) => d.owner });
      },
  )
  .base() {}

let client: PGlite;
let db: Kysely<any>;
let adapter: KyselyAdapter<any, "postgres">;
let fake: FakeAdapter;
const statements: string[] = [];
const instant = (text: string) => Temporal.Instant.from(text);

beforeAll(async () => {
  client = pgliteClient();
  db = new Kysely({ dialect: capturingDialect(pgliteDialect(client), statements) });
  adapter = new KyselyAdapter(db, { dialect: "postgres" });
  await sql`create table element_owners (id integer primary key, label text not null, tags text[])`.execute(db);
  await sql`create table element_docs (
    id integer primary key,
    owner_id integer,
    parent_id integer,
    value text,
    at timestamptz,
    tags text[] not null,
    opt text[],
    scores int4[] not null,
    amounts numeric[] not null,
    ranks text[] not null,
    instants timestamptz[] not null
  )`.execute(db);
  await sql`insert into element_owners values (1, 'a', '{a,b}'), (2, 'z', NULL), (3, 'c', '{}')`.execute(db);
  await sql`insert into element_docs
    (id, owner_id, parent_id, value, at, tags, opt, scores, amounts, ranks, instants) values
    (1, 1, NULL, 'a', '2026-01-01T00:00:00Z', '{a,b}', '{a,NULL}', '{60,NULL,90}', '{1.0,2.50}', '{low,top}',
      '{2026-01-01T05:30:00+05:30}'),
    (2, 1, 1, 'q', '2026-01-01T00:00:00Z', '{}', NULL, '{}', '{}', '{}', '{}'),
    (3, 2, 1, NULL, NULL, '{ab,ab,c}', '{NULL,NULL}', '{40,70}', '{2.5}', '{high}', '{2025-01-01T00:00:00Z}'),
    (4, NULL, 3, 'c', '2025-01-01T00:00:00Z', '{c}', '{}', '{NULL}', '{0.5}', '{low}',
      '{2026-01-01T00:00:00Z,2025-01-01T00:00:00Z}')
  `.execute(db);
  const rows = async (table: string) => (await db.selectFrom(table).selectAll().execute()) as any[];
  fake = new FakeAdapter(
    { element_docs: await rows("element_docs"), element_owners: await rows("element_owners") },
    { models: [Doc, Owner] },
  );
}, 60000);

afterAll(async () => {
  await db?.destroy();
});

const docs = (build: (d: any) => any) => agreeingIds({ sql: adapter, fake }, Doc, build);
const owners = (build: (o: any) => any) => agreeingIds({ sql: adapter, fake }, Owner, build);

describe("some, none and every over an array's elements", () => {
  test("with no filter they ask whether there is an element; a NULL array has none", async () => {
    expect(await docs((d) => d.tags.some())).toEqual([1, 3, 4]);
    expect(await docs((d) => d.tags.none())).toEqual([2]);
    expect(await docs((d) => d.opt.some())).toEqual([1, 3]);
    expect(await docs((d) => d.opt.none())).toEqual([2, 4]);
  });

  test("some: one element that passes; none is its negation, never UNKNOWN", async () => {
    expect(await docs((d) => d.tags.some((t: any) => t.like("a%")))).toEqual([1, 3]);
    expect(await docs((d) => d.tags.none((t: any) => t.like("a%")))).toEqual([2, 4]);
    expect(await docs((d) => d.scores.some((s: any) => s.gte(70)))).toEqual([1, 3]);
    // 1 and 4 hold a null element, for which the comparison is UNKNOWN
    expect(await docs((d) => d.scores.none((s: any) => s.gt(100)))).toEqual([1, 2, 3, 4]);
    expect(await docs((d) => d.opt.none((t: any) => t.eq("zz")))).toEqual([1, 2, 3, 4]);
    expect(await docs((d) => Model.not(d.opt.some((t: any) => t.eq("a"))))).toEqual([2, 3, 4]);
  });

  test("every: no element fails; an UNKNOWN element does not fail", async () => {
    expect(await docs((d) => d.scores.every((s: any) => s.gte(50)))).toEqual([1, 2, 4]);
    expect(await docs((d) => d.tags.every((t: any) => t.eq("c")))).toEqual([2, 4]);
    expect(await docs((d) => d.opt.every((t: any) => t.isNull()))).toEqual([2, 3, 4]);
  });

  test("null elements, combined conditions, in and neq", async () => {
    expect(await docs((d) => d.scores.some((s: any) => s.isNull()))).toEqual([1, 4]);
    expect(await docs((d) => d.scores.every((s: any) => s.isNotNull()))).toEqual([2, 3]);
    expect(await docs((d) => d.scores.some((s: any) => Model.and(s.gte(50), s.lt(80))))).toEqual([1, 3]);
    expect(await docs((d) => d.tags.some((t: any) => Model.or(t.eq("b"), Model.not(t.like("%b")))))).toEqual([1, 3, 4]);
    expect(await docs((d) => d.tags.some((t: any) => t.in(["b", "c"])))).toEqual([1, 3, 4]);
    expect(await docs((d) => d.tags.some((t: any) => t.neq("c")))).toEqual([1, 3]);
  });

  test("elements compare by their kind, and a declared order by position", async () => {
    expect(await docs((d) => d.amounts.some((a: any) => a.eq("2.5")))).toEqual([1, 3]);
    expect(await docs((d) => d.amounts.every((a: any) => a.lt("1.00")))).toEqual([2, 4]);
    expect(await docs((d) => d.instants.some((i: any) => i.eq(instant("2026-01-01T00:00:00Z"))))).toEqual([1, 4]);
    expect(await docs((d) => d.instants.some((i: any) => i.lt(instant("2025-06-01T00:00:00Z"))))).toEqual([3, 4]);
    expect(await docs((d) => d.ranks.some((r: any) => r.gt("low")))).toEqual([1, 3]);
    expect(await docs((d) => d.ranks.every((r: any) => r.lte("high")))).toEqual([2, 3, 4]);
  });
});

describe("an element compared with a column of the row", () => {
  test("reads the row's column, also when it is called what the element is called", async () => {
    expect(await docs((d) => d.tags.some((t: any) => t.eq(d.value)))).toEqual([1, 4]);
    // 3 has a NULL value: every comparison is UNKNOWN, so no element witnesses
    expect(await docs((d) => d.tags.none((t: any) => t.eq(d.value)))).toEqual([2, 3]);
    expect(await docs((d) => d.tags.every((t: any) => t.eq(d.value)))).toEqual([2, 3, 4]);
    expect(await docs((d) => d.instants.some((i: any) => i.eq(d.at)))).toEqual([1, 4]);
    expect(await docs((d) => d.instants.some((i: any) => i.gt(d.at)))).toEqual([4]);
  });

  test("through a singular association the array is the target's and the column the row's", async () => {
    expect(await docs((d) => d.owner.tags.some((t: any) => t.eq(d.value)))).toEqual([1]);
    expect(await docs((d) => d.owner.tags.some())).toEqual([1, 2]);
    // no owner, an owner with a NULL array: both have no element
    expect(await docs((d) => d.owner.tags.none())).toEqual([3, 4]);
  });

  test("inside an association's filter, also when the association is to the same table", async () => {
    expect(await owners((o) => o.docs.some((d: any) => d.tags.some((t: any) => t.eq(d.value))))).toEqual([1]);
    expect(await owners((o) => o.docs.some((d: any) => d.tags.some((t: any) => t.like("ab%"))))).toEqual([2]);
    expect(await docs((d) => d.children.some((c: any) => c.tags.some((t: any) => t.eq(c.value))))).toEqual([3]);
    expect(await docs((d) => d.children.every((c: any) => c.tags.some()))).toEqual([2, 3, 4]);
    // the filter on the outer row and the one on its elements, together
    expect(await owners((o) => o.docs.some((d: any) => Model.and(d.value.eq(o.label), d.tags.some())))).toEqual([1]);
  });

  test("composed under an alias, the row's column follows the alias", async () => {
    const filter = (Doc.on(adapter).where((d) => d.tags.some((t) => t.eq(d.value))) as any).filterAs("x");
    const rows = await db.selectFrom("element_docs as x").select("x.id").where(filter).orderBy("x.id").execute();
    expect(rows).toEqual([{ id: 1 }, { id: 4 }]);
    const joined = (Doc.on(adapter).where((d) => d.owner.tags.some((t) => t.eq(d.value))) as any).filterAs("x");
    expect(await db.selectFrom("element_docs as x").select("x.id").where(joined).execute()).toEqual([{ id: 1 }]);
  });
});
