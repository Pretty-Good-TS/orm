import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import Reflect_ from "../../src/model/Reflect.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { lowerIncludes } from "../../src/plugins/lower-includes.js";
import { Post, Writer, orderedModels, orderedSeed } from "../helpers/ordered.js";

// An ordered hasMany (docs/implemented/ordered-has-many.md): a relation as
// the target. Its conditions say which rows belong to the member, its order
// is the order of the member's array wherever the array comes from.
// tests/integration/ordered-has-many.test.ts runs the same on Postgres.

const fake = (options?: ConstructorParameters<typeof FakeAdapter>[1]) =>
  new FakeAdapter(orderedSeed(), { models: orderedModels, ...options });
const ids = (records: readonly { readonly id: number }[]) => records.map((record) => record.id);
const byId = <T extends { readonly id: number }>(records: readonly T[]): T[] => [...records].sort((a, b) => a.id - b.id);

describe("reflection", () => {
  test("the member's conditions and its order: NULL placement where a NULL can occur, id last", () => {
    const meta = Reflect_.of(Writer);
    const target = (key: string) => {
      const related = Reflect_.relationTarget(Writer, key, meta.associations.get(key)!);
      return related === undefined ? undefined : json(related);
    };
    expect(target("posts")).toBeUndefined();
    expect(target("byRank")).toEqual({
      conditions: [],
      order: [
        { operand: { column: "rank" }, direction: "desc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
    });
    expect(target("byScore")!.order).toEqual([
      { operand: { column: "score" }, direction: "asc", nulls: "last" },
      { operand: { column: "id" }, direction: "asc" },
    ]);
    expect(target("published")).toEqual({
      conditions: [{ and: [{ operand: { column: "status" }, op: "eq", value: "published" }] }],
      order: [
        { operand: { column: "title" }, direction: "desc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
    });
    // conditions only: no order
    expect(target("drafts")).toEqual({ conditions: [{ operand: { column: "status" }, op: "eq", value: "draft" }] });
  });

  test("what the target may not contain", () => {
    expect(() =>
      (Association.hasMany as any)(Post.order((p) => p.rank), {
        through: Association.via(Post, (p) => [p.writer, p.writer]),
      }),
    ).toThrow(/a relation target cannot be combined with through/);
    expect(() => (Association.belongsTo as any)(Post.order((p) => p.rank))).toThrow(
      /A relation as an association target is the form of Association.hasOne and Association.hasMany/,
    );
  });
});

describe("the array is in the member's order, wherever it comes from", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = fake();
  });

  test("an include: each parent's rows in order; a member with no order is unchanged", async () => {
    const writers = byId(await Writer.on(adapter).includes({ byRank: {}, byScore: {}, published: {}, drafts: {} }).all());
    expect(writers.map((w) => ids(w.byRank))).toEqual([[4, 2, 1, 3], [5, 6], []]);
    // NULL scores last, in both directions of the others
    expect(writers.map((w) => ids(w.byScore))).toEqual([[3, 2, 1, 4], [5, 6], []]);
    // published only, by title descending (code point on this adapter)
    expect(writers.map((w) => ids(w.published))).toEqual([[1, 3, 4], [5], []]);
    expect(writers.map((w) => ids(w.drafts))).toEqual([[2], [6], []]);
  });

  test("the include node carries the order; the reference plan sends it as the child statement's order", async () => {
    await Writer.on(adapter).includes({ published: {} }).all();
    expect(json(adapter.lastSelect().includes[0])).toMatchObject({
      key: "published",
      kind: "hasMany",
      conditions: [{ and: [{ operand: { column: "status" }, op: "eq", value: "published" }] }],
      order: [
        { operand: { column: "title" }, direction: "desc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
    });
    await Writer.on(adapter).includes({ posts: {} }).all();
    expect(adapter.lastSelect().includes[0]).not.toHaveProperty("order");
    const lowered = fake({ plugins: [lowerIncludes()] });
    const writers = byId(await Writer.on(lowered).includes({ byRank: { notes: {} } }).all());
    expect(writers.map((w) => ids(w.byRank))).toEqual([[4, 2, 1, 3], [5, 6], []]);
    // children that are ordered members too
    expect(writers[0]!.byRank[0]!.notes.map((n) => n.body)).toEqual(["a", "b"]);
    expect(json(lowered.selects()[1])).toMatchObject({
      table: "posts",
      order: [
        { operand: { column: "rank" }, direction: "desc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
    });
  });

  test("a lazy load, and a scope call, loaded or not", async () => {
    const writer = (await Writer.on(adapter).where({ id: 1 }).first())!;
    expect(ids(await writer.byRank)).toEqual([4, 2, 1, 3]);
    expect(json(adapter.lastSelect())).toMatchObject({
      conditions: [{ operand: { column: "writer_id" }, op: "eq", value: 1 }],
      order: [
        { operand: { column: "rank" }, direction: "desc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
    });
    expect(ids(await writer.byRank.published())).toEqual([4, 1, 3]);
    expect(ids(await writer.published)).toEqual([1, 3, 4]);
    // served from the loaded array: a filter keeps the order
    const loaded = (await Writer.on(adapter).where({ id: 1 }).includes({ byRank: {} }).first())!;
    const before = adapter.calls.length;
    expect(ids(loaded.byRank.published())).toEqual([4, 1, 3]);
    expect(ids(loaded.byRank.ranked(5))).toEqual([4, 2]);
    expect(adapter.calls.length).toBe(before);
    // a scoped include is ordered too
    const scoped = (await Writer.on(adapter).where({ id: 1 }).includes({ byRank: Model.scoped(Post.scopes.published, {}) }).first())!;
    expect(ids(scoped.byRank.published())).toEqual([4, 1, 3]);
  });

  test("record.include and Model.include", async () => {
    const bare = byId(await Writer.on(adapter).all());
    expect(ids((await bare[0]!.include({ byScore: {} })).byScore)).toEqual([3, 2, 1, 4]);
    expect((await Writer.include(bare, { byRank: {} })).map((w) => ids(w.byRank))).toEqual([[4, 2, 1, 3], [5, 6], []]);
  });

  test("a text order follows the adapter's collation", async () => {
    const byTitle = async (on: FakeAdapter) =>
      (await Writer.on(on).where({ id: 1 }).includes({ byTitle: {} }).first())!.byTitle.map((p) => p.title);
    expect(await byTitle(adapter)).toEqual(["Apple", "Zebra", "apple", "banana"]);
    expect(await byTitle(fake({ collation: "und-x-icu" }))).toEqual(["apple", "Apple", "banana", "Zebra"]);
  });
});

describe("filters and aggregates through the member use its conditions", () => {
  test("some, count and an aggregate; the order plays no part", async () => {
    const adapter = fake();
    expect(ids(byId(await Writer.on(adapter).where((w) => w.drafts.some()).all()))).toEqual([1, 2]);
    expect(ids(byId(await Writer.on(adapter).where((w) => w.published.count().gte(2)).all()))).toEqual([1]);
    expect(ids(byId(await Writer.on(adapter).where((w) => w.published.some((p) => p.rank.gte(9))).all()))).toEqual([1]);
    const writer = (await Writer.on(adapter).where({ id: 1 }).first())!;
    expect(await writer.published.count()).toBe(3);
    expect(await writer.drafts.count()).toBe(1);
    expect(await writer.published.max((p) => p.rank)).toBe(9);
  });
});

describe("writes", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = fake();
  });

  test("create and insertAll on the handle fill the plain-value conditions", async () => {
    const writer = (await Writer.on(adapter).where({ id: 3 }).first())!;
    const created = await writer.drafts.create({ title: "new", rank: 1, score: null });
    expect([created.status, created.writerId]).toEqual(["draft", 3]);
    const viaOrdered = await writer.published.create({ title: "live", status: "published", rank: 2, score: null });
    expect(viaOrdered.status).toBe("published");
    await writer.drafts.insertAll([{ title: "bulk", rank: 3, score: null }]);
    expect(ids(await (await Writer.on(adapter).where({ id: 3 }).first())!.drafts).length).toBe(2);
  });

  test("a nested create returns the array in the member's order, not in payload order", async () => {
    const created = await Writer.on(adapter).create({
      name: "New",
      byRank: [
        { title: "c", status: "draft", rank: 1, score: null },
        { title: "a", status: "draft", rank: 7, score: null },
        { title: "b", status: "draft", rank: 7, score: null },
      ],
    });
    expect(created.byRank.map((p) => p.title)).toEqual(["a", "b", "c"]);
    // and a reload agrees
    const reloaded = (await Writer.on(adapter).where({ id: created.id }).includes({ byRank: {} }).first())!;
    expect(reloaded.byRank.map((p) => p.title)).toEqual(["a", "b", "c"]);
  });

  test("a member ordered by text is returned loaded and sorted, by the adapter's collation", async () => {
    const payload = {
      name: "Texts",
      byTitle: [
        { title: "banana", status: "draft" as const, rank: 1, score: null },
        { title: "Apple", status: "draft" as const, rank: 1, score: null },
        { title: "apple", status: "draft" as const, rank: 1, score: null },
      ],
    };
    const inC = await Writer.on(adapter).create(payload);
    expect(inC.byTitle.map((p) => p.title)).toEqual(["Apple", "apple", "banana"]);
    const icu = fake({ collation: "und-x-icu" });
    const inIcu = await Writer.on(icu).create(payload);
    expect(inIcu.byTitle.map((p) => p.title)).toEqual(["apple", "Apple", "banana"]);
    // conditions fill the nested rows too
    const withDrafts = await Writer.on(adapter).create({ name: "D", drafts: [{ title: "d", rank: 1, score: null }] });
    expect(withDrafts.drafts.map((p) => p.status)).toEqual(["draft"]);
  });
});

describe("an order the matcher cannot evaluate", () => {
  test("a nested write of two or more rows is refused before any child row is written", async () => {
    const opaque = Derivation.define("test.orderedOpaque", Column.String)<Record<string, never>>().output(Column.String);
    class Shelf extends Model.define("OrderedShelf", "ordered_shelves", { id: Column.Int32.pipe(Column.generated) })
      .associations(
        (Base) =>
          class extends Base {
            books = Association.hasMany(Tome.order((b) => opaque(b.title, {}) as never), { inverse: (b) => b.shelf });
          },
      )
      .base() {}
    class Tome extends Model.define("OrderedTome", "ordered_tomes", {
      id: Column.Int32.pipe(Column.generated),
      shelfId: Column.Int32.pipe(Column.foreignKey(() => Shelf)),
      title: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            shelf = Association.belongsTo(Shelf);
          },
      )
      .base() {}
    const adapter = new FakeAdapter({ ordered_shelves: [], ordered_tomes: [] }, { models: [Shelf, Tome] });
    await expect(Shelf.on(adapter).create({ books: [{ title: "a" }, { title: "b" }] })).rejects.toThrow(
      /"books" on OrderedShelf: the member is ordered by the derivation "test.orderedOpaque"/,
    );
    expect(adapter.tables["ordered_tomes"]).toEqual([]);
    // one row needs no sort
    const one = await Shelf.on(adapter).create({ books: [{ title: "a" }] });
    expect(one.books.length).toBe(1);
  });
});

describe("the capability", () => {
  test("without orderedIncludes an ordered include is refused before any round trip; the rest runs", async () => {
    const limited = fake({ capabilities: { orderedIncludes: false } });
    await expect(Writer.on(limited).includes({ byRank: {} }).all()).rejects.toThrow(/orderedIncludes/);
    await expect(Post.on(limited).includes({ writer: { byRank: {} } }).all()).rejects.toThrow(/orderedIncludes/);
    expect(limited.calls.length).toBe(0);
    // no order: no gate; a lazy load is an ordinary ordered select
    await Writer.on(limited).includes({ posts: {}, drafts: {} }).all();
    const writer = (await Writer.on(limited).where({ id: 1 }).first())!;
    expect(ids(await writer.byRank)).toEqual([4, 2, 1, 3]);
  });
});
