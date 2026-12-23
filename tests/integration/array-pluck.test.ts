import type { PGlite } from "@electric-sql/pglite";
import { Schema } from "effect";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import Preload from "../../src/model/Preload.js";
import { decodeAggregate } from "../../src/model/Relation.js";
import type Query from "../../src/query/Query.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { pglite as pgliteZones, translateDriverDates } from "../../src/plugins/translate-driver-dates.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { agreeingIds } from "../helpers/parity.js";
import { capturingDialect, pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";
import { Time } from "../../src/plugins/time.js";

// `pluck` per record and per group (array-columns.md, slice 2) on Postgres
// and in the matcher over the same driver rows.

class Aisle extends Model.define("PluckAisle", "pluck_aisles", {
  id: Column.Int32.pipe(Column.primaryKey),
})
  .associations(
    (Base) =>
      class extends Base {
        items = Association.hasMany(Item, { through: Association.via(Placement, (p) => [p.aisle, p.item]) });
      },
  )
  .base() {}

class Placement extends Model.define("PluckPlacement", "pluck_placements", {
  aisleId: Column.Int32.pipe(Column.foreignKey(() => Aisle)),
  itemId: Column.Int32.pipe(Column.foreignKey(() => Item)),
})
  .associations(
    (Base) =>
      class extends Base {
        aisle = Association.belongsTo(Aisle);
        item = Association.belongsTo(Item);
      },
  )
  .base() {}

class Shelf extends Model.define("PluckShelf", "pluck_shelves", {
  id: Column.Int32.pipe(Column.primaryKey),
  aisleId: Column.Int32.pipe(Column.foreignKey(() => Aisle)),
  favourite: Column.Nullable(Column.String),
})
  .associations(
    (Base) =>
      class extends Base {
        aisle = Association.belongsTo(Aisle);
        items = Association.hasMany(Item, { inverse: (i) => i.shelf });
      },
  )
  .base() {}

class Item extends Model.define("PluckItem", "pluck_items", {
  id: Column.Int32.pipe(Column.primaryKey),
  shelfId: Column.Int32.pipe(Column.foreignKey(() => Shelf)),
  name: Column.String,
  label: Column.Nullable(Column.String),
  score: Column.Nullable(Column.Int32),
  big: Column.Int64.bigint,
  rank: Column.Literal("low", "high", "top").pipe(Column.declarationOrder),
  at: Column.Nullable(Column.Instant),
})
  .associations(
    (Base) =>
      class extends Base {
        shelf = Association.belongsTo(Shelf);
      },
  )
  .scope({ scored: (q) => q.where((i) => i.score.isNotNull()) })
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
  await sql`create table pluck_aisles (id integer primary key)`.execute(db);
  await sql`create table pluck_placements (aisle_id integer not null, item_id integer not null)`.execute(db);
  await sql`create table pluck_shelves (id integer primary key, aisle_id integer not null, favourite text)`.execute(db);
  await sql`create table pluck_items (
    id integer primary key, shelf_id integer not null, name text not null, label text,
    score integer, big bigint not null, rank text not null, at timestamptz
  )`.execute(db);
  await sql`insert into pluck_shelves values (1, 1, 'x'), (2, 1, NULL), (3, 2, 'x')`.execute(db);
  await sql`insert into pluck_aisles values (1), (2)`.execute(db);
  await sql`insert into pluck_placements values (1, 1), (1, 2), (1, 5)`.execute(db);
  await sql`insert into pluck_items values
    (1, 1, 'c', 'x', 5, 9007199254740993, 'top', '2026-01-02T00:00:00Z'),
    (2, 1, 'a', NULL, NULL, 2, 'low', NULL),
    (3, 1, 'b', 'x', 5, 3, 'high', '2026-01-01T00:00:00Z'),
    (4, 1, 'd', NULL, 1, 4, 'high', '2026-01-03T00:00:00Z'),
    (5, 2, 'e', 'y', 7, 5, 'low', NULL)
  `.execute(db);
  const rows = async (table: string) => (await db.selectFrom(table).selectAll().execute()) as any[];
  fake = new FakeAdapter(
    {
      pluck_aisles: await rows("pluck_aisles"),
      pluck_placements: await rows("pluck_placements"),
      pluck_shelves: await rows("pluck_shelves"),
      pluck_items: await rows("pluck_items"),
    },
    { models: [Aisle, Placement, Shelf, Item] },
  );
}, 60000);

