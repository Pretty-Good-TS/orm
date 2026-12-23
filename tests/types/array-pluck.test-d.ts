import { describe, expectTypeOf, test } from "vitest";
import { Schema } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import Orm from "../../src/Orm.js";
import { Time } from "../../src/plugins/time.js";

// `pluck` per record and per group (array-columns.md, slice 2) under the
// main program's registration, the kysely adapter on Postgres.

class Shelf extends Model.define("PluckTypesShelf", "shelves", {
  id: Column.Int32.pipe(Column.primaryKey),
  favourite: Column.Nullable(Column.String),
})
  .associations(
    (Base) =>
      class extends Base {
        items = Association.hasMany(Item, { inverse: (i) => i.shelf });
      },
  )
  .scope({ liked: (q) => q.where((s) => s.favourite.isNotNull()) })
  .base() {}

class Item extends Model.define("PluckTypesItem", "items", {
  id: Column.Int32.pipe(Column.primaryKey),
  shelfId: Column.Int32.pipe(Column.foreignKey(() => Shelf)),
  name: Column.String,
  label: Column.Nullable(Column.String),
  kind: Column.Literal("card", "cash"),
  score: Column.Nullable(Column.Int32),
  at: Column.Instant,
  tags: Column.Array(Column.String),
  data: Column.Json(Schema.Struct({ a: Schema.String })),
})
  .associations(
    (Base) =>
      class extends Base {
        shelf = Association.belongsTo(Shelf);
      },
  )
  .scope({ named: (q) => (name: string) => q.where((i) => i.name.eq(name)) })
  .base() {}

type Lazy<T> = Orm.EffectPromise<T, Orm.ReadError, never>;
const month = { unit: "month", timeZone: "UTC" } as const;

