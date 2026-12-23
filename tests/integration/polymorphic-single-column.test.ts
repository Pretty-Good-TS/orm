import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";
import { agreeingIds } from "../helpers/parity.js";
import { expectOddReferences, expectParseIsBuild, oddRows } from "../helpers/odd-references.js";
import {
  Guest,
  Room,
  Service,
  Slip,
  singleColumnCases,
  singleColumnModels,
  singleColumnSeed,
  singleColumnTables,
} from "../helpers/single-column.js";

// `is(Target)` over the delimited and json layouts on Postgres, against the
// in-memory adapter over the same stored rows.

type Rows = { [column: string]: unknown }[];

const open = async (seed: { readonly [table: string]: readonly object[] }) => {
  const db = new Kysely<any>({ dialect: pgliteDialect(pgliteClient()) });
  for (const statement of [
    sql`create table areas (id integer primary key, name text not null)`,
    sql`create table services (id integer primary key, area_id integer, name text not null, price integer)`,
    sql`create table service_notes (id integer primary key, service_id integer not null)`,
    sql`create table rooms (id text primary key, name text not null)`,
    sql`create table ledgers (id bigint primary key, name text not null)`,
    sql`create table guests (id uuid primary key, name text not null)`,
    sql`create table slips (id integer primary key, text_ref text, json_ref jsonb)`,
    sql`create table stamps (id integer primary key, slip_id integer)`,
  ])
    await statement.execute(db);
  const stored: { [table: string]: Rows } = {};
  for (const table of singleColumnTables) {
    const rows = seed[table] ?? [];
    if (rows.length > 0) await db.insertInto(table).values(rows).execute();
    stored[table] = (await db.selectFrom(table).selectAll().orderBy("id").execute()) as Rows;
  }
  return {
    db,
    adapter: new KyselyAdapter(db, { dialect: "postgres" }),
    fake: new FakeAdapter(stored, { models: singleColumnModels }),
  };
};

let seeded: Awaited<ReturnType<typeof open>>;
let odd: Awaited<ReturnType<typeof open>>;

beforeAll(async () => {
  seeded = await open(singleColumnSeed());
  odd = await open({
    services: [0, 7, -7].map((id) => ({ id, area_id: null, name: `s${id}`, price: null })),
    slips: oddRows,
  });
}, 60000);

afterAll(async () => {
  await seeded?.db.destroy();
  await odd?.db.destroy();
});

describe("is(Target) on the delimited and json layouts, on Postgres", () => {
  test.each(singleColumnCases)("$name", async ({ read, expected }) => {
    const fromSql = await read(seeded.adapter);
    expect(fromSql).toEqual(expected);
    expect(fromSql).toEqual(await read(seeded.fake));
  });

  test("conditions that crossed JSON select the same rows", async () => {
    const on = { sql: seeded.adapter, fake: seeded.fake };
    for (const member of ["text", "json"] as const) {
      expect(await agreeingIds(on, Slip, (s) => s[member].is(Service).some())).toEqual([1, 2, 3, 10]);
      expect(await agreeingIds(on, Slip, (s) => s[member].is(Service).none())).toEqual([4, 5, 6, 7, 8, 9, 11]);
      expect(await agreeingIds(on, Slip, (s) => s[member].is(Room).name.eq("Split"))).toEqual([5]);
      expect(await agreeingIds(on, Slip, (s) => s[member].is(Guest).name.eq("Ada"))).toEqual([7]);
    }
  });

  test("filterAs: the reference follows the alias, in a scalar and in an exists", async () => {
    for (const [relation, expected] of [
      [Slip.where((s) => s.text.is(Service).name.eq("Massage")), [1, 10]],
      [Slip.where((s) => s.json.is(Service).some((v) => v.id.eq(s.id))), [1, 2, 3]],
      [Slip.where((s) => s.json.is(Service).none()), [4, 5, 6, 7, 8, 9, 11]],
    ] as const) {
      const query = seeded.db
        .selectFrom("slips as k")
        .innerJoin("slips as other", "other.id", "k.id")
        .select("k.id")
        .orderBy("k.id")
        .where(seeded.adapter.filter(relation, "k") as never);
      expect((await query.execute()).map((row) => row["id"])).toEqual(expected);
      expect(query.compile().sql).not.toContain('"slips"."');
    }
  });

  test("a scalar finds the target through its primary key", async () => {
    await sql`set enable_seqscan = off`.execute(seeded.db);
    try {
      for (const member of ["text", "json"] as const) {
        const query = seeded.db
          .selectFrom("slips as k")
          .select("k.id")
          .where(seeded.adapter.filter(Slip.where((s) => s[member].is(Service).name.eq("Yoga")), "k") as never);
        const plan = JSON.stringify((await sql`explain ${query}`.execute(seeded.db)).rows);
        expect(plan).toMatch(/Index.* Scan using services_pkey on services/);
        expect(plan).toMatch(/Index Cond: \(id = CASE/);
      }
    } finally {
      await sql`set enable_seqscan = on`.execute(seeded.db);
    }
  });
});

describe("references the ORM never writes", () => {
  test("each parses to its id or to NULL, on Postgres and in memory", async () => {
    await expectOddReferences(odd.adapter, "uuid");
    await expectOddReferences(odd.fake, "text");
  });

  test("an id is read exactly where the stored value equals the built reference", async () => {
    await expectParseIsBuild(odd.adapter, ["text", "json"], "uuid");
    await expectParseIsBuild(odd.fake, ["text", "json"], "text");
  });

  test("some, none and a scalar never fail on them, and agree in memory", async () => {
    // only the ids: a Slip with such a json reference does not decode
    const agreed = async (where: (s: any) => any): Promise<number[]> => {
      const [onSql, inMemory] = await Promise.all(
        [odd.adapter, odd.fake].map((on) => Slip.on(on).where(where).order((s) => s.id).pluck((s) => s.id)),
      );
      expect(inMemory).toEqual(onSql);
      return onSql!;
    };
    const every = oddRows.map(({ id }) => id);
    for (const member of ["text", "json"] as const) {
      const some = await agreed((s) => s[member].is(Service).some());
      expect(await agreed((s) => s[member].is(Service).name.in(["s7", "s0", "s-7"]))).toEqual(some);
      expect(await agreed((s) => s[member].is(Service).none())).toEqual(
        every.filter((id) => !some.includes(id)),
      );
      const known = oddRows.filter((row) => row[`${member}_ref`] !== null).map(({ id }) => id);
      expect(await agreed((s) => Model.not(s[member].is(Service).some()))).toEqual(
        known.filter((id) => !some.includes(id)),
      );
    }
  });
});

describe("a uuid id", () => {
  test("a uuid column without Column.dbType fails with Postgres's own error", async () => {
    class Visitor extends Model.define("Guest", "guests", { id: Column.String, name: Column.String }).base() {}
    class Pass extends Model.define("Pass", "slips", {
      id: Column.Int32,
      jsonRef: Column.Nullable(Column.PolymorphicRef.json(() => [Visitor])),
    })
      .associations(
        (Base) =>
          class extends Base {
            json = Association.belongsTo.polymorphic([Visitor]);
          },
      )
      .base() {}
    await expect(Pass.on(seeded.adapter).where((p) => p.json.is(Visitor).some()).all()).rejects.toMatchObject({
      message: expect.stringMatching(/operator does not exist: text = uuid/i),
    });
  });
});
