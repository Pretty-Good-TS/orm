import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { Note, PaymentMethod, User, seed } from "../helpers/models.js";
import { configureAdapter } from "../helpers/registry.js";

describe("relation IR building", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("criteria shorthand: equality, in, is null", async () => {
    await User.on(adapter)
      .where({ email: "a@x.com", role: ["admin", "member"] })
      .all();
    expect(adapter.lastSelect().conditions).toEqual([
      { operand: { column: "email" }, op: "eq", value: "a@x.com" },
      { operand: { column: "role" }, op: "in", value: ["admin", "member"] },
    ]);
    const { Profile } = await import("../helpers/models.js");
    await Profile.on(adapter).where({ bio: null }).all();
    expect(adapter.lastSelect().conditions).toEqual([
      { operand: { column: "bio" }, op: "isNull", value: null },
    ]);
  });

  test("explicitly-undefined criteria values contribute no filter", async () => {
    const maybeEmail: string | undefined = undefined;
    await User.on(adapter).where({ email: maybeEmail, role: "admin" }).all();
    expect(adapter.lastSelect().conditions).toEqual([
      { operand: { column: "role" }, op: "eq", value: "admin" },
    ]);
  });

  test("expression-builder eq/neq with null normalize to IS (NOT) NULL", async () => {
    const { Profile } = await import("../helpers/models.js");
    await Profile.on(adapter)
      .where((p) => p.bio.eq(null))
      .all();
    expect(adapter.lastSelect().conditions).toEqual([
      { operand: { column: "bio" }, op: "isNull", value: null },
    ]);
    await Profile.on(adapter)
      .where((p) => p.bio.neq(null))
      .all();
    expect(adapter.lastSelect().conditions).toEqual([
      { not: { operand: { column: "bio" }, op: "isNull", value: null } },
    ]);
  });

  test("find with a spread of no ids resolves [] without querying", async () => {
    const none: number[] = [];
    adapter.calls = [];
    const found = await User.on(adapter).find(...none);
    expect(found).toEqual([]);
    expect(adapter.calls).toHaveLength(0);
  });

  test("count honors limit and offset (count the page, not the table)", async () => {
    const { PaymentMethod: PM } = await import("../helpers/models.js");
    expect(await PM.on(adapter).limit(2).count()).toBe(2);
    expect(await PM.on(adapter).offset(10).count()).toBe(0);
    expect(await PM.on(adapter).count()).toBe(4);
  });

  test("resolves has-side foreign keys through the inverse that points BACK, not by name alone", async () => {
    // Two owners both declare `notes`; Note declares belongsTo inverses for
    // each — name-only matching could pick the wrong foreign key.
    class Author extends Model.define("Author", "fk_authors", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            notes = Association.hasMany(Note, { inverse: (n) => n.author });
          },
      )
      .base() {}
    class Post extends Model.define("Post", "fk_posts", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            notes = Association.hasMany(Note, { inverse: (n) => n.post });
          },
      )
      .base() {}
    class Note extends Model.define("Note", "fk_notes", {
      id: Column.Int32,
      authorId: Column.Int32,
      postId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            // author first, so a name-only match would wrongly serve Post too
            author = Association.belongsTo(Author);
            post = Association.belongsTo(Post);
          },
      )
      .base() {}
    const local = new FakeAdapter({
      fk_authors: [{ id: 1 }],
      fk_posts: [{ id: 9 }],
      fk_notes: [
        { id: 1, author_id: 1, post_id: 9 },
        { id: 2, author_id: 1, post_id: 7 },
      ],
    });
    const post = await Post.on(local).includes({ notes: {} }).find(9);
    expect(post!.notes.map((n) => n.id)).toEqual([1]);
    const node = local.lastSelect().includes[0]!;
    if (node.kind === "polymorphicBelongsTo" || node.kind === "aggregate") throw new Error("wrong kind");
    expect(node.foreignKey).toBe("post_id");
    const author = await Author.on(local).find(1);
    expect((await author!.notes).map((n) => n.id)).toEqual([1, 2]);
  });

  test("snake_cases property names into IR column names", async () => {
    await PaymentMethod.on(adapter).where({ chargesCount: 3 }).all();
    expect(adapter.lastSelect().conditions).toEqual([
      { operand: { column: "charges_count" }, op: "eq", value: 3 },
    ]);
  });

  test("expression builder: per-column operators", async () => {
    await PaymentMethod.on(adapter)
      .where((pm) => pm.chargesCount.gt(5))
      .where((pm) => pm.kind.neq("bank"))
      .where((pm) => pm.id.in([1, 2, 3]))
      .all();
    expect(adapter.lastSelect().conditions).toEqual([
      { operand: { column: "charges_count" }, op: "gt", value: 5 },
      { operand: { column: "kind" }, op: "neq", value: "bank" },
      { operand: { column: "id" }, op: "in", value: [1, 2, 3] },
    ]);
  });

  test("expression builder: or/and/not wrappers", async () => {
    await PaymentMethod.on(adapter)
      .where((pm) =>
        Model.or(
          pm.kind.eq("card"),
          Model.and(pm.status.eq("ok"), Model.not(pm.chargesCount.lte(1)))
        )
      )
      .all();
    expect(adapter.lastSelect().conditions).toEqual([
      {
        or: [
          { operand: { column: "kind" }, op: "eq", value: "card" },
          {
            and: [
              { operand: { column: "status" }, op: "eq", value: "ok" },
              { not: { operand: { column: "charges_count" }, op: "lte", value: 1 } },
            ],
          },
        ],
      },
    ]);
  });

  test("isNull / isNotNull on nullable columns", async () => {
    const { Profile } = await import("../helpers/models.js");
    await Profile.on(adapter)
      .where((p) => p.bio.isNotNull())
      .all();
    expect(adapter.lastSelect().conditions).toEqual([
      { not: { operand: { column: "bio" }, op: "isNull", value: null } },
    ]);
  });

  test("order picks are property accesses; limit/offset pass through", async () => {
    await User.on(adapter)
      .order((u) => u.email, "desc")
      .limit(5)
      .offset(10)
      .all();
    const select = adapter.lastSelect();
    expect(select.order).toEqual([{ operand: { column: "email" }, direction: "desc" }]);
    expect(select.limit).toBe(5);
    expect(select.offset).toBe(10);
  });

  test("first/last default to primary-key order; last inverts explicit order", async () => {
    await User.on(adapter).first();
    expect(adapter.lastSelect().order).toEqual([
      { operand: { column: "id" }, direction: "asc" },
    ]);
    await User.on(adapter).last();
    expect(adapter.lastSelect().order).toEqual([
      { operand: { column: "id" }, direction: "desc" },
    ]);
    const last = await User.on(adapter)
      .order((u) => u.email)
      .last();
    expect(adapter.lastSelect().order).toEqual([
      { operand: { column: "email" }, direction: "desc" },
    ]);
    expect(last!.email).toBe("b@x.com");
  });

  test("find with several ids compiles to `in`; find with one to eq+limit", async () => {
    const one = await User.on(adapter).find(2);
    expect(one!.email).toBe("b@x.com");
    expect(adapter.lastSelect().conditions).toEqual([
      { operand: { column: "id" }, op: "eq", value: 2 },
    ]);
    expect(adapter.lastSelect().limit).toBe(1);
    const many = await User.on(adapter).find(1, 2);
    expect(many.map((u) => u.id)).toEqual([1, 2]);
    expect(adapter.lastSelect().conditions).toEqual([
      { operand: { column: "id" }, op: "in", value: [1, 2] },
    ]);
  });

  test("findBy is where + first", async () => {
    const user = await User.on(adapter).findBy({ email: "b@x.com" });
    expect(user!.id).toBe(2);
    expect(adapter.lastSelect().limit).toBe(1);
  });

  test("scope calls accumulate conditions; parametered scopes take args", async () => {
    await User.on(adapter).admins().byEmail("a@x.com").all();
    // One annexed `and` group per scope call (forwarded-scopes.md); the
    // JSON view sheds the annex, like a wire hop.
    expect(json(adapter.lastSelect().conditions)).toEqual([
      { and: [{ operand: { column: "role" }, op: "eq", value: "admin" }] },
      { and: [{ operand: { column: "email" }, op: "eq", value: "a@x.com" }] },
    ]);
  });

  test("relations are immutable — chains fork, they don't mutate", async () => {
    const base = User.on(adapter).where({ role: "admin" });
    const forked = base.where({ email: "a@x.com" });
    await base.all();
    expect(adapter.lastSelect().conditions).toHaveLength(1);
    await forked.all();
    expect(adapter.lastSelect().conditions).toHaveLength(2);
  });

  test("updateAll snake_cases change keys; deleteAll carries conditions", async () => {
    await PaymentMethod.on(adapter)
      .where({ kind: "card" })
      .updateAll({ chargesCount: 0 });
    const update = adapter.calls.find((c) => c.method === "update")!.query;
    expect(update).toMatchObject({
      type: "update",
      table: "payment_methods",
      conditions: [{ operand: { column: "kind" }, op: "eq", value: "card" }],
      changes: { charges_count: 0 },
    });
    await PaymentMethod.on(adapter).where({ status: "expired" }).deleteAll();
    const del = adapter.calls.find((c) => c.method === "delete")!.query;
    expect(del.conditions).toEqual([
      { operand: { column: "status" }, op: "eq", value: "expired" },
    ]);
  });

  test("count strips includes; exists uses limit 1", async () => {
    await User.on(adapter).includes({ paymentMethods: {} }).count();
    const count = adapter.calls.find((c) => c.method === "count")!.query;
    expect(count.includes).toEqual([]);
    await User.on(adapter).exists();
    expect(adapter.lastSelect().limit).toBe(1);
  });

  test("static entry points and instance methods still work through the chain", async () => {
    const user = await User.on(adapter).findBy({ email: "a@x.com" });
    expect(user).toBeDefined();
    // custom static using scopes (goes through the default adapter — bind it)
    const { Orm } = await import("../../src/index.js");
    configureAdapter(adapter);
    try {
      const found = await User.findByEmail("b@x.com");
      expect(found!.id).toBe(2);
    } finally {
      Orm.configure({ adapter: undefined });
    }
  });

  test("a TDZ hit during reflection gets the circular-import guidance", () => {
    // Simulates reflecting on a model whose association target binding is
    // still in its temporal dead zone (module-scope reflection inside a
    // circular import) — the raw ReferenceError gains an explanation.
    class Broken extends Model.define("Broken", "brokens", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            other = (Association.hasMany as (target: unknown) => unknown)(
              (() => {
                throw new ReferenceError(
                  "Cannot access 'Other' before initialization"
                );
              })()
            );
          },
      )
      .base() {}
    expect(() => Model.scopes(Broken)).toThrow(
      /circular import — move that call out of module scope/
    );
  });
});

