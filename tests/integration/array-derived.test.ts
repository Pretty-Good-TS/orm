import type { PGlite } from "@electric-sql/pglite";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { agreeingIds } from "../helpers/parity.js";
import { pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";

// Derived arrays and aggregates over an array's elements (array-columns.md,
// slice 2) on Postgres and in the matcher over the same driver rows.

class Box extends Model.define("DerivedArrayBox", "derived_array_boxes", {
  id: Column.Int32.pipe(Column.primaryKey),
  lidId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Lid))),
  tags: Column.Array(Column.String),
  opt: Column.Nullable(Column.Array(Column.Nullable(Column.String))),
  moods: Column.Array(Column.Literal("sad", "ok")),
  small: Column.Array(Column.Nullable(Column.Int32)),
  bigs: Column.Array(Column.Int64.bigint),
  reals: Column.Array(Column.Float64),
  amounts: Column.Array(Column.Numeric(12, 2)),
  instants: Column.Array(Column.Instant),
})
  .associations(
    (Base) =>
      class extends Base {
        lid = Association.belongsTo(Lid);
      },
  )
  .base() {}

class Lid extends Model.define("DerivedArrayLid", "derived_array_lids", {
  id: Column.Int32.pipe(Column.primaryKey),
  tags: Column.Nullable(Column.Array(Column.String)),
  scores: Column.Array(Column.Int32),
}).base() {}

let client: PGlite;
let db: Kysely<any>;
let adapter: KyselyAdapter<any, "postgres">;
let fake: FakeAdapter;
const instant = (text: string) => Temporal.Instant.from(text);

beforeAll(async () => {
  client = pgliteClient();
  db = new Kysely({ dialect: pgliteDialect(client) });
  adapter = new KyselyAdapter(db, { dialect: "postgres" });
  await sql`create type derived_mood as enum ('sad', 'ok')`.execute(db);
  await sql`create table derived_array_lids (id integer primary key, tags text[], scores int4[] not null)`.execute(db);
  await sql`create table derived_array_boxes (
    id integer primary key, lid_id integer, tags text[] not null, opt text[], moods derived_mood[] not null,
    small int4[] not null, bigs int8[] not null, reals float8[] not null, amounts numeric[] not null,
    instants timestamptz[] not null
  )`.execute(db);
  await sql`insert into derived_array_lids values (1, '{x}', '{1,2}'), (2, NULL, '{}')`.execute(db);
  await sql`insert into derived_array_boxes values
    (1, 1, '{a,b,a}', '{a,NULL,b,NULL}', '{sad,ok}', '{1,NULL,3}', '{5,9007199254740993}', '{0.5,1}', '{1.0,2.50}',
      '{2026-01-01T05:30:00+05:30,2025-01-01T00:00:00Z}'),
    (2, 2, '{}', NULL, '{}', '{}', '{}', '{}', '{}', '{}'),
    (3, NULL, '{b}', '{}', '{ok}', '{NULL}', '{2}', '{-1}', '{10}', '{2026-01-01T00:00:00Z}')
  `.execute(db);
  const rows = async (table: string) => (await db.selectFrom(table).selectAll().execute()) as any[];
  fake = new FakeAdapter(
    { derived_array_boxes: await rows("derived_array_boxes"), derived_array_lids: await rows("derived_array_lids") },
    { models: [Box, Lid] },
  );
}, 60000);

afterAll(async () => {
  await db?.destroy();
});

const boxes = (build: (b: any) => any) => agreeingIds({ sql: adapter, fake }, Box, build);
const perBox = async (pick: (b: any) => any): Promise<unknown[]> => {
  const read = async (on: any) =>
    (await (Box as any).on(on).order((b: any) => b.id).select((b: any) => ({ v: pick(b) })).all()).map((r: any) => r.v);
  const onSql = await read(adapter);
  expect(await read(fake)).toEqual(onSql);
  return onSql;
};