describe("pluck per record and per group", () => {
  test("an array of the column's type, never null itself", async () => {
    const [row] = await Shelf.select((s) => ({
      names: s.items.pluck((i) => i.name),
      labels: s.items.pluck((i) => i.label),
      kinds: s.items.pluck((i) => i.kind, { distinct: true }),
      ids: s.items.pluck((i) => i.id),
      months: s.items.pluck((i) => Time.startOf(i.at, month)),
      n: s.items.pluck((i) => i.name).length(),
    })).all();
    expectTypeOf(row!.names).toEqualTypeOf<readonly string[]>();
    expectTypeOf(row!.labels).toEqualTypeOf<readonly (string | null)[]>();
    expectTypeOf(row!.kinds).toEqualTypeOf<readonly ("card" | "cash")[]>();
    expectTypeOf(row!.ids).toEqualTypeOf<readonly number[]>();
    expectTypeOf(row!.months).toEqualTypeOf<readonly (Temporal.Instant | null)[]>();
    expectTypeOf(row!.n).toEqualTypeOf<number>();

    const groups = await Item.groupBy((i) => i.shelfId)
      .aggregate((g) => ({ n: g.count(), names: g.pluck((i) => i.name), labels: g.pluck((i) => i.label) }))
      .all();
    expectTypeOf(groups.get(1)!).toEqualTypeOf<{
      n: number;
      names: readonly string[];
      labels: readonly (string | null)[];
    }>();
    const annotated = await Shelf.annotate((s) => ({ kinds: s.items.pluck((i) => i.kind) })).first();
    expectTypeOf(annotated!.kinds).toEqualTypeOf<readonly ("card" | "cash")[]>();
  });

  test("the array's operators in where and in having", () => {
    Shelf.where((s) => s.items.pluck((i) => i.name).has("a"));
    Shelf.where((s) => s.items.pluck((i) => i.kind).contains(["card"]));
    Shelf.where((s) => s.items.pluck((i) => i.label).eq(["a", null]));
    Shelf.where((s) => s.items.pluck((i) => i.name).some((name) => name.eq(s.favourite)));
    Shelf.order((s) => s.items.pluck((i) => i.name).length());
    // @ts-expect-error not in the union
    Shelf.where((s) => s.items.pluck((i) => i.kind).has("cheque"));
    // @ts-expect-error a whole array has no order
    Shelf.order((s) => s.items.pluck((i) => i.name));

    const groups = Item.groupBy((i) => i.shelfId).aggregate((g) => ({ n: g.count() }));
    groups.having((g) => g.pluck((i) => i.kind).has("card"));
    groups.having((g) => g.pluck((i) => i.label).eq(["a", null]));
    groups.having((g) => g.pluck((i) => i.name).length().gte(2));
    groups.having((g) => g.pluck((i) => i.name).at(0).gt("m"));
    // @ts-expect-error not in the union
    groups.having((g) => g.pluck((i) => i.kind).has("cheque"));
    // @ts-expect-error a null element matches nothing
    groups.having((g) => g.pluck((i) => i.label).has(null));
    // @ts-expect-error a length is compared; it is no comparison itself
    groups.having((g) => g.pluck((i) => i.name).length());
    // @ts-expect-error what is read off the array is no aggregate entry
    Item.groupBy((i) => i.shelfId).aggregate((g) => ({ n: g.pluck((i) => i.name).length() }));
  });

  test("a filter as sum's, before the options", async () => {
    const [row] = await Shelf.select((s) => ({
      built: s.items.pluck((i) => i.label, (i) => i.score.gt(1)),
      scoped: s.items.pluck((i) => i.kind, Item.scopes.named("a")),
      both: s.items.pluck((i) => i.id, (i) => i.label.eq(s.favourite), { order: [(i) => i.score, "desc"] }),
      distinct: s.items.pluck((i) => i.name, Item.scopes.named("a"), { distinct: true, order: [(i) => i.name] }),
      none: s.items.pluck((i) => i.name, undefined, { distinct: true }),
    })).all();
    expectTypeOf(row!.built).toEqualTypeOf<readonly (string | null)[]>();
    expectTypeOf(row!.scoped).toEqualTypeOf<readonly ("card" | "cash")[]>();
    expectTypeOf(row!.both).toEqualTypeOf<readonly number[]>();
    expectTypeOf(row!.distinct).toEqualTypeOf<readonly string[]>();
    expectTypeOf(row!.none).toEqualTypeOf<readonly string[]>();
    Shelf.where((s) => s.items.pluck((i) => i.kind, (i) => i.score.isNotNull()).has("card"));
    Shelf.order((s) => s.items.pluck((i) => i.name, (i) => i.score.isNotNull()).length());
    // @ts-expect-error a filter is a condition
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.name, (i) => i.score) }));
    // @ts-expect-error a scope of another model
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.name, Shelf.scopes.liked) }));
    // @ts-expect-error the options come last
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.name, { distinct: true }, (i) => i.score.gt(1)) }));
    // @ts-expect-error another column, with distinct
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.name, (i) => i.score.gt(1), { distinct: true, order: [(i) => i.score] }) }));
    // @ts-expect-error a group's aggregates take no filter
    Item.groupBy((i) => i.shelfId).aggregate((g) => ({ x: g.pluck((i) => i.name, (i) => i.score.gt(1)) }));
  });

  test("what can be picked", () => {
    // @ts-expect-error an array is no array's element
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.tags) }));
    // @ts-expect-error nor is a json value
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.data) }));
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.data.at((d) => d.a)) }));
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.tags.length()) }));
    // @ts-expect-error nor an association's value
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.shelf.favourite) }));
    // @ts-expect-error a group's too
    Item.groupBy((i) => i.shelfId).aggregate((g) => ({ x: g.pluck((i) => i.tags) }));
  });

  test("order takes order()'s arguments; distinct only the picked value's order", () => {
    void Shelf.annotate((s) => ({
      a: s.items.pluck((i) => i.name, { order: [(i) => i.score] }),
      b: s.items.pluck((i) => i.name, { order: [(i) => i.score, "desc", { nulls: "first" }] }),
      c: s.items.pluck((i) => i.name, { order: [[(i) => i.score, "desc"], [(i) => i.at]] }),
      d: s.items.pluck((i) => i.name, { order: [(i) => Time.startOf(i.at, month)] }),
      e: s.items.pluck((i) => i.name, { distinct: true, order: [(i) => i.name, "desc"] }),
    }));
    // @ts-expect-error another column, with distinct
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.name, { distinct: true, order: [(i) => i.score] }) }));
    // @ts-expect-error not a direction
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.name, { order: [(i) => i.score, "down"] }) }));
    // @ts-expect-error a json value has no order
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.name, { order: [(i) => i.data] }) }));
    // @ts-expect-error the order reads the row's own columns
    Shelf.annotate((s) => ({ x: s.items.pluck((i) => i.name, { order: [(i) => i.shelf.favourite] }) }));
  });
});

