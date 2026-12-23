# Annotations Implementation Plan

> **For agentic workers:** Execute INLINE with superpowers:executing-plans (the
> owner's standing preference: one accumulating context, review agents at
> domain boundaries rather than per task). Run `/code-review` at the two
> marked boundaries (after Task 6 and after Task 13) and once over the full
> diff at the end. Steps use checkbox (`- [ ]`) syntax for tracking.
> **Never git commit** (owner's rule). There are no commit steps.

**Goal:** Records gain named, sync, typed computed members: an `annotations`
entries list on every level's fetch (the arm), `Preload.annotate` as the
authoring primitive with the relation verb `annotate` as sugar, a declared
`enumerable` visibility setting, last-wins composition, and member-collision
refusal; the buckets form of `groupBy` moves onto the arm and stops refusing
opaque derivations.

**Architecture:** Slice 1 is the arm: a positional-alias entries list
(`$a:<index>`) on `Query.Select` and on plain include nodes, emitted by the
kysely adapter and FakeAdapter, gated and walked by `Lower`, passed through or
lowered by every plugin, and consumed first by core's own `groupBy(...).all()`.
Slice 2 is the face: a spec slot under an internal symbol key in the include
tree, resolved into entries at the include door, decoded into record state,
exposed as a member per the `enumerable` setting, serialized by one rule,
typed as an intersection on `RecordType`, with `includes` accepting one tree
or one array of trees.

**Tech Stack:** TypeScript 5 (strict), vitest (runtime + typecheck tests),
effect 4 schemas, kysely over PGlite (integration), FakeAdapter (in-memory).

**Spec:** `docs/designing/annotations.md` (every decision this plan builds is
dated 2026-10-14 there). Neighbors it argues from: `docs/implemented/projection.md`
(the pick surface and `$p:<index>` rule), `docs/implemented/derived-values.md`
(`StatementOperand`, the buckets form), `docs/implemented/aggregate-preloads.md`
(aggregate include nodes, `$agg:` aliases, record state), `docs/implemented/json.md`
(grain 3, the serializer).

## Global Constraints

- Aliases are positional and synthesized: `$a:<index>`, never a caller key
  (Postgres truncates identifiers at 63 bytes). Caller keys are TS properties
  only.
- The pick surface is exactly projection's: own columns, singular-path columns,
  association aggregates, derivations over any of them. Reuse
  `resolveProjectionEntry`; add nothing to the ref surface.
- An adapter that does not understand the `annotations` field must THROW, never
  return rows without the aliases (the projection contract, `Query.ts`).
- A scalar leaf in an annotation entry gates on `scalarSubqueries` like every
  scalar position; the gate fires BEFORE any round trip.
- Last wins across annotations at one level, runtime and type alike; order is
  array order, then chain order. A key colliding with an existing record member
  is refused at the type level (argument refusal on `includes`) and at runtime
  (before any row loads).
- `enumerable` default `true`; per spec over `Orm.config.annotations.enumerable`
  over the default. `toJSON` emits every annotation regardless.
- No em dashes, no all-caps emphasis in any comment, doc, or message (owner's
  writing style). Error messages name the model and the key.
- Every runtime test runs on FakeAdapter; the PGlite twin lives in
  `tests/integration/kysely.test.ts`. Type tests live in `tests/types/*.test-d.ts`.
- Run `pnpm test` (runtime + typecheck suites) and `pnpm typecheck` before
  declaring any task done.

## Review Focus

Inputs the spec implies but no task's tests exercise on their own; each has
its test added to the owning task.

1. **A spec with an empty pick** (`Preload.annotate(User, () => ({}))`): refused
   by name, like projection's empty pick. (Task 7)
2. **An annotation whose value is NULL** (a singular-path column over a missing
   row, `sum` over an empty set): the member is `null`, enumerable or not, and
   serializes as `null`. (Task 7, Task 11)
3. **`record.include(spec)` on an already-loaded record** must add the
   annotation members and refresh existing ones, through the same last-wins
   fold. (Task 7)
4. **A model with a user getter** named like an annotation key is refused at
   runtime even when the type level was bypassed with `any`. (Task 12)
5. **The rename rig**: an annotation whose pick reads a renamed column still
   resolves after the rename, an association rename reaches include literals
   through both door overloads, and it reaches the SECOND element of a nested
   array branch value (a pre-existing gap the probe found; the walk fixes
   it). Probed 2026-10-14 against the real rig; the tests pin it. (Task 8,
   Task 9)

---

## Slice 1: the arm

### Task 1: IR, gates, and walkers

**Files:**
- Modify: `src/query/Query.ts:290-322` (plain IncludeNode arm), `src/query/Query.ts:363-400` (Select)
- Modify: `src/query/Lower.ts:56-150` (walkers and `assertCapabilities`)
- Test: `tests/runtime/annotations-ir.test.ts` (create)

**Interfaces:**
- Produces: `Query.Annotations = { readonly entries: readonly Query.StatementOperand[] }`;
  `Query.Select.annotations?: Query.Annotations`; on the plain include node
  arm (`kind: "hasMany" | "hasOne" | "belongsTo"`) `annotations?: Query.Annotations`.
  `Lower.annotationConditions(annotations)` and `Lower.nodeAnnotationConditions(node)`
  are internal; `assertCapabilities` consumes both.

- [ ] **Step 1: Write the failing gate test**

```ts
// tests/runtime/annotations-ir.test.ts
import { describe, expect, test } from "vitest";
import Lower from "../../src/query/Lower.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { seed } from "../helpers/models.js";

// The annotation arm (annotations.md "Decided", execution): an entries list
// on each level's fetch, each entry back under `$a:<index>`. Hand-built IR
// here; the face is tested in annotations.test.ts.

const chargesCount: Query.StatementOperand = {
  scalar: {
    model: "Charge",
    table: "charges",
    select: { agg: "count", kind: "int64" },
    conditions: [
      { operand: { column: "payment_method_id" }, op: "eq", outerColumn: "id", outerTable: "payment_methods" },
    ],
  },
};

const base = (): Query.Select => ({
  type: "select",
  model: "PaymentMethod",
  table: "payment_methods",
  conditions: [],
  order: [],
  includes: [],
});

describe("gates", () => {
  test("a scalar annotation entry gates on scalarSubqueries before any round trip", async () => {
    const adapter = new FakeAdapter(seed(), { capabilities: { scalarSubqueries: false } });
    await expect(
      Lower.select(adapter, { ...base(), annotations: { entries: [chargesCount] } }),
    ).rejects.toThrow(/scalarSubqueries/);
    expect(adapter.calls).toEqual([]);
  });

  test("a scalar annotation on a nested include node gates the same way", async () => {
    const adapter = new FakeAdapter(seed(), { capabilities: { scalarSubqueries: false } });
    const query: Query.Select = {
      ...base(),
      model: "User",
      table: "users",
      includes: [
        {
          key: "paymentMethods",
          kind: "hasMany",
          model: "PaymentMethod",
          table: "payment_methods",
          foreignKey: "user_id",
          scope: null,
          conditions: [],
          children: [],
          annotations: { entries: [chargesCount] },
        },
      ],
    };
    await expect(Lower.select(adapter, query)).rejects.toThrow(/scalarSubqueries/);
    expect(adapter.calls).toEqual([]);
  });

  test("a column-rooted annotation entry gates nothing", async () => {
    const adapter = new FakeAdapter(seed(), { capabilities: { scalarSubqueries: false } });
    await expect(
      Lower.select(adapter, { ...base(), annotations: { entries: [{ column: "charges_count" }] } }),
    ).resolves.toBeDefined();
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `pnpm vitest run tests/runtime/annotations-ir.test.ts`
Expected: FAIL. The first two tests resolve instead of rejecting (the field is
unknown to the gates) and TypeScript reports `annotations` as an unknown
property on `Query.Select`.

- [ ] **Step 3: Add the IR field**

In `src/query/Query.ts`, next to `Select.projection` (after the `projection`
block, before the closing `};` of `Select`):

```ts
    /**
     * Annotations (annotations.md): computed values beside the row's own
     * columns, each coming back under the positional alias `$a:<index>`
     * (the `$p:<index>` rule: the index IS the alias, caller keys never
     * reach SQL). Unlike projection this keeps the record world: rows are
     * full rows plus the aliases, includes still attach. Scalar entries gate
     * on `scalarSubqueries` like every scalar position. An adapter that
     * cannot compute them natively mounts lower-projection (column-rooted
     * entries) and lower-scalar-aggregates (scalar entries); one with
     * neither must THROW on the field, never return rows without the
     * aliases.
     */
    readonly annotations?: Annotations;
```

And the shared type, placed right before `export type Select`:

```ts
  /** An ordered entries list; the index is the row alias (`$a:<index>`). */
  export type Annotations = {
    readonly entries: readonly StatementOperand[];
  };
```

On the plain include node arm (the first member of the `IncludeNode` union,
after `via?`):

```ts
        /** Annotations computed on THIS node's fetch (the select over
         * `table` that loads these rows), each back under `$a:<index>` on
         * the child rows. Same contract as `Select.annotations`. */
        readonly annotations?: Annotations;
```

- [ ] **Step 4: Teach the gates**

In `src/query/Lower.ts`, after `projectionConditions`:

```ts
  /** Annotation entries reify like projection entries: a scalar entry walks
   * as a pseudo-condition through every gate; column entries carry nothing
   * condition-like. Nested nodes carry their own list. */
  const annotationConditions = (
    annotations: Query.Annotations | undefined,
  ): readonly Query.Condition[] =>
    (annotations?.entries ?? []).flatMap((entry) =>
      Query.Operand.hasScalar(entry)
        ? [{ operand: entry, op: "isNull", value: null } as Query.Condition]
        : [],
    );

  const nodeAnnotationConditions = (node: Query.IncludeNode): readonly Query.Condition[] =>
    "annotations" in node && node.kind !== "aggregate"
      ? [
          ...annotationConditions(node.annotations),
          ...node.children.flatMap(nodeAnnotationConditions),
        ]
      : "children" in node
        ? node.children.flatMap(nodeAnnotationConditions)
        : [];
