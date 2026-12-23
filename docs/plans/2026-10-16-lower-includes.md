# Lower Includes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** approved 2026-10-17 for inline execution in a fresh session. Rulings settled with the user, folded into the tasks below: the design doc moves to `docs/implemented/` and the ladder splits into `docs/exploration/include-collapse-ladder.md` (Task 6); the single-column polymorphic fixtures move to a shared helper (Task 2); an aggregate node under an outer `lower-projection` refuses by name and that is accepted (Task 4); within a level, record and polymorphic nodes run first and the aggregate statement after them. Baseline 1215 tests (immutable records built 2026-10-17, uncommitted). Never commit; the user commits after each task.

**Execution note (this repo's standing preference, CLAUDE.md):** execute inline, one accumulating context, with an authorship-blind `/code-review` over the diff after Task 4 (the plugin is complete) and after Task 5 (kysely switches to it), plus a final full-diff review after Task 6. Subagent-driven execution is reserved for work that would rot one context; six coupled tasks over one module do not.

**Goal:** Ship the reference include plan as the statement middleware plugin `@repo/orm/plugins/lower-includes`, mount it in the kysely adapter's default set, and delete kysely's private include walk, so every SQL adapter gets the batched per-node plan (polymorphic parsing, `via` refs, id restoration, rung 1 aggregate merging) by mounting one plugin.

**Architecture:** `lowerIncludes()` is an `Adapter.Plugin` on the `lower-uncorrelated-subqueries` shape: a synchronous pass-through decision, an async lowering path. A select carrying an include tree runs its root through `next` with the tree stripped, then the plugin attaches each node from side statements sent through `context.run` (full stack re-entry: the next level lowers there, gates run again, outer plugins observe every round trip). Record nodes batch by `fk IN (parent ids)` or `id IN (distinct fks)`, polymorphic nodes fan out one statement per target, and every aggregate node at a level folds into one projection statement. FakeAdapter keeps its in-memory walk and never mounts the plugin: it is the oracle the plan is checked against.

**Tech Stack:** TypeScript 6, effect v4 (`Orm.EffectPromise` dual values through `context.run`), vitest, PGlite for the kysely integration suite, tsdown subpath entries.

**Spec:** `docs/designing/include-execution.md`, sections "The reference plan as a plugin" and "Implementation (for a build session)". Task 6 moves the doc to `docs/implemented/include-execution.md` and splits the ladder (rungs 2 and 3, unscheduled, low priority) into `docs/exploration/include-collapse-ladder.md`.

## Global Constraints

- Never commit. The user commits; every task ends with a "stop for the user to commit" step. The one staging action in this plan is the `git mv` of the design doc in Task 6.
- Writing style (memory `writing-style.md`): no em dashes, no all-caps emphasis, plain voice, in code comments, docs, and test names alike.
- Only properly formed tests live in the repo (memory `scratch-tests-not-in-codebase.md`).
- Plugins are isomorphic like core: nothing Node-only in `src/plugins/lower-includes.ts`; imports are `Adapter`, `Polymorphic`, `Query` from `src/query/` only.
- The plugin never mutates an adapter's rows: every row it attaches to is a copy of what `next` or `context.run` returned.
- `includes` is not a capability flag. An adapter that neither nests nor mounts the plugin throws `Adapter.Refusal` on a non-empty tree.
- Round-trip counts are never part of the contract; the tests that pin them are adapter-local (`adapter.calls`, `capturedSql`) and say so.
- Baseline: 1215 tests pass, `pnpm typecheck` clean (effect-first rework and immutable records uncommitted on master's working tree). `pnpm lint` cannot run (no eslint config, pre-existing).
- Immutable records (`docs/implemented/immutable-records.md`, built 2026-10-17) share one record per adapter row object within a load, and FakeAdapter now shares one attached object per (include node, matched table row) across a select. The oracle therefore already pins row sharing, and a shared belongsTo child is one record at the surface on both sides.
- Line numbers below were checked against the working tree on 2026-10-17. Re-read a region before editing it; the user edits between tasks.
- `noUncheckedIndexedAccess` is on: index reads need `!` or a guard.

## Review Focus

1. A has-side child row whose foreign key is NULL attaches to no parent, and a parent level whose foreign keys are all NULL issues no child statement. Pinned in Task 1 (the `Tag`/`Item` fixture).
2. A belongsTo whose child row no longer exists (a dangling foreign key) leaves the parent's association null and never throws. Pinned in Task 1.
3. A polymorphic ref whose type no declared target claims stays null at the row level and the read rejects with the same message on the plugin and on the oracle. Pinned in Task 2.
4. A three-level chain through a belongsTo shared by several parents loads the shared child's own children once and exposes them under every parent. Pinned in Task 1.
5. A bigint id travelling through a single-column polymorphic layout is restored to a bigint before the child statement and matches the fetched row. Pinned in Task 2 (the `Ledger`/`BigBadge` fixture).

---

### Task 1: The plugin module with record nodes

**Files:**
- Create: `src/plugins/lower-includes.ts`
- Modify: `package.json:42-45` (add the subpath export beside `lower-composite-comparisons`)
- Modify: `tsdown.config.ts:25` (add the entry)
- Test: `tests/runtime/include-plugins.test.ts` (new)

**Interfaces:**
- Consumes: `Adapter.Plugin`, `Adapter.Context` (`run`, `adapter`, `signal`), `Adapter.Execute`, `Adapter.Row`, `Adapter.Refusal` (`src/query/Adapter.ts:211-335`); `Query.Select`, `Query.IncludeNode`, `Query.Condition` (`src/query/Query.ts:290-440`); `Polymorphic.key`, `Polymorphic.refValue` (`src/query/Polymorphic.ts`).
- Produces: `lowerIncludes(): Adapter.Plugin` with `name: "lower-includes"` and no `capabilities`. Internal functions later tasks replace or extend: `attachLevel(run, fetched, model, nodes)`, `attachBelongsTo(run, rows, node)`, `attachHas(run, rows, node)`, `childStatement(node, batch)`, `distinct(values)`, `select(run, query)`. Until Tasks 2 and 3 land, `attachLevel` throws `Adapter.Refusal` for `polymorphicBelongsTo` and `aggregate` nodes (execute or throw, never skip).

- [ ] **Step 1: Write the failing tests**

Create `tests/runtime/include-plugins.test.ts`:

```ts
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import type Adapter from "../../src/query/Adapter.js";
import type Query from "../../src/query/Query.js";
import { lowerIncludes } from "../../src/plugins/lower-includes.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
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
  execute: ((
    request: Adapter.Request,
    next: (request: Adapter.Request) => Adapter.Outcome<unknown>,
  ) => {
    if (request.kind === "select") log.push(request.query);
    return next(request);
  }) as Adapter.Plugin["execute"],
});

// A nullable foreign key: null and dangling references on both sides.
class Tag extends Model.define("Tag", "tags", {
  id: Column.Int32,
  name: Column.String,
}).base() {
  items = Association.hasMany(Item);
}

class Item extends Model.define("Item", "items", {
  id: Column.Int32,
  tagId: Column.Nullable(Column.Int32.pipe(Column.tag(() => Tag))),
  label: Column.String,
}).base() {
  tag = Association.belongsTo(Tag);
}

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
    const adapter = lowered();
    await User.on(adapter).includes({ profile: {}, paymentMethods: {} }).all();
    for (const row of adapter.tables["users"]!) {
      expect("profile" in row).toBe(false);
      expect("paymentMethods" in row).toBe(false);
    }
  });
});
```

- [ ] **Step 2: Run the file to verify it fails**

Run: `pnpm vitest run tests/runtime/include-plugins.test.ts`
Expected: FAIL, the module `src/plugins/lower-includes.ts` does not exist.

- [ ] **Step 3: Write the plugin with record nodes**

Create `src/plugins/lower-includes.ts`:

```ts
import Adapter from "../query/Adapter.js";
import Polymorphic from "../query/Polymorphic.js";
import type Query from "../query/Query.js";

// The reference include plan as statement middleware (`Adapter.Plugin`):
// the per-node batched walk every SQL adapter would otherwise write for
// itself (include-execution.md "The reference plan as a plugin"). A select
// carrying an include tree arrives; the root runs with the tree stripped,
// then one child statement per record node (`fk IN (parent ids)`, or
// `id IN (distinct fks)` for belongsTo), one per polymorphic target, and
// one projection statement per level holding every aggregate node at that
// level (rung 1). Child statements go through `context.run`, so they
// re-enter the full stack: the next level lowers there, gates run again,
// outer plugins observe every round trip, and the other lowering plugins
// cure what the child statements carry. Rows are copied before anything
// attaches to them; an adapter's own rows are never mutated. The in-memory
// FakeAdapter keeps its own walk and never mounts this plugin: it is the
// oracle the plan is checked against.

const NAME = "lower-includes";

type Row = { [key: string]: unknown };
type Next = (request: Adapter.Request) => Adapter.Outcome<unknown>;
type RecordNode = Extract<Query.IncludeNode, { kind: "hasMany" | "hasOne" | "belongsTo" }>;

const present = (value: unknown): boolean => value !== null && value !== undefined;

const distinct = (values: readonly unknown[]): unknown[] => [...new Set(values.filter(present))];

const select = (run: Adapter.Execute, query: Query.Select) => run({ kind: "select", query });

/** The child statement of a record node: the node's own conditions plus
 * the batching condition, its children as the next level's tree, and its
 * annotations at root level (where the adapter, or lower-projection,
 * handles them as a root list). `scope` is dropped: the IR documents that
 * the equivalent row filter is always in `conditions`. */
const childStatement = (node: RecordNode, batch: Query.Condition): Query.Select => ({
  type: "select",
  model: node.model,
  table: node.table,
  conditions: [...node.conditions, batch],
  order: [],
  includes: node.children,
  ...(node.annotations !== undefined ? { annotations: node.annotations } : {}),
});

const attachBelongsTo = async (
  run: Adapter.Execute,
  rows: Row[],
  node: RecordNode,
): Promise<void> => {
  const keys = distinct(rows.map((row) => row[node.foreignKey]));
  const children =
    keys.length === 0
      ? []
      : await select(
          run,
          childStatement(node, { operand: { column: "id" }, op: "in", value: keys }),
        );
  // One child object per id, shared by every parent that references it.
  const byId = new Map<unknown, Adapter.Row>(
    children.map((child) => [child["id"], child] as const),
  );
  for (const row of rows) row[node.key] = byId.get(row[node.foreignKey]) ?? null;
};

const attachHas = async (run: Adapter.Execute, rows: Row[], node: RecordNode): Promise<void> => {
  // With `via` (a single-column polymorphic member on the target) the join
  // values are whole refs computed from the owner's type and id, in wire
  // form (canonical json text for the json layout); plain ids otherwise.
  // Grouping keys go through Polymorphic.key so json refs collide by value,
  // matching jsonb equality.
  const via = node.via;
  const parentKey = (row: Row): unknown => {
    const id = row["id"];
    if (!present(id)) return undefined;
    return via ? Polymorphic.key(via.ref, Polymorphic.refValue(via.ref, via.type, id)) : id;
  };
  const childKey = (child: Adapter.Row): unknown =>
    via ? Polymorphic.key(via.ref, child[node.foreignKey]) : child[node.foreignKey];
  const values = distinct(rows.map((row) => row["id"])).map((id) =>
    via ? Polymorphic.refValue(via.ref, via.type, id) : id,
  );
  const children =
    values.length === 0
      ? []
      : await select(
          run,
          childStatement(node, { operand: { column: node.foreignKey }, op: "in", value: values }),
        );
  const grouped = new Map<unknown, Adapter.Row[]>();
  for (const child of children) {
    const key = childKey(child);
    const group = grouped.get(key);
    if (group) group.push(child);
    else grouped.set(key, [child]);
  }
  for (const row of rows) {
    const mine = grouped.get(parentKey(row)) ?? [];
    row[node.key] = node.kind === "hasMany" ? mine : (mine[0] ?? null);
  }
};

/** One level: the rows an adapter returned for a statement, copied, with
 * every node of the tree attached. Nodes run one by one in node order, so
 * adapter call logs stay deterministic (sibling nodes are independent and
 * could run concurrently later). An empty level runs no side statement. */
const attachLevel = async (
  run: Adapter.Execute,
  fetched: readonly Adapter.Row[],
  model: string,
  nodes: readonly Query.IncludeNode[],
): Promise<readonly Adapter.Row[]> => {
  const rows: Row[] = fetched.map((row) => ({ ...row }));
  if (rows.length === 0) return rows;
  for (const node of nodes) {
    if (node.kind === "aggregate" || node.kind === "polymorphicBelongsTo")
      throw new Adapter.Refusal(`${NAME}: ${node.kind} nodes are not lowered yet.`);
    if (node.kind === "belongsTo") await attachBelongsTo(run, rows, node);
    else await attachHas(run, rows, node);
  }
  void model;
  return rows;
};

const lower = async (
  query: Query.Select,
  next: Next,
  run: Adapter.Execute,
): Promise<readonly Adapter.Row[]> => {
  const rows = (await next({ kind: "select", query: { ...query, includes: [] } })) as readonly Adapter.Row[];
  return attachLevel(run, rows, query.model, query.includes);
};

/** The pass-through decision is synchronous, so an untouched statement
 * hands the dual value straight back (the hop stays on the calling
 * fiber); only a select carrying a tree awaits. A statement with
 * `projection` has `includes: []` by the IR's contract and passes through
 * by the same test. */
const execute = (
  request: Adapter.Request,
  next: Next,
  context: Adapter.Context,
): Adapter.Outcome<unknown> =>
  request.kind === "select" && request.query.includes.length > 0
    ? lower(request.query, next, context.run)
    : next(request);

/** Mount on an adapter that cannot nest an include tree itself:
 * `plugins: [lowerIncludes()]`. The kysely adapter carries it in its
 * default set. */
export const lowerIncludes = (): Adapter.Plugin => ({
  name: NAME,
  // Written over the Request union; the cast records that it preserves each
  // request's kind (transform-in-place), which the generic signature
  // promises, the lower-uncorrelated-subqueries precedent.
  execute: ((
    request: Adapter.Request,
    next: Next,
    context: Adapter.Context,
  ) => execute(request, next, context)) as Adapter.Plugin["execute"],
});
```

The `void model;` line and the two-kind refusal are Task 1 scaffolding; Task 3 consumes `model` and Tasks 2 and 3 replace the refusal.

- [ ] **Step 4: Add the subpath export and the build entry**

In `package.json`, after the `./plugins/lower-composite-comparisons` block (line 45) and before `./babel`, add:

```json
    "./plugins/lower-includes": {
      "types": "./dist/plugins/lower-includes.d.mts",
      "import": "./dist/plugins/lower-includes.mjs"
    },
```

In `tsdown.config.ts`, after line 25 (`"./src/plugins/lower-composite-comparisons.ts",`) add `"./src/plugins/lower-includes.ts",` and extend the header comment's list with `lower-includes: the batched include plan`.

- [ ] **Step 5: Run the tests**

Run: `pnpm vitest run tests/runtime/include-plugins.test.ts`
Expected: PASS, 11 tests. If "child statements re-enter the stack" fails only on node order (`profile` before `paymentMethods`), the tree's node order follows the include object's key order; swap the expected rows to match what the IR emits and keep the test.

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 6: Stop for the user to commit**

---

### Task 2: Polymorphic belongsTo nodes

**Files:**
- Modify: `src/plugins/lower-includes.ts` (replace the two-kind refusal's polymorphic arm)
- Create: `tests/helpers/polymorphic.ts` (the single-column layout fixtures, moved out of `tests/runtime/polymorphic-layouts.test.ts:10-77`)
- Modify: `tests/runtime/polymorphic-layouts.test.ts:1-77` (import the fixtures instead of defining them)
- Test: `tests/runtime/include-plugins.test.ts` (append)

**Interfaces:**
- Consumes: `Polymorphic.read(ref, row): Parsed | null`, `Polymorphic.convertId(idKind, id)`, `Polymorphic.Parsed` (`src/query/Polymorphic.ts:8-100`); `attachLevel`, `select`, `Row` from Task 1.
- Produces: `attachPolymorphic(run, rows, node)` for `Extract<Query.IncludeNode, { kind: "polymorphicBelongsTo" }>`; `tests/helpers/polymorphic.ts` exporting `Owner`, `Widget`, `Sticker`, `Badge`, `Ledger`, `BigBadge`, `polymorphicModels`, and `polymorphicSeed()` (owners, widgets, stickers, badges; no ledgers, the bigint describe in polymorphic-layouts.test.ts seeds its own).

- [ ] **Step 1: Extract the layout fixtures into a helper**

Create `tests/helpers/polymorphic.ts` with the six classes and the seed currently at `tests/runtime/polymorphic-layouts.test.ts:10-77`, verbatim apart from the exports and the two renamed values:

```ts
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

// The single-column polymorphic layouts (delimited and json) with their
// has sides, shared by polymorphic-layouts.test.ts and
// include-plugins.test.ts. The columns layout lives on Note in models.ts.

export class Owner extends Model.define("Owner", "owners", {
  id: Column.Int32,
  name: Column.String,
}).base() {
  stickers = Association.hasMany(Sticker, { as: (s) => s.subject });
  badges = Association.hasMany(Badge, { as: (b) => b.subject });
}

export class Widget extends Model.define("Widget", "widgets", {
  id: Column.String, // string ids: the delimited layout must not numify these
  label: Column.String,
}).base() {
  stickers = Association.hasMany(Sticker, { as: (s) => s.subject });
  badges = Association.hasMany(Badge, { as: (b) => b.subject });
}

export class Sticker extends Model.define("Sticker", "stickers", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.delimited()),
  label: Column.String,
})
  .scope({ starred: (q) => q.where((s) => s.label.like("%*%")) })
  .base() {
  subject = Association.belongsTo.polymorphic([Owner, Widget]);
}

export class Badge extends Model.define("Badge", "badges", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.json()),
  label: Column.String,
}).base() {
  subject = Association.belongsTo.polymorphic([Owner, Widget]);
}

export class Ledger extends Model.define("Ledger", "ledgers", {
  id: Column.Int64.bigint,
  name: Column.String,
}).base() {
  badges = Association.hasMany(BigBadge, { as: (b) => b.subject });
}

export class BigBadge extends Model.define("BigBadge", "big_badges", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.json()),
  label: Column.String,
}).base() {
  subject = Association.belongsTo.polymorphic([Ledger, Owner]);
}

export const polymorphicModels = [Owner, Widget, Sticker, Badge, Ledger, BigBadge];

export const polymorphicSeed = () => ({
  owners: [
    { id: 1, name: "a" },
    { id: 2, name: "b" },
  ],
  widgets: [{ id: "w-1", label: "widget one" }],
  stickers: [
    { id: 1, subject_ref: "Owner:1", label: "plain" },
    { id: 2, subject_ref: "Owner:1", label: "starred *" },
    { id: 3, subject_ref: "Widget:w-1", label: "on widget" },
    { id: 4, subject_ref: null, label: "orphan" },
  ],
  badges: [
    { id: 1, subject_ref: '{"id":1,"type":"Owner"}', label: "gold" },
    // stored with another key order: json compares by value, like jsonb
    { id: 2, subject_ref: '{"type": "Widget", "id": "w-1"}', label: "silver" },
    { id: 3, subject_ref: null, label: "unassigned" },
  ],
});
```

Re-read `tests/runtime/polymorphic-layouts.test.ts:10-77` first and carry over any comment or field the current file has that this listing lacks. Then in that file delete lines 10-77 and add the import:

```ts
import {
  Badge,
  BigBadge,
  Ledger,
  Owner,
  Sticker,
  Widget,
  polymorphicSeed as seed,
} from "../helpers/polymorphic.js";
```

The `seed` alias keeps the file's `new FakeAdapter(seed(), ...)` calls as they are. `Model`, `Association`, and `Column` stay imported: the inner describes (line 239 onward) still define local classes. The bigint describe (line 410) keeps its own adapter and seed.

Run: `pnpm vitest run tests/runtime/polymorphic-layouts.test.ts`
Expected: PASS, unchanged test count.

- [ ] **Step 2: Write the failing tests**

Append to `tests/runtime/include-plugins.test.ts`, below the record-node block, with the import `import { Badge, BigBadge, Ledger, Owner, Sticker, Widget, polymorphicModels, polymorphicSeed } from "../helpers/polymorphic.js";` added at the top.

```ts
// The three storage layouts: columns on Note (tests/helpers/models.ts),
// delimited and json from tests/helpers/polymorphic.ts, plus a bigint
// ledger behind the json layout.
const polySeed = () => ({
  ...polymorphicSeed(),
  ledgers: [{ id: 9007199254740993n, name: "big" }],
  big_badges: [{ id: 1, subject_ref: '{"type":"Ledger","id":"9007199254740993"}', label: "huge" }],
});

const polyOracle = () => new FakeAdapter(polySeed(), { models: polymorphicModels });
const polyLowered = (plugins: readonly Adapter.PluginEntry[] = [lowerIncludes()]) =>
  new FakeAdapter(polySeed(), { models: polymorphicModels, plugins });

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

  test("a bigint id through the json layout is restored before the lookup", async () => {
    const log: Query.Select[] = [];
    const adapter = polyLowered([recorder(log), lowerIncludes()]);
    const badge = (await BigBadge.on(adapter).includes({ subject: {} }).find(1))!;
    expect(badge.subject).toBeInstanceOf(Ledger);
    expect((badge.subject as Ledger).id).toBe(9007199254740993n);
    expect(log[1]!.conditions).toEqual([
      { operand: { column: "id" }, op: "in", value: [9007199254740993n] },
    ]);
  });

  test("a type no target claims stays null and rejects like the oracle", async () => {
    const ghost = () => ({
      ...seed(),
      notes: [{ id: 9, subject_type: "Ghost", subject_id: 1, body: "haunted" }],
    });
    const message = await Note.on(new FakeAdapter(ghost(), { models }))
      .includes({ subject: {} })
      .find(9)
      .then(
        () => "resolved",
        (error: Error) => error.message,
      );
    expect(message).not.toBe("resolved");
    const adapter = new FakeAdapter(ghost(), { models, plugins: [lowerIncludes()] });
    await expect(Note.on(adapter).includes({ subject: {} }).find(9)).rejects.toThrow(message);
    // no target claimed the type, so no child statement ran
    expect(adapter.selects().map((q) => q.table)).toEqual(["notes"]);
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
```

- [ ] **Step 3: Run the file to verify the new tests fail**

Run: `pnpm vitest run tests/runtime/include-plugins.test.ts`
Expected: the polymorphic and via tests FAIL with the Task 1 refusal `lower-includes: polymorphicBelongsTo nodes are not lowered yet` (the via test fails on it too only if the fixture's `Owner` include tree carries no polymorphic node; if the via test passes already, that is correct: `via` is a has-side node Task 1 built).

- [ ] **Step 4: Implement the polymorphic arm**

In `src/plugins/lower-includes.ts`, add below `RecordNode`:

```ts
type PolymorphicNode = Extract<Query.IncludeNode, { kind: "polymorphicBelongsTo" }>;
```

Add after `attachHas`:

```ts
const attachPolymorphic = async (
  run: Adapter.Execute,
  rows: Row[],
  node: PolymorphicNode,
): Promise<void> => {
  // One id lookup per declared target, over the rows whose ref names it.
  // A row with no ref, or a type no target claims, stays null
  // (materialization rejects the unclaimed type with the model's message).
  const parsed = rows.map((row) => ({ row, ref: Polymorphic.read(node.ref, row) }));
  for (const { row } of parsed) row[node.key] = null;
  for (const target of node.targets) {
    // Single-column refs carry the id as text (delimited) or as JSON (a
    // bigint as its string); restore the native type. The columns layout's
    // id column is already native.
    const idOf = (ref: Polymorphic.Parsed): unknown =>
      node.ref.layout === "columns" ? ref.id : Polymorphic.convertId(target.idKind, ref.id);
    const mine = parsed.filter(({ ref }) => ref?.type === target.type);
    const keys = [...new Set(mine.map(({ ref }) => idOf(ref!)))];
    if (keys.length === 0) continue;
    const children = await select(run, {
      type: "select",
      model: target.model,
      table: target.table,
      conditions: [{ operand: { column: "id" }, op: "in", value: keys }],
      order: [],
      includes: [],
    });
    // Keyed by string on purpose: the restored id and the fetched id may
    // differ in representation.
    const byId = new Map<string, Adapter.Row>(
      children.map((child) => [String(child["id"]), child] as const),
    );
    for (const { row, ref } of mine) row[node.key] = byId.get(String(idOf(ref!))) ?? null;
  }
};
```

Replace the loop body in `attachLevel`:

```ts
  for (const node of nodes) {
    if (node.kind === "aggregate")
      throw new Adapter.Refusal(`${NAME}: aggregate nodes are not lowered yet.`);
    if (node.kind === "polymorphicBelongsTo") await attachPolymorphic(run, rows, node);
    else if (node.kind === "belongsTo") await attachBelongsTo(run, rows, node);
    else await attachHas(run, rows, node);
  }
```

- [ ] **Step 5: Run the tests**

Run: `pnpm vitest run tests/runtime/include-plugins.test.ts`
Expected: PASS, 16 tests.

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 6: Stop for the user to commit**

---

### Task 3: Aggregate nodes, every node of a level in one projection statement

**Files:**
- Modify: `src/plugins/lower-includes.ts` (replace the aggregate refusal; `import type Adapter` once `Refusal` is no longer used)
- Test: `tests/runtime/include-plugins.test.ts` (append)

**Interfaces:**
- Consumes: `Query.Select["projection"]` entries `{ key, value: StatementOperand }` with positional aliases `$p:<index>` (`src/query/Query.ts:418-426`); the `scalarSubqueries` contribution of `lowerScalarAggregates()` (`src/plugins/lower-scalar-aggregates.ts:610-624`).
- Produces: `attachAggregates(run, rows, model, nodes)` for `Extract<Query.IncludeNode, { kind: "aggregate" }>[]`; `attachLevel` collects a level's aggregate nodes during its pass and runs them as one statement after the record and polymorphic nodes.

- [ ] **Step 1: Write the failing tests**

Append to `tests/runtime/include-plugins.test.ts`. Add `import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";` to the imports.

```ts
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
```

- [ ] **Step 2: Run the file to verify the new tests fail**

Run: `pnpm vitest run tests/runtime/include-plugins.test.ts`
Expected: the four aggregate tests FAIL with `lower-includes: aggregate nodes are not lowered yet`.

- [ ] **Step 3: Implement the aggregate arm**

In `src/plugins/lower-includes.ts`, add below `PolymorphicNode`:

```ts
type AggregateNode = Extract<Query.IncludeNode, { kind: "aggregate" }>;
```

Add after `attachPolymorphic`:

```ts
/** Every aggregate node of one level in one projection statement (rung 1):
 * the id first, then one scalar entry per node, over exactly the level's
 * ids. Every node at a level names the same `parentTable` by construction
 * (the enclosing statement's table), and the enclosing statement's `model`
 * is the statement's model. Values come back under positional aliases:
 * `$p:0` is the id and `$p:<i + 1>` is node i's value. A parent without an
 * id gets undefined, as the batched plan always has. */
const attachAggregates = async (
  run: Adapter.Execute,
  rows: Row[],
  model: string,
  nodes: readonly AggregateNode[],
): Promise<void> => {
  const ids = distinct(rows.map((row) => row["id"]));
  const values = new Map<unknown, Adapter.Row>();
  if (ids.length > 0) {
    const fetched = await select(run, {
      type: "select",
      model,
      table: nodes[0]!.parentTable,
      conditions: [{ operand: { column: "id" }, op: "in", value: ids }],
      order: [],
      includes: [],
      projection: {
        entries: [
          { key: "id", value: { column: "id" } },
          ...nodes.map((node) => ({ key: node.alias, value: { scalar: node.scalar } })),
        ],
      },
    });
    for (const row of fetched) values.set(row["$p:0"], row);
  }
  for (const row of rows) {
    const fetched = values.get(row["id"]);
    nodes.forEach((node, index) => {
      row[node.alias] = fetched?.[`$p:${index + 1}`];
    });
  }
};
```

Replace `attachLevel` in full:

```ts
/** One level: the rows an adapter returned for a statement, copied, with
 * every node of the tree attached. Record and polymorphic nodes run one by
 * one in node order, so adapter call logs stay deterministic (sibling
 * nodes are independent and could run concurrently later); the level's
 * aggregate nodes are collected on the way and run as one statement after
 * them. An empty level runs no side statement. */
const attachLevel = async (
  run: Adapter.Execute,
  fetched: readonly Adapter.Row[],
  model: string,
  nodes: readonly Query.IncludeNode[],
): Promise<readonly Adapter.Row[]> => {
  const rows: Row[] = fetched.map((row) => ({ ...row }));
  if (rows.length === 0) return rows;
  const aggregates: AggregateNode[] = [];
  for (const node of nodes) {
    if (node.kind === "aggregate") aggregates.push(node);
    else if (node.kind === "polymorphicBelongsTo") await attachPolymorphic(run, rows, node);
    else if (node.kind === "belongsTo") await attachBelongsTo(run, rows, node);
    else await attachHas(run, rows, node);
  }
  if (aggregates.length > 0) await attachAggregates(run, rows, model, aggregates);
  return rows;
};
```

`Adapter.Refusal` is no longer referenced: change the first import to `import type Adapter from "../query/Adapter.js";`.

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run tests/runtime/include-plugins.test.ts`
Expected: PASS, 20 tests. If the stripped-adapter test fails inside `lower-scalar-aggregates` on the column entry `{ column: "id" }` beside the scalar entries, that is a finding about its `projectedPlan` (it must delegate column-only entries inward); report it rather than reshaping the statement, since the spec fixes this statement's shape.

Run: `pnpm typecheck`
Expected: no errors.

- [ ] **Step 5: Stop for the user to commit**

---

### Task 4: Composition with lower-projection

**Files:**
- Test: `tests/runtime/include-plugins.test.ts` (append)

**Interfaces:**
- Consumes: `lowerProjection()` (`src/plugins/lower-projection.ts`), whose annotation arm strips node annotations at every level and walks nested rows with `annotateRows` (a `WeakSet` over row objects); `Derivation.define` (the `test.counted` shape from `tests/integration/kysely.test.ts:3065-3080`).
- Produces: nothing new in `src/`; this task pins the "either side of lower-projection" contract and records the one consequence of it: an aggregate node under an outer `lower-projection` is refused by name, never served silently.

- [ ] **Step 1: Write the tests**

Add imports `import Derivation from "../../src/model/Derivation.js";` and `import { lowerProjection } from "../../src/plugins/lower-projection.js";`, then append:

```ts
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
```

- [ ] **Step 2: Run the tests**

Run: `pnpm vitest run tests/runtime/include-plugins.test.ts`
Expected: PASS, 23 tests, with no change to `src/`. If the annotated-once test counts 3, the plugin attached three distinct objects for two ids: check `attachBelongsTo` keys its map by the raw `child["id"]` and attaches `byId.get(row[node.foreignKey])` without copying.

- [ ] **Step 3: Run the whole suite and the review gate**

Run: `pnpm test`
Expected: 1238 tests pass (1215 + 23), typecheck clean.

Run `/code-review` over the working-tree diff (the plugin and its test file). Fix confirmed findings before continuing.

- [ ] **Step 4: Stop for the user to commit**

---

### Task 5: Kysely mounts the plugin and drops its own walk

**Files:**
- Modify: `src/adapters/kysely.ts:32` (the `Polymorphic` import), `:453` (the constructor's default set), `:821-846` (`select`), `:848-998` (delete `attachIncludes`)
- Modify: `src/query/Adapter.ts:30-39` (the `select` doc comment)
- Test: `tests/integration/kysely.test.ts` (append one describe block)

**Interfaces:**
- Consumes: `lowerIncludes()` from `../plugins/lower-includes.js`; `Adapter.Refusal`.
- Produces: `KyselyAdapter`'s default set is `[coreDerivations(dialect), coreJson(dialect), lowerIncludes()]`; `select` throws `Adapter.Refusal` naming `@repo/orm/plugins/lower-includes` on a non-empty tree; `selectRows` stays (child statements carry node annotations at root level).

- [ ] **Step 1: Write the failing integration pins**

Append to `tests/integration/kysely.test.ts`, at the end of the file:

```ts
describe("lower-includes on kysely", () => {
  test("dropping the default set refuses an include tree by name", async () => {
    const bare = new KyselyAdapter(db, { dialect: "postgres", plugins: () => [] });
    await expect(User.on(bare).includes({ profile: {} }).all()).rejects.toThrow(
      /@repo\/orm\/plugins\/lower-includes/,
    );
  });

  test("the aggregate nodes of one level share one statement", async () => {
    // Adapter-local: the count is this adapter's plan, not the contract.
    capturedSql.length = 0;
    const users = await User.on(capturing)
      .includes({
        paymentMethods: Preload.aggregate(PaymentMethod, (p) => [p.count(), p.cards().count()]),
      })
      .order((u) => u.id)
      .all();
    expect(users.map((u) => [u.paymentMethods.count(), u.paymentMethods.cards().count()])).toEqual([
      [3, 2],
      [1, 0],
    ]);
    expect(capturedSql).toHaveLength(2);
    expect(capturedSql[1]).toMatch(/as "\$p:1"/);
    expect(capturedSql[1]).toMatch(/as "\$p:2"/);
  });

  test("child statements are first-class: an outer plugin observes every round trip", async () => {
    const tables: string[] = [];
    const observed = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [
        {
          name: "test.observer",
          execute: ((request: Adapter.Request, next: (r: Adapter.Request) => Adapter.Outcome<unknown>) => {
            if (request.kind === "select") tables.push(request.query.table);
            return next(request);
          }) as Adapter.Plugin["execute"],
        },
      ],
    });
    await User.on(observed).includes({ paymentMethods: { charges: {} } }).all();
    expect(tables).toEqual(["users", "payment_methods", "charges"]);
  });
});
```

- [ ] **Step 2: Run the pins to verify they fail**

Run: `pnpm vitest run tests/integration/kysely.test.ts -t "lower-includes on kysely"`
Expected: the refusal pin FAILS (the bare adapter still nests), the aggregate pin FAILS on `toHaveLength(2)` (three statements today: one per aggregate node), the observer pin FAILS (it sees only `users`).

- [ ] **Step 3: Switch the adapter**

In `src/adapters/kysely.ts`:

1. Add `import { lowerIncludes } from "../plugins/lower-includes.js";` beside the other plugin imports (the `coreDerivations` and `coreJson` imports).
2. Line 453, the constructor: `super(options, [coreDerivations(options.dialect), coreJson(options.dialect), lowerIncludes()]);`
3. `select` (lines 821-846): replace the body's tail. The method becomes:

```ts
  async select(query: Query.Select, _options?: Adapter.Options): Promise<readonly Adapter.Row[]> {
    if (query.includes.length > 0)
      throw new Adapter.Refusal(
        `KyselyAdapter: this select carries an include tree, and the plan ` +
          `that lowers it into flat statements is not mounted. Mount ` +
          `@repo/orm/plugins/lower-includes; it is in this adapter's default ` +
          `plugin set, so the function form of the \`plugins\` option ` +
          `returned a stack without it.`,
      );
    const projection = query.projection;
    // Projection compiles natively: one aliased expression per entry, under
    // the POSITIONAL alias (`$p:<index>`, never the caller's key, which is
    // a TS property; SQL identifiers truncate at 63 bytes). Scalar entries
    // are the same subquery expression the condition/order positions
    // compile. `distinct` is SQL DISTINCT. Include trees never reach this
    // method: the lower-includes plugin in the default set turns them into
    // the flat child statements this method runs.
    let qb: SelectQueryBuilder<any, any, any> =
      projection === undefined
        ? this.selectRows(query.table, query.annotations)
        : this.raw.selectFrom(query.table).select((eb) =>
            projection.entries.map((entry, index) =>
              (this.compileOperand(eb, entry.value) as any).as(`$p:${index}`),
            ),
          );
    if (projection?.distinct) qb = qb.distinct();
    qb = this.withConditions(qb, query.conditions);
    qb = this.applyOrder(qb, query.order);
    if (query.limit !== undefined) qb = qb.limit(query.limit);
    if (query.offset !== undefined) qb = qb.offset(query.offset);
    return qb.execute();
  }
```

4. Delete `attachIncludes` in full (lines 848-998, from `private async attachIncludes(` through its closing `}` before the `group` doc comment).
5. Run `grep -n "Polymorphic" src/adapters/kysely.ts`. If the only remaining hit is the import on line 32, delete that import.

In `src/query/Adapter.ts`, the `select` doc comment (lines 31-35), after "hasOne/belongsTo).", add:

```
   * An adapter that cannot nest an include tree mounts
   * `@repo/orm/plugins/lower-includes` in its default set (the kysely
   * adapter does); one with neither must throw `Adapter.Refusal` on a
   * non-empty tree, never return rows without the associations.
```

- [ ] **Step 4: Run the integration suite and the whole suite**

Run: `pnpm vitest run tests/integration/kysely.test.ts`
Expected: PASS, every existing test unchanged, the three new pins green. In particular "a child object shared by several parents is annotated once" still counts 2 and "one statement per level" still captures 2.

Run: `pnpm test`
Expected: 1241 tests pass, typecheck clean.

Run: `grep -rn "attachIncludes" src tests docs` and expect hits only in docs (Task 6 rewrites them).

- [ ] **Step 5: Review gate**

Run `/code-review` over the working-tree diff. Fix confirmed findings.

- [ ] **Step 6: Stop for the user to commit**

---

### Task 6: Docs: the record moves to implemented, the ladder to exploration

**Files:**
- Rename: `docs/designing/include-execution.md` to `docs/implemented/include-execution.md` (`git mv`, the plan's one staging action)
- Create: `docs/exploration/include-collapse-ladder.md`
- Modify: the moved doc (status, the plan section, the implementation section, deletions of the moved sections, relative links)
- Modify: inbound links in `docs/implemented/immutable-records.md:6`, `docs/implemented/annotations.md:156`, `docs/implemented/projection.md:452`, `docs/designing/adapter-authoring.md:8,49,137`
- Modify: `docs/implemented/plugins.md:335-345` (an update paragraph after the 2026-10-14 one)
- Modify: `docs/designing/adapter-authoring.md:7-9`, `:21`, `:48-56`, `:77`, `:136-138`
- Modify: `docs/README.md:4-33`

**Interfaces:** none; prose only. Re-read each region first; the section line numbers below are from the design doc as it stands on 2026-10-17.

- [ ] **Step 1: Move the doc**

Run: `git mv docs/designing/include-execution.md docs/implemented/include-execution.md`

- [ ] **Step 2: Create the exploration doc from the ladder sections**

Create `docs/exploration/include-collapse-ladder.md`. Its header:

```
# Include execution: the collapse ladder (exploration)

Status: EXPLORED, NOT PLANNED. Split 2026-10-17 out of
[include-execution.md](../implemented/include-execution.md) when the
reference plan shipped as the `lower-includes` plugin. Rungs 2 and 3 are
low priority: recorded so the headroom and its costs are not re-derived,
with no trigger scheduled. Rung 1 is built (the plugin folds a level's
aggregate nodes into one statement) and stays here only for the ladder's
shape. What runs today, and the bounds every rung must respect, live in
the implemented doc. annotations.md links here for rung 2, the one
consumer; nothing else depends on this document.

Examples reuse the generic cast: `SomeModel` (table `some_models`) with
`things = hasMany(Thing)` (table `things`, fk `some_model_id`),
`parent = belongsTo(Parent)`, and `targets = hasMany(Target)` through
`Link`.
```

Then move these sections from the moved doc, verbatim, in this order:

1. "## The ladder" through the end of "### The endpoint, for orientation" (lines 61-171). In "### Rung 1" append one sentence: "Built 2026-10-16 inside `lower-includes`." In "### Rung 2" and "### Rung 3", links to `../implemented/annotations.md`, `../implemented/json.md` keep working from `exploration/`; check each with the grep in Step 4.
2. "## Why this never becomes `eager_load`" (lines 458-473).
3. "## Triggers (no rung is scheduled)" with its open-questions paragraph (lines 513-540). Delete the bullet beginning "**The reference plan as `lower-includes`**: no trigger needed" (built). In the open-questions paragraph delete the final parenthetical "(Where the reference plan lives is decided: the `lower-includes` plugin.)".

Delete the three ranges from the moved doc after copying.

- [ ] **Step 3: Rewrite the moved doc's frame**

In `docs/implemented/include-execution.md`:

Title (line 1): `# Include execution: the reference plan as a plugin`.

Replace the status paragraph (lines 3-19) with:

```
Status: BUILT 2026-10-16 as `@repo/orm/plugins/lower-includes`; the
"Implementation" section below is the record. Dated 2026-07-11; the
plugin decision 2026-10-16; moved here 2026-10-17 when the collapse
ladder (rungs 2 and 3, unscheduled and low priority) split off into
[include-collapse-ladder.md](../exploration/include-collapse-ladder.md).
Originally split off the same-day [projection.md](projection.md) review:
`annotate`'s execution options came down to "reuse the batched aggregate
node emission" vs "inline in the main select", and the choice was only
safe to make cheaply because the inline emission stays reachable later
with zero design change, which "First principles" below records. It
deliberately does NOT decide `annotate`'s shape; that is
[annotations.md](annotations.md)'s.
```

Replace "## The baseline (what runs today)" (lines 50-59) with:

```
## The plan (what runs)

Per include level: one batched statement per record node
(`SELECT * FROM things WHERE some_model_id IN (<parent ids>)`;
belongs-to batches by DISTINCT fk), one per polymorphic target, and one
projection statement per level carrying every aggregate node at that
level (`SELECT id, (s1), (s2) FROM some_models WHERE id IN (…)`, values
merged onto the parent rows). Statement count grows with nodes and
levels, never with row count. This is AR's `preload` strategy, the
default and usually best one, with full parity: the batched plan is the
reference semantics and stays legal everywhere. It runs inside the
`lower-includes` plugin on every adapter that mounts it (kysely by
default) and in FakeAdapter's own in-memory walk, the oracle.
```

Rename "## The reference plan as a plugin: `lower-includes` (decided 2026-10-16)" to "## The reference plan as a plugin: `lower-includes` (decided and built 2026-10-16)".

Rename "## Implementation (for a build session)" to "## Implementation (as built 2026-10-16)" and replace its first paragraph (the one beginning "Everything below is as of 2026-10-16") with:

```
Built as specified below, on the lower-uncorrelated-subqueries shape
(pass-through decided synchronously, lowering `async`, child statements
through `context.run`). Three details settled at build: within a level
the record and polymorphic nodes run first, in node order, and the
level's aggregate nodes run after them as the one projection statement;
the plugin reads `Adapter` as a type only (it throws nothing of its own,
every node kind has a plan); and an aggregate node under an OUTER
`lower-projection` is refused by that plugin by name, since the level's
aggregate statement is a scalar projection it cannot recompute. That
refusal is the partial-cure rule working (loud, never silently
undefined), and the cure is the documented one: mount
`lower-scalar-aggregates` outermost, or leave `lower-projection` off an
adapter that projects natively. The single-column polymorphic fixtures
moved to tests/helpers/polymorphic.ts, shared with the layouts suite.
Tests: tests/runtime/include-plugins.test.ts (the oracle rig) and the
three kysely pins in tests/integration/kysely.test.ts.
```

Delete the "### Docs to touch on build" subsection (done by this task). Under "### Rulings carried into the build" add:

```
- Aggregate nodes of a level run after the level's record and polymorphic
  nodes, as one statement.
- `lower-projection` mounted outside the plugin refuses aggregate nodes
  by name; `lower-scalar-aggregates` outermost cures them.
```

In "## Bounds and obligations", the alias bullet's "Rung 3's `$inc:<n>` aliases" becomes "The ladder's rung 3 `$inc:<n>` aliases (include-collapse-ladder.md)". In "## Explicitly not building", "Rung 3's subqueries" likewise names the ladder doc.

- [ ] **Step 4: Fix every link the move broke**

Run: `grep -n "](\.\./implemented/" docs/implemented/include-execution.md`
Rewrite each hit from `../implemented/<file>` to `<file>` (the doc now lives there). `../exploration/`, `../partially-implemented/` and `../designing/` links stay.

Run: `grep -rn "designing/include-execution" docs src --include=*.md --include=*.ts`
Expected hits and their rewrites:
- `docs/implemented/immutable-records.md:6`: `../designing/include-execution.md` becomes `include-execution.md`.
- `docs/implemented/projection.md:452`: same rewrite.
- `docs/implemented/annotations.md:156`: it cites rung 2, so it becomes `../exploration/include-collapse-ladder.md`.
- `docs/designing/adapter-authoring.md:8` and `:49`: `include-execution.md` becomes `../implemented/include-execution.md` (Step 6 rewrites the surrounding prose).

Run the grep again and expect no hits. Then `grep -rn "include-collapse-ladder\|include-execution" docs --include=*.md` and open each link target to confirm it resolves.

- [ ] **Step 5: plugins.md**

After the 2026-10-14 update paragraph (ends line 345), add:

```
*(Update 2026-10-16: `@repo/orm/plugins/lower-includes` shipped, the
reference include plan as statement middleware
([include-execution.md](include-execution.md) "The reference plan as a
plugin"). It passes the admission test on all three clauses: a cure (an
include node is IR an adapter may not be able to execute; the plan
lowers it into flat selects), loud in absence (an adapter that neither
nests nor mounts it throws `Adapter.Refusal`; `includes` is NOT a
capability flag, since the IR has a client-side plan), and plausibly
implemented twice (a forwarding adapter ships the tree; an adapter with
a better dialect plan nests itself). Child statements re-enter through
`context.run`, so they are first-class requests: traced, interruptible
with the root, observed by outer plugins, and cured by the other
lowering plugins. Mounted outside `lower-scalar-aggregates` it turns
that plugin's include-node refusal into a cure with no new code; inside
an outer `lower-projection` the level's aggregate statement is refused
by name (partial-cure rule). The kysely adapter carries it in its
default set and deleted its private walk; FakeAdapter keeps its own
in-memory walk and never mounts it, so the parity suite checks the plan
against an independent reference.)*
```

- [ ] **Step 6: adapter-authoring.md**

- Lines 7-9: "that doc owns the include executor (the single biggest lever)" becomes "that doc owns the include plan, built 2026-10-16 as the `lower-includes` plugin (the single biggest lever, now taken)", with the link rewritten per Step 4.
- Line 21, the audit row's verdict: "SHARED — the include executor" becomes "SHARED, DONE: the `lower-includes` plugin (kysely's copy deleted 2026-10-16)".
- Lines 48-56, lever 1: replace the body with:

```
1. **The include plan** — BUILT 2026-10-16 as `@repo/orm/plugins/lower-includes`
   ([include-execution.md](../implemented/include-execution.md) "The
   reference plan as a plugin"). An adapter mounts it in its default set
   and never writes the walk: polymorphic ref parsing and grouping, `via`
   join values, delimited-id restoration, and the per-level aggregate
   statement all live in the plugin. The ~160 lines left the reference
   adapter.
```

- Line 77: "an include-executor call" becomes "`lower-includes` in the default plugin set".
- Lines 136-138: "Levers 1, 4, 5 ride the include executor's trigger (include-execution.md): the floor should drop before adapter #3 exists" becomes "Lever 1 landed 2026-10-16; levers 4 and 5 no longer wait on it. The floor dropped before adapter #3 exists".

- [ ] **Step 7: docs/README.md**

- The implemented bullet (lines 4-20): after the `effect` entry add "include-execution (the reference include plan as the `lower-includes` plugin every SQL adapter mounts; the collapse ladder is an exploration)".
- The designing bullet (lines 30-33): drop "include execution" from the list.
- The exploration bullet (lines 34-36): "(preloadable annotations)" becomes "(preloadable annotations, the include collapse ladder)".

- [ ] **Step 8: Final verification and review**

Run: `pnpm test`
Expected: 1241 tests pass, typecheck clean.

Run: `grep -rn "attachIncludes\|include executor" docs src tests` and confirm the only hits are historical (the 2026-07-11 audit sentence in adapter-authoring.md and the exploration doc's own text).

Run `/code-review` over the full working-tree diff since the plan started (the plugin, the test file, the fixture helper, kysely, Adapter.ts, the docs). Fix confirmed findings.

- [ ] **Step 9: Stop for the user to commit**