afterAll(async () => {
  await db?.destroy();
});

/** One value per shelf, the same on both executors. */
const perShelf = async (pick: (s: any) => any): Promise<unknown[]> => {
  const read = async (on: any) =>
    (await (Shelf as any).on(on).order((s: any) => s.id).select((s: any) => ({ v: pick(s) })).all()).map(
      (row: any) => row.v,
    );
  const onSql = await read(adapter);
  expect(await read(fake)).toEqual(onSql);
  // and as an annotation of the records
  const annotated = async (on: any) =>
    (await (Shelf as any).on(on).order((s: any) => s.id).annotate((s: any) => ({ v: pick(s) })).all()).map(
      (row: any) => row.v,
    );
  expect(await annotated(adapter)).toEqual(onSql);
  expect(await annotated(fake)).toEqual(onSql);
  return onSql;
};
const shelves = (build: (s: any) => any) => agreeingIds({ sql: adapter, fake }, Shelf, build);

/** One list per shelf, from the matcher alone. */
const perItemNames = async (pick: (i: any) => any) =>
  (await (Shelf as any).on(fake).order((s: any) => s.id).select((s: any) => ({ v: s.items.pluck(pick) })).all()).map(
    (row: any) => row.v,
  );
/** Groups of items by shelf, the same on both executors, and again after
 * the statement crossed JSON. */
const perGroup = async (build: (g: any) => any, having?: (g: any) => any): Promise<[number, any][]> => {
  const read = async (on: any) => {
    const grouped = (Item as any).on(on).groupBy((i: any) => i.shelfId).aggregate(build);
    const map = await (having === undefined ? grouped : grouped.having(having)).all();
    return ([...map] as [number, any][]).sort(([a], [b]) => a - b);
  };
  const onSql = await read(adapter);
  expect(await read(fake)).toEqual(onSql);
  const query: Query.Group = json(fake.calls.filter((call: any) => call.method === "group").at(-1)!.query as any);
  const keys = (rows: readonly any[]) => rows.map((row) => row["$g:0"]).sort();
  expect(keys(await adapter.group(query))).toEqual(onSql.map(([key]) => key));
  expect(keys(await fake.group(query))).toEqual(onSql.map(([key]) => key));
  return onSql;
};

