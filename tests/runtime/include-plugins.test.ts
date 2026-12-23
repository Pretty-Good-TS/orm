import { Effect } from "effect";
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import Preload from "../../src/model/Preload.js";
import Adapter from "../../src/query/Adapter.js";
import type Query from "../../src/query/Query.js";
import { lowerIncludes } from "../../src/plugins/lower-includes.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import {
  Badge,
  BigBadge,
  Ledger,
  Owner,
  Sticker,
  Widget,
  polymorphicModels,
  polymorphicSeed,
} from "../helpers/polymorphic.js";
import Statements from "../helpers/statements.js";
import {
  Charge,
  Feature,
  Membership,
  Note,
  Organization,
  OrganizationFeature,
  PaymentMethod,
  Profile,
  User,
  seed,
} from "../helpers/models.js";

// The lower-includes plugin (include-execution.md "The reference plan as a
// plugin"): the per-node batched include walk as statement middleware. The
// fixture follows projection-plugins.test.ts: a bare FakeAdapter, whose
// in-memory walk is the oracle, against one with the plugin mounted, over
// the same seed. Loaded shapes compare through toJSON (served branches
// serialize); identities compare through toBe where the plan promises
// sharing. Statement counts pinned here are adapter-local, never contract.

const models = [
  User,
  Profile,
  PaymentMethod,
  Charge,
  Note,
  Organization,
  Membership,
  Feature,
  OrganizationFeature,
];

const oracle = () => new FakeAdapter(seed(), { models });
const lowered = (plugins: readonly Adapter.PluginEntry[] = [lowerIncludes()]) =>
  new FakeAdapter(seed(), { models, plugins });

/** The loaded shape, every served branch included. */
const shape = (records: readonly { toJSON(): unknown }[]) =>
  records.map((record) => record.toJSON());

const byId = (records: readonly { id: number }[]) =>
  records.map((record) => record.id).sort((a, b) => a - b);

/** An outermost recorder: each select as it entered the stack (the
 * adapter's own log sees statements after every plugin lowered them). */
const recorder = (log: Query.Select[]): Adapter.Plugin => ({
  name: "test.recorder",
  execute: Adapter.middleware((request, next) => {
    if (request.kind === "select") log.push(request.query);
    return next(request);
  }),
});

// A nullable foreign key: null and dangling references on both sides.
class Tag extends Model.define("Tag", "tags", {
  id: Column.Int32,
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        items = Association.hasMany(Item, { inverse: (i) => i.tag });
      },
  )
  .base() {}

class Item extends Model.define("Item", "items", {
  id: Column.Int32,
  tagId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Tag))),
  label: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        tag = Association.belongsTo(Tag);
      },
  )
  .base() {}

const tagSeed = () => ({
  tags: [
    { id: 1, name: "red" },
    { id: 2, name: "blue" },
  ],
  items: [
    { id: 1, tag_id: 1, label: "tagged" },
    { id: 2, tag_id: null, label: "untagged" },
    { id: 3, tag_id: 99, label: "dangling" },
  ],
});

const tagOracle = () => new FakeAdapter(tagSeed(), { models: [Tag, Item] });
const tagLowered = () =>
  new FakeAdapter(tagSeed(), { models: [Tag, Item], plugins: [lowerIncludes()] });

