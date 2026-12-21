import { describe, expect, test } from "vitest";
import { Effect, Schema, Stream } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { configureAdapter, layerOf } from "../helpers/registry.js";

// relation.batches({ size }): keyset pagination over `id`, one ordinary
// select per batch, as a stream and as an async iterable.

class Part extends Model.define("Part", "parts", {
  id: Column.Int32,
  itemId: Column.Int32.pipe(Column.foreignKey(() => Item)),
})
  .associations(
    (Base) =>
      class extends Base {
        item = Association.belongsTo(Item);
      },
  )
  .base() {}

class Item extends Model.define("Item", "items", {
  id: Column.Int32,
  kind: Column.Literal("a", "b"),
})
  .associations(
    (Base) =>
      class extends Base {
        parts = Association.hasMany(Part, { inverse: (p) => p.item });
      },
  )
  .base() {}

class Token extends Model.define("Token", "tokens", {
  id: Column.String,
  label: Column.String,
}).base() {}

// stored out of id order, with gaps
const itemIds = [9, 2, 14, 5, 3, 21, 8];
const seeded = (ids: readonly number[] = itemIds) =>
  new FakeAdapter(
    {
      items: ids.map((id) => ({ id, kind: id % 2 === 0 ? "a" : "b" })),
      parts: ids.map((id, index) => ({ id: index + 1, item_id: id })),
      tokens: ["m", "b", "zz", "a", "k"].map((id) => ({ id, label: id.toUpperCase() })),
    },
    { models: [Item, Part, Token] },
  );
const selects = (adapter: FakeAdapter, table = "items") =>
  adapter.calls
    .filter((call) => call.method === "select")
    .map((call) => (call as unknown as { query: Query.Select }).query)
    .filter((query) => query.table === table);

const collect = async <T>(batches: AsyncIterable<T>): Promise<T[]> => {
  const out: T[] = [];
  for await (const batch of batches) out.push(batch);
  return out;
};