```

Then in `assertCapabilities`, add a parameter and fold both lists into
`conditions`:

```ts
  const assertCapabilities = (
    adapter: Adapter,
    statementConditions: readonly Query.Condition[],
    includes?: readonly Query.IncludeNode[],
    order?: readonly Query.OrderEntry[],
    projection?: Query.Select["projection"],
    annotations?: Query.Annotations,
  ): void => {
    const capabilities = Adapter.effectiveCapabilities(adapter);
    const conditions = [
      ...statementConditions,
      ...orderConditions(order),
      ...projectionConditions(projection),
      ...annotationConditions(annotations),
      ...(includes ?? []).flatMap(nodeAnnotationConditions),
    ];
```

Find the call site of `assertCapabilities` for select (search `assertCapabilities(` in
`Lower.ts`) and pass `query.annotations` as the sixth argument. The scalar
pseudo-conditions now reach the `scalarSubqueries`, `correlatedSubqueries`,
`nativeConditions`, and composite gates through the existing walkers.

- [ ] **Step 5: Run the test to verify it passes**

Run: `pnpm vitest run tests/runtime/annotations-ir.test.ts`
Expected: PASS for the two gate tests. The third test may fail until Task 2
gives FakeAdapter the field (it must not throw on the unknown field today
because FakeAdapter ignores unknown fields; if it passes already, fine).

- [ ] **Step 6: Typecheck**

Run: `pnpm typecheck`
Expected: clean.

### Task 2: FakeAdapter emission

**Files:**
- Modify: `tests/helpers/FakeAdapter.ts:192-258` (`attach`), `tests/helpers/FakeAdapter.ts:259-282` (`select`)
- Test: `tests/runtime/annotations-ir.test.ts`

**Interfaces:**
- Consumes: `Query.Annotations`, `Query.Select.annotations`, node `annotations`.
- Produces: rows carrying `$a:<index>` at the root and on nested child rows.

- [ ] **Step 1: Write the failing emission tests** (append to `annotations-ir.test.ts`)

```ts
describe("FakeAdapter emission", () => {
  test("root entries come back under $a:<index> beside the full row", async () => {
    const adapter = new FakeAdapter(seed());
    const rows = await adapter.select({
      ...base(),
      annotations: { entries: [{ column: "charges_count" }, chargesCount] },
    });
    expect(rows.map((row) => [row["id"], row["$a:0"], row["$a:1"]])).toEqual([
      [1, 10, 2],
      [2, 0, 0],
      [3, 2, 1],
      [4, 7, 0],
    ]);
    expect(Object.keys(rows[0]!)).toContain("kind");
  });

  test("nested entries ride the child rows of a plain include node", async () => {
    const adapter = new FakeAdapter(seed());
    const rows = await adapter.select({
      ...base(),
      model: "User",
      table: "users",
      includes: [
        {
          key: "paymentMethods",
          kind: "hasMany",
          model: "PaymentMethod",
          table: "payment_methods",
          foreignKey: "user_id",
          scope: null,
          conditions: [],
          children: [],
          annotations: { entries: [chargesCount] },
        },
      ],
    });
    const pms = rows[0]!["paymentMethods"] as { [key: string]: unknown }[];
    expect(pms.map((pm) => [pm["id"], pm["$a:0"]])).toEqual([[1, 2], [2, 0], [3, 1]]);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/runtime/annotations-ir.test.ts`
Expected: FAIL, `$a:0` undefined.

- [ ] **Step 3: Implement**

In `tests/helpers/FakeAdapter.ts` add a private helper above `attach`:

```ts
  /** Annotation entries evaluated per row through the matcher (the same
   * fold that evaluates scalar conditions and order entries), attached
   * under the positional aliases. Full parity by construction. */
  private annotate(
    rows: Row[],
    annotations: Query.Annotations | undefined,
    table: string,
  ): Row[] {
    if (annotations === undefined || annotations.entries.length === 0) return rows;
    const matcher = this.evaluator();
    return rows.map((row) => {
      const out: Row = { ...row };
      annotations.entries.forEach((entry, index) => {
        out[`$a:${index}`] = matcher.operand(entry, row, table) ?? null;
      });
      return out;
    });
  }
```

In `select`, the non-projection branch becomes:

```ts
    if (projection === undefined)
      return this.attach(
        this.annotate(this.rowsFor(query), query.annotations, query.table),
        query.includes,
      );
```

In `attach`, where the plain node's `candidates` are computed (`const candidates =
(this.tables[node.table] ?? []).filter(...)`), annotate them before matching:

```ts
        const candidates = this.annotate(
          (this.tables[node.table] ?? []).filter((child) =>
            matcher.evaluateAll(node.conditions, child, node.table),
          ),
          node.annotations,
          node.table,
        );
```

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm vitest run tests/runtime/annotations-ir.test.ts`
Expected: PASS.

### Task 3: Kysely emission

**Files:**
- Modify: `src/adapters/kysely.ts:793-821` (`select`), `src/adapters/kysely.ts:823-960` (`attachIncludes`, the `belongsTo` and plural branches)
- Test: `tests/integration/kysely.test.ts` (append a `describe`)

**Interfaces:**
- Produces: `KyselyAdapter.select` and nested fetches emit `SELECT t.*, (expr) AS "$a:<i>"`.

- [ ] **Step 1: Write the failing integration test** (append to `tests/integration/kysely.test.ts`, near the other hand-built IR tests; reuse `chargesCount` shape inline)

```ts
describe("the annotation arm on kysely", () => {
  const chargesCount: Query.StatementOperand = {
    scalar: {
      model: "Charge",
      table: "charges",
      select: { agg: "count", kind: "int64" },
      conditions: [
        { operand: { column: "payment_method_id" }, op: "eq", outerColumn: "id", outerTable: "payment_methods" },
      ],
    },
  };

  test("root entries are selected beside the row under $a:<index>", async () => {
    capturedSql.length = 0;
    const rows = await capturing.select({
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [],
      order: [{ operand: { column: "id" }, direction: "asc" }],
      includes: [],
      annotations: { entries: [{ column: "charges_count" }, chargesCount] },
    });
    expect(rows.map((row) => [row["id"], row["$a:0"], Number(row["$a:1"])])).toEqual([
      [1, 10, 2],
      [2, 0, 0],
      [3, 2, 1],
      [4, 7, 0],
    ]);
    expect(capturedSql[0]).toMatch(/as "\$a:0"/);
    expect(capturedSql[0]).toMatch(/as "\$a:1"/);
    expect(capturedSql).toHaveLength(1);
  });

  test("nested entries ride the include node's own fetch", async () => {
    const rows = await adapter.select({
      type: "select",
      model: "User",
      table: "users",
      conditions: [{ operand: { column: "id" }, op: "eq", value: 1 }],
      order: [],
      includes: [
        {
          key: "paymentMethods",
          kind: "hasMany",
          model: "PaymentMethod",
          table: "payment_methods",
          foreignKey: "user_id",
          scope: null,
          conditions: [],
          children: [],
          annotations: { entries: [chargesCount] },
        },
      ],
    });
    const pms = (rows[0]!["paymentMethods"] as { [key: string]: unknown }[])
      .map((pm) => [pm["id"], Number(pm["$a:0"])])
      .sort((a, b) => (a[0] as number) - (b[0] as number));
    expect(pms).toEqual([[1, 2], [2, 0], [3, 1]]);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/integration/kysely.test.ts -t "annotation arm"`
Expected: FAIL, `$a:0` undefined.

- [ ] **Step 3: Implement**

In `src/adapters/kysely.ts` add a private helper above `select`:

```ts
  /** The row-loading select of one level with its annotation entries
   * appended: every entry compiles like a projection entry, under the
   * positional alias (`$a:<index>`, never a caller key). */
  private selectRows(
    table: string,
    annotations: Query.Annotations | undefined,
  ): SelectQueryBuilder<any, any, any> {
    const all = this.raw.selectFrom(table).selectAll();
    if (annotations === undefined || annotations.entries.length === 0) return all;
    return all.select((eb) =>
      annotations.entries.map((entry, index) =>
        (this.compileOperand(eb, entry) as any).as(`$a:${index}`),
      ),
    );
  }
```

In `select`, replace `this.raw.selectFrom(query.table).selectAll()` with
`this.selectRows(query.table, query.annotations)`.

In `attachIncludes`, both plain branches build their child fetch with
`this.raw.selectFrom(node.table).selectAll()`; replace both with
`this.selectRows(node.table, node.annotations)`.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm vitest run tests/integration/kysely.test.ts -t "annotation arm"`
Expected: PASS. (`count` comes back as a string from pg; the test wraps it in
`Number`. Decode happens in core, Task 7.)

### Task 4: The five rewriting plugins pass the arm through

**Files:**
- Modify: `src/plugins/flatten-scopes.ts:73-102`, `src/plugins/forward-scopes.ts:152-200`, `src/plugins/lower-scopes.ts:67-192`, `src/plugins/lower-uncorrelated-subqueries.ts:116-200`, `src/plugins/lower-composite-comparisons.ts:93-137`
- Test: `tests/runtime/annotation-plugins.test.ts` (create)

**Interfaces:**
- Consumes: `Query.Annotations`, each plugin's existing `conditions`/`node`/`projection` mappers.
- Produces: each plugin maps `query.annotations` and every plain node's `annotations` through its scalar-leaf rewrite, root and nested, and its "does this request carry my arm" detector sees annotation scalars.

- [ ] **Step 1: Write the failing tests**

```ts
// tests/runtime/annotation-plugins.test.ts
import { describe, expect, test } from "vitest";
import Lower from "../../src/query/Lower.js";
import Query from "../../src/query/Query.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { lowerCompositeComparisons } from "../../src/plugins/lower-composite-comparisons.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { Charge, PaymentMethod, seed } from "../helpers/models.js";

// Every rewriting plugin owes the annotation arm the same per-position walk
// it owes projection entries (annotations.md "Adapters and plugins"): root
// entries and nested nodes' entries, scalar leaves rewritten in place.

/** A count of ok charges, spelled through a scope group so the scope plugins
 * have something to rewrite inside the scalar's chain. */
const scopedCount = (conditions: readonly Query.Condition[]): Query.StatementOperand => ({
  scalar: {
    model: "Charge",
    table: "charges",
    select: { agg: "count", kind: "int64" },
    conditions: [
      { operand: { column: "payment_method_id" }, op: "eq", outerColumn: "id", outerTable: "payment_methods" },
      ...conditions,
    ],
  },
});

const base = (annotations: Query.Annotations): Query.Select => ({
  type: "select",
  model: "PaymentMethod",
  table: "payment_methods",
  conditions: [],
  order: [],
  includes: [],
  annotations,
});

const nested = (annotations: Query.Annotations): Query.Select => ({
  type: "select",
  model: "User",
  table: "users",
  conditions: [],
  order: [],
  includes: [
    {
      key: "paymentMethods",
      kind: "hasMany",
      model: "PaymentMethod",
      table: "payment_methods",
      foreignKey: "user_id",
      scope: null,
      conditions: [],
      children: [],
      annotations,
    },
  ],
});

describe("flatten-scopes", () => {
  test("flattens a lowered and-group inside a root and a nested annotation scalar", async () => {
    const group: Query.Condition = {
      and: [{ operand: { column: "amount" }, op: "gt", value: 30 }],
    } as Query.Condition;
    const adapter = new FakeAdapter(seed(), { plugins: [flattenScopes()] });
    await Lower.select(adapter, base({ entries: [scopedCount([group])] }));
    const arrived = adapter.lastSelect();
    const leaf = Query.Operand.leaf(arrived.annotations!.entries[0]!) as { scalar: Query.Scalar };
    expect(json(leaf.scalar.conditions)).toEqual([
      { operand: { column: "payment_method_id" }, op: "eq", outerColumn: "id", outerTable: "payment_methods" },
      { operand: { column: "amount" }, op: "gt", value: 30 },
    ]);
    await Lower.select(adapter, nested({ entries: [scopedCount([group])] }));
    const node = adapter.lastSelect().includes[0] as { annotations: Query.Annotations };
    const nestedLeaf = Query.Operand.leaf(node.annotations.entries[0]!) as { scalar: Query.Scalar };
    expect(nestedLeaf.scalar.conditions).toHaveLength(2);
  });
});

describe("lower-uncorrelated-subqueries", () => {
  test("lowers an `in` subquery inside a root annotation scalar", async () => {
    const inSub: Query.Condition = {
      operand: { column: "id" },
      op: "in",
      subquery: { model: "Charge", table: "charges", select: "id", conditions: [{ operand: { column: "amount" }, op: "gte", value: 50 }] },
    } as Query.Condition;
    const adapter = new FakeAdapter(seed(), { plugins: [lowerUncorrelatedSubqueries()] });
    const rows = await Lower.select(adapter, base({ entries: [scopedCount([inSub])] }));
    expect(rows.map((row) => [row["id"], row["$a:0"]])).toEqual([[1, 2], [2, 0], [3, 0], [4, 0]]);
    const leaf = Query.Operand.leaf(adapter.lastSelect().annotations!.entries[0]!) as { scalar: Query.Scalar };
    expect(leaf.scalar.conditions[1]).toMatchObject({ op: "in", value: [1, 2] });
  });
});

describe("lower-composite-comparisons", () => {
  test("lowers a composite inside a root annotation scalar", async () => {
    const composite: Query.Condition = {
      composite: [{ column: "amount" }, { column: "id" }],
      op: "gt",
      value: [50, 0],
    } as Query.Condition;
    const adapter = new FakeAdapter(seed(), {
      capabilities: { compositeComparisons: false },
      plugins: [lowerCompositeComparisons()],
    });
    const rows = await Lower.select(adapter, base({ entries: [scopedCount([composite])] }));
    expect(rows.map((row) => [row["id"], row["$a:0"]])).toEqual([[1, 2], [2, 0], [3, 0], [4, 0]]);
    const leaf = Query.Operand.leaf(adapter.lastSelect().annotations!.entries[0]!) as { scalar: Query.Scalar };
    expect(leaf.scalar.conditions.some((c) => "composite" in c)).toBe(false);
  });
});
```

Read the exact `in`-subquery and composite IR shapes from
`tests/runtime/exists.test.ts` and `tests/runtime/composite.test.ts` and adjust
the two literals above to match (the `Subquery` type is in `Query.ts`).

The two scope plugins get hand-built tests over `PaymentMethod.busy`
(`chargesCount > 5`, true for payment methods 1 and 4). The scalar counts a
user's busy payment methods: user 1 owns 1, 2, 3 (one busy), user 2 owns 4
(one busy).

```ts
import { forwardScopes } from "../../src/plugins/forward-scopes.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";

const busyCount = (busy: Query.Condition): Query.StatementOperand => ({
  scalar: {
    model: "PaymentMethod",
    table: "payment_methods",
    select: { agg: "count", kind: "int64" },
    conditions: [
      { operand: { column: "user_id" }, op: "eq", outerColumn: "id", outerTable: "users" },
      busy,
    ],
  },
});

const users = (annotations: Query.Annotations): Query.Select => ({
  type: "select",
  model: "User",
  table: "users",
  conditions: [],
  order: [],
  includes: [],
  annotations,
});

describe("lower-scopes", () => {
  test("resolves a by-name scope arm inside a root annotation scalar", async () => {
    const adapter = new FakeAdapter(seed(), { plugins: [lowerScopes({ models: [PaymentMethod] })] });
    const rows = await Lower.select(
      adapter,
      users({ entries: [busyCount({ scope: { name: "busy", args: [] }, model: "PaymentMethod" })] }),
    );
    expect(rows.map((row) => [row["id"], row["$a:0"]])).toEqual([[1, 1], [2, 1]]);
    const leaf = Query.Operand.leaf(adapter.lastSelect().annotations!.entries[0]!) as { scalar: Query.Scalar };
    expect(json(leaf.scalar.conditions[1])).toEqual({
      and: [{ operand: { column: "charges_count" }, op: "gt", value: 5 }],
    });
  });
});

describe("forward-scopes", () => {
  test("forwards an annexed scope group inside a root annotation scalar as the by-name arm", async () => {
    const annexed = {
      and: [{ operand: { column: "charges_count" }, op: "gt", value: 5 }],
      [Query.scope]: { name: "busy", args: [], model: "PaymentMethod" },
    } as unknown as Query.Condition;
    const seen: Query.Select[] = [];
    const recorder = {
      name: "test.recorder",
      execute: (async (request: any, next: any) => {
        if (request.kind === "select") seen.push(request.query);
        return next(request);
      }) as any,
    };
    const adapter = new FakeAdapter(seed(), {
      plugins: [forwardScopes(), recorder, lowerScopes({ models: [PaymentMethod] })],
    });
    const rows = await Lower.select(adapter, users({ entries: [busyCount(annexed)] }));
    expect(rows.map((row) => [row["id"], row["$a:0"]])).toEqual([[1, 1], [2, 1]]);
    const leaf = Query.Operand.leaf(seen[0]!.annotations!.entries[0]!) as { scalar: Query.Scalar };
    expect(leaf.scalar.conditions[1]).toEqual({ scope: { name: "busy", args: [] }, model: "PaymentMethod" });
  });
});
```

(`PaymentMethod` is already imported from the helpers; add `Query` as a value
import since `Query.scope` is a runtime symbol.)

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/runtime/annotation-plugins.test.ts`
Expected: FAIL (the arrived IR still carries the unrewritten arm, or
FakeAdapter cannot evaluate the unlowered condition).

- [ ] **Step 3: Implement, one plugin at a time**

The pattern is identical in all five. Each plugin already has `projection(p)`
(and `orderEntry`, `node`). Add beside `projection`:

```ts
const annotations = (a: Query.Annotations): Query.Annotations => ({
  entries: a.entries.map((entry) =>
    Query.Operand.hasScalar(entry)
      ? Query.Operand.mapScalar(entry, (scalar) => ({
          ...scalar,
          conditions: conditions(scalar.conditions),
        }))
      : entry,
  ),
});
```

(`lower-scopes` threads `models` like its `projection` does; `lower-uncorrelated-subqueries`
is async and uses `loweredOperand(run, entry)` on entries where
`operandHasSubquery(entry)`, mirroring its `projection`.)

Extend each plugin's `node` mapper so the plain arm carries the rewritten list:

```ts
    : "conditions" in n
      ? {
          ...n,
          conditions: conditions(n.conditions),
          children: n.children.map(node),
          ...(n.annotations === undefined ? {} : { annotations: annotations(n.annotations) }),
        }
      : n;
```

Extend each select rewrite with the root list:

```ts
        ...(query.annotations === undefined ? {} : { annotations: annotations(query.annotations) }),
```

For the two plugins with a detector (`lower-scopes`: `requestHasArm`;
`lower-uncorrelated-subqueries`: the `!hasSubquery(...) && ...` early return),
add `annotationsHasArm(query.annotations)` / `annotationsHaveSubquery(...)` twins
of `projectionHasArm` / `projectionHasSubquery`, and a node-level check that
descends `node.annotations` and `node.children` (mirror `nodeHasArm` /
`nodeHasSubquery`).

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm vitest run tests/runtime/annotation-plugins.test.ts tests/runtime/forwarded-scopes.test.ts tests/runtime/plugins.test.ts`
Expected: PASS.

### Task 5: Lowering plugins and driver-date translation learn the arm

**Files:**
- Modify: `src/plugins/lower-projection.ts` (whole file), `src/plugins/lower-scalar-aggregates.ts:370-480`, `src/plugins/translate-driver-dates.ts:160-240`
- Test: `tests/runtime/annotation-plugins.test.ts` (append)

**Interfaces:**
- Produces: `lowerProjection()` strips `annotations` at the root and on nodes, evaluates column-rooted entries client-side, refuses scalar entries by name; `lowerScalarAggregates()` decorrelates root annotation scalar entries and refuses nested ones (v1, like its include refusal); `translateDriverDates()` converts `$a:<index>` by the entry's kind.

- [ ] **Step 1: Write the failing tests** (append)

```ts
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { translateDriverDates, pglite as pglitePreset } from "../../src/plugins/translate-driver-dates.js";

describe("lower-projection (column-rooted annotation entries)", () => {
  test("strips the arm, runs the plain select, and maps column entries client-side at every level", async () => {
    const adapter = new FakeAdapter(seed(), { plugins: [lowerProjection()] });
    const rows = await Lower.select(adapter, {
      ...nested({ entries: [{ column: "charges_count" }] }),
      annotations: { entries: [{ column: "email" }] },
    });
    expect(adapter.lastSelect().annotations).toBeUndefined();
    expect((adapter.lastSelect().includes[0] as any).annotations).toBeUndefined();
    expect(rows[0]!["$a:0"]).toBe("a@x.com");
    const pms = rows[0]!["paymentMethods"] as { [key: string]: unknown }[];
    expect(pms.map((pm) => pm["$a:0"])).toEqual([10, 0, 2]);
  });

  test("refuses a scalar entry by name before the round trip", async () => {
    const adapter = new FakeAdapter(seed(), { plugins: [lowerProjection()] });
    await expect(Lower.select(adapter, base({ entries: [scopedCount([])] }))).rejects.toThrow(
      /lower-projection: this annotation carries an association scalar/,
    );
    expect(adapter.calls).toEqual([]);
  });
});

describe("lower-scalar-aggregates (root annotation scalars)", () => {
  test("decorrelates a root scalar entry through one group round trip", async () => {
    const adapter = new FakeAdapter(seed(), {
      capabilities: { scalarSubqueries: false },
      plugins: [lowerScalarAggregates()],
    });
    const rows = await Lower.select(adapter, base({ entries: [{ column: "kind" }, scopedCount([])] }));
    expect(rows.map((row) => [row["id"], row["$a:0"], row["$a:1"]])).toEqual([
      [1, "card", 2],
      [2, "card", 0],
      [3, "bank", 1],
      [4, "bank", 0],
    ]);
    expect(adapter.calls.map((call) => call.method)).toEqual(["select", "group"]);
  });

  test("refuses a nested annotation scalar (v1)", async () => {
    const adapter = new FakeAdapter(seed(), {
      capabilities: { scalarSubqueries: false },
      plugins: [lowerScalarAggregates()],
    });
    await expect(Lower.select(adapter, nested({ entries: [scopedCount([])] }))).rejects.toThrow(
      /include node carries an association scalar/,
    );
  });
});

describe("translate-driver-dates", () => {
  class Event extends Model.define("Event", "events", {
    id: Column.Int32,
    at: Column.Instant,
    onDay: Column.PlainDate,
  }).base() {}

  test("converts a Date under $a:<index> by the entry's kind", async () => {
    const adapter = new FakeAdapter(
      {
        events: [
          {
            id: 1,
            at: new Date("2026-01-15T08:30:00.000Z"),
            on_day: new Date("2026-01-15T00:00:00.000Z"),
          },
        ],
      },
      { plugins: [translateDriverDates({ models: [Event], ...pglitePreset })] },
    );
    const rows = await Lower.select(adapter, {
      type: "select",
      model: "Event",
      table: "events",
      conditions: [],
      order: [],
      includes: [],
      annotations: { entries: [{ column: "at" }, { column: "on_day" }, { column: "id" }] },
    });
    expect(rows[0]!["$a:0"]).toBe("2026-01-15T08:30:00Z");
    expect(rows[0]!["$a:1"]).toBe("2026-01-15");
    expect(rows[0]!["$a:2"]).toBe(1);
  });
});
```

(`Model` and `Column` come from `../../src/Model.js` and
`../../src/model/Column.js`; FakeAdapter seeds under database column names, so
the row key is `on_day`.)

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/runtime/annotation-plugins.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement lower-projection**

Rewrite `execute` in `src/plugins/lower-projection.ts` so it handles both
fields. Keep the existing projection path intact; add before it:

```ts
const hasAnnotations = (query: Query.Select): boolean =>
  query.annotations !== undefined || query.includes.some(nodeHasAnnotations);

const nodeHasAnnotations = (node: Query.IncludeNode): boolean =>
  node.kind !== "aggregate" &&
  node.kind !== "polymorphicBelongsTo" &&
  (node.annotations !== undefined || node.children.some(nodeHasAnnotations));

/** Strips the arm at every level, remembering what to compute per table. */
const stripNode = (node: Query.IncludeNode): Query.IncludeNode =>
  node.kind !== "aggregate" && node.kind !== "polymorphicBelongsTo"
    ? (({ annotations: _dropped, ...rest }) => ({
        ...rest,
        children: node.children.map(stripNode),
      }))(node)
    : node;

const refuseScalars = (adapter: Adapter, entries: readonly Query.StatementOperand[]): void => {
  if (entries.some(Query.Operand.hasScalar))
    throw new Error(
      `${NAME}: this annotation carries an association scalar (a ` +
        `per-outer-row computed value), which cannot be recomputed from ` +
        `fetched rows. Execute through an adapter with native annotations ` +
        `and \`scalarSubqueries\`, or mount the lower-scalar-aggregates ` +
        `cure OUTERMOST of this plugin.`,
    );
  for (const entry of entries) Lower.assertEvaluable(adapter, entry, NAME);
};

const refuseNode = (adapter: Adapter, node: Query.IncludeNode): void => {
  if (node.kind === "aggregate" || node.kind === "polymorphicBelongsTo") return;
  if (node.annotations) refuseScalars(adapter, node.annotations.entries);
  node.children.forEach((child) => refuseNode(adapter, child));
};

/** Maps entries onto rows in place (rows are fresh per query), then
 * descends plain children with their own lists. */
const annotateRows = (
  adapter: Adapter,
  rows: readonly Adapter.Row[],
  table: string,
  annotations: Query.Annotations | undefined,
  nodes: readonly Query.IncludeNode[],
): void => {
  for (const row of rows) {
    const mutable = row as { [key: string]: unknown };
    annotations?.entries.forEach((entry, index) => {
      mutable[`$a:${index}`] = Lower.operandOver(adapter, entry, row, table) ?? null;
    });
    for (const node of nodes) {
      if (node.kind === "aggregate" || node.kind === "polymorphicBelongsTo") continue;
      const child = mutable[node.key];
      const children = Array.isArray(child)
        ? (child as Adapter.Row[])
        : child !== null && typeof child === "object"
          ? [child as Adapter.Row]
          : [];
      annotateRows(adapter, children, node.table, node.annotations, node.children);
    }
  }
};
```

Then at the top of `execute`, before the projection branch:

```ts
  if (request.kind === "select" && hasAnnotations(request.query) && request.query.projection === undefined) {
    const query = request.query;
    if (query.annotations) refuseScalars(context.adapter, query.annotations.entries);
    query.includes.forEach((node) => refuseNode(context.adapter, node));
    const { annotations: _dropped, ...stripped } = query;
    const rows = (await next({
      kind: "select",
      query: { ...stripped, includes: query.includes.map(stripNode) },
    })) as readonly Adapter.Row[];
    annotateRows(context.adapter, rows, query.table, query.annotations, query.includes);
    return rows;
  }
```

Update the file's header comment to mention the arm.

- [ ] **Step 4: Implement lower-scalar-aggregates**

In the dispatch (`src/plugins/lower-scalar-aggregates.ts:440-480`) add:

```ts
  const annotationEntries =
    select?.annotations?.entries.some(Query.Operand.hasScalar) === true;
  const nestedAnnotationScalars =
    select !== undefined && select.includes.some(nodeHasAnnotationScalar);
```

with

```ts
const nodeHasAnnotationScalar = (node: Query.IncludeNode): boolean =>
  node.kind !== "aggregate" &&
  node.kind !== "polymorphicBelongsTo" &&
  ((node.annotations?.entries.some(Query.Operand.hasScalar) ?? false) ||
    node.children.some(nodeHasAnnotationScalar));
```

Fold `annotationEntries` into the early-return test, fold
`nestedAnnotationScalars` into the existing `includesCarry` refusal (same
message, it already says "an include node carries an association scalar"),
classify and `assertEvaluable` each root scalar annotation entry exactly as the
projection loop does, and add a plan function beside the projection plan:

```ts
/** Root annotation scalars: run the select with its scalar entries removed
 * (column-rooted entries stay, the adapter computes them natively), fetch
 * each scalar's grouped values once, and attach `$a:<index>` per row keyed
 * by the row's own outer column. Rows are whole, so no extra projection
 * entry is needed to carry the key. */
const annotationsPlan = async (
  adapter: Adapter,
  run: Adapter.Execute,
  query: Query.Select,
  conditions: readonly Query.Condition[],
): Promise<readonly Adapter.Row[]> => {
  const entries = query.annotations!.entries;
  const shapes = entries.map((entry) =>
    Query.Operand.hasScalar(entry) ? (classify(scalarOf(entry), query.table) as Shape) : undefined,
  );
  const innerIndex = new Map<number, number>();
  const innerEntries: Query.StatementOperand[] = [];
  entries.forEach((entry, index) => {
    if (shapes[index] === undefined) {
      innerIndex.set(index, innerEntries.length);
      innerEntries.push(entry);
    }
  });
  const rows = await run({
    kind: "select",
    query: {
      ...query,
      conditions,
      ...(innerEntries.length === 0 ? { annotations: undefined } : { annotations: { entries: innerEntries } }),
    },
  });
  const valueMaps = await Promise.all(
    entries.map((entry, index) =>
      shapes[index] === undefined
        ? Promise.resolve(undefined)
        : groupValues(run, scalarOf(entry), shapes[index]!),
    ),
  );
  return rows.map((row) => {
    const out: { [alias: string]: unknown } = { ...row };
    entries.forEach((entry, index) => {
      const shape = shapes[index];
      if (shape === undefined) {
        out[`$a:${index}`] = row[`$a:${innerIndex.get(index)!}`] ?? null;
        return;
      }
      const raw = valueMaps[index]!.get(row[shape.outerColumn]);
      const base = raw === undefined ? (shape.agg.agg === "count" ? 0 : null) : raw;
      out[`$a:${index}`] = overGroupValue(adapter, entry, scalarOf(entry).table, base) ?? null;
    });
    return out;
  });
};
```

Match the helper names (`classify`, `Shape`, `scalarOf`, `groupValues`,
`overGroupValue`) to the file's actual exports; they exist for the projection
plan. Dispatch to `annotationsPlan` when `annotationEntries` is true and no
projection is present (a projected select has no annotations by construction;
if both appear, throw naming the conflict). When the inner select strips the
`annotations` key, delete the property rather than setting it to `undefined`
(hand-built-IR consumers compare with `toEqual`).

- [ ] **Step 5: Implement translate-driver-dates**

In `src/plugins/translate-driver-dates.ts`, add beside `walkGroup`:

```ts
  /** Annotation entries under `$a:<index>`: a bare column by its column's
   * kind, a derived entry by the node's declared kind, a scalar by its
   * aggregate's declared kind (count/sum/avg never convert) or, for a
   * singular-path column or min/max, by the terminal column's kind through
   * the scalar's model. */
  const annotationKinds = (
    modelName: string,
    annotations: Query.Annotations | undefined,
  ): readonly (Kind | undefined)[] =>
    (annotations?.entries ?? []).map((entry) => {
      const column = Query.Operand.columnName(entry);
      if (column !== undefined) return new Map(columnsFor(modelName)).get(column);
      if ("derived" in entry) return convertible(entry.derived.kind);
      const leaf = Query.Operand.leaf(entry);
      if (!("scalar" in leaf)) return undefined;
      const select = leaf.scalar.select;
      if ("agg" in select && (select.agg === "count" || select.agg === "sum" || select.agg === "avg"))
        return undefined;
      const inner = "operand" in select ? Query.Operand.columnName(select.operand) : undefined;
      return inner === undefined ? undefined : new Map(columnsFor(leaf.scalar.model)).get(inner);
    });
```

In `walk`, after converting the row's own columns and before descending
children, convert the aliases:

```ts
      annotationKinds(modelName, annotations).forEach((kind, index) => {
        const alias = `$a:${index}`;
        if (kind !== undefined && alias in mutable)
          mutable[alias] = convert(mutable[alias], kind, options, `${modelName}.${alias}`);
      });
```

`walk` gains an `annotations` parameter; the root call passes
`request.query.annotations`, the child recursion passes `node.annotations`.

- [ ] **Step 6: Run to verify it passes**

Run: `pnpm vitest run tests/runtime/annotation-plugins.test.ts tests/runtime/projection-plugins.test.ts tests/runtime/translate-driver-dates.test.ts`
Expected: PASS.

### Task 6: The buckets form moves onto the arm

**Files:**
- Modify: `src/model/Relation.ts:3898-3906` (`runAll`), `src/model/Relation.ts:3878-3896` (`buildSelect`), `src/model/Relation.ts:4099-4126` (`grouped(...).all`)
- Modify: `tests/runtime/derived-positions.test.ts:198-209`
- Test: `tests/integration/kysely.test.ts` (append)

**Interfaces:**
- Consumes: `Query.Select.annotations`, `$state` from `Record.ts` (exported; `state.row` is the raw adapter row).
- Produces: `buildSelect(state, tree, overrides)` accepts `annotations` in `overrides`; `runAll` forwards it.

- [ ] **Step 1: Update the existing FakeAdapter test and write the PGlite test**

In `tests/runtime/derived-positions.test.ts`, the buckets test's opaque
expectation changes: the refusal no longer comes from core's
`assertEvaluable` but from the adapter, which on FakeAdapter is the matcher.
Replace the regex:

```ts
    await expect(Charge.on(fake).groupBy((c) => opaqueKey(c.amount)).all()).rejects.toThrow(
      /"test\.opaqueKey" has no in-memory semantics/,
    );
```

and add, in the same test, that the select carried the arm:

```ts
    const query = (fake.calls.at(-1) as { query: Query.Select }).query;
    expect(json(query.annotations)).toEqual({ entries: [twiceNode({ column: "amount" }, 2)] });
```

(Move that assertion right after the `twice` buckets call, before the opaque
one.)

Append to `tests/integration/kysely.test.ts`, inside the existing describe
that defines `twiceKysely`:

```ts
  test("the buckets form keys an opaque derivation in the database", async () => {
    const opaqueKey = Derivation.define("test.opaqueKey", Column.Int32)<Record<string, never>>().output(
      Column.Int32,
    );
    const binding = KyselyAdapter.Derivation.define(
      opaqueKey,
      () => (of) => (eb, sqlTag) => sqlTag`(${of(eb, sqlTag)} * 2)`,
    );
    const bound = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [{ name: "test.opaque", derivations: [binding] }],
    });
    const buckets = await Charge.on(bound).groupBy((c) => opaqueKey(c.amount)).all();
    expect([...buckets.keys()].sort((a, b) => a! - b!)).toEqual([50, 100, 200]);
    expect(buckets.get(200)!.map((c) => c.id)).toEqual([1]);
  });
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/runtime/derived-positions.test.ts tests/integration/kysely.test.ts -t "buckets"`
Expected: FAIL (core still refuses the opaque key by name; `annotations` absent).

- [ ] **Step 3: Implement**

In `buildSelect`, widen `overrides` to
`Partial<Pick<Query.Select, "order" | "limit" | "annotations">>` and spread:

```ts
    ...(overrides?.annotations === undefined ? {} : { annotations: overrides.annotations }),
```

Same widening on `runAll`'s `overrides` parameter.

In `grouped(pick).all`, replace the body:

```ts
    all: async () => {
      const meta = Reflect_.of(model);
      // Derived keys are computed by the database beside each row (the
      // annotation arm), never by the matcher: the group statement already
      // evaluates keys in the database, and the two forms must agree.
      const derived = pick.entries.filter((e) => e.prop === undefined);
      const records = await runAll(
        state,
        derived.length === 0 ? undefined : { annotations: { entries: derived.map((e) => e.operand) } },
      );
      const map = bucketsOf(pick);
      for (const record of records) {
        const row = (record as { [$state]: { row: Adapter.Row } })[$state].row;
        let derivedIndex = 0;
        const key = groupKeyOf(
          pick,
          pick.entries.map((e) =>
            e.prop === undefined ? e.decode(row[`$a:${derivedIndex++}`]) : record[e.prop],
          ),
        );
        map.getOrInsertComputed(key, () => []).push(record);
      }
      return map;
    },
```

Import `$state` from `./Record.js` (it is exported there; check the import
list at the top of `Relation.ts` and add it). Remove the `Lower.assertEvaluable`
loop and the `adapter` binding that only served it. Delete the now-unused
`Lower.operandOver` import only if nothing else in the file uses it.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm vitest run tests/runtime/derived-positions.test.ts tests/runtime/buckets.test.ts tests/runtime/aggregate.test.ts tests/integration/kysely.test.ts`
Expected: PASS.

- [ ] **Step 5: Full suite and typecheck**

Run: `pnpm test && pnpm typecheck`
Expected: all green (1012 tests plus the new ones).

- [ ] **Step 6: Review gate.** Run `/code-review` over the slice 1 diff. Fix
  findings before Task 7.

---

## Slice 2: the face

### Task 7: `Preload.annotate`, the include slot, record state, and the member

**Files:**
- Modify: `src/model/Record.ts:147-160` (symbol keys), `src/model/Record.ts:1014-1076` (resolved/state types), `src/model/Record.ts:1116-1156` (`materialize`), `src/model/Record.ts:1905-1935` (`includeInto`)
- Modify: `src/model/Relation.ts:3102-3110` (`mergeIncludes`), `src/model/Relation.ts:3330-3340` (`resolveIncludes` entry), `src/model/Relation.ts:3822-3860` (`resolveProjectionEntry`, add `schema`), `src/model/Relation.ts:3878-3896` (`buildSelect`), `src/model/Relation.ts:4284-4310` (reuse the pick validation)
- Modify: `src/model/Preload.ts` (add `annotate`), `src/Orm.ts:105-127` (`Configuration.annotations`)
- Test: `tests/runtime/annotations.test.ts` (create)

**Interfaces:**
- Produces (runtime):
  - `Record.annotationsKey: unique symbol` (`Symbol("orm.preload.annotations")`).
  - `Record.AnnotationDefinition = { readonly value: Query.StatementOperand; readonly decode: (raw: unknown) => unknown; readonly schema: Column.Any; readonly enumerable: boolean | undefined }`.
  - `Record.AnnotationSpec = { readonly pick: (refs: any) => any; readonly options: { readonly enumerable?: boolean } | undefined }`: what a spec STORES. The pick runs at include time (`resolveIncludes`), never at spec creation, so a spec authored at module scope beside its class never reflects a target class eagerly (the `Preload.aggregate` precedent; lower-scopes refuses mount-time reflection for the same TDZ reason).
  - The slot value is `readonly AnnotationSpec[]`, composition order; `AnnotationDefinitions = { readonly [key: string]: AnnotationDefinition }` is what resolving the list yields, keys folded last-wins in list order.
  - `Record.ResolvedAnnotation = AnnotationDefinition & { readonly key: string }`; `ResolvedTree` gains `readonly [annotationsKey]?: readonly ResolvedAnnotation[]`.
  - `RecordState.annotations: Map<string, { value, entry: ResolvedAnnotation }>` (decoded, with the entry for the serializer), `RecordState.rawAnnotations: readonly AnnotationSpec[]` (the specs the stored values resolved from, re-run by `record.include`).
  - `Relation.resolveAnnotationSpecs(model, specs, what): readonly ResolvedAnnotation[]` (exported): runs each pick against the model's refs in order, classifies entries as projection does, folds keys last-wins, refuses an empty pick and a member collision by name.
  - `Preload.annotate(model, pick, options?)` returns `{ [annotationsKey]: [{ pick, options }] }`; `model` is a type anchor only at runtime (the resolving position's model is the authority).
  - `Orm.Configuration.annotations?: { readonly enumerable?: boolean }`.

- [ ] **Step 1: Write the failing runtime tests**

```ts
// tests/runtime/annotations.test.ts
import { beforeEach, describe, expect, test } from "vitest";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import Preload from "../../src/model/Preload.js";
import Orm from "../../src/Orm.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { Charge, PaymentMethod, User, seed } from "../helpers/models.js";

// The annotation face (annotations.md): Preload.annotate is the primitive,
// specs sit anywhere a preload spec does, the member is sync and typed,
// `enumerable` decides what plain JavaScript sees, last wins across specs,
// and a key colliding with a record member is refused before any row loads.

const twice = Derivation.define("test.twice", [Column.Int32, Column.Int64.number])<{
  readonly by: number;
}>((value, { by }) => value * by).output(Column.Int64.number);

describe("Preload.annotate at the root", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    Orm.configure({ annotations: undefined });
  });

  test("members land decoded, sync, beside the columns; the IR carries the arm", async () => {
    const withCounts = Preload.annotate(PaymentMethod, (pm) => ({
      n: pm.charges.count(),
      total: pm.charges.sum((c) => c.amount),
      doubled: twice(pm.chargesCount, { by: 2 }),
      ownerEmail: pm.user.email,
    }));
    const pms = await PaymentMethod.on(adapter).includes(withCounts).order((pm) => pm.id).all();
    expect(pms.map((pm) => [pm.id, pm.n, pm.total, pm.doubled, pm.ownerEmail])).toEqual([
      [1, 2, 150, 20, "a@x.com"],
      [2, 0, null, 0, "a@x.com"],
      [3, 1, 25, 4, "a@x.com"],
      [4, 0, null, 14, "b@x.com"],
    ]);
    const query = adapter.lastSelect();
    expect(query.annotations!.entries).toHaveLength(4);
    expect(json(query.annotations!.entries[2])).toEqual({
      derived: { of: { column: "charges_count" }, name: "test.twice", args: { by: 2 }, kind: "int64" },
    });
    expect(query.includes).toEqual([]);
  });

  test("enumerable by default: keys, spread, and assignment refusal", async () => {
    const pm = (await PaymentMethod.on(adapter)
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })))
      .find(1))!;
    expect(Object.keys(pm)).toContain("n");
    expect({ ...pm }.n).toBe(2);
    expect(() => {
      (pm as { n: number }).n = 5;
    }).toThrow(TypeError);
  });

  test("enumerable: false per spec: a hidden getter, like an association member", async () => {
    const pm = (await PaymentMethod.on(adapter)
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }), { enumerable: false }))
      .find(1))!;
    expect(pm.n).toBe(2);
    expect(Object.keys(pm)).not.toContain("n");
    expect({ ...pm }).not.toHaveProperty("n");
  });

  test("the program default is Orm.config.annotations.enumerable; per spec wins", async () => {
    Orm.configure({ annotations: { enumerable: false } });
    const hidden = (await PaymentMethod.on(adapter)
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })))
      .find(1))!;
    expect(Object.keys(hidden)).not.toContain("n");
    const shown = (await PaymentMethod.on(adapter)
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }), { enumerable: true }))
      .find(1))!;
    expect(Object.keys(shown)).toContain("n");
  });

  test("an empty pick is refused by name, at include time, before any row loads", async () => {
    await expect(
      PaymentMethod.on(adapter).includes(Preload.annotate(PaymentMethod, () => ({}))).all(),
    ).rejects.toThrow(/includes on model PaymentMethod: an empty pick annotates nothing/);
    expect(adapter.calls).toEqual([]);
  });

  test("the pick does not run at spec creation", () => {
    let ran = 0;
    Preload.annotate(PaymentMethod, (pm) => {
      ran += 1;
      return { n: pm.charges.count() };
    });
    expect(ran).toBe(0);
  });

  test("a null-valued annotation is null, enumerable or not", async () => {
    const pm = (await PaymentMethod.on(adapter)
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ top: pm.charges.max((c) => c.amount) })))
      .find(2))!;
    expect(pm.top).toBeNull();
    expect(Object.keys(pm)).toContain("top");
  });

  test("record.include(spec) adds and refreshes annotation members", async () => {
    const pm = (await PaymentMethod.on(adapter).find(1))!;
    expect("n" in pm).toBe(false);
    await pm.include(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })));
    expect((pm as { n: number }).n).toBe(2);
    adapter.tables["charges"]!.push({ id: 9, payment_method_id: 1, amount: 1 });
    await pm.include(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })));
    expect((pm as { n: number }).n).toBe(3);
  });
});

describe("nested specs", () => {
  test("a spec under an include annotates the included records on their own fetch", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const user = (await User.on(adapter)
      .includes({
        paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
      })
      .find(1))!;
    expect(user.paymentMethods.map((pm) => [pm.id, pm.n])).toEqual([[1, 2], [2, 0], [3, 1]]);
    const node = adapter.lastSelect().includes[0] as { annotations: Query.Annotations };
    expect(node.annotations.entries).toHaveLength(1);
  });

  test("a spec composed with a child tree under one key", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const user = (await User.on(adapter)
      .includes({
        paymentMethods: [{ charges: {} }, Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }))],
      })
      .find(1))!;
    expect(user.paymentMethods[0]!.n).toBe(2);
    expect(user.paymentMethods[0]!.charges).toHaveLength(2);
  });
});
```

(`adapter.tables` may be private; if so, construct a second FakeAdapter with
an extra charge row for the refresh case and call `pm.include` through
`PaymentMethod.on(second)`; the record's state adapter is the one it was
loaded with, so instead load the record from the second adapter after the
first include. Adjust the test to whichever is simplest; the behavior under
test is that the second `include` recomputes the value.)

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/runtime/annotations.test.ts`
Expected: FAIL, `Preload.annotate is not a function`.

- [ ] **Step 3: Symbol, types, and state in `Record.ts`**

After `recordsKey`:

```ts
// `annotationsKey`: the include-tree slot for annotation specs
// (annotations.md). A spec is `{ [annotationsKey]: [{ pick, options }] }`;
// it sits at the root of a tree or under an association key beside a child
// tree, and composition APPENDS slots in order. The picks run at include
// time against the resolving position's model, and their keys fold
// last-wins in that order.
export const annotationsKey = Symbol("orm.preload.annotations");

/** What a spec stores: the pick, unrun, and its options. */
export type AnnotationSpec = {
  readonly pick: (refs: any) => any;
  readonly options: { readonly enumerable?: boolean } | undefined;
};

export type AnnotationDefinition = {
  readonly value: Query.StatementOperand;
  readonly decode: (raw: unknown) => unknown;
  /** The schema the value decodes through (its column, a derivation's
   * output column, or the canonical column of an aggregate's kind): what
   * the serializer encodes it back through. */
  readonly schema: Column.Any;
  /** Per-spec visibility; undefined defers to Orm.config.annotations. */
  readonly enumerable: boolean | undefined;
};
export type AnnotationDefinitions = { readonly [key: string]: AnnotationDefinition };
export type ResolvedAnnotation = AnnotationDefinition & { readonly key: string };
```

Extend `ResolvedTree`:

```ts
export type ResolvedTree = {
  readonly [key: string]: ResolvedInclude;
  readonly [annotationsKey]?: readonly ResolvedAnnotation[];
};
```

Extend `RecordState` with:

```ts
  /** Decoded annotation values by member name (annotations.md), with the
   * resolved entry beside each (the serializer encodes through its
   * schema). */
  readonly annotations: Map<string, { readonly value: unknown; readonly entry: ResolvedAnnotation }>;
  /** The specs the stored values resolved from; record.include re-runs
   * them merged with the new demand. */
  rawAnnotations: readonly AnnotationSpec[];
```

In `materialize`, initialize both (`annotations: new Map(), rawAnnotations: []`)
and after the association getters loop add:

```ts
  storeAnnotations(record, (tree as any)[specsKey] ?? [], tree[annotationsKey] ?? [], row);
```

(`resolveIncludes` leaves the spec list it resolved from on the tree under
a second internal symbol, `specsKey`, so the record can keep it; see
Step 4.)

with

```ts
/** Decodes each entry from its positional alias into state and defines the
 * member: an own read-only data property when enumerable (spreads, keys,
 * snapshots see it; assignment throws in strict mode), else a hidden getter
 * reading state, the association-handle shape. */
const storeAnnotations = (
  record: any,
  specs: readonly AnnotationSpec[],
  entries: readonly ResolvedAnnotation[],
  row: Adapter.Row,
): void => {
  const state = stateOf(record);
  state.rawAnnotations = specs;
  entries.forEach((entry, index) => {
    const value = entry.decode(row[`$a:${index}`]);
    state.annotations.set(entry.key, { value, entry });
    const enumerable = entry.enumerable ?? Orm.config.annotations?.enumerable ?? true;
    Object.defineProperty(
      record,
      entry.key,
      enumerable
        ? { value, enumerable: true, writable: false, configurable: true }
        : { get: () => state.annotations.get(entry.key)?.value, enumerable: false, configurable: true },
    );
  });
};
```

In `includeInto`, merge the slot into `loaded` and read the entries from the
resolved tree:

```ts
  const loaded: { [key: string]: unknown; [annotationsKey]?: readonly AnnotationSpec[] } = {};
  for (const [key, raw] of state.rawIncludes) loaded[key] = raw;
  if (state.rawAnnotations.length > 0) loaded[annotationsKey] = state.rawAnnotations;
  const tree = await resolveIncludes(state.cls, mergeIncludes(loaded, includes));
  const annotations = tree[annotationsKey] ?? [];
  const rows = await Lower.select(state.adapter, {
    ...,
    ...(annotations.length === 0 ? {} : { annotations: { entries: annotations.map((a) => a.value) } }),
  });
  ...
  for (const [key, entry] of Object.entries(tree)) storePreload(record, key, entry, row);
  storeAnnotations(record, (tree as any)[specsKey] ?? [], annotations, row);
```

`Record.ts` must import `Orm` (check for a cycle: `Record.ts` already reads
`Orm.config.matcher` at line 1093, so the import exists).

- [ ] **Step 4: Merge and resolve in `Relation.ts`**

`mergeIncludes` merges the slot by spread (symbol keys are invisible to
`Object.keys`, so this is explicit):

```ts
export const mergeIncludes = (base: any, extra: any): any => {
  const merged: any = { ...base };
  for (const key of Object.keys(extra ?? {})) {
    const previous = merged[key];
    const next = normalizeIncludeValue(extra[key]);
    merged[key] = previous === undefined ? next : mergeTop(previous, next);
  }
  // Annotation specs append in composition order; keys fold last-wins when
  // the picks run at resolve (annotations.md "Conflicts").
  const slot = extra?.[annotationsKey];
  if (slot !== undefined) merged[annotationsKey] = [...(base?.[annotationsKey] ?? []), ...slot];
  return merged;
};
```

`mergeTop` (the per-value merge used for array values and chained branch
values) must carry the slot the same way when both sides are plain child
trees; find where it merges two plain objects and add the same two lines.
`normalizeIncludeValue` must leave a spec value (an object whose only key is
the symbol) intact as a plain child tree.

`resolveIncludes` runs the slot's specs and returns the entries alongside
the keyed tree (before the `return tree` at the end of the function):

```ts
  const specs = (includes as any)?.[annotationsKey] as readonly AnnotationSpec[] | undefined;
  if (specs !== undefined && specs.length > 0) {
    (tree as any)[annotationsKey] = resolveAnnotationSpecs(model, specs, `includes on model ${meta.name}`);
    (tree as any)[specsKey] = specs;
  }
```

`specsKey` is `export const specsKey = Symbol("orm.preload.annotationSpecs")`
in `Record.ts`, beside `annotationsKey`: the resolved tree keeps the specs it
resolved from so `storeAnnotations` can hand them to record state. The picks
run here, at include time, against the model of the resolving position
(the root model, or the association's target one level down), never at spec
creation.

`buildSelect` adds the root list; the plain node construction inside
`resolveIncludes` adds the nested list:

```ts
    // buildSelect
    ...((tree[annotationsKey]?.length ?? 0) === 0
      ? {}
      : { annotations: { entries: tree[annotationsKey]!.map((a) => a.value) } }),
```

```ts
    // the plain node, after `via`
    ...((children[annotationsKey]?.length ?? 0) === 0
      ? {}
      : { annotations: { entries: children[annotationsKey]!.map((a) => a.value) } }),
```

Also the through-path's innermost node (the `child` whose `children` come
from the resolved `children` tree) gets the same spread.

Add `schema` to `ResolvedProjectionEntry` and set it in each arm of
`resolveProjectionEntry`: the derived arm's `output`; the column arm's
`Reflect_.of(model).columns[prop]`; the scalar arm computed by a sibling of
`decodeScalar`:

```ts
/** The schema a scalar's value decodes through (decodeScalar's codec, as a
 * column): count/sum/avg by declared kind, min/max and singular-path
 * columns by the terminal column, a derived singular select by its output. */
const scalarSchema = (root: any, scalar: Query.Scalar): Column.Any => {
  const select = scalar.select;
  const column = "operand" in select ? Query.Operand.columnName(select.operand) : undefined;
  if ("agg" in select && (select.agg === "count" || select.agg === "sum" || select.agg === "avg" || column === undefined))
    return Column.ofKind(select.kind);
  if (column === undefined) {
    const output = Derived.outputOf((select.operand as { derived: object }).derived);
    return output ?? Column.ofKind("text");
  }
  const target = modelByName(root, scalar.model);
  return Reflect_.of(target).columns[propForColumn(target, column)]!;
};
```

Then the pick resolver and the collision check:

```ts
const RESERVED_RECORD_MEMBERS = new Set(["include", "toJSON"]);

/** A key may never shadow something the record already has: a column, an
 * association, a method or getter on the class, or core's own record
 * surface. Type-level refusal is RefuseMemberCollisions on the includes
 * overload; this is its runtime twin, before any row loads. */
export const assertNoMemberCollision = (model: any, key: string, what: string): void => {
  const meta = Reflect_.of(model);
  const reason =
    key in meta.columns
      ? "a column"
      : meta.associations.has(key)
        ? "an association"
        : RESERVED_RECORD_MEMBERS.has(key)
          ? "part of the record surface"
          : key in model.prototype
            ? "a member of the class"
            : undefined;
  if (reason !== undefined)
    throw new Error(
      `${what} on model ${meta.name}: annotation "${key}" collides with an ` +
        `existing member of the record (${reason}). Pick another key.`,
    );
};

/** Runs each annotation spec's pick against the model's refs, in order,
 * classifies every entry exactly as a projection pick (the same surface,
 * the same codecs), and folds keys last-wins: a later spec's definition
 * replaces an earlier one's, enumerable setting included. */
export const resolveAnnotationSpecs = (
  model: any,
  specs: readonly AnnotationSpec[],
  what: string,
): readonly ResolvedAnnotation[] => {
  const definitions = new Map<string, ResolvedAnnotation>();
  for (const spec of specs) {
    if (typeof spec.pick !== "function")
      throw new Error(`${what} takes a pick callback ((m) => ({ key: m.column, ... })).`);
    const picked = spec.pick(whereRefs(model));
    if (picked === null || typeof picked !== "object" || Array.isArray(picked) || columnSym in picked || scalarSym in picked)
      throw new Error(`${what} takes an object pick ((m) => ({ key: m.column, ... })).`);
    const keys = Object.keys(picked);
    if (keys.length === 0)
      throw new Error(`${what}: an empty pick annotates nothing; pick at least one entry.`);
    for (const key of keys) {
      assertNoMemberCollision(model, key, what);
      const entry = resolveProjectionEntry(model, key, picked[key], `${what}, entry "${key}",`);
      // Map insertion order is first-definition order; delete first so a
      // replaced key takes the LATER position, matching the type-level
      // object-spread fold.
      definitions.delete(key);
      definitions.set(key, {
        key,
        value: entry.value,
        decode: entry.decode,
        schema: entry.schema,
        enumerable: spec.options?.enumerable,
      });
    }
  }
  return [...definitions.values()];
};
```

- [ ] **Step 5: `Preload.annotate` and the config field**

In `src/model/Preload.ts` (nothing from `Relation.js` is needed; the pick is
stored, not run):

```ts
  export namespace Annotate {
    /** CLOSED, the Scope.Options precedent: `enumerable` is core's whole
     * vocabulary here. */
    export type Options = { readonly enumerable?: boolean };
  }

  /** Demand computed members beside the records: one callback returning an
   * object, projection's pick surface (own columns, singular-path columns,
   * association aggregates, derivations over any of them). The spec sits
   * anywhere a preload spec does; `SomeModel.annotate(pick)` is sugar for
   * `includes(Preload.annotate(SomeModel, pick))`. */
  export function annotate(
    _model: Class,
    pick: (refs: any) => any,
    options?: Annotate.Options,
  ): any {
    // Deferred: the pick runs at include time against the resolving
    // position's model (resolveAnnotationSpecs), so a spec at module scope
    // beside its class never reflects a target class eagerly.
    return { [Record_.annotationsKey]: [{ pick, options }] };
  }
```

(The typed overload lands in Task 8; this task keeps `any` so the runtime
tests run.) In `src/Orm.ts` `Configuration`, after `polymorphic`:

```ts
    /** Annotation members' visibility to plain JavaScript (spread, keys,
     * snapshots; annotations.md): the program default, overridden per spec
     * by `Preload.annotate(..., { enumerable })`. Built-in default true. */
    annotations?: {
      readonly enumerable?: boolean;
    };
```

- [ ] **Step 6: Run to verify it passes**

Run: `pnpm vitest run tests/runtime/annotations.test.ts tests/runtime/preloads.test.ts tests/runtime/aggregate-preloads.test.ts tests/runtime/through.test.ts`
Expected: PASS (the tests still type-check loosely because `annotate` returns
`any`; the typed surface is Task 8).

### Task 8: Types: the slot, the merge arm, the members, the collision refusal

**Files:**
- Modify: `src/model/Record.ts:742-806` (`RecordType`), `src/model/Record.ts:809-822` (`Includes`), `src/model/Record.ts:940-950` (`MergeIncludes`)
- Modify: `src/model/Relation.ts:217-238` (beside `ValidTags`), `src/model/Relation.ts:1219-1221` (`includes` signature), `src/model/Record.ts:795-800` (record `include` signature), `src/model/Define.ts:137-140` (static `includes`)
- Modify: `src/model/Preload.ts` (typed `annotate` overload)
- Test: `tests/types/annotations.test-d.ts` (create), `tests/rename/rename.test.ts` (append one case)

**Interfaces:**
- Produces (types):
  - `Record.AnnotationEntry<T> = AnnotationDefinition & { readonly [annotationType]?: T }` (phantom).
  - `Record.AnnotationsOf<I>`, `Record.AnnotationMembers<I>`.
  - `Record.Includes<Inst>` gains `& { readonly [annotationsKey]?: { readonly [key: string]: AnnotationEntry<unknown> } }`.
  - `Record.MergeIncludes<A, B>` excludes the slot from the keyed fold and adds `Omit<AnnotationsOf<A>, keyof AnnotationsOf<B>> & AnnotationsOf<B>` under the slot.
  - `Record.RecordType<Inst, I>` intersects `AnnotationMembers<I>`.
  - `Relation.RefuseMemberCollisions<Inst, Tree>`.
  - `Preload.annotate<M, R extends ProjectionPick>(model, pick: (refs: WhereRefs<InstanceType<M>>) => R, options?) : Spec<M, { readonly [annotationsKey]: { readonly [K in keyof R]: AnnotationEntry<ProjectedValue<{}, R[K]>> } }>`.

- [ ] **Step 1: Write the failing type tests**

```ts
// tests/types/annotations.test-d.ts
import { describe, expectTypeOf, test } from "vitest";
import Preload from "../../src/model/Preload.js";
import { Charge, PaymentMethod, User } from "../helpers/models.js";

// Annotation types (annotations.md): an intersection member on the record,
// typed by the pick through projection's entry types; last wins across
// specs; a key colliding with a record member is a refused ARGUMENT on
// `includes` (probed 2026-10-14).

describe("members", () => {
  test("the member mirrors the pick's entry types", async () => {
    const pm = await PaymentMethod.includes(
      Preload.annotate(PaymentMethod, (pm) => ({
        n: pm.charges.count(),
        total: pm.charges.sum((c) => c.amount),
        email: pm.user.email,
      })),
    ).first();
    expectTypeOf(pm!.n).toEqualTypeOf<number>();
    expectTypeOf(pm!.total).toEqualTypeOf<number | null>();
    expectTypeOf(pm!.email).toEqualTypeOf<string | null>();
    expectTypeOf(pm!.kind).toEqualTypeOf<"card" | "bank">();
  });

  test("a bare record has no annotation members", async () => {
    const pm = await PaymentMethod.relation().first();
    // @ts-expect-error not annotated
    void pm!.n;
  });

  test("nested specs annotate the included records", async () => {
    const user = await User.includes({
      paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
    }).first();
    expectTypeOf(user!.paymentMethods[0]!.n).toEqualTypeOf<number>();
  });
});

describe("conflicts", () => {
  test("a column, association, or record-surface key is refused at the argument", () => {
    // @ts-expect-error column
    PaymentMethod.includes(Preload.annotate(PaymentMethod, (pm) => ({ kind: pm.charges.count() })));
    // @ts-expect-error association
    PaymentMethod.includes(Preload.annotate(PaymentMethod, (pm) => ({ charges: pm.charges.count() })));
    // @ts-expect-error record surface
    PaymentMethod.includes(Preload.annotate(PaymentMethod, (pm) => ({ toJSON: pm.charges.count() })));
  });

  test("last wins across chained calls: the type of the last definition", async () => {
    const pm = await PaymentMethod.includes(
      Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count(), m: pm.user.email })),
    )
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.sum((c) => c.amount) })))
      .first();
    expectTypeOf(pm!.n).toEqualTypeOf<number | null>();
    expectTypeOf(pm!.m).toEqualTypeOf<string | null>();
  });

  test("an any pick degrades without refusal", () => {
    PaymentMethod.includes(Preload.annotate(PaymentMethod, (pm: any) => ({ kind: pm.charges.count() })));
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run --typecheck tests/types/annotations.test-d.ts`
Expected: FAIL (`n` does not exist; the expect-error lines are unused).

- [ ] **Step 3: Implement the types in `Record.ts`**

After `AnnotationDefinition`:

```ts
declare const annotationType: unique symbol;
/** A definition carrying its value type as a phantom (the spec's typing). */
export type AnnotationEntry<T> = AnnotationDefinition & { readonly [annotationType]?: T };

export type AnnotationsOf<I> = I extends { readonly [annotationsKey]: infer A } ? A : {};
/** The record's annotation members: one read-only property per key, typed
 * by the entry's phantom. Homomorphic over the slot so each key's type is
 * the LAST definition's (MergeIncludes folds the slot by spread). */
export type AnnotationMembers<I> = {
  readonly [K in keyof AnnotationsOf<I>]: AnnotationsOf<I>[K] extends AnnotationEntry<infer T> ? T : never;
};
```

`Includes<Inst>`:

```ts
export type Includes<Inst> = {
  [K in keyof Inst as ...]: ...;
} & {
  /** The annotation slot (Preload.annotate); never authored by hand. */
  readonly [annotationsKey]?: { readonly [key: string]: AnnotationEntry<unknown> };
};
```

`MergeIncludes<A, B>`:

```ts
export type MergeIncludes<A, B> = {
  [K in Exclude<keyof A | keyof B, typeof specKey | typeof annotationsKey>]: ...
} & ([keyof AnnotationsOf<A> | keyof AnnotationsOf<B>] extends [never]
  ? {}
  : {
      readonly [annotationsKey]: Omit<AnnotationsOf<A>, keyof AnnotationsOf<B>> & AnnotationsOf<B>;
    });
```

`RecordType<Inst, I>`: append `& AnnotationMembers<I>` after the existing
second intersection member (the one with `include` and `toJSON`).

`includes`/`include` signatures in `Relation.ts:1219`, `Record.ts:795`, and
`Define.ts:137` gain the third intersected constraint
`& RefuseMemberCollisions<Inst, I2>` on the argument (the array overload is
Task 9; apply it to the single-tree form now so this task's tests pass):

```ts
/** Refuses an annotation key that names an existing record member at the
 * ARGUMENT (the ValidTags pattern): every slot key maps to `unknown`, a
 * colliding key to a TypeError the literal cannot satisfy. Degrades to
 * `unknown` under `any`. */
export type RefuseMemberCollisions<Inst, Tree> = Tree extends {
  readonly [annotationsKey]: infer A;
}
  ? {
      readonly [annotationsKey]: {
        readonly [K in keyof A]: K extends keyof RecordType<Inst>
          ? Orm.TypeError<`annotation "${K & string}" collides with an existing member of the record`>
          : unknown;
      };
    }
  : unknown;
```

Replace that root-only form with the probed lazy walk (annotations.md
"Conflicts", second probe round), which refuses at every level with the path
in the message. Place it in `Relation.ts` beside `ValidTags`; `RecordType` and
`Association` are already imported there:

```ts
type IsAny<T> = 0 extends 1 & T ? true : false;

/** This level's slot keys that name an existing member of the record, as
 * message strings carrying the path. Shallow: one level only. */
type RootCollisions<Inst, Tree, Path extends string> = Tree extends {
  readonly [annotationsKey]: infer A;
}
  ? {
      [K in keyof A]: K extends keyof RecordType<Inst>
        ? `annotation "${Path}${K & string}" collides with an existing member of the record`
        : never;
    }[keyof A]
  : never;

/** The refusal at one level: a TypeError the literal cannot satisfy when
 * this level collides, else `unknown`. `any` short-circuits. */
type RefuseLevel<Inst, Tree, Path extends string> = IsAny<Tree> extends true
  ? unknown
  : [RootCollisions<Inst, Tree, Path>] extends [never]
    ? unknown
    : Orm.TypeError<RootCollisions<Inst, Tree, Path>>;

/** The walk into association branches. A mapped OBJECT, so each branch is
 * evaluated only when compared (never eagerly per overload candidate), and
 * only REQUIRED keys are walked: a literal's keys are required, the wide
 * constraint's are all optional, so inference-time walks over the
 * constraint stop here instead of cycling the association graph. Two jobs
 * per level, one walk: refuse collisions, and LINK array branch values
 * element-wise onto the target's single-demand type (the branch value
 * type is a union of one demand and a tuple of demands, and a rename does
 * not reach the second element through the union's rest arm; the mapped
 * form keeps it, probed 2026-10-14). */
type LinkNested<Inst, Tree, Path extends string> = {
  readonly [K in keyof Tree & keyof Inst as {} extends Pick<Tree, K> ? never : K]: [
    Association.Target<Inst[K]>,
  ] extends [never]
    ? unknown
    : LinkIn<
        Association.Target<Inst[K]>,
        Inst[K] extends { readonly kind: "hasMany" | "hasManyThrough" } ? true : false,
        Tree[K],
        `${Path}${K & string}.`
      >;
};
type LinkIn<TI, Plural extends boolean, V, Path extends string> = V extends readonly unknown[]
  ? { readonly [J in keyof V]: V[J] & SingleIncludeValue<TI, Plural> & LinkAt<TI, V[J], Path> }
  : LinkAt<TI, V, Path>;
type LinkAt<Inst, Tree, Path extends string> = RefuseLevel<Inst, Tree, Path> &
  LinkNested<Inst, Tree, Path>;

/** The third intersected constraint on every include door (`includes`,
 * `record.include`, the static, `Preload.spec`): refuses an annotation key
 * that names an existing record member, root and nested, with the path in
 * the message, and links array branch elements for rename. Degrades to
 * `unknown` under `any`. */
export type LinkIncludes<Inst, Tree> = LinkAt<Inst, Tree, "">;
```

`SingleIncludeValue` is module-private in `Record.ts`; export it. The name
`RefuseMemberCollisions` in the rest of this plan means `LinkIncludes`.

Known elaboration gap (recorded in the doc, not a build failure): for a bare
spec directly under an association key, tsc's console elaboration prints the
branch union's array arm; the path-carrying `TypeError` is in the summary
line and in editor hovers. Add this type test beside the others in Step 1:

```ts
  test("nested collisions are refused with the path", () => {
    // @ts-expect-error column of the TARGET model
    User.includes({ paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ status: pm.charges.count() })) });
    // @ts-expect-error two levels down
    User.includes({ paymentMethods: { charges: Preload.annotate(Charge, (c) => ({ amount: c.paymentMethod.kind })) } });
    // @ts-expect-error inside an array branch value
    User.includes({ paymentMethods: [{ charges: {} }, Preload.annotate(PaymentMethod, (pm) => ({ status: pm.charges.count() }))] });
    // a ROOT member name is fine on the target
    User.includes({ paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ email: pm.user.email })) });
  });