describe("lower-includes: record nodes", () => {
  test("hasMany, hasOne and belongsTo load the oracle's shape", async () => {
    const tree = { paymentMethods: { charges: {} }, profile: {} };
    const expected = await User.on(oracle()).includes(tree).order((u) => u.id).all();
    const users = await User.on(lowered()).includes(tree).order((u) => u.id).all();
    expect(shape(users)).toEqual(shape(expected));
    expect(byId(users[0]!.paymentMethods)).toEqual([1, 2, 3]);
    expect(users[0]!.profile!.bio).toBe("hi");
    expect(users[1]!.profile).toBeUndefined();
    expect(users[1]!.paymentMethods.map((pm) => pm.charges.length)).toEqual([0]);
  });

  test("a three-level chain loads through a shared belongsTo", async () => {
    const tree = { paymentMethod: { user: { profile: {} } } };
    const expected = await Charge.on(oracle()).includes(tree).order((c) => c.id).all();
    const charges = await Charge.on(lowered()).includes(tree).order((c) => c.id).all();
    expect(shape(charges)).toEqual(shape(expected));
    expect(charges.map((c) => c.paymentMethod.user.profile!.bio)).toEqual(["hi", "hi", "hi"]);
  });

  test("a belongsTo child shared by several parents is one row object", async () => {
    const rows = await Statements.select(lowered(), {
      type: "select",
      model: "Charge",
      table: "charges",
      conditions: [],
      order: [{ operand: { column: "id" }, direction: "asc" }],
      includes: [
        {
          key: "paymentMethod",
          kind: "belongsTo",
          model: "PaymentMethod",
          table: "payment_methods",
          foreignKey: "payment_method_id",
          scope: null,
          conditions: [],
          children: [],
        },
      ],
    });
    expect(rows[0]!["paymentMethod"]).toBe(rows[1]!["paymentMethod"]);
    expect((rows[2]!["paymentMethod"] as { id: number }).id).toBe(3);
    // and one record at the surface (immutable-records.md: records are
    // shared per adapter row object within a load)
    const charges = await Charge.on(lowered())
      .includes({ paymentMethod: {} })
      .order((c) => c.id)
      .all();
    expect(charges[0]!.paymentMethod).toBe(charges[1]!.paymentMethod);
  });

  test("a scoped node serves the scope the oracle serves", async () => {
    const tree = { paymentMethods: PaymentMethod.scopes.cards };
    const expected = (await User.on(oracle()).includes(tree).find(1))!;
    const user = (await User.on(lowered()).includes(tree).find(1))!;
    expect(byId(user.paymentMethods.cards())).toEqual(byId(expected.paymentMethods.cards()));
    expect(byId(user.paymentMethods.cards())).toEqual([1, 2]);
  });

  test("a multi-hop through association loads distinct targets", async () => {
    const tree = { organizations: {}, features: {} };
    const expected = (await User.on(oracle()).includes(tree).find(1))!;
    const user = (await User.on(lowered()).includes(tree).find(1))!;
    expect(byId(user.organizations)).toEqual(byId(expected.organizations));
    expect(byId(user.organizations)).toEqual([1, 2]);
    expect(byId(user.features)).toEqual([1, 2]);
  });

  test("nested annotations ride the child statement", async () => {
    const tree = {
      paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
    };
    const expected = (await User.on(oracle()).includes(tree).find(1))!;
    const user = (await User.on(lowered()).includes(tree).find(1))!;
    const pairs = (u: typeof user) =>
      u.paymentMethods.map((pm) => [pm.id, pm.n]).sort((a, b) => a[0]! - b[0]!);
    expect(pairs(user)).toEqual(pairs(expected));
    expect(pairs(user)).toEqual([
      [1, 2],
      [2, 0],
      [3, 1],
    ]);
  });

  test("null and dangling foreign keys attach nothing, like the oracle", async () => {
    const run = async (adapter: FakeAdapter) => {
      const items = await Item.on(adapter).includes({ tag: {} }).order((i) => i.id).all();
      const tags = await Tag.on(adapter).includes({ items: {} }).order((t) => t.id).all();
      return {
        items: items.map((item) => [item.id, item.tag?.id ?? null]),
        tags: tags.map((tag) => [tag.id, byId(tag.items)]),
      };
    };
    expect(await run(tagLowered())).toEqual(await run(tagOracle()));
    expect(await run(tagLowered())).toEqual({
      items: [
        [1, 1],
        [2, null],
        [3, null],
      ],
      tags: [
        [1, [1]],
        [2, []],
      ],
    });
  });

  test("a level whose foreign keys are all null runs no child statement", async () => {
    const adapter = tagLowered();
    const items = await Item.on(adapter).where({ id: 2 }).includes({ tag: {} }).all();
    expect(items[0]!.tag ?? null).toBeNull();
    expect(adapter.selects().map((q) => q.table)).toEqual(["items"]);
  });

  test("an empty parent level runs no child statement", async () => {
    const adapter = lowered();
    const users = await User.on(adapter).where({ id: 99 }).includes({ paymentMethods: {} }).all();
    expect(users).toEqual([]);
    expect(adapter.selects().map((q) => q.table)).toEqual(["users"]);
  });

  test("child statements re-enter the stack carrying the next level's tree", async () => {
    const log: Query.Select[] = [];
    const adapter = lowered([recorder(log), lowerIncludes()]);
    await User.on(adapter).includes({ paymentMethods: { charges: {} }, profile: {} }).all();
    expect(log.map((q) => [q.table, q.includes.map((node) => node.key)])).toEqual([
      ["users", ["paymentMethods", "profile"]],
      ["payment_methods", ["charges"]],
      ["charges", []],
      ["profiles", []],
    ]);
    expect(log[1]!.conditions).toEqual([
      { operand: { column: "user_id" }, op: "in", value: [1, 2] },
    ]);
    expect(log[2]!.conditions).toEqual([
      { operand: { column: "payment_method_id" }, op: "in", value: [1, 2, 3, 4] },
    ]);
    // The adapter itself only ever sees flat statements.
    expect(adapter.selects().every((q) => q.includes.length === 0)).toBe(true);
  });

  test("the adapter's own rows are never mutated", async () => {
    // Rows handed back through the stack belong to whoever holds them: the
    // plugin attaches in place and lower-projection annotates in place, so
    // an adapter hands out fresh objects (driver rows are; the fake copies
    // on its flat path). Every seeded table reads back exactly as seeded.
    const adapter = lowered([lowerProjection(), lowerIncludes()]);
    await User.on(adapter)
      .includes({
        profile: {},
        paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ k: pm.kind })),
      })
      .all();
    expect(adapter.tables).toEqual(seed());
  });
});

