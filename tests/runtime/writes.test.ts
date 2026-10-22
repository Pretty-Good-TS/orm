import { describe, expect, test } from "vitest";
import { Effect, Schema } from "effect";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Write from "../../src/model/Write.js";
import Orm from "../../src/Orm.js";
import type Adapter from "../../src/query/Adapter.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import Statements from "../helpers/statements.js";
import { configureAdapter } from "../helpers/registry.js";
import { Charge, Feature, PaymentMethod, User, seed } from "../helpers/models.js";

// The insert statement and the returning flag (writes.md §10), pinned on
// the FakeAdapter as the oracle: rows come back when `returning` is set
// and a count otherwise, conflicts resolve against the fake's declared
// unique sets, and the IR contract (wire-form rows, capability gates, the
// plugin onion) holds for inserts as for every statement.

type Extra = Partial<Omit<Query.Insert, "type" | "model" | "table" | "rows">>;
// Generic over the extras so a `returning: true as const` reaches the
// result type (rows, not a count).
const features = <E extends Extra>(rows: Query.Insert["rows"], extra: E = {} as E): Query.Insert & E => ({
  type: "insert",
  model: "Feature",
  table: "features",
  rows,
  ...extra,
});

const accounts = <E extends Extra>(rows: Query.Insert["rows"], extra: E = {} as E): Query.Insert & E => ({
  type: "insert",
  model: "Account",
  table: "accounts",
  rows,
  ...extra,
});

const withAccounts = (options: ConstructorParameters<typeof FakeAdapter>[1] = {}) =>
  new FakeAdapter(
    { accounts: [{ id: 1, email: "a@x.com", handle: "a", name: "A" }] },
    { unique: { accounts: [["email"], ["handle"]] }, ...options },
  );

const inserts = (adapter: FakeAdapter) => adapter.calls.filter((call) => call.method === "insert");

describe("the insert statement", () => {
  test("returning hands back the inserted rows as the database holds them", async () => {
    const adapter = new FakeAdapter(seed());
    const rows = await Statements.insert(
      adapter,
      features([{ name: "flags", beta: false }], { returning: true as const }),
    );
    // the fake fills the generated id the way a serial column would
    expect(rows).toEqual([{ id: 4, name: "flags", beta: false }]);
    expect(adapter.tables["features"]!.at(-1)).toEqual({ id: 4, name: "flags", beta: false });
    expect(inserts(adapter)).toHaveLength(1);
  });

  test("without returning the result is the count; explicit ids are kept", async () => {
    const adapter = new FakeAdapter(seed());
    const count = await Statements.insert(
      adapter,
      features([
        { id: 10, name: "x", beta: true },
        { name: "y", beta: false },
      ]),
    );
    expect(count).toBe(2);
    expect(adapter.tables["features"]!.map((row) => row["id"])).toEqual([1, 2, 3, 10, 11]);
  });

  test("an empty row list inserts nothing and answers zero or no rows", async () => {
    const adapter = new FakeAdapter(seed());
    expect(await Statements.insert(adapter, features([]))).toBe(0);
    expect(await Statements.insert(adapter, features([], { returning: true as const }))).toEqual([]);
  });

  test("update with returning hands back the affected rows", async () => {
    const adapter = new FakeAdapter(seed());
    const rows = await Statements.update(adapter, {
      type: "update",
      model: "Feature",
      table: "features",
      conditions: [{ operand: { column: "beta" }, op: "eq", value: false }],
      changes: { beta: true },
      returning: true as const,
    });
    expect(rows).toEqual([
      { id: 1, name: "sso", beta: true },
      { id: 3, name: "api", beta: true },
    ]);
    const count = await Statements.update(adapter, {
      type: "update",
      model: "Feature",
      table: "features",
      conditions: [{ operand: { column: "id" }, op: "eq", value: 2 }],
      changes: { beta: false },
    });
    expect(count).toBe(1);
  });
});