describe("pluck per record", () => {
  test("every value, nulls kept, sorted by the value; no rows give an empty array", async () => {
    expect(await perShelf((s) => s.items.pluck((i: any) => i.name))).toEqual([["a", "b", "c", "d"], ["e"], []]);
    expect(await perShelf((s) => s.items.pluck((i: any) => i.label))).toEqual([["x", "x", null, null], ["y"], []]);
  });

  test("elements decode through the picked column", async () => {
    expect(await perShelf((s) => s.items.pluck((i: any) => i.big))).toEqual([
      [2n, 3n, 4n, 9007199254740993n],
      [5n],
      [],
    ]);
    const at = await perShelf((s) => s.items.pluck((i: any) => i.at));
    expect((at[0] as any[]).map(String)).toEqual([
      "2026-01-01T00:00:00Z",
      "2026-01-02T00:00:00Z",
      "2026-01-03T00:00:00Z",
      "null",
    ]);
    // a declared order sorts by position, as order() over the column does
    expect(await perShelf((s) => s.items.pluck((i: any) => i.rank))).toEqual([
      ["low", "high", "high", "top"],
      ["low"],
      [],
    ]);
  });

  test("order: nulls last in both directions unless written, ties by the value", async () => {
    const names = (order: any) => perShelf((s) => s.items.pluck((i: any) => i.name, { order }));
    expect((await names([(i: any) => i.score]))[0]).toEqual(["d", "b", "c", "a"]);
    expect((await names([(i: any) => i.score, "desc"]))[0]).toEqual(["b", "c", "d", "a"]);
    expect((await names([(i: any) => i.score, "desc", { nulls: "first" }]))[0]).toEqual(["a", "b", "c", "d"]);
    expect((await names([[(i: any) => i.label], [(i: any) => i.id, "desc"]]))[0]).toEqual(["b", "c", "d", "a"]);
    expect((await names([(i: any) => i.name, "desc"]))[0]).toEqual(["d", "c", "b", "a"]);
  });

  test("distinct keeps one null, and takes the value's own order", async () => {
    const labels = (options: any) => perShelf((s) => s.items.pluck((i: any) => i.label, options));
    expect((await labels({ distinct: true }))[0]).toEqual(["x", null]);
    expect((await labels({ distinct: true, order: [(i: any) => i.label, "desc", { nulls: "first" }] }))[0]).toEqual([
      null,
      "x",
    ]);
    expect((await perShelf((s) => s.items.pluck((i: any) => i.rank, { distinct: true })))[0]).toEqual([
      "low",
      "high",
      "top",
    ]);
  });

  test("a derivation over a column, distinct too", async () => {
    const month = (i: any) => Time.startOf(i.at, { unit: "month", timeZone: "UTC" });
    const plain = await perShelf((s) => s.items.pluck(month));
    expect((plain[0] as any[]).map(String)).toEqual([
      "2026-01-01T00:00:00Z",
      "2026-01-01T00:00:00Z",
      "2026-01-01T00:00:00Z",
      "null",
    ]);
    const distinct = await perShelf((s) => s.items.pluck(month, { distinct: true }));
    expect((distinct[0] as any[]).map(String)).toEqual(["2026-01-01T00:00:00Z", "null"]);
  });

  test("the array's operators in a filter", async () => {
    expect(await shelves((s) => s.items.pluck((i: any) => i.name).has("e"))).toEqual([2]);
    expect(await shelves((s) => s.items.pluck((i: any) => i.name).eq([]))).toEqual([3]);
    expect(await shelves((s) => s.items.pluck((i: any) => i.label).eq(["x", "x", null, null]))).toEqual([1]);
    expect(await shelves((s) => s.items.pluck((i: any) => i.name).length().gte(1))).toEqual([1, 2]);
    expect(await shelves((s) => s.items.pluck((i: any) => i.name).at(-1).eq("d"))).toEqual([1]);
    expect(await shelves((s) => s.items.pluck((i: any) => i.label).some((l: any) => l.eq(s.favourite)))).toEqual([1]);
    expect(await shelves((s) => s.items.pluck((i: any) => i.name, { distinct: true }).contains(["a", "b"]))).toEqual([1]);
  });
});