```

- [ ] **Step 4: Type `Preload.annotate`**

Replace the untyped function with an overload pair:

```ts
  export function annotate<M extends Class, R extends ProjectionPick>(
    model: M,
    pick: (refs: WhereRefs<InstanceType<M>>) => R,
    options?: Annotate.Options,
  ): Spec<
    M,
    {
      readonly [Record_.annotationsKey]: {
        readonly [K in keyof R]: Record_.AnnotationEntry<ProjectedValue<{}, R[K]>>;
      };
    }
  >;
  export function annotate(model: Class, pick: (refs: any) => any, options?: Annotate.Options): any {
    ...
  }
```

Import `ProjectionPick`, `WhereRefs`, `ProjectedValue` as types from
`./Relation.js`.

- [ ] **Step 5: The rename case**

In `tests/rename/rename.test.ts`, add one case following the file's rig: a
spec `Preload.annotate(SomeModel, (m) => ({ d: m.<renamedColumn> }))` composed
into `includes`, then the rename applied; assert the pick still resolves (the
refs proxy renames) and the member type survives. Follow the exact pattern the
file uses for projection picks.

- [ ] **Step 6: Run to verify it passes**

Run: `pnpm vitest run --typecheck tests/types/annotations.test-d.ts && pnpm vitest run tests/rename/rename.test.ts && pnpm typecheck`
Expected: PASS and clean. Watch `--extendedDiagnostics` on `pnpm typecheck`
only if the suite slows noticeably; the probe measured under one percent.

### Task 9: The array overload of `includes`

**Files:**
- Modify: `src/model/Relation.ts:1219-1221` (type), `src/model/Relation.ts:4220-4221` (runtime), `src/model/Record.ts:795-800` (record `include` type), `src/model/Record.ts:1905` (`includeInto`), `src/model/Define.ts:137-140` (static)
- Test: `tests/runtime/annotations.test.ts` (append), `tests/types/annotations.test-d.ts` (append), `tests/rename/fixtures/queries.ts` and `tests/rename/rename.test.ts` (append)

**Interfaces:**
- Produces: two overloads, `includes(tree)` (today's) and `includes(trees: readonly Tree[])`, each tree an `Includes<Inst>`; the array folds left to right with `MergeIncludes`, one level deep. No variadic form and no per-argument union (annotations.md "The include door"). `Relation.FoldIncludes<Trees>`, `includeTreesOf(argument): readonly unknown[]`.

- [ ] **Step 1: Write the failing tests**

Runtime (append to `annotations.test.ts`):

```ts
describe("the include door", () => {
  test("an array of trees and specs, last wins in array order", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const a = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count(), k: pm.kind }));
    const b = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.sum((c) => c.amount) }));
    const pm = (await PaymentMethod.on(adapter).includes([{ charges: {} }, a, b]).find(1))!;
    expect(pm.n).toBe(150);
    expect(pm.k).toBe("card");
    expect(pm.charges).toHaveLength(2);
    expect(adapter.lastSelect().annotations!.entries).toHaveLength(2);
  });

  test("the chain order is the fold order", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const pm = (await PaymentMethod.on(adapter)
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.sum((c) => c.amount) })))
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })))
      .find(1))!;
    expect(pm.n).toBe(2);
  });

  test("an empty array is refused by name", () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod] });
    expect(() => PaymentMethod.on(adapter).includes([] as any)).toThrow(
      /includes\(\[\]\) on model PaymentMethod loads nothing; pass at least one tree/,
    );
  });
});
```

Types (append to `annotations.test-d.ts`):

```ts
describe("the include door", () => {
  test("the array overload folds left to right", async () => {
    const a = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count(), k: pm.kind }));
    const b = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.user.email }));
    const pm = await PaymentMethod.includes([{ charges: {} }, a, b]).first();
    expectTypeOf(pm!.n).toEqualTypeOf<string | null>();
    expectTypeOf(pm!.k).toEqualTypeOf<"card" | "bank">();
    expectTypeOf(pm!.charges[0]!.amount).toEqualTypeOf<number>();
  });

  test("a collision is refused in any array element", () => {
    // @ts-expect-error column (second element)
    PaymentMethod.includes([{ charges: {} }, Preload.annotate(PaymentMethod, (pm) => ({ kind: pm.charges.count() }))]);
  });

  test("no variadic form", () => {
    // @ts-expect-error one tree or one array, never two arguments
    PaymentMethod.includes({ charges: {} }, { user: {} });
  });
});
```

Rename rig (append to `tests/rename/fixtures/queries.ts`):

```ts
// the array overload of the include door: every element must rename
export const arrayDoor = () => Author.includes([{ latestBook: {} }, { books: {} }]).all();
// a nested ARRAY branch value: the second element must rename too
export const nestedArray = () => Author.includes({ books: [{ tags: {} }, { author: {} }] }).all();
```

and in `tests/rename/rename.test.ts`, inside the first `test` (the `books`
rename), one more `expectSite` line, plus a new test for the nested array:

```ts
    expectSite(targets, fixture("queries.ts"), "Author.includes([{ latestBook: {} }, { books: {} }])", "books");