describe("pluck of a whole relation", () => {
  test("the same options", async () => {
    expectTypeOf(await Item.pluck((i) => i.label, { distinct: true })).toEqualTypeOf<(string | null)[]>();
    void Item.order((i) => i.name).pluck((i) => i.name, { order: [(i) => i.score, "desc"] });
    void Item.pluck((i) => i.name, { order: [(i) => i.shelf.favourite] });
    // @ts-expect-error another column, with distinct
    void Item.pluck((i) => i.name, { distinct: true, order: [(i) => i.score] });
  });
});

describe("an aggregate preload of pluck", () => {
  test("serves the same column, order and distinct, and nothing else", async () => {
    const shelf = await Shelf.includes({
      items: Preload.aggregate(Item, (p) => [
        p.pluck((i) => i.name),
        p.pluck((i) => i.name, { order: [(i) => i.score, "desc"] }),
        p.pluck((i) => i.label, { distinct: true }),
        p.named("a").pluck((i) => i.kind, { order: [[(i) => i.score], [(i) => i.at, "asc", { nulls: "first" }]] }),
      ]),
    }).first();
    const { items } = shelf!;
    expectTypeOf(items.pluck((i) => i.name)).toEqualTypeOf<readonly string[]>();
    expectTypeOf(items.pluck((i) => i.label, { distinct: true })).toEqualTypeOf<readonly (string | null)[]>();
    // every way to write one order
    expectTypeOf(items.pluck((i) => i.name, { order: [(i) => i.score, "desc"] })).toEqualTypeOf<readonly string[]>();
    expectTypeOf(
      items.pluck((i) => i.name, { order: [[(i) => i.score, "desc", { nulls: "last" }]], distinct: false }),
    ).toEqualTypeOf<readonly string[]>();
    expectTypeOf(
      items.named("a").pluck((i) => i.kind, {
        order: [[(i) => i.score, "asc"], [(i) => i.at, "asc", { nulls: "first" }]],
      }),
    ).toEqualTypeOf<readonly ("card" | "cash")[]>();

    expectTypeOf(items.pluck((i) => i.kind)).toEqualTypeOf<Lazy<readonly ("card" | "cash")[]>>();
    expectTypeOf(items.pluck((i) => i.label)).toEqualTypeOf<Lazy<readonly (string | null)[]>>();
    expectTypeOf(items.pluck((i) => i.name, { order: [(i) => i.score] })).toEqualTypeOf<Lazy<readonly string[]>>();
    expectTypeOf(items.pluck((i) => i.name, { order: [(i) => i.score, "desc", { nulls: "first" }] })).toEqualTypeOf<
      Lazy<readonly string[]>
    >();
    expectTypeOf(items.pluck((i) => i.name, { order: [(i) => i.at, "desc"] })).toEqualTypeOf<Lazy<readonly string[]>>();
    expectTypeOf(items.pluck((i) => i.name, { distinct: true })).toEqualTypeOf<Lazy<readonly string[]>>();
    expectTypeOf(items.named("b").pluck((i) => i.kind)).toEqualTypeOf<Lazy<readonly ("card" | "cash")[]>>();
  });

  test("a direction known only at run time serves nothing", async () => {
    const direction = Math.random() > 0.5 ? ("asc" as const) : ("desc" as const);
    const shelf = await Shelf.includes({
      items: Preload.aggregate(Item, (p) => p.pluck((i) => i.name, { order: [(i) => i.score, direction] })),
    }).first();
    expectTypeOf(shelf!.items.pluck((i) => i.name, { order: [(i) => i.score, "asc"] })).toEqualTypeOf<
      Lazy<readonly string[]>
    >();
    expectTypeOf(shelf!.items.pluck((i) => i.name, { order: [(i) => i.score, "desc"] })).toEqualTypeOf<
      Lazy<readonly string[]>
    >();
  });

  test("nor does a column, a placement or a distinct known only at run time", async () => {
    const flag = Math.random() > 0.5;
    const nulls = flag ? ("first" as const) : ("last" as const);
    const placed = await Shelf.includes({
      items: Preload.aggregate(Item, (p) => p.pluck((i) => i.name, { order: [[(i) => i.id], [(i) => i.score, "asc", { nulls }]] })),
    }).first();
    expectTypeOf(placed!.items.pluck((i) => i.name, { order: [[(i) => i.id], [(i) => i.score]] })).toEqualTypeOf<
      Lazy<readonly string[]>
    >();
    const distinct = await Shelf.includes({
      items: Preload.aggregate(Item, (p) => p.pluck((i) => i.name, { distinct: flag })),
    }).first();
    expectTypeOf(distinct!.items.pluck((i) => i.name)).toEqualTypeOf<Lazy<readonly string[]>>();
    const options: { readonly distinct?: true } = flag ? { distinct: true } : {};
    const optional = await Shelf.includes({
      items: Preload.aggregate(Item, (p) => p.pluck((i) => i.name, options)),
    }).first();
    expectTypeOf(optional!.items.pluck((i) => i.name)).toEqualTypeOf<Lazy<readonly string[]>>();
    const column = await Shelf.includes({
      items: Preload.aggregate(Item, (p) => p.pluck((i) => (flag ? i.id : i.shelfId))),
    }).first();
    expectTypeOf(column!.items.pluck((i) => i.id)).toEqualTypeOf<Lazy<readonly number[]>>();
  });

  test("loaded records serve every pluck of a column; another preload of one does not", async () => {
    const names = Preload.spec(Shelf, { items: Preload.aggregate(Item, (p) => p.pluck((i) => i.name)) });
    const byScore = Preload.spec(Shelf, {
      items: Preload.aggregate(Item, (p) => p.pluck((i) => i.name, { order: [(i) => i.score] })),
    });
    const take = (_: Preload.Resolved<typeof names>) => {};
    take((await Shelf.includes(names).first())!);
    const loaded = (await Shelf.includes({ items: {} }).first())!;
    expectTypeOf(loaded.items.pluck((i) => i.name)).toEqualTypeOf<readonly string[]>();
    expectTypeOf(loaded.items.pluck((i) => i.label, { distinct: true })).toEqualTypeOf<readonly (string | null)[]>();
    expectTypeOf(loaded.items.pluck((i) => i.name, { order: [(i) => i.score, "desc"] })).toEqualTypeOf<readonly string[]>();
    expectTypeOf(loaded.items.named("a").pluck((i) => i.id)).toEqualTypeOf<readonly number[]>();
    take(loaded);
    // a derived pick or order is computed by the database, also then
    expectTypeOf(loaded.items.pluck((i) => Time.startOf(i.at, month))).toEqualTypeOf<
      Lazy<readonly (Temporal.Instant | null)[]>
    >();
    expectTypeOf(loaded.items.pluck((i) => i.name, { order: [(i) => Time.startOf(i.at, month)] })).toEqualTypeOf<
      Lazy<readonly string[]>
    >();
    // @ts-expect-error the same column in another order
    take((await Shelf.includes(byScore).first())!);
  });

  test("a demand names columns", () => {
    // @ts-expect-error a derived value has no name to serve by
    Preload.aggregate(Item, (p) => p.pluck((i) => Time.startOf(i.at, month)));
    // @ts-expect-error another column, with distinct
    Preload.aggregate(Item, (p) => p.pluck((i) => i.name, { distinct: true, order: [(i) => i.score] }));
    Preload.aggregate(Item, (p) => p.pluck((i) => i.name, { distinct: true, order: [(i) => i.name, "desc"] }));
    // @ts-expect-error nor has a derived order
    Preload.aggregate(Item, (p) => p.pluck((i) => i.name, { order: [(i) => Time.startOf(i.at, month)] }));
  });
});