describe("append, concat and remove", () => {
  test("append and concat add at the end; a NULL array counts as empty", async () => {
    expect(await perBox((b) => b.tags.append("c"))).toEqual([["a", "b", "a", "c"], ["c"], ["b", "c"]]);
    expect(await perBox((b) => b.opt.append("c"))).toEqual([["a", null, "b", null, "c"], ["c"], ["c"]]);
    expect(await perBox((b) => b.opt.append(null))).toEqual([["a", null, "b", null, null], [null], [null]]);
    expect(await perBox((b) => b.opt.concat(["c", null]))).toEqual([
      ["a", null, "b", null, "c", null],
      ["c", null],
      ["c", null],
    ]);
    expect(await perBox((b) => b.opt.concat([]))).toEqual([["a", null, "b", null], [], []]);
  });

  test("remove drops every equal element, and null ones for null; a NULL array stays NULL", async () => {
    expect(await perBox((b) => b.tags.remove("a"))).toEqual([["b"], [], ["b"]]);
    expect(await perBox((b) => b.opt.remove(null))).toEqual([["a", "b"], null, []]);
    expect(await perBox((b) => b.opt.remove("a"))).toEqual([[null, "b", null], null, []]);
  });

  test("each element kind binds as itself", async () => {
    expect(await perBox((b) => b.moods.append("sad"))).toEqual([["sad", "ok", "sad"], ["sad"], ["ok", "sad"]]);
    expect(await perBox((b) => b.moods.remove("ok"))).toEqual([["sad"], [], []]);
    expect(await perBox((b) => b.small.append(7).remove(null))).toEqual([[1, 3, 7], [7], [7]]);
    expect(await perBox((b) => b.bigs.remove(9007199254740993n))).toEqual([[5n], [], [2n]]);
    expect(await boxes((b) => b.amounts.remove("2.5").length().eq(1))).toEqual([1, 3]);
    expect(await boxes((b) => b.instants.remove(instant("2026-01-01T00:00:00Z")).length().eq(0))).toEqual([2, 3]);
    expect(await boxes((b) => b.instants.append(instant("2024-01-01T00:00:00Z")).at(-1).lt(instant("2025-01-01T00:00:00Z")))).toEqual([1, 2, 3]);
  });

  test("through a singular association a missing row is NULL, a NULL array is not", async () => {
    expect(await perBox((b) => b.lid.tags.append("y"))).toEqual([["x", "y"], ["y"], null]);
    expect(await perBox((b) => b.lid.tags.concat(["y"]))).toEqual([["x", "y"], ["y"], null]);
    expect(await perBox((b) => b.lid.tags.remove("x"))).toEqual([[], null, null]);
    expect(await boxes((b) => b.lid.tags.append("y").has("y"))).toEqual([1, 2]);
  });

  test("every array operator chains off them, elements included", async () => {
    expect(await boxes((b) => b.tags.append("new").length().gt(2))).toEqual([1]);
    expect(await boxes((b) => b.opt.append("c").eq(["c"]))).toEqual([2, 3]);
    expect(await boxes((b) => b.opt.append("c").isNull())).toEqual([]);
    expect(await boxes((b) => b.opt.remove(null).isNull())).toEqual([2]);
    expect(await boxes((b) => b.opt.append("c").some((t: any) => t.eq("c")))).toEqual([1, 2, 3]);
    expect(await boxes((b) => b.tags.remove("a").every((t: any) => t.eq("b")))).toEqual([1, 2, 3]);
  });

  test("as a group key and under distinct", async () => {
    for (const on of [adapter, fake]) {
      const groups = await (Box as any)
        .on(on)
        .groupBy((b: any) => b.tags.remove("a"))
        .aggregate((g: any) => ({ n: g.count() }))
        .all();
      expect(groups.get(["b"])).toEqual({ n: 2 });
      expect(groups.get([])).toEqual({ n: 1 });
      const distinct = await (Box as any).on(on).select((b: any) => ({ v: b.tags.remove("a") })).distinct().all();
      expect(distinct).toHaveLength(2);
    }
  });
});

describe("min, max, sum and avg of the elements", () => {
  test("nulls are skipped; no value to fold gives null", async () => {
    expect(await perBox((b) => b.small.max())).toEqual([3, null, null]);
    expect(await perBox((b) => b.small.min())).toEqual([1, null, null]);
    expect(await perBox((b) => b.small.sum())).toEqual([4, null, null]);
    expect(await perBox((b) => b.small.avg())).toEqual([2, null, null]);
    expect(await perBox((b) => b.reals.sum())).toEqual([1.5, null, -1]);
    expect(await perBox((b) => b.reals.avg())).toEqual([0.75, null, -1]);
  });

  test("min and max are values of the element's column", async () => {
    expect(await perBox((b) => b.bigs.max())).toEqual([9007199254740993n, null, 2n]);
    expect((await perBox((b) => b.instants.min())).map(String)).toEqual([
      "2025-01-01T00:00:00Z",
      "null",
      "2026-01-01T00:00:00Z",
    ]);
    expect(await boxes((b) => b.amounts.max().gt("9"))).toEqual([3]);
    expect(await perBox((b) => b.tags.max())).toEqual(["b", null, "b"]);
  });

  test("NaN is greater than every number, wherever it stands", async () => {
    await sql`create table derived_array_lids_nan (id integer primary key, tags text[], reals float8[] not null)`.execute(db);
    class Nan extends Model.define("DerivedArrayNan", "derived_array_lids_nan", {
      id: Column.Int32.pipe(Column.primaryKey),
      reals: Column.Array(Column.Float64),
    }).base() {}
    await sql`insert into derived_array_lids_nan values (1, NULL, '{NaN,1}'), (2, NULL, '{1,NaN}')`.execute(db);
    const rows = (await db.selectFrom("derived_array_lids_nan").selectAll().execute()) as any[];
    const memory = new FakeAdapter({ derived_array_lids_nan: rows }, { models: [Nan] });
    for (const on of [adapter, memory])
      expect(
        await (Nan as any).on(on).order((n: any) => n.id).select((n: any) => ({ max: n.reals.max(), min: n.reals.min() })).all(),
      ).toEqual([
        { max: NaN, min: 1 },
        { max: NaN, min: 1 },
      ]);
  });

  test("they filter, sort and chain, through an association too", async () => {
    expect(await boxes((b) => b.small.sum().gte(4))).toEqual([1]);
    expect(await boxes((b) => b.small.remove(3).append(9).max().eq(9))).toEqual([1, 2, 3]);
    expect(await perBox((b) => b.lid.scores.sum())).toEqual([3, null, null]);
    for (const on of [adapter, fake])
      expect(
        await (Box as any).on(on).order((b: any) => b.reals.sum(), "desc", { nulls: "last" }).ids(),
      ).toEqual([1, 3, 2]);
  });
});