```

```ts
  test("a nested array branch value links every element", () => {
    const targets = renameTargets(
      fixture("Book.ts"),
      positionOf(fixture("Book.ts"), "author = Association.belongsTo", "author")
    );
    expectSite(targets, fixture("queries.ts"), "{ books: [{ tags: {} }, { author: {} }] }", "author");
  });
```

(The nested-array test fails today, before any of this plan: the second
element does not rename through the branch value union. Task 8's walk is
what makes it pass; it is listed here because this task owns the rig
additions.)

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/runtime/annotations.test.ts tests/rename/rename.test.ts && pnpm vitest run --typecheck tests/types/annotations.test-d.ts`
Expected: FAIL (an array at the root is not a tree; the nested-array rename site is missed).

- [ ] **Step 3: Implement**

Types in `Relation.ts` (beside `LinkIncludes`):

```ts
/** Left fold of the runtime reduce (the Preload.spec MergeAll shape), so
 * the declared type IS the merge the value performs. */
export type FoldIncludes<Trees extends readonly unknown[]> = Trees extends readonly [infer H]
  ? H
  : Trees extends readonly [infer H, infer H2, ...infer Rest]
    ? FoldIncludes<[MergeIncludes<H, H2>, ...Rest]>
    : {};
```

The two overloads (Relation, record `include`, Define static; `Define` uses
`InstanceType<This>` for `Inst`). Each parameter is a plain tree, or a tuple
mapped element-wise onto a plain tree, never a union of tree and array,
which is what keeps rename linking:

```ts
  includes<const I2 extends Includes<Inst>>(
    tree: I2 & Includes<Inst> & LinkIncludes<Inst, I2>,
  ): Relation<Inst, Scopes, MergeIncludes<I, I2>, N, T>;
  includes<const Trees extends readonly [Includes<Inst>, ...Includes<Inst>[]]>(
    trees: { readonly [K in keyof Trees]: Trees[K] & Includes<Inst> & LinkIncludes<Inst, Trees[K]> },
  ): Relation<Inst, Scopes, MergeIncludes<I, FoldIncludes<Trees>>, N, T>;
```

Runtime:

```ts
/** The two overloads meet here: an array argument is the list, a tree is a
 * list of one. The fold is left to right. An empty array is refused, the
 * `normalizeIncludeValue` precedent. */
export const includeTreesOf = (model: any, argument: unknown): readonly unknown[] => {
  if (!Array.isArray(argument)) return [argument];
  if (argument.length === 0)
    throw new Error(
      `includes([]) on model ${Reflect_.of(model).name} loads nothing; pass at least one tree.`,
    );
  return argument;
};
```

```ts
    includes: (argument: unknown) =>
      chain({
        includes: includeTreesOf(model, argument).reduce<any>(
          (merged, tree) => mergeIncludes(merged, tree),
          state.includes,
        ),
      }),
```