// The three storage layouts: columns on Note (tests/helpers/models.ts),
// delimited and json from tests/helpers/polymorphic.ts, with its bigint
// ledger behind the json layout.
const polyOracle = () => new FakeAdapter(polymorphicSeed(), { models: polymorphicModels });
const polyLowered = (plugins: readonly Adapter.PluginEntry[] = [lowerIncludes()]) =>
  new FakeAdapter(polymorphicSeed(), { models: polymorphicModels, plugins });

describe("lower-includes: polymorphic belongsTo", () => {
  test("the columns layout fans out one statement per target", async () => {
    const log: Query.Select[] = [];
    const adapter = lowered([recorder(log), lowerIncludes()]);
    const expected = await Note.on(oracle()).includes({ subject: {} }).order((n) => n.id).all();
    const notes = await Note.on(adapter).includes({ subject: {} }).order((n) => n.id).all();
    expect(shape(notes)).toEqual(shape(expected));
    expect(notes[0]!.subject).toBeInstanceOf(User);
    expect(notes[1]!.subject).toBeInstanceOf(PaymentMethod);
    expect(notes[4]!.subject).toBeUndefined();
    expect(log.slice(1).map((q) => [q.table, q.conditions])).toEqual([
      ["users", [{ operand: { column: "id" }, op: "in", value: [1, 2] }]],
      ["payment_methods", [{ operand: { column: "id" }, op: "in", value: [1] }]],
    ]);
  });

  test("delimited and json layouts restore each target's native id", async () => {
    const log: Query.Select[] = [];
    const adapter = polyLowered([recorder(log), lowerIncludes()]);
    const expected = await Sticker.on(polyOracle()).includes({ subject: {} }).find(1, 3, 4);
    const stickers = await Sticker.on(adapter).includes({ subject: {} }).find(1, 3, 4);
    expect(shape(stickers)).toEqual(shape(expected));
    expect(stickers[0]!.subject).toBeInstanceOf(Owner);
    expect(stickers[1]!.subject).toBeInstanceOf(Widget);
    expect(stickers[2]!.subject).toBeUndefined();
    // "Owner:1" became the number 1; "Widget:w-1" kept its string id
    expect(log.slice(1).map((q) => [q.table, q.conditions])).toEqual([
      ["owners", [{ operand: { column: "id" }, op: "in", value: [1] }]],
      ["widgets", [{ operand: { column: "id" }, op: "in", value: ["w-1"] }]],
    ]);
    const badges = await Badge.on(polyLowered()).includes({ subject: {} }).order((b) => b.id).all();
    expect(badges[0]!.subject).toBeInstanceOf(Owner);
    expect(badges[1]!.subject).toBeInstanceOf(Widget);
    expect(badges[2]!.subject).toBeUndefined();
  });

  test("a json-layout table with a bigint target and an int target restores each id by its target's kind", async () => {
    const log: Query.Select[] = [];
    const adapter = polyLowered([recorder(log), lowerIncludes()]);
    const [gold, silver] = await BigBadge.on(adapter).includes({ subject: {} }).find(1, 2);
    expect(gold!.subject).toBeInstanceOf(Ledger);
    expect(gold!.subject!.id).toBe(9007199254740993n);
    expect(silver!.subject).toBeInstanceOf(Owner);
    expect(silver!.subject!.id).toBe(1);
    // one lookup per target, each keyed by the id the target's own kind restored
    expect(log.slice(1).map((q) => [q.table, q.conditions])).toEqual([
      ["ledgers", [{ operand: { column: "id" }, op: "in", value: [9007199254740993n] }]],
      ["owners", [{ operand: { column: "id" }, op: "in", value: [1] }]],
    ]);
  });

  test("a type no target claims rejects as a decode failure, like the oracle", async () => {
    // The plugin attaches null and runs no child statement; the record
    // layer rejects the row with DecodeFailed on both sides, the same way
    // the lazy read does (a stored type the program no longer declares).
    const ghost = () => ({
      ...seed(),
      notes: [{ id: 9, subject_type: "Ghost", subject_id: 1, body: "haunted" }],
    });
    // one run each: an EffectPromise re-runs its statement per await
    const outcome = (adapter: FakeAdapter) =>
      Note.on(adapter)
        .includes({ subject: {} })
        .find(9)
        .then(
          () => "resolved",
          (error: unknown) => error,
        );
    const expected = await outcome(new FakeAdapter(ghost(), { models }));
    expect(expected).toMatchObject({ _tag: "DecodeFailed", model: "Note" });
    expect(String((expected as Error).message)).toMatch(
      /Unknown polymorphic type "Ghost" for "subject" on Note/,
    );
    const adapter = new FakeAdapter(ghost(), { models, plugins: [lowerIncludes()] });
    const actual = await outcome(adapter);
    expect(actual).toMatchObject({ _tag: "DecodeFailed", model: "Note" });
    expect((actual as Error).message).toBe((expected as Error).message);
    expect(adapter.selects().map((q) => q.table)).toEqual(["notes"]);
  });

  test("a malformed stored ref is a decode failure on the row's model, like the oracle", async () => {
    // The fan-out reads the parent's own ref, so the plugin raises the
    // failure through the Effect lane (typed, never a rejection for the
    // adapter's classifier to misread as a database error). The has side
    // batches by `ref IN (owner refs)`, false for a value that is not a
    // ref, so a malformed child is never selected, as in SQL.
    const corrupt = () => ({
      ...polymorphicSeed(),
      stickers: [{ id: 9, subject_ref: "garbage", label: "x" }],
      badges: [{ id: 9, subject_ref: "not json", label: "x" }],
    });
    const outcome = (read: PromiseLike<unknown>) =>
      read.then(
        () => "resolved",
        (error: unknown) => error,
      );
    for (const plugins of [undefined, [lowerIncludes()]]) {
      const adapter = new FakeAdapter(corrupt(), { models: polymorphicModels, plugins });
      expect(await outcome(Sticker.on(adapter).includes({ subject: {} }).find(9))).toMatchObject({
        _tag: "DecodeFailed",
        model: "Sticker",
        cause: { _tag: "MalformedPolymorphicRef", layout: "delimited", value: "garbage" },
      });
      const owner = (await Owner.on(adapter).includes({ badges: {} }).find(1))!;
      expect(owner.badges).toEqual([]);
    }
  });

  test("a ref whose id cannot be read is a decode failure on the row's model, like the oracle", async () => {
    // Beyond the shape, the id must read as the target's id kind: a bigint
    // target refuses text that is not an integer, a number target refuses
    // what would become NaN (and silently match nothing).
    const corrupt = () => ({
      ...polymorphicSeed(),
      big_badges: [{ id: 3, subject_ref: '{"id":"12x","type":"Ledger"}', label: "bad" }],
      badges: [{ id: 9, subject_ref: '{"id":"abc","type":"Owner"}', label: "bad" }],
    });
    const outcome = (read: PromiseLike<unknown>) =>
      read.then(
        () => "resolved",
        (error: unknown) => error,
      );
    for (const plugins of [undefined, [lowerIncludes()]]) {
      const adapter = new FakeAdapter(corrupt(), { models: polymorphicModels, plugins });
      expect(await outcome(BigBadge.on(adapter).includes({ subject: {} }).find(3))).toMatchObject({
        _tag: "DecodeFailed",
        model: "BigBadge",
        cause: { _tag: "UnreadablePolymorphicId", idKind: "bigint", id: "12x" },
      });
      expect(await outcome(Badge.on(adapter).includes({ subject: {} }).find(9))).toMatchObject({
        _tag: "DecodeFailed",
        model: "Badge",
        cause: { _tag: "UnreadablePolymorphicId", idKind: "number", id: "abc" },
      });
    }
  });

  test("a child attached under a parent with no reference is an adapter defect", async () => {
    // The record layer trusts the adapter's rows; a child under a key whose
    // ref is absent is a contract violation (an adapter bug, a wire payload
    // with the ref stripped), surfaced rather than dropped.
    const planted: Adapter.Plugin = {
      name: "test.planted",
      execute: Adapter.middleware((request, next, context) =>
        request.kind === "select" && request.query.table === "notes"
          ? Effect.map(next(request), (rows) =>
              (rows as Adapter.Row[]).map((row) => ({ ...row, subject: { id: 1, email: "a@x.com", role: "admin" } })),
            )
          : next(request)),
    };
    const adapter = new FakeAdapter(seed(), { models, plugins: [planted, lowerIncludes()] });
    await expect(Note.on(adapter).includes({ subject: {} }).find(5)).rejects.toThrow(
      /attached under "subject" on Note.*no polymorphic reference/s,
    );
  });

  test("an inner decode failure survives a promise-style outer plugin unchanged", async () => {
    // The plugin raises DecodeFailed inside the stack (a malformed ref on
    // the fan-out); the outer plugin awaits `next` and rethrows it as a
    // rejection. `Execute.lift` recognizes the stack's own failure and
    // passes it through: the adapter's classifier (QueryFailed here, an
    // SqlError on kysely) never sees it, and the message is wrapped once.
    const awaiting: Adapter.Plugin = {
      name: "test.awaiting",
      execute: Adapter.middleware(async (request, next) => await next(request)),
    };
    const corrupt = () => ({
      ...polymorphicSeed(),
      stickers: [{ id: 9, subject_ref: "garbage", label: "x" }],
    });
    const adapter = new FakeAdapter(corrupt(), { models: polymorphicModels, plugins: [awaiting, lowerIncludes()] });
    const error = await Sticker.on(adapter)
      .includes({ subject: {} })
      .find(9)
      .then(
        () => "resolved",
        (e: unknown) => e as Error,
      );
    expect(error).toMatchObject({
      _tag: "DecodeFailed",
      model: "Sticker",
      cause: { _tag: "MalformedPolymorphicRef", value: "garbage" },
    });
    expect((error as Error).message.match(/failed to decode/g)).toHaveLength(1);
  });

  test("a polymorphic node at a second level fans out under the child statement", async () => {
    const log: Query.Select[] = [];
    const adapter = polyLowered([recorder(log), lowerIncludes()]);
    const tree = { stickers: { subject: {} } };
    const expected = (await Owner.on(polyOracle()).includes(tree).find(1))!;
    const owner = (await Owner.on(adapter).includes(tree).find(1))!;
    expect(owner.toJSON()).toEqual(expected.toJSON());
    expect(owner.stickers.every((s) => s.subject instanceof Owner)).toBe(true);
    expect(owner.stickers.map((s) => s.subject!.id)).toEqual([1, 1]);
    // the target lookup ran inside the re-entered stickers statement
    expect(log.map((q) => q.table)).toEqual(["owners", "stickers", "owners"]);
  });

  test("via nodes batch by whole refs on both single-column layouts", async () => {
    const log: Query.Select[] = [];
    const adapter = polyLowered([recorder(log), lowerIncludes()]);
    const tree = { stickers: {}, badges: {} };
    const expected = (await Owner.on(polyOracle()).includes(tree).find(1))!;
    const owner = (await Owner.on(adapter).includes(tree).find(1))!;
    expect(byId(owner.stickers)).toEqual(byId(expected.stickers));
    expect(byId(owner.stickers)).toEqual([1, 2]);
    expect(owner.badges.map((b) => b.label)).toEqual(["gold"]);
    // the batching condition carries wire-form refs: delimited text, then
    // canonical json text
    expect(log.find((q) => q.table === "stickers")!.conditions).toContainEqual({
      operand: { column: "subject_ref" },
      op: "in",
      value: ["Owner:1"],
    });
    expect(log.find((q) => q.table === "badges")!.conditions).toContainEqual({
      operand: { column: "subject_ref" },
      op: "in",
      value: ['{"id":1,"type":"Owner"}'],
    });
  });
});