describe("conflicts against the fake's declared unique sets", () => {
  test("a plain duplicate rejects as the adapter's failure carrying a unique violation", async () => {
    const adapter = withAccounts();
    await expect(
      Statements.insert(adapter, accounts([{ email: "a@x.com", handle: "b", name: "B" }])),
    ).rejects.toMatchObject({
      _tag: "QueryFailed",
      cause: { _tag: "UniqueViolation", constraint: "accounts.email" },
    });
    expect(adapter.tables["accounts"]).toHaveLength(1);
  });

  test("do nothing skips the conflicting rows and counts the rest", async () => {
    const adapter = withAccounts();
    const count = await Statements.insert(
      adapter,
      accounts(
        [
          { email: "a@x.com", handle: "z", name: "dup" },
          { email: "b@x.com", handle: "b", name: "B" },
        ],
        { onConflict: { target: ["email"], action: "nothing" } },
      ),
    );
    expect(count).toBe(1);
    expect(adapter.tables["accounts"]!.map((row) => row["email"])).toEqual(["a@x.com", "b@x.com"]);
    expect(adapter.tables["accounts"]![0]!["name"]).toBe("A");
  });

  test("do update writes the listed columns from the new row onto the existing one, and returning shows the result", async () => {
    const adapter = withAccounts();
    const rows = await Statements.insert(
      adapter,
      accounts([{ email: "a@x.com", handle: "renamed", name: "A2" }], {
        returning: true as const,
        onConflict: { target: ["email"], action: { update: ["name"] } },
      }),
    );
    // only the listed column moved: the handle stayed
    expect(rows).toEqual([{ id: 1, email: "a@x.com", handle: "a", name: "A2" }]);
    expect(adapter.tables["accounts"]).toHaveLength(1);
  });

  test("a target that is not a declared unique set (or the primary key) is refused by name, as Postgres refuses it", async () => {
    const adapter = withAccounts();
    await expect(
      Statements.insert(
        adapter,
        accounts([{ email: "c@x.com", handle: "c", name: "C" }], {
          onConflict: { target: ["name"], action: "nothing" },
        }),
      ),
    ).rejects.toThrow(/no unique index.*name/);
    // the primary key always counts
    expect(
      await Statements.insert(
        adapter,
        accounts([{ id: 1, email: "c@x.com", handle: "c", name: "C" }], {
          onConflict: { target: ["id"], action: "nothing" },
        }),
      ),
    ).toBe(0);
  });

  test("without a target the statement conflicts on any unique set, the MySQL reading", async () => {
    const adapter = withAccounts({ capabilities: { conflictTargets: false } });
    const count = await Statements.insert(
      adapter,
      accounts([{ email: "new@x.com", handle: "a", name: "same handle" }], {
        onConflict: { action: { update: ["name"] } },
      }),
    );
    expect(count).toBe(1);
    expect(adapter.tables["accounts"]![0]!["name"]).toBe("same handle");
  });
});

describe("the transaction refusal", () => {
  test("one text serves both paths: Orm.transactionOver names the write and its reason when told them", async () => {
    const noBegin = new FakeAdapter(seed());
    Object.defineProperty(noBegin, "begin", { value: undefined });
    await expect(
      Effect.runPromise(Orm.transactionOver(noBegin, () => Effect.void, { what: "create on User", why: "hooks" })),
    ).rejects.toThrow(
      /create on User runs hooks, which needs a transaction, and the adapter does not support transactions \(no `begin` capability\)\. HTTP-style adapters typically don't; use a database-backed adapter, or the single-statement form \(no hooks, no nested payload\)\./,
    );
    await expect(Effect.runPromise(Orm.transactionOver(noBegin, () => Effect.void))).rejects.toThrow(
      /The configured adapter does not support transactions \(no `begin` capability\)\. HTTP-style adapters typically don't; run this against a database-backed adapter\./,
    );
    expect(noBegin.calls).toHaveLength(0);
  });
});

