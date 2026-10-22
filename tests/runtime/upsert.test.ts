import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import type Adapter from "../../src/query/Adapter.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { User, seed } from "../helpers/models.js";

// Upserts and find-or-create on the FakeAdapter (writes.md §2): the
// conflict target defaults to the primary key, the update set is the
// supplied columns minus the target, the insert-only generated and the
// immutable ones, plus the onUpdate generators; findOrCreateBy is select,
// insert-skip, select.

class Account extends Model.define("Account", "accounts", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  email: Column.String,
  name: Column.String,
  code: Column.String.pipe(Column.immutable),
  token: Column.String.pipe(Column.generate(() => "tok")),
  createdAt: Column.createdAt,
  updatedAt: Column.updatedAt,
}).base() {}

const accounts = (options: ConstructorParameters<typeof FakeAdapter>[1] = {}) =>
  new FakeAdapter(
    {
      accounts: [
        {
          id: 1,
          email: "a@x.com",
          name: "A",
          code: "c1",
          token: "t1",
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
    },
    { unique: { accounts: [["email"]] }, ...options },
  );

const inserts = (adapter: FakeAdapter) =>
  adapter.calls.flatMap((call) => (call.method === "insert" ? [call.query] : []));
const conflictOf = (query: Query.Insert) => ({
  target: query.onConflict?.target,
  update:
    query.onConflict?.action === undefined || query.onConflict.action === "nothing"
      ? query.onConflict?.action
      : [...query.onConflict.action.update].sort(),
});

describe("upsert", () => {
  test("the default update set: supplied columns minus the target, insert-only generated and immutable ones, plus onUpdate generators", async () => {
    const adapter = accounts();
    const account = await Account.on(adapter).upsert(
      { email: "a@x.com", name: "A2", code: "c2" },
      { conflict: (c) => [c.email] },
    );
    const query = inserts(adapter)[0]!;
    expect(query.returning).toBe(true);
    expect(Object.keys(query.rows[0]!).sort()).toEqual(["code", "created_at", "email", "name", "token", "updated_at"]);
    expect(conflictOf(query)).toEqual({ target: ["email"], update: ["name", "updated_at"] });
    // the existing row took the listed columns and kept the rest
    expect(account.id).toBe(1);
    expect(account.name).toBe("A2");
    expect(account.code).toBe("c1");
    expect(account.token).toBe("t1");
    expect(adapter.tables["accounts"]).toHaveLength(1);
  });

  test("an explicit update pick is honored, and the onUpdate generators still join it", async () => {
    const adapter = accounts();
    await Account.on(adapter).upsert(
      { email: "a@x.com", name: "A3", code: "c3" },
      { conflict: (c) => [c.email], update: (c) => [c.name] },
    );
    expect(conflictOf(inserts(adapter)[0]!)).toEqual({ target: ["email"], update: ["name", "updated_at"] });
  });

  test("without a target the primary key is the target, and a new row inserts", async () => {
    const adapter = accounts();
    const created = await Account.on(adapter).upsert({ id: 9, email: "n@x.com", name: "N", code: "c" });
    // the immutable `code` and the insert-only `token` and `created_at` stay out
    expect(conflictOf(inserts(adapter)[0]!)).toEqual({ target: ["id"], update: ["email", "name", "updated_at"] });
    expect(created.id).toBe(9);
    expect(created.token).toBe("tok");
    expect(adapter.tables["accounts"]).toHaveLength(2);
  });

  test("on a dialect without conflict targets the clause names none: any unique key conflicts", async () => {
    const adapter = accounts({ capabilities: { conflictTargets: false } });
    const account = await Account.on(adapter).upsert({ email: "a@x.com", name: "A4", code: "c" } as never);
    // with no target to exclude, every writable supplied column is in the set
    expect(conflictOf(inserts(adapter)[0]!)).toEqual({ target: undefined, update: ["email", "name", "updated_at"] });
    expect(account.name).toBe("A4");
  });

  test("upsertAll counts and resolves both branches in one statement", async () => {
    const adapter = accounts();
    const count = await Account.on(adapter).upsertAll(
      [
        { email: "a@x.com", name: "A5", code: "c" },
        { email: "b@x.com", name: "B", code: "c" },
      ],
      { conflict: (c) => [c.email] },
    );
    expect(count).toBe(2);
    expect(inserts(adapter)).toHaveLength(1);
    expect(adapter.tables["accounts"]!.map((row) => [row["email"], row["name"]])).toEqual([
      ["a@x.com", "A5"],
      ["b@x.com", "B"],
    ]);
  });

  test("the update set is never empty at runtime either", async () => {
    // a model with no onUpdate generator to fill the set
    class Plain extends Model.define("Plain", "plains", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      email: Column.String,
      name: Column.String,
    }).base() {}
    const adapter = new FakeAdapter({ plains: [] }, { unique: { plains: [["email"]] } });
    const untyped = Plain.on(adapter).upsert as unknown as (values: unknown, options: unknown) => Promise<unknown>;
    await expect(
      untyped({ email: "a@x.com", name: "A" }, { conflict: (c: { email: string }) => [c.email], update: () => [] }),
    ).rejects.toThrow(/update set is empty/);
    expect(adapter.calls).toHaveLength(0);
  });
});

describe("upsert and generated columns", () => {
  class Post extends Model.define("Post", "posts", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    code: Column.String,
    title: Column.String,
    slug: Column.String,
    touched: Column.String,
  })
    .generate({
      slug: (draft) => `${draft.title}-slug`,
      touched: Model.generate(() => "touched", { onUpdate: true }),
    })
    .base() {}

  test("a block-generated column without onUpdate is insert-only; a supplied row-aware onUpdate one joins the set; an unsupplied one is refused", async () => {
    const adapter = new FakeAdapter(
      { posts: [{ id: 1, code: "c", title: "old", slug: "kept", touched: "old" }] },
      { unique: { posts: [["code"]] } },
    );
    const post = await Post.on(adapter).upsert({ code: "c", title: "new", touched: "t2" }, { conflict: (c) => [c.code] });
    expect(conflictOf(inserts(adapter)[0]!)).toEqual({ target: ["code"], update: ["title", "touched"] });
    expect(post.slug).toBe("kept");
    expect(post.touched).toBe("t2");
    const untyped = Post.on(adapter).upsert as unknown as (values: unknown, options: unknown) => Promise<unknown>;
    await expect(untyped({ code: "c", title: "again" }, { conflict: (c: { code: string }) => [c.code] })).rejects.toThrow(
      /upsert on Post: "touched" is generated from the row/,
    );
  });

  test("upsertAll refuses rows that do not supply the same columns, and a pick of an unsupplied column", async () => {
    const adapter = accounts();
    await expect(
      Account.on(adapter).upsertAll(
        [
          { email: "a@x.com", name: "A2", code: "c" },
          { email: "b@x.com", code: "c" } as never,
        ],
        { conflict: (c) => [c.email] },
      ),
    ).rejects.toThrow(/upsertAll.*"name".*every row/);
    expect(adapter.calls).toHaveLength(0);
    const untyped = Account.on(adapter).upsert as unknown as (values: unknown, options: unknown) => Promise<unknown>;
    await expect(
      untyped(
        { email: "a@x.com", name: "A", code: "c" },
        { conflict: (c: { email: string }) => [c.email], update: (c: { id: number }) => [c.id] },
      ),
    ).rejects.toThrow(/"id".*not supplied/);
    expect(adapter.calls).toHaveLength(0);
  });
});