describe("lower-includes: aggregate nodes", () => {
  test("every aggregate node of a level rides one projection statement", async () => {
    const log: Query.Select[] = [];
    const adapter = lowered([recorder(log), lowerIncludes()]);
    const tree = {
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => [p.count(), p.cards().count()]),
    };
    const expected = await User.on(oracle()).includes(tree).order((u) => u.id).all();
    const users = await User.on(adapter).includes(tree).order((u) => u.id).all();
    const counts = (us: typeof users) =>
      us.map((u) => [u.paymentMethods.count(), u.paymentMethods.cards().count()]);
    expect(counts(users)).toEqual(counts(expected));
    expect(counts(users)).toEqual([
      [3, 2],
      [1, 0],
    ]);
    // rung 1: both nodes in the one statement, the id first
    const projected = log.filter((q) => q.projection !== undefined);
    expect(projected).toHaveLength(1);
    expect(projected[0]!.table).toBe("users");
    expect(projected[0]!.model).toBe("User");
    expect(projected[0]!.conditions).toEqual([
      { operand: { column: "id" }, op: "in", value: [1, 2] },
    ]);
    const entries = projected[0]!.projection!.entries;
    expect(entries).toHaveLength(3);
    expect(entries[0]!.value).toEqual({ column: "id" });
    expect(entries.slice(1).every((entry) => "scalar" in entry.value)).toBe(true);
    // the record nodes of the level ran first, then the aggregate statement
    expect(log.map((q) => q.table)).toEqual(["users", "users"]);
  });

  test("aggregates nest under record branches; empty sets follow SQL", async () => {
    const tree = {
      paymentMethods: { charges: Preload.aggregate(Charge, (c) => c.sum((x) => x.amount)) },
    };
    const expected = (await User.on(oracle()).includes(tree).find(1))!;
    const user = (await User.on(lowered()).includes(tree).find(1))!;
    const sums = (u: typeof user) =>
      [...u.paymentMethods]
        .sort((a, b) => a.id - b.id)
        .map((pm) => pm.charges.sum((c) => c.amount));
    expect(sums(user)).toEqual(sums(expected));
    expect(sums(user)).toEqual([150, null, 25]);
  });

  test("a level mixing record and aggregate nodes attaches both", async () => {
    const tree = {
      profile: {},
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
    };
    const expected = await User.on(oracle()).includes(tree).order((u) => u.id).all();
    const users = await User.on(lowered()).includes(tree).order((u) => u.id).all();
    const view = (us: typeof users) =>
      us.map((u) => [u.id, u.profile?.bio ?? null, u.paymentMethods.count()]);
    expect(view(users)).toEqual(view(expected));
    expect(view(users)).toEqual([
      [1, "hi", 3],
      [2, null, 1],
    ]);
  });

  test("aggregate nodes of one level that disagree on the parent table are refused", async () => {
    // Core builds every node of a level over the enclosing table; a
    // hand-built or wire-rehydrated tree that does not is refused by name
    // rather than computed against the first node's table, and before any
    // round trip (the lowering plugins' discipline), at any depth.
    const adapter = lowered();
    const scalar = (parentTable: string): Query.Scalar => ({
      model: "PaymentMethod",
      table: "payment_methods",
      select: { agg: "count" },
      conditions: [
        { operand: { column: "user_id" }, op: "eq", outerColumn: "id", outerTable: parentTable },
      ],
    });
    await expect(
      Statements.select(adapter, {
        type: "select",
        model: "User",
        table: "users",
        conditions: [],
        order: [],
        includes: [
          {
            key: "profile",
            kind: "hasOne",
            model: "Profile",
            table: "profiles",
            foreignKey: "user_id",
            scope: null,
            conditions: [],
            children: [
              { key: "a", kind: "aggregate", alias: "$agg:a", parentTable: "profiles", scalar: scalar("profiles") },
              { key: "b", kind: "aggregate", alias: "$agg:b", parentTable: "users", scalar: scalar("users") },
            ],
          },
        ],
      }),
    ).rejects.toThrow(/lower-includes:.*parentTable/s);
    expect(adapter.selects()).toEqual([]);
  });

  test("an include node of an unknown kind is refused before any round trip, at any depth", async () => {
    // The adapter contract: run every node kind you receive or throw. A kind
    // this plugin does not know must never run as a has node.
    const unknown = {
      key: "later",
      kind: "aKindAddedLater",
      model: "Charge",
      table: "charges",
      foreignKey: "payment_method_id",
      scope: null,
      conditions: [],
      children: [],
    } as unknown as Query.IncludeNode;
    const nested: Query.IncludeNode = {
      key: "paymentMethods",
      kind: "hasMany",
      model: "PaymentMethod",
      table: "payment_methods",
      foreignKey: "user_id",
      scope: null,
      conditions: [],
      children: [unknown],
    };
    for (const includes of [[unknown], [nested]]) {
      const adapter = lowered();
      await expect(
        Statements.select(adapter, {
          type: "select",
          model: "User",
          table: "users",
          conditions: [],
          order: [],
          includes,
        }),
      ).rejects.toThrow(/lower-includes:.*"later".*"aKindAddedLater"/s);
      expect(adapter.selects()).toEqual([]);
    }
  });

  test("outside lower-scalar-aggregates, a stripped adapter loads what the cure alone refuses", async () => {
    const stripped = (plugins: readonly Adapter.PluginEntry[]) =>
      new FakeAdapter(seed(), { models, capabilities: { scalarSubqueries: false }, plugins });
    const tree = { paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()) };
    await expect(
      User.on(stripped([lowerScalarAggregates()])).includes(tree).all(),
    ).rejects.toThrow(/include node carries an association scalar/);
    const users = await User.on(stripped([lowerIncludes(), lowerScalarAggregates()]))
      .includes(tree)
      .order((u) => u.id)
      .all();
    expect(users.map((u) => u.paymentMethods.count())).toEqual([3, 1]);
  });
});