describe("relation.batches", () => {
  test("visits every row once, in id order, the final short batch included", async () => {
    const adapter = seeded();
    const batches = await collect(Item.on(adapter).batches({ size: 3 }));
    expect(batches.map((batch) => batch.map((item) => item.id))).toEqual([[2, 3, 5], [8, 9, 14], [21]]);
    // one ordinary select per batch: id > last, ordered by id, limited to the size
    expect(json(selects(adapter).map(({ conditions, order, limit }) => ({ conditions, order, limit })))).toEqual([
      { conditions: [], order: [{ operand: { column: "id" }, direction: "asc" }], limit: 3 },
      {
        conditions: [{ operand: { column: "id" }, op: "gt", value: 5 }],
        order: [{ operand: { column: "id" }, direction: "asc" }],
        limit: 3,
      },
      {
        conditions: [{ operand: { column: "id" }, op: "gt", value: 14 }],
        order: [{ operand: { column: "id" }, direction: "asc" }],
        limit: 3,
      },
    ]);
  });

  test("a row count that divides evenly yields no trailing empty batch, and an empty relation yields none", async () => {
    const adapter = seeded([4, 1, 3, 2]);
    const batches = await collect(Item.on(adapter).batches({ size: 2 }));
    expect(batches.map((batch) => batch.map((item) => item.id))).toEqual([[1, 2], [3, 4]]);
    // the third statement is what learns there is nothing left
    expect(selects(adapter)).toHaveLength(3);
    expect(await collect(Item.on(seeded([])).batches({ size: 2 }))).toEqual([]);
  });

  test("string ids page in their own order", async () => {
    const batches = await collect(Token.on(seeded()).batches({ size: 2 }));
    expect(batches.map((batch) => batch.map((token) => token.id))).toEqual([["a", "b"], ["k", "m"], ["zz"]]);
  });

  test("the relation's conditions and includes apply to every batch", async () => {
    const adapter = seeded();
    const batches = await collect(
      Item.on(adapter).where({ kind: "b" }).includes({ parts: {} }).batches({ size: 2 }),
    );
    expect(batches.map((batch) => batch.map((item) => item.id))).toEqual([[3, 5], [9, 21]]);
    // loaded: plain arrays, no further statement to read them
    const before = adapter.calls.length;
    expect(batches.flat().map((item) => item.parts.map((part) => part.itemId))).toEqual([[3], [5], [9], [21]]);
    expect(adapter.calls.length).toBe(before);
    expect(selects(adapter).every((query) => query.includes.length === 1)).toBe(true);
  });

  test("the model static is the same verb", async () => {
    const adapter = seeded();
    configureAdapter(adapter);
    try {
      const batches = await collect(Item.batches({ size: 4 }));
      expect(batches.map((batch) => batch.length)).toEqual([4, 3]);
    } finally {
      configureAdapter(undefined);
    }
  });

  test("it runs over a transaction and over the ambient adapter", async () => {
    const adapter = seeded();
    configureAdapter(adapter);
    try {
      const inside = await Orm.transaction(async (tx) => collect(Item.on(tx).batches({ size: 5 })));
      expect(inside.map((batch) => batch.length)).toEqual([5, 2]);
      expect(adapter.calls.map((call) => call.method)).toEqual(["begin", "select", "select", "commit"]);
    } finally {
      configureAdapter(undefined);
    }
    // the Effect view: the stream reads the adapter from the fiber, here a transaction's
    const effectAdapter = seeded();
    const ids = await Effect.runPromise(
      Orm.transaction(
        Item.batches({ size: 5 }).pipe(
          Stream.runCollect,
          Effect.map((batches) => batches.map((batch) => batch.map((item) => item.id))),
        ),
      ).pipe(Effect.provide(layerOf(effectAdapter))),
    );
    expect(ids).toEqual([[2, 3, 5, 8, 9], [14, 21]]);
    expect(effectAdapter.calls.map((call) => call.method)).toEqual(["begin", "select", "select", "commit"]);
  });

  test("it is lazy, and each consumption runs it again", async () => {
    const adapter = seeded();
    const batches = Item.on(adapter).batches({ size: 10 });
    expect(Stream.isStream(batches)).toBe(true);
    expect(adapter.calls).toEqual([]);
    await collect(batches);
    await collect(batches);
    await Effect.runPromise(Stream.runDrain(batches).pipe(Effect.provide(layerOf(adapter))));
    expect(selects(adapter)).toHaveLength(3);
  });

  test("stopping early runs no further statement", async () => {
    const adapter = seeded();
    for await (const batch of Item.on(adapter).batches({ size: 2 })) {
      expect(batch.map((item) => item.id)).toEqual([2, 3]);
      break;
    }
    expect(selects(adapter)).toHaveLength(1);
    const taken = await Effect.runPromise(
      Item.on(adapter).batches({ size: 2 }).pipe(Stream.take(2), Stream.runCollect, Effect.provide(layerOf(adapter))),
    );
    expect(taken.map((batch) => batch.map((item) => item.id))).toEqual([[2, 3], [5, 8]]);
    expect(selects(adapter)).toHaveLength(3);
  });

  test("a failing statement rejects the iteration with the failure itself", async () => {
    const adapter = seeded();
    const select = adapter.select.bind(adapter);
    let calls = 0;
    adapter.select = (query) => {
      calls += 1;
      return calls === 2 ? Promise.reject(new Error("connection lost")) : select(query);
    };
    const seen: number[][] = [];
    const run = async () => {
      for await (const batch of Item.on(adapter).batches({ size: 3 })) seen.push(batch.map((item) => item.id));
    };
    await expect(run()).rejects.toBeInstanceOf(Orm.QueryFailed);
    expect(seen).toEqual([[2, 3, 5]]);
  });

  test("a relation with an order, a limit or an offset is refused by name", () => {
    const adapter = seeded();
    expect(() => Item.on(adapter).order((i) => i.kind).batches({ size: 2 })).toThrow(
      /batches on model Item: the relation carries an order/,
    );
    expect(() => Item.on(adapter).limit(5).batches({ size: 2 })).toThrow(/carries a limit/);
    expect(() => Item.on(adapter).offset(5).batches({ size: 2 })).toThrow(/carries an offset/);
    expect(() => Item.on(adapter).limit(5).offset(5).batches({ size: 2 })).toThrow(/a limit and an offset/);
    expect(adapter.calls).toEqual([]);
  });

  test("an id column with a codec of its own pages by its stored value", async () => {
    class Sku {
      constructor(readonly text: string) {}
    }
    class Product extends Model.define("Product", "products", {
      id: Column.String.pipe(
        Column.decodeTo(Schema.instanceOf(Sku), {
          decode: (text) => new Sku(text),
          encode: (sku) => sku.text,
        }),
      ),
    }).base() {}
    const adapter = new FakeAdapter(
      { products: ["c", "a", "e", "b", "d"].map((id) => ({ id })) },
      { models: [Product] },
    );
    const batches = await collect(Product.on(adapter).batches({ size: 2 }));
    expect(batches.map((batch) => batch.map((product) => product.id.text))).toEqual([["a", "b"], ["c", "d"], ["e"]]);
    // the cursor travels in wire form
    expect(json(selects(adapter, "products")[1]!.conditions)).toEqual([
      { operand: { column: "id" }, op: "gt", value: "b" },
    ]);
  });

  test("a model with no id column is refused by name", () => {
    class Edge extends Model.define("Edge", "edges", { fromId: Column.Int32, toId: Column.Int32 }).base() {}
    const adapter = new FakeAdapter({ edges: [] }, { models: [Edge] });
    expect(() => Edge.on(adapter).batches({ size: 2 })).toThrow(/batches on model Edge: the model has no `id` column/);
  });

  test("the size is required and is a positive whole number", () => {
    const relation = Item.on(seeded());
    for (const options of [undefined, {}, { size: 0 }, { size: -1 }, { size: 1.5 }, { size: "2" }])
      expect(() => relation.batches(options as never)).toThrow(/batches on model Item takes \{ size \}/);
  });
});