describe("findOrCreateBy", () => {
  const recorder = (log: string[]): Adapter.Plugin => ({
    name: "recorder",
    execute: (request, next) => {
      log.push(request.kind);
      return next(request);
    },
  });

  test("found: one select and nothing else", async () => {
    const log: string[] = [];
    const adapter = accounts({ plugins: [recorder(log)] });
    const found = await Account.on(adapter).findOrCreateBy({ email: "a@x.com" }, { name: "ignored", code: "x" });
    expect(log).toEqual(["select"]);
    expect(found.id).toBe(1);
    expect(found.name).toBe("A");
    expect(adapter.tables["accounts"]).toHaveLength(1);
  });

  test("created: the select misses, the insert-skip targets the criteria and returns the row", async () => {
    const log: string[] = [];
    const adapter = accounts({ plugins: [recorder(log)] });
    const created = await Account.on(adapter).findOrCreateBy({ email: "n@x.com" }, { name: "N", code: "c" });
    expect(log).toEqual(["select", "insert"]);
    const query = inserts(adapter)[0]!;
    expect(query.onConflict).toEqual({ target: ["email"], action: "nothing" });
    expect(query.returning).toBe(true);
    expect(query.rows[0]).toMatchObject({ email: "n@x.com", name: "N", code: "c", token: "tok" });
    expect(created.id).toBe(2);
    expect(created.email).toBe("n@x.com");
  });

  test("raced: the select misses, the insert is skipped by a row that appeared, the second select finds it", async () => {
    const log: string[] = [];
    // the first select answers empty, as if the row landed between the two steps
    let selects = 0;
    const racer: Adapter.Plugin = {
      name: "racer",
      execute: (request, next) =>
        request.kind === "select" && selects++ === 0
          ? (Promise.resolve([]) as unknown as ReturnType<typeof next>)
          : next(request),
    };
    const adapter = accounts({ plugins: [recorder(log), racer] });
    const found = await Account.on(adapter).findOrCreateBy({ email: "a@x.com" }, { name: "late", code: "c" });
    expect(log).toEqual(["select", "insert", "select"]);
    expect(found.id).toBe(1);
    expect(found.name).toBe("A");
    expect(adapter.tables["accounts"]).toHaveLength(1);
  });

  test("the relation's equalities join the criteria on the select and fill the insert", async () => {
    const adapter = new FakeAdapter(seed(), { unique: { users: [["email"]] } });
    const admin = await User.on(adapter).admins().findOrCreateBy({ email: "new@x.com" });
    expect(json(adapter.lastSelect().conditions)).toEqual([
      { and: [{ operand: { column: "role" }, op: "eq", value: "admin" }] },
      { operand: { column: "email" }, op: "eq", value: "new@x.com" },
    ]);
    expect(inserts(adapter)[0]!.rows).toEqual([{ role: "admin", email: "new@x.com" }]);
    expect(admin.role).toBe("admin");
  });

  test("the three steps run inside one transaction, joined or opened; an adapter without begin is refused before any round trip", async () => {
    const log: string[] = [];
    const adapter = accounts({ plugins: [recorder(log)] });
    await Account.on(adapter).findOrCreateBy({ email: "n@x.com" }, { name: "N", code: "c" });
    expect(adapter.calls.map((call) => call.method)).toEqual(["begin", "select", "insert", "commit"]);
    const noBegin = accounts();
    Object.defineProperty(noBegin, "begin", { value: undefined });
    await expect(Account.on(noBegin).findOrCreateBy({ email: "n@x.com" }, { name: "N", code: "c" })).rejects.toThrow(
      /does not support transactions/,
    );
    expect(noBegin.calls).toHaveLength(0);
  });

  test("on a dialect without conflict targets the insert-skip names none", async () => {
    const adapter = accounts({ capabilities: { conflictTargets: false } });
    await Account.on(adapter).findOrCreateBy({ email: "n@x.com" }, { name: "N", code: "c" });
    expect(inserts(adapter)[0]!.onConflict).toEqual({ action: "nothing" });
  });
});