describe("NULL placement in order()", () => {
  // Notes with a null subject_id: on Postgres NULLs sort last ascending and
  // first descending; MySQL and SQLite do the opposite. The in-memory
  // executor mirrors the DECLARED dialect (Adapter.nullsFirst), and the
  // `nulls` flag overrides it.
  const rows = () => ({
    ...seed(),
    notes: [
      { id: 1, subject_type: "User", subject_id: 2, body: "a" },
      { id: 2, subject_type: null, subject_id: null, body: "b" },
      { id: 3, subject_type: "User", subject_id: 1, body: "c" },
    ],
  });

  test("defaults to the declared dialect's placement", async () => {
    const pg = new FakeAdapter(rows());
    expect((await Note.on(pg).order((n) => n.subjectId).all()).map((n) => n.id)).toEqual([3, 1, 2]);
    expect((await Note.on(pg).order((n) => n.subjectId, "desc").all()).map((n) => n.id)).toEqual([2, 1, 3]);
    const sqlite = new FakeAdapter(rows(), { dialect: "sqlite" });
    expect((await Note.on(sqlite).order((n) => n.subjectId).all()).map((n) => n.id)).toEqual([2, 3, 1]);
    expect((await Note.on(sqlite).order((n) => n.subjectId, "desc").all()).map((n) => n.id)).toEqual([1, 3, 2]);
  });

  test("the nulls flag overrides the dialect default and rides the IR", async () => {
    const pg = new FakeAdapter(rows());
    const relation = Note.on(pg).order((n) => n.subjectId, "asc", { nulls: "first" });
    expect((await relation.all()).map((n) => n.id)).toEqual([2, 3, 1]);
    expect(pg.calls.at(-1)).toMatchObject({
      query: { order: [{ operand: { column: "subject_id" }, direction: "asc", nulls: "first" }] },
    });
  });
});