describe("lower-includes inside lower-projection", () => {
  const stack = () => lowered([lowerProjection(), lowerIncludes()]);

  test("nested column annotations map onto the nested rows", async () => {
    const tree = { paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ k: pm.kind })) };
    const expected = (await User.on(oracle()).includes(tree).find(1))!;
    const user = (await User.on(stack()).includes(tree).find(1))!;
    const pairs = (u: typeof user) =>
      u.paymentMethods.map((pm) => [pm.id, pm.k] as const).sort((a, b) => a[0] - b[0]);
    expect(pairs(user)).toEqual(pairs(expected));
    expect(pairs(user)).toEqual([
      [1, "card"],
      [2, "card"],
      [3, "bank"],
    ]);
  });

  test("a shared belongsTo child is annotated once", async () => {
    let evaluations = 0;
    const counted = Derivation.define("test.counted", Column.Int32)<Record<string, never>>(
      (value) => {
        evaluations += 1;
        return value;
      },
    ).output(Column.Int32);
    const charges = await Charge.on(stack())
      .includes({
        paymentMethod: Preload.annotate(PaymentMethod, (pm) => ({ c: counted(pm.chargesCount) })),
      })
      .order((c) => c.id)
      .all();
    expect(charges.map((c) => c.paymentMethod.c)).toEqual([10, 10, 2]);
    // charges 1 and 2 share payment method 1: one object, evaluated once
    expect(evaluations).toBe(2);
  });

  test("an aggregate node under an outer lower-projection refuses by name", async () => {
    // lower-projection cannot recompute a scalar from fetched rows, and the
    // level's aggregate statement is a scalar projection. The partial-cure
    // rule applies: loud, never silently undefined. Mount
    // lower-scalar-aggregates outermost to cure it, or leave
    // lower-projection off an adapter that projects natively.
    await expect(
      User.on(stack())
        .includes({ paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()) })
        .all(),
    ).rejects.toThrow(/lower-projection:.*scalar/s);
  });
});
