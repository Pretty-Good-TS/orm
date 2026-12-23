import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import type Column from "../../src/model/Column.js";
import { Post, Writer } from "../helpers/ordered.js";

// An ordered hasMany at the type level (docs/implemented/ordered-has-many.md):
// the member types as any hasMany; the relation's narrowing reaches the
// write payloads.

describe("the declaration", () => {
  test("a relation is a hasMany target; the target and the inverse are checked as for a class", () => {
    const ordered = Association.hasMany(Post.order((p) => p.rank), { inverse: (p) => p.writer });
    expectTypeOf(ordered).toMatchTypeOf<Association.HasMany<typeof Post, "writer", any>>();
    const filtered = Association.hasMany(Post.where({ status: "draft" }), { inverse: (p) => p.writer });
    expectTypeOf<Association.NarrowsOf<typeof filtered>>().toMatchTypeOf<{ status: "draft" }>();
    // @ts-expect-error unknown column in the order
    Association.hasMany(Post.order((p) => p.nope), { inverse: (p) => p.writer });
    // @ts-expect-error the inverse must be a belongsTo on the target
    Association.hasMany(Post.order((p) => p.rank), { inverse: (p) => p.title });
    // @ts-expect-error unknown scope
    Association.hasMany(Post.archived(), { inverse: (p) => p.writer });
    // @ts-expect-error includes belong in the include tree that loads the member
    Association.hasMany(Post.includes({ notes: {} }).order((p) => p.rank), { inverse: (p) => p.writer });
    Association.hasMany(Post.order((p) => p.rank), {
      // @ts-expect-error a relation target takes an inverse, not a through path
      through: Association.via(Post, (p) => [p.writer, p.writer]),
    });
  });
});

describe("reading the member", () => {
  test("loaded: an array; unloaded: a lazy array; scope calls and aggregates as on any hasMany", async () => {
    const loaded = (await Writer.includes({ byRank: { notes: {} } }).first())!;
    expectTypeOf(loaded.byRank.map((p) => p.title)).toEqualTypeOf<Column.Branded<string, "text">[]>();
    expectTypeOf(loaded.byRank[0]!.notes.map((n) => n.body)).toEqualTypeOf<Column.Branded<string, "text">[]>();
    const lazy = (await Writer.first())!;
    // @ts-expect-error not loaded
    void lazy.byRank.map((p) => p.id);
    expectTypeOf((await lazy.byRank).length).toEqualTypeOf<number>();
    void (await lazy.byRank.published());
    void lazy.published.count();
    void Writer.where((w) => w.published.some((p) => p.rank.gte(1))).order((w) => w.byRank.count());
    void Writer.includes({ byScore: Model.scoped(Post.scopes.published, {}) });
    // @ts-expect-error a plural member has no columns
    void Writer.where((w) => w.byRank.title.eq("x"));
  });
});

describe("writes", () => {
  test("the relation's plain-value conditions are optional in create, insertAll and a nested slot", async () => {
    const writer = (await Writer.first())!;
    void writer.drafts.create({ title: "t", rank: 1, score: null });
    void writer.drafts.insertAll([{ title: "t", rank: 1, score: null }]);
    void Writer.create({ name: "n", drafts: [{ title: "t", rank: 1, score: null }] });
    // a member with no plain-value condition asks for every column
    // @ts-expect-error status is required
    void writer.byRank.create({ title: "t", rank: 1, score: null });
    // @ts-expect-error status is required
    void writer.posts.create({ title: "t", rank: 1, score: null });
    void writer.byRank.create({ title: "t", status: "draft", rank: 1, score: null });
    const created = await Writer.create({ name: "n", byRank: [{ title: "t", status: "draft", rank: 1, score: null }] });
    expectTypeOf(created.byRank.map((p) => p.rank)).toEqualTypeOf<Column.Branded<number, "int32">[]>();
  });
});