describe("pluck per record with a filter", () => {
  const scored = (i: any) => i.score.isNotNull();

  test("a builder, a scope expression, and the options after either", async () => {
    expect(await perShelf((s) => s.items.pluck((i: any) => i.name, scored))).toEqual([["b", "c", "d"], ["e"], []]);
    expect(await perShelf((s) => s.items.pluck((i: any) => i.name, (Item as any).scopes.scored))).toEqual([
      ["b", "c", "d"],
      ["e"],
      [],
    ]);
    const order = [(i: any) => i.name, "desc"];
    expect(await perShelf((s) => s.items.pluck((i: any) => i.name, scored, { order }))).toEqual([["d", "c", "b"], ["e"], []]);
    expect(
      await perShelf((s) => s.items.pluck((i: any) => i.score, (Item as any).scopes.scored, { distinct: true })),
    ).toEqual([[1, 5], [7], []]);
    // no filter, as sum(pick, undefined) has none
    expect(await perShelf((s) => s.items.pluck((i: any) => i.name, undefined, { order }))).toEqual([
      ["d", "c", "b", "a"],
      ["e"],
      [],
    ]);
  });

  test("nothing passes: an empty array", async () => {
    expect(await perShelf((s) => s.items.pluck((i: any) => i.name, (i: any) => i.id.gt(4)))).toEqual([[], ["e"], []]);
  });

  test("a column of the row, through a join model and behind a singular association", async () => {
    expect(await perShelf((s) => s.items.pluck((i: any) => i.name, (i: any) => i.label.eq(s.favourite)))).toEqual([
      ["b", "c"],
      [],
      [],
    ]);
    expect(await perShelf((s) => s.aisle.items.pluck((i: any) => i.name, scored))).toEqual([["c", "e"], ["c", "e"], []]);
  });

  test("in where, over the elements, and in order", async () => {
    expect(await shelves((s) => s.items.pluck((i: any) => i.name, scored).has("a"))).toEqual([]);
    expect(await shelves((s) => s.items.pluck((i: any) => i.name, scored).eq([]))).toEqual([3]);
    expect(await shelves((s) => s.items.pluck((i: any) => i.name, scored).some((n: any) => n.gt("d")))).toEqual([2]);
    for (const on of [adapter, fake])
      expect(
        await (Shelf as any)
          .on(on)
          .order((s: any) => s.items.pluck((i: any) => i.name, scored).length(), "desc")
          .ids(),
      ).toEqual([1, 2, 3]);
  });
});

describe("pluck per group", () => {
  test("beside the other aggregates, with its options", async () => {
    expect(
      await perGroup((g) => ({
        n: g.count(),
        names: g.pluck((i: any) => i.name, { order: [(i: any) => i.at, "desc"] }),
        labels: g.pluck((i: any) => i.label, { distinct: true }),
        scores: g.pluck((i: any) => i.score),
      })),
    ).toEqual([
      [1, { n: 4, names: ["d", "c", "b", "a"], labels: ["x", null], scores: [1, 5, 5, null] }],
      [2, { n: 1, names: ["e"], labels: ["y"], scores: [7] }],
    ]);
  });

  test("having: the array's operators, and what is read off it", async () => {
    const groups = async (having: (g: any) => any) =>
      (await perGroup((g) => ({ n: g.count() }), having)).map(([key]) => key);
    expect(await groups((g) => g.pluck((i: any) => i.label).has("x"))).toEqual([1]);
    expect(await groups((g) => g.pluck((i: any) => i.name).containedBy(["e", "f"]))).toEqual([2]);
    expect(await groups((g) => g.pluck((i: any) => i.name).overlaps(["a", "e"]))).toEqual([1, 2]);
    expect(await groups((g) => g.pluck((i: any) => i.name).length().gte(2))).toEqual([1]);
    expect(await groups((g) => g.pluck((i: any) => i.name).at(0).eq("e"))).toEqual([2]);
    expect(await groups((g) => g.pluck((i: any) => i.name).eq(["e"]))).toEqual([2]);
    expect(await groups((g) => g.pluck((i: any) => i.name).in([["e"], ["f"]]))).toEqual([2]);
    expect(await groups((g) => g.pluck((i: any) => i.label, { distinct: true }).neq(["y"]))).toEqual([1]);
    // the entries every aggregate had before
    expect(await groups((g) => g.count().gte(2))).toEqual([1]);
    expect(await groups((g) => g.sum((i: any) => i.score).in([7, 8]))).toEqual([2]);
    expect(await groups((g) => g.max((i: any) => i.at).gt(instant("2026-01-01T00:00:00Z")))).toEqual([1]);
  });
});