describe("the IR contract on inserts", () => {
  test("an unencoded row value is refused by position before the adapter sees it", async () => {
    const adapter = new FakeAdapter(seed());
    await expect(
      Statements.insert(adapter, features([{ name: new Date(0), beta: false }])),
    ).rejects.toThrow(/insert row 0 column "name": a Date instance reached the wire unencoded/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("an unencoded update change is refused the same way", async () => {
    const adapter = new FakeAdapter(seed());
    await expect(
      Statements.update(adapter, {
        type: "update",
        model: "Feature",
        table: "features",
        conditions: [],
        changes: { name: Temporal.Instant.from("2026-01-01T00:00:00Z") },
      }),
    ).rejects.toThrow(/update change "name": an Instant instance reached the wire unencoded/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("a conflict target on a stack without conflictTargets is refused before any round trip", async () => {
    const adapter = withAccounts({ capabilities: { conflictTargets: false } });
    await expect(
      Statements.insert(
        adapter,
        accounts([{ email: "c@x.com", handle: "c", name: "C" }], {
          onConflict: { target: ["email"], action: "nothing" },
        }),
      ),
    ).rejects.toThrow(/conflictTargets/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("inserts run through the plugin onion like every statement", async () => {
    const log: string[] = [];
    const observer: Adapter.Plugin = {
      name: "observer",
      execute: (request, next) => {
        log.push(request.kind);
        return next(request);
      },
    };
    const adapter = new FakeAdapter(seed(), { plugins: [observer] });
    await Statements.insert(adapter, features([{ name: "z", beta: true }]));
    expect(log).toEqual(["insert"]);
  });
});

// Core's two new errors and the encoding door (writes.md §8): a payload
// value failing its column schema is `ValidationFailed` in E, never a
// synchronous throw; the lock-version helpers condition on and increment
// the declared column.

class Doc extends Model.define("Doc", "docs", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  title: Column.String,
  status: Column.Literal("draft", "published"),
  at: Column.Nullable(Column.Instant),
  version: Column.Int32.pipe(Column.lockVersion),
}).base() {}

const docs = () =>
  new FakeAdapter({ docs: [{ id: 1, title: "t", status: "draft", at: null, version: 3 }] });

describe("encoding inside the effect", () => {
  test("a value failing its column schema fails updateAll with ValidationFailed, after the call, before any statement", async () => {
    const adapter = docs();
    const pending = Doc.on(adapter).where({ id: 1 }).updateAll({ status: "archived" as never, title: 5 as never });
    expect(adapter.calls).toHaveLength(0);
    await expect(pending).rejects.toMatchObject({
      _tag: "ValidationFailed",
      model: "Doc",
      issues: [
        { path: ["status"], message: expect.stringMatching(/draft|published/) },
        { path: ["title"], message: expect.stringMatching(/string/) },
      ],
    });
    expect(adapter.calls).toHaveLength(0);
  });

  test("null on a non-nullable column is a validation issue, not a database error; null on a nullable one passes", async () => {
    const adapter = docs();
    await expect(Doc.on(adapter).where({ id: 1 }).updateAll({ title: null as never })).rejects.toMatchObject({
      _tag: "ValidationFailed",
      model: "Doc",
      issues: [{ path: ["title"], message: expect.stringMatching(/null/) }],
    });
    expect(adapter.calls).toHaveLength(0);
    expect(await Doc.on(adapter).where({ id: 1 }).updateAll({ at: null })).toBe(1);
    expect(adapter.tables["docs"]![0]!["at"]).toBeNull();
  });

  test("a key naming no column is a validation issue, never a statement with no assignments", async () => {
    const adapter = docs();
    await expect(Doc.on(adapter).where({ id: 1 }).updateAll({ nickname: "x" } as never)).rejects.toMatchObject({
      _tag: "ValidationFailed",
      model: "Doc",
      issues: [{ path: ["nickname"], message: expect.stringMatching(/not a column/) }],
    });
    expect(adapter.calls).toHaveLength(0);
  });

  test("an undefined value means the key is absent: alone it is the empty request, beside others it is dropped", async () => {
    const adapter = docs();
    expect(await Doc.on(adapter).where({ id: 1 }).updateAll({ title: undefined })).toBe(0);
    expect(adapter.calls).toHaveLength(0);
    expect(await Doc.on(adapter).where({ id: 1 }).updateAll({ title: undefined, status: "published" })).toBe(1);
    expect(adapter.calls).toHaveLength(1);
    const call = adapter.calls[0]!;
    expect(call.method === "update" && call.query.changes).toEqual({ status: "published" });
  });

  test("a value the column encodes but the wire refuses is still a defect naming the change", async () => {
    class Rule {
      constructor(readonly text: string) {}
    }
    class Job extends Model.define("Job", "jobs", {
      id: Column.Int32.pipe(Column.generated),
      rule: Schema.instanceOf(Rule),
    }).base() {}
    const adapter = new FakeAdapter({ jobs: [] });
    await expect(Job.on(adapter).updateAll({ rule: new Rule("x") })).rejects.toThrow(
      /update change "rule": a Rule instance reached the wire unencoded/,
    );
  });

  test("the encoders hand back wire rows keyed by column name, and collect every issue", async () => {
    const at = Temporal.Instant.from("2026-01-01T00:00:00Z");
    expect(await Effect.runPromise(Write.encodeChanges(Doc, { title: "x", at }))).toEqual({
      title: "x",
      at: "2026-01-01T00:00:00Z",
    });
    expect(await Effect.runPromise(Write.encodeValues(Doc, { title: "x", status: "draft", at: null }))).toEqual({
      title: "x",
      status: "draft",
      at: null,
    });
    const failure = await Effect.runPromise(Effect.flip(Write.encodeValues(Doc, { title: 1, status: "nope" })));
    expect(failure).toBeInstanceOf(Orm.ValidationFailed);
    expect(failure.issues.map((issue) => issue.path)).toEqual([["title"], ["status"]]);
  });
});

describe("the lock version", () => {
  test("the arm conditions on the record's current version and the increment bumps it; models without one get neither", async () => {
    const doc = (await Doc.on(docs()).find(1))!;
    expect(Write.lockVersionArm(Doc, doc)).toEqual({ operand: { column: "version" }, op: "eq", value: 3 });
    expect(Write.lockVersionIncrement(Doc, doc)).toEqual({ version: 4 });
    const feature = (await Feature.on(new FakeAdapter(seed())).find(1))!;
    expect(Write.lockVersionArm(Feature, feature)).toBeUndefined();
    expect(Write.lockVersionIncrement(Feature, feature)).toEqual({});
  });
});

describe("the write errors cross the wire", () => {
  test("ValidationFailed and StaleRecord round-trip through their schemas, message included", () => {
    const validation = new Orm.ValidationFailed({
      model: "Doc",
      issues: [{ path: ["status"], message: "not a status" }],
    });
    const back = Schema.decodeUnknownSync(Orm.ValidationFailed)(JSON.parse(JSON.stringify(validation)));
    expect(back).toBeInstanceOf(Orm.ValidationFailed);
    expect(back.issues).toEqual([{ path: ["status"], message: "not a status" }]);
    expect(back.message).toMatch(/Doc.*status.*not a status/);
    const stale = new Orm.StaleRecord({ model: "Doc", id: 1 });
    const staleBack = Schema.decodeUnknownSync(Orm.StaleRecord)(JSON.parse(JSON.stringify(stale)));
    expect(staleBack).toBeInstanceOf(Orm.StaleRecord);
    expect(staleBack.member).toBeUndefined();
    expect(staleBack.message).toMatch(/Doc.*1/);
    const member = new Orm.StaleRecord({ model: "Charge", id: 2, member: "paymentMethod" });
    expect(member.message).toMatch(/paymentMethod/);
    expect(Schema.decodeUnknownSync(Orm.StaleRecord)(JSON.parse(JSON.stringify(member))).member).toBe(
      "paymentMethod",
    );
  });
});

// The single-row verbs over the FakeAdapter (writes.md §1, §2): one
// statement each, defaults from the relation's equalities, a new record
// back from `returning`, the receiver left as it was, stale rows refused
// by name, the lock version conditioned and bumped.

const inserted = (adapter: FakeAdapter) =>
  adapter.calls.flatMap((call) => (call.method === "insert" ? [call.query] : []));
const updated = (adapter: FakeAdapter) =>
  adapter.calls.flatMap((call) => (call.method === "update" ? [call.query] : []));

describe("create", () => {
  test("one insert with returning; the record is the database's row", async () => {
    const adapter = new FakeAdapter(seed());
    const user = await User.on(adapter).create({ email: "n@x.com", role: "member" });
    expect(inserted(adapter)).toEqual([
      {
        type: "insert",
        model: "User",
        table: "users",
        rows: [{ email: "n@x.com", role: "member" }],
        returning: true,
      },
    ]);
    expect(user).toBeInstanceOf(User);
    // the generated id comes back from the database, not from the payload
    expect(user.id).toBe(3);
    expect(user.email).toBe("n@x.com");
    expect(adapter.tables["users"]).toHaveLength(3);
    // a full record: a lazy load runs over the adapter the write resolved from
    adapter.calls = [];
    expect(await user.paymentMethods).toEqual([]);
    expect(adapter.selects().map((q) => q.table)).toEqual(["payment_methods"]);
  });

  test("the array form is one statement with every row, and returns the records in order", async () => {
    const adapter = new FakeAdapter(seed());
    const users = await User.on(adapter).create([
      { email: "p@x.com", role: "member" },
      { email: "q@x.com", role: "admin" },
    ]);
    expect(inserted(adapter)).toHaveLength(1);
    expect(inserted(adapter)[0]!.rows).toHaveLength(2);
    expect(users.map((u) => [u.id, u.email])).toEqual([
      [3, "p@x.com"],
      [4, "q@x.com"],
    ]);
  });

  test("a relation's equalities fill the payload, through and-groups but never or-groups; an explicit value wins", async () => {
    const adapter = new FakeAdapter(seed());
    // typed: `ok` declares its narrowing, so `status` is optional and the
    // equalities of both the criteria and the scope group fill the row
    const card = await PaymentMethod.on(adapter).where({ kind: "card" }).ok().create({ userId: 1, chargesCount: 0 });
    expect(inserted(adapter)[0]!.rows).toEqual([{ kind: "card", status: "ok", user_id: 1, charges_count: 0 }]);
    expect(card.kind).toBe("card");
    expect(card.status).toBe("ok");
    // the equalities fill columns the type still demands (a scope with no
    // `narrows`, a key column): the runtime rule is wider than the type's
    adapter.calls = [];
    const untyped = PaymentMethod.on(adapter).where({ userId: 1 }).cards().create as unknown as (
      values: unknown,
    ) => Promise<unknown>;
    await untyped({ status: "ok", chargesCount: 0 });
    expect(inserted(adapter)[0]!.rows).toEqual([{ user_id: 1, kind: "card", status: "ok", charges_count: 0 }]);
    // an explicit value wins over the equality
    adapter.calls = [];
    await PaymentMethod.on(adapter).cards().create({ userId: 1, kind: "bank", status: "ok", chargesCount: 0 });
    expect(inserted(adapter)[0]!.rows[0]!["kind"]).toBe("bank");
    // an or-group contributes nothing
    adapter.calls = [];
    await PaymentMethod.on(adapter)
      .where((pm) => Model.or(pm.kind.eq("card"), pm.kind.eq("bank")))
      .create({ userId: 2, status: "ok", chargesCount: 0, kind: "bank" });
    expect(Object.keys(inserted(adapter)[0]!.rows[0]!).sort()).toEqual(["charges_count", "kind", "status", "user_id"]);
    // a one-element in-list is an equality for this purpose (it narrows like one)
    adapter.calls = [];
    await PaymentMethod.on(adapter).where({ kind: ["card"] }).create({ userId: 1, status: "ok", chargesCount: 0 });
    expect(inserted(adapter)[0]!.rows[0]!["kind"]).toBe("card");
    // nor does a non-equality arm
    adapter.calls = [];
    await PaymentMethod.on(adapter)
      .where((pm) => pm.chargesCount.gt(5))
      .create({ userId: 2, status: "ok", chargesCount: 0, kind: "bank" });
    expect(inserted(adapter)[0]!.rows[0]!["charges_count"]).toBe(0);
  });

  test("a payload value failing its schema is ValidationFailed before any statement", async () => {
    const adapter = new FakeAdapter(seed());
    await expect(User.on(adapter).create({ email: "n@x.com", role: "owner" as never })).rejects.toMatchObject({
      _tag: "ValidationFailed",
      model: "User",
      issues: [{ path: ["role"] }],
    });
    expect(adapter.calls).toHaveLength(0);
  });

  test("insertAll counts, encodes every row, and lowers skip to a do-nothing clause", async () => {
    const adapter = new FakeAdapter(seed(), { unique: { users: [["email"]] } });
    const count = await User.on(adapter).insertAll(
      [
        { email: "a@x.com", role: "member" },
        { email: "new@x.com", role: "member" },
      ],
      { onConflict: "skip" },
    );
    expect(count).toBe(1);
    expect(inserted(adapter)[0]).toMatchObject({ onConflict: { action: "nothing" } });
    expect(inserted(adapter)[0]!.returning).toBeUndefined();
    expect(await User.on(adapter).insertAll([{ email: "third@x.com", role: "admin" }])).toBe(1);
  });
});

describe("record.update", () => {
  test("one update by id with returning; a new record comes back and the receiver stays as it was", async () => {
    const adapter = new FakeAdapter(seed());
    const user = (await User.on(adapter).find(1))!;
    const next = await user.update({ email: "z@x.com" });
    expect(updated(adapter)).toEqual([
      {
        type: "update",
        model: "User",
        table: "users",
        conditions: [{ operand: { column: "id" }, op: "eq", value: 1 }],
        changes: { email: "z@x.com" },
        returning: true,
      },
    ]);
    expect(next).not.toBe(user);
    expect(next).toBeInstanceOf(User);
    expect(next.email).toBe("z@x.com");
    expect(next.id).toBe(1);
    expect(user.email).toBe("a@x.com");
  });

  test("an empty change set is a no-op returning the receiver itself", async () => {
    const adapter = new FakeAdapter(seed());
    const user = (await User.on(adapter).find(1))!;
    adapter.calls = [];
    expect(await user.update({})).toBe(user);
    expect(await user.update({ email: undefined })).toBe(user);
    expect(adapter.calls).toHaveLength(0);
  });

  test("a vanished row is StaleRecord, for update and delete alike", async () => {
    const adapter = new FakeAdapter(seed());
    const user = (await User.on(adapter).find(2))!;
    adapter.tables["users"] = adapter.tables["users"]!.filter((row) => row["id"] !== 2);
    await expect(user.update({ email: "gone@x.com" })).rejects.toMatchObject({
      _tag: "StaleRecord",
      model: "User",
      id: 2,
    });
    await expect(user.delete()).rejects.toMatchObject({ _tag: "StaleRecord", model: "User", id: 2 });
  });

  test("the lock version is conditioned on and bumped; a moved version is StaleRecord", async () => {
    const adapter = docs();
    const doc = (await Doc.on(adapter).find(1))!;
    const next = await doc.update({ title: "v2" });
    expect(updated(adapter)[0]).toMatchObject({
      conditions: [
        { operand: { column: "id" }, op: "eq", value: 1 },
        { operand: { column: "version" }, op: "eq", value: 3 },
      ],
      changes: { title: "v2", version: 4 },
    });
    expect(next.version).toBe(4);
    // the receiver still believes version 3: its next write is stale
    await expect(doc.update({ title: "v3" })).rejects.toMatchObject({ _tag: "StaleRecord", model: "Doc", id: 1 });
    expect(adapter.tables["docs"]![0]!["title"]).toBe("v2");
  });

  test("onUpdate generators fill the columns the request leaves out; a request naming them wins", async () => {
    class Post extends Model.define("Post", "posts", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      title: Column.String,
      touched: Column.String.pipe(Column.generate(() => "generated", { onUpdate: true })),
    }).base() {}
    const adapter = new FakeAdapter({ posts: [{ id: 1, title: "t", touched: "old" }] });
    const post = (await Post.on(adapter).find(1))!;
    const next = await post.update({ title: "t2" });
    expect(updated(adapter)[0]!.changes).toEqual({ title: "t2", touched: "generated" });
    expect(next.touched).toBe("generated");
    await next.update({ title: "t3", touched: "mine" });
    expect(updated(adapter)[1]!.changes).toEqual({ title: "t3", touched: "mine" });
  });

  test("loaded branches are kept except those routed through a changed column", async () => {
    const adapter = new FakeAdapter(seed());
    const charge = (await Charge.on(adapter).includes({ paymentMethod: {} }).find(1))!;
    adapter.calls = [];
    const same = await charge.update({ amount: 5 });
    // served from the kept branch: no select, the same child record
    expect(same.paymentMethod).toBe(charge.paymentMethod);
    expect(adapter.selects()).toHaveLength(0);
    const moved = await charge.update({ paymentMethodId: 3 });
    adapter.calls = [];
    const target = await moved.paymentMethod;
    expect(target!.id).toBe(3);
    expect(adapter.selects().map((q) => q.table)).toEqual(["payment_methods"]);
    // a user's hasMany and hasOne branches route through the children: kept
    const user = (await User.on(adapter).includes({ paymentMethods: {}, profile: {} }).find(1))!;
    const renamed = await user.update({ email: "r@x.com" });
    expect(renamed.paymentMethods.map((pm) => pm.id)).toEqual([1, 2, 3]);
    expect(renamed.profile!.bio).toBe("hi");
    // and toJSON walks the kept branches
    expect(Object.keys(renamed.toJSON())).toContain("profile");
  });

  test("a record loaded inside a completed transaction refuses to write through it, with the guard's message", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    try {
      const user = await Orm.transaction(async (tx) => (await User.on(tx).find(1))!);
      await expect(user.update({ email: "late@x.com" })).rejects.toThrow(/This transaction has completed/);
      await expect(user.delete()).rejects.toThrow(/This transaction has completed/);
    } finally {
      configureAdapter(undefined);
    }
  });
});

describe("record.delete", () => {
  test("one delete by id (and lock version), resolving to nothing", async () => {
    const adapter = docs();
    const doc = (await Doc.on(adapter).find(1))!;
    expect(await doc.delete()).toBeUndefined();
    expect(adapter.calls.filter((call) => call.method === "delete").map((call) => call.query)).toEqual([
      {
        type: "delete",
        model: "Doc",
        table: "docs",
        conditions: [
          { operand: { column: "id" }, op: "eq", value: 1 },
          { operand: { column: "version" }, op: "eq", value: 3 },
        ],
      },
    ]);
    expect(adapter.tables["docs"]).toEqual([]);
  });
});

describe("updateAll and generators", () => {
  class Stamped extends Model.define("Stamped", "stamped", {
    id: Column.Int32.pipe(Column.primaryKey, Column.generated),
    title: Column.String,
    touched: Column.String.pipe(Column.generate(() => "t", { onUpdate: true })),
    stamp: Column.String,
  })
    .generate({ stamp: Model.generate(() => "s", { onUpdate: true }) })
    .base() {}

  test("column-level onUpdate generators join a bulk update; a row-aware one is refused by name unless supplied", async () => {
    const adapter = new FakeAdapter({ stamped: [{ id: 1, title: "a", touched: "x", stamp: "y" }] });
    expect(await Stamped.on(adapter).updateAll({ title: "b", stamp: "given" })).toBe(1);
    expect(updated(adapter)[0]!.changes).toEqual({ title: "b", stamp: "given", touched: "t" });
    // the type refuses this call; the runtime refuses it too, for JS callers
    const untyped = Stamped.on(adapter).updateAll as unknown as (changes: unknown) => Promise<number>;
    await expect(untyped({ title: "c" })).rejects.toThrow(/"stamp".*generated from the row/);
  });
});