`includeInto(record, includes)` applies `includeTreesOf(state.cls, includes)`
before merging with `loaded`. `Define.ts`'s static forwarding already passes
the argument through.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm vitest run tests/runtime/annotations.test.ts tests/runtime/preloads.test.ts tests/runtime/aggregate-preloads.test.ts tests/rename/rename.test.ts && pnpm vitest run --typecheck && pnpm typecheck`
Expected: PASS and clean.

### Task 10: The `annotate` verb

**Files:**
- Modify: `src/model/Relation.ts:1219` (type, beside `includes`), `src/model/Relation.ts:4220` (runtime), `src/model/Define.ts:137` (static type), `src/model/Define.ts:300-335` (`relationMethods`, `reservedScopeNames`)
- Test: `tests/runtime/annotations.test.ts` (append), `tests/types/annotations.test-d.ts` (append)

**Interfaces:**
- Produces: `annotate<R extends ProjectionPick>(pick: (refs: WhereRefs<Inst>) => R, options?: Preload.Annotate.Options): Relation<Inst, Scopes, MergeIncludes<I, { [annotationsKey]: {...} }>, N, T>`; runtime `annotate(pick, options)` is `includes(Preload.annotate(model, pick, options))`.

- [ ] **Step 1: Write the failing tests**

Runtime:

```ts
describe("the annotate verb", () => {
  test("is sugar over a root spec and composes with includes", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const pms = await PaymentMethod.on(adapter)
      .cards()
      .annotate((pm) => ({ n: pm.charges.count() }))
      .includes({ user: {} })
      .annotate((pm) => ({ n: pm.charges.sum((c) => c.amount) }), { enumerable: false })
      .order((pm) => pm.id)
      .all();
    expect(pms.map((pm) => [pm.id, pm.n, pm.user!.email])).toEqual([
      [1, 150, "a@x.com"],
      [2, null, "a@x.com"],
    ]);
    expect(Object.keys(pms[0]!)).not.toContain("n");
  });

  test("the static form", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    Orm.configure({ adapter });
    const pm = (await PaymentMethod.annotate((pm) => ({ n: pm.charges.count() })).find(3))!;
    expect(pm.n).toBe(1);
    Orm.configure({ adapter: undefined });
  });
});
```

Types:

```ts
describe("the annotate verb", () => {
  test("types like the spec and chains", async () => {
    const pm = await PaymentMethod.cards()
      .annotate((pm) => ({ n: pm.charges.count() }))
      .annotate((pm) => ({ n: pm.user.email }), { enumerable: false })
      .first();
    expectTypeOf(pm!.n).toEqualTypeOf<string | null>();
    // @ts-expect-error column
    PaymentMethod.annotate((pm) => ({ status: pm.charges.count() }));
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/runtime/annotations.test.ts && pnpm vitest run --typecheck tests/types/annotations.test-d.ts`
Expected: FAIL (`annotate` is not a function).

- [ ] **Step 3: Implement**

Type on `RelationBase` next to `includes`:

```ts
  /** Computed members beside the records, ad hoc: sugar for
   * `includes(Preload.annotate(Self, pick, options))`. */
  annotate<R extends ProjectionPick>(
    pick: (refs: WhereRefs<Inst>) => R,
    options?: { readonly enumerable?: boolean },
  ): Relation<
    Inst,
    Scopes,
    MergeIncludes<I, { readonly [annotationsKey]: { readonly [K in keyof R]: AnnotationEntry<ProjectedValue<{}, R[K]>> } }>,
    N,
    T
  >;
```

The collision refusal on the verb: intersect the pick's return constraint,
`R & { readonly [K in keyof R]: K extends keyof RecordType<Inst> ? Orm.TypeError<...> : unknown }`
on the `pick` parameter's return type, which refuses at the pick literal (the
same channel, one level up).

Runtime on the relation object:

```ts
    annotate: (pick: unknown, options?: { readonly enumerable?: boolean }) =>
      relation.includes({ [annotationsKey]: [{ pick, options }] }),
```

Add `"annotate"` to `relationMethods` and to `reservedScopeNames` in
`Define.ts`, and the static signature mirroring the relation's with
`InstanceType<This>`.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm vitest run tests/runtime/annotations.test.ts tests/runtime/scopes.test.ts && pnpm vitest run --typecheck && pnpm typecheck`
Expected: PASS and clean (`scopes.test.ts` pins the reserved-name refusal
list; it may need `annotate` added to its expectation).

### Task 11: Serialization

**Files:**
- Modify: `src/model/Serialize.ts:48-64` (`record`), `src/model/Serialize.ts:171-178` (`Record` type)
- Test: `tests/runtime/serialize.test.ts` (append), `tests/types/annotations.test-d.ts` (append)

**Interfaces:**
- Produces: `toJSON()` emits every annotation after columns and branches, encoded through the entry's `schema` (`Serialize.column`), regardless of `enumerable`; `Serialized<Inst, I>` gains `{ readonly [K in keyof AnnotationsOf<I>]: Value<T> }`.

- [ ] **Step 1: Write the failing tests**

Runtime (append to `serialize.test.ts`, using the shared fixture):

```ts
describe("annotations", () => {
  test("every annotation serializes, enumerable or not, through its schema", async () => {
    const adapter = new FakeAdapter(seed(), { models: [PaymentMethod, Charge, User] });
    const pm = (await PaymentMethod.on(adapter)
      .includes([
        Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
        Preload.annotate(PaymentMethod, (pm) => ({ owner: pm.user.email }), { enumerable: false }),
      ])
      .find(1))!;
    expect(pm.toJSON()).toEqual({
      id: 1,
      userId: 1,
      kind: "card",
      status: "ok",
      chargesCount: 10,
      n: 2,
      owner: "a@x.com",
    });
    expect(JSON.parse(JSON.stringify(pm))).toMatchObject({ n: 2, owner: "a@x.com" });
  });

  test("a bigint-kinded annotation serializes as a string, a temporal as text, a null as null", async () => {
    const stamp = (await Stamp.on(stamps())
      .includes(Preload.annotate(Stamp, (s) => ({ b: s.big, when: s.at, e: s.endedAt })))
      .first())!;
    expect(stamp.toJSON()).toMatchObject({
      b: "9223372036854775807",
      when: "2026-01-01T12:30:00.123Z",
      e: null,
    });
  });
});
```

Types (append to `annotations.test-d.ts`):

```ts
describe("serialization", () => {
  test("toJSON carries annotation members through Value", async () => {
    const pm = await PaymentMethod.includes(
      Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count(), owner: pm.user.email })),
    ).first();
    expectTypeOf(pm!.toJSON().n).toEqualTypeOf<number>();
    expectTypeOf(pm!.toJSON().owner).toEqualTypeOf<string | null>();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/runtime/serialize.test.ts && pnpm vitest run --typecheck tests/types/annotations.test-d.ts`
Expected: FAIL (`n` absent from the payload and the type).

- [ ] **Step 3: Implement**

In `Serialize.record`, after the preload branch loop:

```ts
    if (state !== undefined)
      for (const [key, { value, entry }] of state.annotations)
        out[key] = column(entry.schema, value);
```

The typed twin:

```ts
  export type Record<Inst, I = {}> = {
    readonly [K in keyof Inst as Key<Inst[K], BranchOf<I, K>, K>]: Member<Inst[K], BranchOf<I, K>>;
  } & {
    readonly [K in keyof AnnotationsOf<I>]: AnnotationsOf<I>[K] extends AnnotationEntry<infer T>
      ? Value<T>
      : never;
  };
```

(import `AnnotationsOf` and `AnnotationEntry` from `./Record.js`).

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm vitest run tests/runtime/serialize.test.ts && pnpm vitest run --typecheck && pnpm typecheck`
Expected: PASS and clean.

### Task 12: Runtime collision refusal and the user-getter case

**Files:**
- Modify: `src/model/Relation.ts` (`assertNoMemberCollision`, from Task 7; verify the prototype arm)
- Test: `tests/runtime/annotations.test.ts` (append)

- [ ] **Step 1: Write the failing tests**

```ts
describe("member collisions at runtime", () => {
  test("a column, an association, the record surface, and a class getter are refused before any row loads", async () => {
    class Labeled extends Model.define("Labeled", "labeled", {
      id: Column.Int32,
      name: Column.String,
    }).base() {
      get label(): string {
        return `#${this.name}`;
      }
    }
    const adapter = new FakeAdapter({ labeled: [{ id: 1, name: "x" }] }, { models: [Labeled] });
    const refused = async (key: string) =>
      expect(
        Labeled.on(adapter).includes(Preload.annotate(Labeled, (l: any) => ({ [key]: l.name }))).all(),
      ).rejects.toThrow(
        new RegExp(`includes on model Labeled: annotation "${key}" collides with an existing member`),
      );
    await refused("name");
    await refused("label");
    await refused("include");
    await refused("toJSON");
    expect(adapter.calls).toEqual([]);
    await expect(
      PaymentMethod.on(new FakeAdapter(seed(), { models: [PaymentMethod, Charge] }))
        .includes(Preload.annotate(PaymentMethod, (pm: any) => ({ charges: pm.kind })))
        .all(),
    ).rejects.toThrow(/includes on model PaymentMethod: annotation "charges" collides/);
  });
});
```

(`Record_` is `import * as Record_ from "../../src/model/Record.js"`; `Model`
from `../../src/Model.js`.)

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/runtime/annotations.test.ts -t "collisions"`
Expected: FAIL on at least the getter case if the prototype arm is missing,
or on the hand-built slot if `resolveIncludes` does not check.

- [ ] **Step 3: Implement**

Confirm `assertNoMemberCollision` from Task 7 checks `key in model.prototype`
(a getter defined in the class body lives on the prototype) and that
`resolveAnnotationSpecs` calls it for every key with the `includes on model
X` prefix. Adjust messages to match the tests.

- [ ] **Step 4: Run to verify it passes**

Run: `pnpm vitest run tests/runtime/annotations.test.ts`
Expected: PASS.

### Task 13: PGlite end to end

**Files:**
- Test: `tests/integration/kysely.test.ts` (append)

- [ ] **Step 1: Write the integration tests**

```ts
describe("annotations end to end", () => {
  test("root spec, verb sugar, nested spec, and a derived member", async () => {
    const bound = new KyselyAdapter(db, { dialect: "postgres", plugins: [twiceDerivations] });
    const pms = await PaymentMethod.on(bound)
      .includes(
        Preload.annotate(PaymentMethod, (pm) => ({
          n: pm.charges.count(),
          total: pm.charges.sum((c) => c.amount),
          doubled: twice(pm.chargesCount, { by: 2 }),
          owner: pm.user.email,
        })),
      )
      .annotate((pm) => ({ top: pm.charges.max((c) => c.amount) }))
      .order((pm) => pm.id)
      .all();
    expect(pms.map((pm) => [pm.id, pm.n, pm.total, pm.doubled, pm.owner, pm.top])).toEqual([
      [1, 2, 150, 20, "a@x.com", 100],
      [2, 0, null, 0, "a@x.com", null],
      [3, 1, 25, 4, "a@x.com", 25],
      [4, 0, null, 14, "b@x.com", null],
    ]);
    expect(pms[0]!.toJSON()).toMatchObject({ n: 2, total: 150, doubled: 20, owner: "a@x.com", top: 100 });

    const user = (await User.on(adapter)
      .includes({
        paymentMethods: [{ charges: {} }, Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }))],
      })
      .find(1))!;
    expect(user.paymentMethods.map((pm) => [pm.id, pm.n, pm.charges.length]).sort((a, b) => a[0] - b[0])).toEqual([
      [1, 2, 2],
      [2, 0, 0],
      [3, 1, 1],
    ]);
  });

  test("one statement per level: the root carries its aliases inline", async () => {
    capturedSql.length = 0;
    await PaymentMethod.on(capturing)
      .annotate((pm) => ({ n: pm.charges.count() }))
      .includes({ charges: {} })
      .all();
    expect(capturedSql).toHaveLength(2);
    expect(capturedSql[0]).toMatch(/as "\$a:0"/);
  });
});
```

- [ ] **Step 2: Run**

Run: `pnpm vitest run tests/integration/kysely.test.ts -t "annotations end to end"`
Expected: PASS. If `count`/`sum` arrive as strings, the entry codecs already
fix the numeric kinds (projection's table); a failure here means
`resolveProjectionEntry`'s decode was not reused.

- [ ] **Step 3: Full suite, typecheck, lint**

Run: `pnpm test && pnpm typecheck && pnpm lint`
Expected: all green.

- [ ] **Step 4: Review gate.** Run `/code-review` over the slice 2 diff, then
  once more over the full diff. Fix findings.

### Task 14: Docs

**Files:**
- Move: `docs/designing/annotations.md` to `docs/implemented/annotations.md`
- Modify: `docs/implemented/projection.md:218-224`, `docs/partially-implemented/aggregation.md:1-16`, `docs/designing/include-execution.md:286-290`, `docs/implemented/derived-values.md` (the three buckets-form pointers), `docs/implemented/plugins.md` (the lowering plugins' coverage lists), `docs/gaps.md`, `docs/implemented/aggregate-preloads.md` (the 2026-10-14 update note)

- [ ] **Step 1: Record "As built"**

Append an "As built (2026-10-14)" section to `annotations.md` listing: the IR
field names, `$a:<index>`, which plugins pass through versus lower, the
lower-scalar-aggregates v1 nested refusal, the buckets-form behavior change,
`Preload.annotate`'s signature, the verb, `Orm.config.annotations`, the
`enumerable` property shapes, the serializer rule, the array overload of `includes`,
the type names (`AnnotationEntry`, `AnnotationMembers`, `RefuseMemberCollisions`,
`FoldIncludes`), and any deviation taken during the build (the nested
type-level refusal fallback, the use-site fallback from Task 9 if it was
needed). Update the status line to BUILT with the test count.

- [ ] **Step 2: Fix every pointer**

Search `docs/` for `designing/annotations.md` and repoint to
`implemented/annotations.md`; update the status sentences named above to
"built 2026-10-14".

- [ ] **Step 3: Verify**

Run: `grep -rn "designing/annotations.md" docs/ | wc -l`
Expected: 0.

---

## Self-review notes

- Spec coverage: arm (Tasks 1-5), buckets form (6), face primitive and
  storage (7), typing and conflicts (8, 12), include door (9), verb (10),
  serializer (11), PGlite parity (13), docs (14). The spec's "aggregate
  include nodes stay for aggregate preloads" needs no task: nothing touches
  them. The spec's `enumerable` identity-in-composition rule is covered by
  last-wins (the later definition's setting replaces the earlier's; Task 7's
  merge spreads whole definitions).
- Type consistency: `Query.Annotations`, `annotationsKey`,
  `AnnotationDefinition(s)`, `AnnotationEntry<T>`, `AnnotationsOf<I>`,
  `AnnotationMembers<I>`, `ResolvedAnnotation`, `RefuseMemberCollisions`,
  `LinkIncludes` with `RefuseLevel`/`LinkNested`/`LinkIn`/`LinkAt`, `FoldIncludes`, `includeTreesOf`,
  `resolveAnnotationSpecs`, `assertNoMemberCollision`, `AnnotationSpec`, `specsKey`,
  `storeAnnotations`, `selectRows`, `annotate` (FakeAdapter), `annotationsPlan`
  are used with the same names throughout.
- Probed 2026-10-14 and no longer soft: nested type-level collision refusal
  (Task 8, the lazy walk), the door overloads and rename linking (Task 9),
  the verb's pick refusal (Task 10), the typed spec through the real refs
  (Task 8). Still soft, each with its fallback in the task: the exact
  `in`-subquery and composite IR literals (Task 4), FakeAdapter's `tables`
  visibility (Task 7).