describe("temporal, bigint and derived elements at the grains a driver value reaches otherwise", () => {
  const at = ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", "2026-01-03T00:00:00Z", "null"];
  test("per group, in a preload demand and lazily", async () => {
    for (const on of [adapter, fake]) {
      const groups = await (Item as any)
        .on(on)
        .groupBy((i: any) => i.shelfId)
        .aggregate((g: any) => ({ at: g.pluck((i: any) => i.at), big: g.pluck((i: any) => i.big) }))
        .all();
      expect(groups.get(1).at.map(String)).toEqual(at);
      expect(groups.get(1).big).toEqual([2n, 3n, 4n, 9007199254740993n]);
      const spec = {
        items: (Preload as any).aggregate(Item, (p: any) => [p.pluck((i: any) => i.at), p.pluck((i: any) => i.big)]),
      };
      const [shelf] = await (Shelf as any).on(on).includes(spec).order((s: any) => s.id).all();
      expect(shelf.items.pluck((i: any) => i.at).map(String)).toEqual(at);
      expect(shelf.items.pluck((i: any) => i.big)).toEqual([2n, 3n, 4n, 9007199254740993n]);
      const lazy = await (Shelf as any).on(on).find(1);
      expect((await lazy.items.pluck((i: any) => i.at)).map(String)).toEqual(at);
    }
  });
});

describe("pluck of a whole relation", () => {
  const both = async (build: (items: any) => any) => {
    const onSql = await build((Item as any).on(adapter));
    expect(await build((Item as any).on(fake))).toEqual(onSql);
    return onSql;
  };

  test("the option's order follows the relation's", async () => {
    expect(await both((q) => q.pluck((i: any) => i.name, { order: [(i: any) => i.score, "desc"] }))).toEqual(
      expect.arrayContaining(["e"]),
    );
    expect(
      await both((q) => q.order((i: any) => i.shelfId, "desc").pluck((i: any) => i.name, { order: [[(i: any) => i.at]] })),
    ).toEqual(["e", "b", "c", "d", "a"]);
  });

  test("distinct, in the value's order", async () => {
    expect(
      await both((q) => q.pluck((i: any) => i.label, { distinct: true, order: [(i: any) => i.label] })),
    ).toEqual(["x", "y", null]);
  });
});

describe("distinct over an expression that binds parameters", () => {
  // `among` binds its list, so the expression in ORDER BY would take
  // placeholders of its own, and Postgres would not know it as the selected one
  const place = (i: any) => Derivation.among(i.name, { list: ["e", "c"] });

  test("orders by the selected value, in a pluck and in a projection", async () => {
    for (const on of [adapter, fake]) {
      const items = (Item as any).on(on);
      expect(await items.pluck(place, { distinct: true, order: [place, "desc"] })).toEqual([1, 0, null]);
      expect(
        await items
          .select((i: any) => ({ id: i.shelfId, place: place(i) }))
          .distinct()
          .order(place, "asc", { nulls: "first" })
          .order((i: any) => i.shelfId)
          .all(),
      ).toEqual([
        { id: 1, place: null },
        { id: 2, place: 0 },
        { id: 1, place: 1 },
      ]);
    }
  });

  test("a declared order's position is refused by name", () => {
    expect(() =>
      (Item as any).on(adapter).pluck((i: any) => i.rank, { distinct: true, order: [(i: any) => i.rank] }),
    ).toThrow(/cannot be sorted by a column's declared order/);
  });
});

test("the adapter writes no order word it does not know", async () => {
  const order = (entry: object) =>
    adapter.select({
      type: "select",
      model: "PluckItem",
      table: "pluck_items",
      conditions: [],
      includes: [],
      order: [{ operand: { column: "id" }, direction: "asc", ...entry }],
    } as any);
  await expect(order({ nulls: "last, (select 1)" })).rejects.toThrow(/no order direction/);
  await expect(order({ direction: "asc, 1", nulls: "last" })).rejects.toThrow(/no order direction/);
  expect(await order({ nulls: "last" })).toHaveLength(5);
});

describe("decoding", () => {
  test("a derivation's elements can be NULL where the same column's cannot", async () => {
    // one shared element constructor, plucked as a column first
    const initial = Derivation.define("test.initial", Column.String)<Record<string, never>>((value) =>
      value === "a" ? undefined : value,
    ).output(Column.String);
    expect(await perItemNames((i) => i.name)).toEqual([["a", "b", "c", "d"], ["e"], []]);
    expect(await perItemNames((i) => initial(i.name))).toEqual([["b", "c", "d", null], ["e"], []]);
  });

  test("a parent whose aggregate row is missing gets an empty array", () => {
    const spec = {
      agg: "pluck",
      operand: { column: "name" },
      kind: "array",
      element: "text",
      order: [],
    } as const;
    expect(decodeAggregate(Item, spec, "name", undefined)).toEqual([]);
  });
});

describe("a handle's pluck and an aggregate preload of it", () => {
  const first = async (on: any, spec?: object) =>
    (Shelf as any).on(on).includes(spec ?? {}).find(1);

  test("the lazy value is what the served one is", async () => {
    for (const on of [adapter, fake]) {
      const lazy = await first(on);
      expect(await lazy.items.pluck((i: any) => i.name)).toEqual(["a", "b", "c", "d"]);
      expect(await lazy.items.scored().pluck((i: any) => i.name, { order: [(i: any) => i.score] })).toEqual([
        "d",
        "b",
        "c",
      ]);
      const loaded = await first(on, {
        items: (Preload as any).aggregate(Item, (p: any) => [
          p.pluck((i: any) => i.name),
          p.pluck((i: any) => i.name, { order: [(i: any) => i.score, "desc"] }),
          p.pluck((i: any) => i.label, { distinct: true }),
          p.scored().pluck((i: any) => i.name, { order: [(i: any) => i.score] }),
        ]),
      });
      expect(loaded.items.pluck((i: any) => i.name)).toEqual(["a", "b", "c", "d"]);
      // the ways to write one order are one demand
      expect(loaded.items.pluck((i: any) => i.name, { order: [[(i: any) => i.score, "desc", { nulls: "last" }]] })).toEqual([
        "b",
        "c",
        "d",
        "a",
      ]);
      expect(loaded.items.pluck((i: any) => i.label, { distinct: true })).toEqual(["x", null]);
      expect(loaded.items.scored().pluck((i: any) => i.name, { order: [(i: any) => i.score] })).toEqual(["d", "b", "c"]);
    }
  });

  test("another order, or without distinct, is another demand", async () => {
    const loaded = await first(adapter, {
      items: (Preload as any).aggregate(Item, (p: any) => p.pluck((i: any) => i.label, { distinct: true })),
    });
    const plain = loaded.items.pluck((i: any) => i.label);
    expect(Array.isArray(plain)).toBe(false);
    expect(await plain).toEqual(["x", "x", null, null]);
    const reversed = loaded.items.pluck((i: any) => i.label, { distinct: true, order: [(i: any) => i.label, "desc"] });
    expect(Array.isArray(reversed)).toBe(false);
    expect(await reversed).toEqual(["x", null]);
  });

  test("loaded records serve it with no query, as the database answers", async () => {
    const picks: readonly ((items: any) => any)[] = [
      (items) => items.pluck((i: any) => i.name),
      (items) => items.pluck((i: any) => i.name, { order: [(i: any) => i.score, "desc"] }),
      (items) => items.pluck((i: any) => i.name, { order: [[(i: any) => i.score, "asc", { nulls: "first" }], [(i: any) => i.id, "desc"]] }),
      (items) => items.pluck((i: any) => i.label),
      (items) => items.pluck((i: any) => i.label, { distinct: true }),
      (items) => items.pluck((i: any) => i.label, { distinct: true, order: [(i: any) => i.label, "desc"] }),
      (items) => items.pluck((i: any) => i.rank, { distinct: true }),
      (items) => items.pluck((i: any) => i.rank, { distinct: true, order: [(i: any) => i.rank, "desc"] }),
      (items) => items.pluck((i: any) => i.big),
      (items) => items.pluck((i: any) => i.at),
      (items) => items.scored().pluck((i: any) => i.name),
    ];
    for (const id of [1, 2, 3]) {
      const lazy = await (Shelf as any).on(adapter).find(id);
      const asked = [];
      for (const pick of picks) asked.push(await pick(lazy.items));
      const loaded = await (Shelf as any).on(adapter).includes({ items: {} }).find(id);
      const before = statements.length;
      const served = picks.map((pick) => pick(loaded.items));
      expect(statements.length).toBe(before);
      expect(served.every(Array.isArray)).toBe(true);
      expect(served.map((list) => list.map(String))).toEqual(asked.map((list) => list.map(String)));
    }
  });

  test("a scoped branch serves the pluck of its own scope only", async () => {
    const loaded = await first(adapter, { items: (Item as any).scopes.scored });
    expect(loaded.items.scored().pluck((i: any) => i.name)).toEqual(["b", "c", "d"]);
    const all = loaded.items.pluck((i: any) => i.name);
    expect(Array.isArray(all)).toBe(false);
    expect(await all).toEqual(["a", "b", "c", "d"]);
  });

  test("it reads the rows the database returned, not the decoded values", async () => {
    // a column whose decode changes the value, and one that cannot encode
    class Loud extends Model.define("PluckLoudItem", "pluck_items", {
      id: Column.Int32.pipe(Column.primaryKey),
      shelfId: Column.Int32.pipe(Column.foreignKey(() => LoudShelf)),
      name: Column.String.pipe(
        Column.decodeTo(Schema.String, { decode: (text) => (text === "a" ? "z" : text), encode: (text) => text }),
      ),
      label: Column.Nullable(Column.String.pipe(
        Column.decodeTo(Schema.String, {
          decode: (text) => text,
          encode: () => { throw new Error("read only"); },
        }),
      )),
    })
      .associations((Base) => class extends Base { shelf = Association.belongsTo(LoudShelf); })
      .base() {}
    class LoudShelf extends Model.define("PluckLoudShelf", "pluck_shelves", { id: Column.Int32.pipe(Column.primaryKey) })
      .associations((Base) => class extends Base { items = Association.hasMany(Loud, { inverse: (i) => i.shelf }); })
      .base() {}
    const lazy = await (LoudShelf as any).on(adapter).find(1);
    const loaded = await (LoudShelf as any).on(adapter).includes({ items: {} }).find(1);
    const served = loaded.items.pluck((i: any) => i.name);
    expect(served).toEqual(["z", "b", "c", "d"]);
    expect(await lazy.items.pluck((i: any) => i.name)).toEqual(served);
  });

  test("a derived pick or order is the database's, with the records loaded too", async () => {
    const loaded = await first(adapter, { items: {} });
    const month = { unit: "month", timeZone: "UTC" };
    const months = loaded.items.pluck((i: any) => (Time as any).startOf(i.at, month), { distinct: true });
    expect(Array.isArray(months)).toBe(false);
    expect((await months).map(String)).toEqual(["2026-01-01T00:00:00Z", "null"]);
  });
});

describe("pluck through longer paths", () => {
  const read = async (model: any, pick: (r: any) => any) => {
    const on = async (executor: any) =>
      (await model.on(executor).order((r: any) => r.id).select((r: any) => ({ v: pick(r) })).all()).map((r: any) => r.v);
    const onSql = await on(adapter);
    expect(await on(fake)).toEqual(onSql);
    return onSql;
  };

  test("a join model", async () => {
    expect(await read(Aisle, (a) => a.items.pluck((i: any) => i.name))).toEqual([["a", "c", "e"], []]);
    expect(await read(Aisle, (a) => a.items.pluck((i: any) => i.label, { distinct: true }))).toEqual([
      ["x", "y", null],
      [],
    ]);
    for (const on of [adapter, fake]) {
      const spec = { items: (Preload as any).aggregate(Item, (p: any) => p.pluck((i: any) => i.name)) };
      const [aisle] = await (Aisle as any).on(on).includes(spec).order((a: any) => a.id).all();
      expect(aisle.items.pluck((i: any) => i.name)).toEqual(["a", "c", "e"]);
    }
  });

  test("a plural behind a singular association", async () => {
    expect(await read(Shelf, (s) => s.aisle.items.pluck((i: any) => i.score))).toEqual([
      [5, 7, null],
      [5, 7, null],
      [],
    ]);
  });
});

describe("beside the plugins that rewrite statements, and in a query of one's own", () => {
  const mounted = async (plugins: any[], capabilities = {}) =>
    new FakeAdapter(
      {
        pluck_shelves: (await db.selectFrom("pluck_shelves").selectAll().execute()) as any[],
        pluck_items: (await db.selectFrom("pluck_items").selectAll().execute()) as any[],
      },
      { models: [Shelf, Item], plugins, capabilities },
    );

  test("lower-scalar-aggregates computes the lists in a group statement", async () => {
    const lowered = await mounted([lowerScalarAggregates()], { scalarSubqueries: false });
    const rows = await (Shelf as any)
      .on(lowered)
      .order((s: any) => s.id)
      .select((s: any) => ({ id: s.id, v: s.items.pluck((i: any) => i.name, { order: [(i: any) => i.name, "desc"] }) }))
      .all();
    expect(rows).toEqual([
      { id: 1, v: ["d", "c", "b", "a"] },
      { id: 2, v: ["e"] },
      { id: 3, v: [] },
    ]);
    const having = (build: (s: any) => any) => (Shelf as any).on(lowered).where(build).order((s: any) => s.id).ids();
    expect(await having((s) => s.items.pluck((i: any) => i.name).eq([]))).toEqual([3]);
    expect(await having((s) => s.items.pluck((i: any) => i.name).has("e"))).toEqual([2]);
    const top = (i: any) => i.score.gte(5);
    expect(await having((s) => s.items.pluck((i: any) => i.name, top).eq(["b", "c"]))).toEqual([1]);
  });

  test("lower-projection refuses it by name", async () => {
    const lowered = await mounted([lowerProjection()]);
    await expect(
      (Shelf as any).on(lowered).select((s: any) => ({ v: s.items.pluck((i: any) => i.name) })).all(),
    ).rejects.toThrow(/lower-projection:.*scalar/s);
  });

  test("translate-driver-dates converts each element of an annotated list", async () => {
    const dates = await mounted([translateDriverDates({ models: [Shelf, Item], ...pgliteZones })]);
    const [shelf] = await (Shelf as any)
      .on(dates)
      .order((s: any) => s.id)
      .annotate((s: any) => ({ at: s.items.pluck((i: any) => i.at) }))
      .all();
    expect(shelf.at.map(String)).toEqual([
      "2026-01-01T00:00:00Z",
      "2026-01-02T00:00:00Z",
      "2026-01-03T00:00:00Z",
      "null",
    ]);
  });

  test("filterAs compiles a condition over one, and over an array's elements, under an alias", async () => {
    const relation = (Shelf as any)
      .on(adapter)
      .where((s: any) => s.items.pluck((i: any) => i.label, { distinct: true }).some((l: any) => l.eq(s.favourite)));
    const rows = await db.selectFrom("pluck_shelves as own").where(relation.filterAs("own")).select("own.id").execute();
    expect(rows).toEqual([{ id: 1 }]);
  });
});
