# Derived values, slice 1: the uniform operand, the derivation contract, and `among`

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task (the user executes inline, with review agents at task boundaries). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every value position in the IR a uniform operand tree, add the derivation definition contract and the adapter binding facet, and ship the first core derivation (`orm.list.among`) reached through `Column.declarationOrder`, with NULL placement following the declared dialect.

**Architecture:** Step zero replaces every string column position in `Query` with an `Operand<Leaf>` tree and gives core one fold every consumer uses; it changes no behavior. On that, a derivation is a named definition (`Derivation.define`) with declared input kinds, strict null, and wire-in wire-out evaluation; adapters bind definitions to expressions through `Plugin.derivations` and `Adapter.Derivations.binder<E>()` on `Adapter.Base<P, E>`. `among` is the proof: the kysely adapter mounts its binding in the default plugin set, the matcher evaluates it from the definition, and `Column.declarationOrder` is the only builder surface that emits it in this slice.

**Tech Stack:** TypeScript (strict), effect Schema (`4.0.0-beta.59`), kysely (`^0.29`, peer `>=0.27`), vitest 4 (runtime tests under `tests/runtime`, type tests under `tests/types/*.test-d.ts`, PGlite integration under `tests/integration/kysely.test.ts`).

**Spec:** `docs/designing/derived-values.md` (rewritten 2026-10-09), with `docs/designing/plugin-matcher.md` for the by-name evaluator table this slice adds to `Matcher.Extension`.

## Global Constraints

- **Never run `git commit`.** The user commits. Each task ends with typecheck and the full suite green, then stops so the user can commit.
- **The IR stays plain JSON.** No functions or class instances on enumerable keys. In-process references ride symbol keys only (`Query.scope`, `CustomCondition.ref`, and the new `Derived.ref`).
- **Wire forms everywhere.** Rows, condition values, and derivation inputs and outputs are wire forms of a declared `Column.Kind` (ISO text for temporal kinds, text for json, numbers for numeric kinds). Nothing recognizes a rich value by inspecting it.
- **Declared over inferred.** Dialect is the adapter's declared `dialect` option, never sniffed. Declaration order is opt-in per column.
- **Refusals name the thing.** Every new refusal names the derivation, column, or plugin involved, and the error text is pinned by a test.
- **Writing style** (user memory): no em dashes, no all-caps emphasis, sparing semicolons, in code comments, docs, and test names alike. Doc examples use generic names (`SomeModel`).
- **Step zero changes no behavior.** After Task 1 every existing test passes with only hand-built IR fixtures edited.
- **Scope held out of this slice** (deliberately, per the spec's adoption order): `at` and anything json (waits on json.md grain 1), derived group keys and their `$g:<i>` alias, declared aggregate kinds and adapter casts, scalar leaves under derivations in builders, chaining methods on refs, the type-level `min`/`max` refusal for declared-order columns (runtime refusal now; the type-level brand is custom-columns.md's deferred second cut).

## Review Focus

Input classes the spec implies that no task would otherwise test. Each has its pin added to the owning task below.

1. **A declared-order column compared against a value outside its list** (`status.gt("bogus")`): refused at the door naming the column and the value, never compiled as index `-1` or NULL. Pinned in Task 6.
2. **`Column.declarationOrder` piped onto a non-literal column** (`Column.String.pipe(Column.declarationOrder)`): refused at pipe time naming the column kind, not at first query. Pinned in Task 6.
3. **NULL in an ordered column on both executors**: a `Column.Nullable` declared-order column with a null row sorts by the dialect rule on PGlite and FakeAdapter identically, and `gt` on the null row is UNKNOWN. Pinned in Tasks 2 and 6.
4. **A rehydrated derived node** (JSON round trip, no symbol reference): `among` evaluates through the built-in table with no configuration; a third-party name with no `derivations` override reports unsupported through `supports` and throws with a message naming the name on `evaluate`, so preload serving degrades rather than crashes. Pinned in Task 3.
5. **A consumer that drops the adapter's defaults** (`plugins: () => []`): a derived operand is refused by the adapter naming the derivation, not compiled as if it were a column. Pinned in Task 5.

---

## File structure

| File | Responsibility after this slice |
| --- | --- |
| `src/query/Query.ts` | The IR: `Derived<O>`, `Operand<Leaf>`, `LocalOperand`, `StatementOperand`, the three operand condition arms, `OrderEntry` with `nulls`, and the `Query.Operand` helpers (`fold`, `leaf`, `columnName`, `mapColumn`, `mapScalar`, `hasScalar`). |
| `src/query/Derived.ts` (new) | Internal derivation machinery, the twin of `CustomCondition.ts`: `Definition`, `Evaluator`, `ref`, `of`, `builtins`, `register`, `evaluate` (strict null and UNKNOWN). |
| `src/model/Derivation.ts` (new) | Public authoring namespace: `Derivation.define(name)<Args>({ input, kind, evaluate? })`, `Derivation.Defined<Args, Kind, Opaque>`, and core's `Derivation.among`. Exported from `src/index.ts`. |
| `src/query/Adapter.ts` | `Dialect`, `nullsFirst`, `Plugin<P, E>.derivations`, `Derivations.Binding<E>` and `Derivations.binder<E>()`, `Base<P, E = P>` mounting and `derivedExpression`. |
| `src/query/Matcher.ts` | Operand evaluation through the fold, derived evaluation via definition or the new `derivations` override table, `supports` for derived nodes. |
| `src/query/Lower.ts` | Gate walkers over operands. |
| `src/adapters/kysely.ts` | `NativeExpression`, `compileOperand`, `KyselyAdapter.Derivation` binder static, `coreDerivations(dialect)` default plugin binding `among`, `nulls` in ORDER BY. |
| `src/model/Relation.ts`, `src/model/Record.ts`, `src/model/Reflect.ts` | Builders emit operand shapes; `declarationOrder` lowering in `whereRefs` and `orderEntryOf`; `order(pick, direction, { nulls })`. |
| `src/model/Column.ts` | `Column.Literal` records its literals; `Column.declarationOrder`; `Info.literals` and `Info.order`. |
| `src/plugins/*.ts` | Read operand shapes through the helpers; `lower-scalar-aggregates` folds derived-over-scalar after the group round trip. |
| `tests/helpers/FakeAdapter.ts` | Operand-shaped ordering and grouping, `dialect` option for NULL placement. |
| `tests/runtime/operand.test.ts` (new) | The fold helpers. |
| `tests/runtime/derivation.test.ts` (new) | The definition contract and matcher evaluation of derived operands. |
| `tests/runtime/declaration-order.test.ts` (new) | `Column.declarationOrder` on FakeAdapter. |
| `tests/types/derivation.test-d.ts` (new) | `Derivation.define` types and opacity. |
| `tests/integration/kysely.test.ts` | `among` on PGlite, the binding mount, NULL placement. |

---

### Task 1: Step zero, the uniform operand

No behavior changes. Every position that held a column name string holds an operand, the five comparison-shaped condition arms become three, and every consumer reads operands through one fold. The derived arm exists in the type from the start; in this task every consumer's `derived` handler throws a named "not executable here yet" error, which Tasks 3 to 5 replace. Nothing can produce a derived node yet, so no test observes those throws.

**Files:**
- Modify: `src/query/Query.ts`
- Modify: `src/model/Relation.ts` (whereRefs, criteriaConditions, scalarRef, existsRef, buildScalar, stepLevels, pluralAggregates, pathRef, resolveAggregates, aggRefsFor, decodeScalar, resolveProjectionEntry, orderEntryOf, defaultedOrder, find)
- Modify: `src/model/Record.ts` (loadConditions near line 1340, throughCondition, the aggregate spec near line 1604, the id conditions near lines 1807 and 1889)
- Modify: `src/model/Reflect.ts` (asRouting's typeCondition and ownerConditions near line 284)
- Modify: `src/query/Matcher.ts`
- Modify: `src/query/Lower.ts`
- Modify: `src/adapters/kysely.ts`
- Modify: `src/plugins/lower-scalar-aggregates.ts`, `src/plugins/lower-uncorrelated-subqueries.ts`, `src/plugins/lower-projection.ts`, `src/plugins/flatten-scopes.ts`, `src/plugins/forward-scopes.ts`, `src/plugins/lower-scopes.ts`
- Modify: `tests/helpers/FakeAdapter.ts`
- Modify: every test with hand-built IR (`grep -rln 'column: "' tests`)
- Create: `tests/runtime/operand.test.ts`

**Interfaces:**
- Produces (used by every later task):

```ts
// src/query/Query.ts
export type Derived<O> = {
  readonly of: O;
  readonly name: string;
  readonly args: unknown;
  readonly kind: Column.Kind;
};
export type Operand<Leaf> = Leaf | { readonly derived: Derived<Operand<Leaf>> };
export type LocalOperand = Operand<{ readonly column: string }>;
export type StatementOperand = Operand<
  { readonly column: string } | { readonly scalar: Scalar }
>;
export namespace Operand {
  export type Handlers<R> = {
    readonly column: (name: string) => R;
    readonly scalar: (scalar: Scalar) => R;
    readonly derived: (inner: R, node: Derived<unknown>) => R;
  };
  export const fold: <R>(operand: Operand<any>, handlers: Handlers<R>) => R;
  export const leaf: (operand: Operand<any>) => { readonly column: string } | { readonly scalar: Scalar };
  export const columnName: (operand: Operand<any>) => string | undefined; // bare column only
  export const hasScalar: (operand: Operand<any>) => boolean;
  export const mapColumn: <O extends Operand<any>>(operand: O, f: (name: string) => string) => O;
  export const mapScalar: <O extends Operand<any>>(operand: O, f: (scalar: Scalar) => Scalar) => O;
}
```

- [ ] **Step 1: Write the failing fold tests**

Create `tests/runtime/operand.test.ts`:

```ts
import { describe, expect, test } from "vitest";
import Query from "../../src/query/Query.js";

// The operand tree (derived-values.md): one leaf under zero or more unary
// derivations. Every consumer reads it through these helpers, so they are
// pinned once here rather than per consumer.

const scalar: Query.Scalar = {
  model: "Charge",
  table: "charges",
  select: { agg: "count" },
  conditions: [],
};
const derived = (of: Query.StatementOperand): Query.StatementOperand => ({
  derived: { of, name: "test.twice", args: {}, kind: "int32" },
});

describe("Query.Operand", () => {
  test("fold visits the leaf first, then each derivation outward", () => {
    const seen: string[] = [];
    const result = Query.Operand.fold(derived(derived({ column: "amount" })), {
      column: (name) => {
        seen.push(`column:${name}`);
        return 1;
      },
      scalar: () => {
        throw new Error("no scalar here");
      },
      derived: (inner, node) => {
        seen.push(`derived:${node.name}`);
        return inner * 2;
      },
    });
    expect(result).toBe(4);
    expect(seen).toEqual(["column:amount", "derived:test.twice", "derived:test.twice"]);
  });

  test("leaf and columnName see through derivations; columnName is bare columns only", () => {
    expect(Query.Operand.leaf(derived({ column: "amount" }))).toEqual({ column: "amount" });
    expect(Query.Operand.leaf({ scalar })).toEqual({ scalar });
    expect(Query.Operand.columnName({ column: "amount" })).toBe("amount");
    expect(Query.Operand.columnName(derived({ column: "amount" }))).toBeUndefined();
    expect(Query.Operand.columnName({ scalar })).toBeUndefined();
  });

  test("hasScalar finds a scalar leaf at any depth", () => {
    expect(Query.Operand.hasScalar({ column: "amount" })).toBe(false);
    expect(Query.Operand.hasScalar({ scalar })).toBe(true);
    expect(Query.Operand.hasScalar(derived({ scalar }))).toBe(true);
  });

  test("mapColumn rewrites the column leaf and leaves a scalar leaf alone", () => {
    expect(
      Query.Operand.mapColumn(derived({ column: "amount" }), (name) => `charges.${name}`),
    ).toEqual(derived({ column: "charges.amount" }));
    expect(Query.Operand.mapColumn({ scalar }, (name) => `x.${name}`)).toEqual({ scalar });
  });

  test("mapScalar rewrites the scalar leaf under any depth", () => {
    const renamed = { ...scalar, table: "renamed" };
    expect(Query.Operand.mapScalar(derived({ scalar }), () => renamed)).toEqual(
      derived({ scalar: renamed }),
    );
    expect(Query.Operand.mapScalar({ column: "amount" }, () => renamed)).toEqual({
      column: "amount",
    });
  });
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run tests/runtime/operand.test.ts`
Expected: FAIL, `Query.Operand` is undefined (and typecheck errors on `Query.StatementOperand`).

- [ ] **Step 3: Rewrite the IR types in `src/query/Query.ts`**

Add the operand types directly under `Op` (before `Subquery`), and replace the condition, order, scalar select, and group aggregate shapes. The full new text for the changed members:

```ts
  /** One unary derivation over an operand (derived-values.md): `name` is
   * the definition's wire identity, `args` its authored arguments (plain
   * JSON, opaque to core), `kind` the kind this node yields, computed by
   * the builder from the definition and carried on the wire so a consumer
   * without the definition still knows the node's type. In process the
   * node ALSO carries its definition under `Derived.ref` (symbol-keyed,
   * invisible to JSON.stringify), the CustomCondition.ref discipline. */
  export type Derived<O> = {
    readonly of: O;
    readonly name: string;
    readonly args: unknown;
    readonly kind: Column.Kind;
  };

  /** A value position: one leaf under zero or more derivations. Every node
   * has exactly one child, so the tree is a chain, never an expression:
   * `col * 2` is expressible, `col_a * col_b` is not, by the type. */
  export type Operand<Leaf> =
    | Leaf
    | { readonly derived: Derived<Operand<Leaf>> };

  /** Inside a subquery: a column of the subquery's own table. No scalar
   * leaf, so a subquery cannot nest another one by construction (the
   * correlated machinery reaches one level). */
  export type LocalOperand = Operand<{ readonly column: string }>;

  /** At statement level: a subquery is one more leaf. */
  export type StatementOperand = Operand<
    { readonly column: string } | { readonly scalar: Scalar }
  >;
```

`Scalar.select` becomes:

```ts
    readonly select:
      | { readonly operand: LocalOperand } // singular paths only
      | { readonly agg: "count" } // count(*)
      | {
          readonly agg: "max" | "min" | "sum" | "avg";
          readonly operand: LocalOperand;
        };
```

`Condition`'s first three arms and the two scalar arms are replaced by three operand arms; the `exists`, `native`, `custom`, `scope`, `or`, `and`, `not` arms are unchanged:

```ts
  export type Condition =
    | { readonly operand: StatementOperand; readonly op: Op; readonly value: unknown }
    | { readonly operand: StatementOperand; readonly op: "in"; readonly subquery: Subquery }
    | {
        /** Operand-vs-column against an ENCLOSING scope: `operand <op>
         * outerTable.outerColumn`. With a column leaf this is only valid
         * inside an `exists` (the outer scope is one level out); with a
         * scalar leaf the outer column is the scope the scalar SITS in
         * (the builder's own table) or one level out. Comparisons touching
         * a NULL datum are SQL UNKNOWN; `isNull` is the IR's only IS NULL
         * form. */
        readonly operand: StatementOperand;
        readonly op: Op;
        readonly outerColumn: string;
        readonly outerTable: string;
      }
    | { readonly exists: Exists }
    | ... // unchanged arms
```

`OrderEntry` becomes one arm with the placement flag:

```ts
  export type OrderEntry = {
    readonly operand: StatementOperand;
    readonly direction: "asc" | "desc";
    /** NULL placement. Absent means the declared dialect's default
     * (Postgres: last ascending, first descending; MySQL and SQLite the
     * opposite), which in-memory executors mirror (Adapter.nullsFirst). */
    readonly nulls?: "first" | "last";
  };
```

`Select.projection.entries[].value` becomes `StatementOperand`. `GroupAggregate` becomes:

```ts
  export type GroupAggregate = {
    readonly agg: "count" | "sum" | "avg" | "min" | "max";
    readonly operand?: LocalOperand;
  };
```

`Group.keys` stays `readonly string[]` in this slice (derived keys and their alias are adoption step 3).

Add the helpers at the end of the namespace, before the closing brace:

```ts
  export namespace Operand {
    export type Handlers<R> = {
      readonly column: (name: string) => R;
      readonly scalar: (scalar: Scalar) => R;
      readonly derived: (inner: R, node: Derived<unknown>) => R;
    };

    /** The one fold every consumer is an instance of: the leaf first, then
     * each derivation outward with the folded child. */
    export const fold = <R>(operand: Operand<any>, handlers: Handlers<R>): R =>
      "derived" in operand
        ? handlers.derived(fold(operand.derived.of, handlers), operand.derived)
        : "scalar" in operand
          ? handlers.scalar(operand.scalar)
          : handlers.column(operand.column);

    export const leaf = (
      operand: Operand<any>,
    ): { readonly column: string } | { readonly scalar: Scalar } =>
      "derived" in operand ? leaf(operand.derived.of) : operand;

    /** The column name when the operand IS a bare column, else undefined.
     * Consumers that can only handle a bare column (group keys in this
     * slice, the client-side projection plugin) read through this and
     * refuse the rest by name. */
    export const columnName = (operand: Operand<any>): string | undefined =>
      "column" in operand ? operand.column : undefined;

    export const hasScalar = (operand: Operand<any>): boolean =>
      "scalar" in leaf(operand);

    export const mapColumn = <O extends Operand<any>>(
      operand: O,
      f: (name: string) => string,
    ): O =>
      ("derived" in operand
        ? { derived: { ...operand.derived, of: mapColumn(operand.derived.of, f) } }
        : "column" in operand
          ? { column: f(operand.column) }
          : operand) as O;

    export const mapScalar = <O extends Operand<any>>(
      operand: O,
      f: (scalar: Scalar) => Scalar,
    ): O =>
      ("derived" in operand
        ? { derived: { ...operand.derived, of: mapScalar(operand.derived.of, f) } }
        : "scalar" in operand
          ? { scalar: f(operand.scalar) }
          : operand) as O;
  }
```

`Column` must be imported as a type at the top of `Query.ts` (`import type Column from "../model/Column.js";`). Check there is no import cycle at runtime: it is a type import only.

- [ ] **Step 4: Run the operand tests**

Run: `npx vitest run tests/runtime/operand.test.ts`
Expected: PASS (5 tests). The rest of the project does not typecheck yet; that is the next steps.

- [ ] **Step 5: Builders in `src/model/Relation.ts`**

Apply these transformations. Each is a mechanical rewrite of a literal; the surrounding logic is unchanged.

In `whereRefs` (the column ref object), every `{ column, op, ... }` literal becomes `{ operand: { column }, op, ... }`:

```ts
        const operand: Query.StatementOperand = { column };
        const op =
          (op: Query.Op) =>
          (value: unknown = null): Query.Condition => {
            const outer = outerRef(value);
            if (outer) return { operand, op, ...outer };
            return {
              operand,
              op,
              value:
                op === "in" && Array.isArray(value) ? value.map(encode) : encode(value),
            };
          };
        return {
          [columnSym]: column,
          [propSym]: prop,
          [scopeSym]: token,
          eq: (value: unknown = null): Query.Condition => {
            const outer = outerRef(value);
            if (outer) return { operand, op: "eq", ...outer };
            return value === null
              ? { operand, op: "isNull", value: null }
              : { operand, op: "eq", value: encode(value) };
          },
          neq: (value: unknown = null): Query.Condition => {
            const outer = outerRef(value);
            if (outer) return { operand, op: "neq", ...outer };
            return value === null
              ? { not: { operand, op: "isNull", value: null } }
              : { operand, op: "neq", value: encode(value) };
          },
          gt: op("gt"),
          gte: op("gte"),
          lt: op("lt"),
          lte: op("lte"),
          in: op("in"),
          like: op("like"),
          isNull: () => ({ operand, op: "isNull", value: null }),
          isNotNull: () => ({ not: { operand, op: "isNull", value: null } }),
        };
```

In `criteriaConditions`, the three returns become `{ operand: { column }, op: "isNull", value: null }`, `{ operand: { column }, op: "in", value: ... }`, `{ operand: { column }, op: "eq", value: ... }`.

In `scalarRef`, the `schema` lookup and `cmp` become:

```ts
  const select = node.select;
  const selectColumn =
    "operand" in select ? Query.Operand.columnName(select.operand) : undefined;
  const schema =
    selectColumn !== undefined &&
    (!("agg" in select) || select.agg === "min" || select.agg === "max")
      ? targetColumns[selectColumn]
      : undefined;
  const operand: Query.StatementOperand = { scalar: node };
  const cmp =
    (op: Query.Op) =>
    (value: unknown = null): Query.Condition => {
      const outer = classifyOuter(value);
      return outer
        ? { operand, op, ...outer }
        : {
            operand,
            op,
            value:
              op === "in" && Array.isArray(value)
                ? value.map((v) => Column.encode(schema, v))
                : Column.encode(schema, value),
          };
    };
  return {
    [scalarSym]: node,
    eq: cmp("eq"),
    neq: cmp("neq"),
    gt: cmp("gt"),
    gte: cmp("gte"),
    lt: cmp("lt"),
    lte: cmp("lte"),
    in: cmp("in"),
    isNull: (): Query.Condition => ({ operand, op: "isNull", value: null }),
    isNotNull: (): Query.Condition => ({
      not: { operand, op: "isNull", value: null },
    }),
  };
```

`Query` must be a value import in Relation.ts for `Query.Operand` (it is currently `import type Query`; change to `import Query from "../query/Query.js"`).

In `existsRef`: every `{ column: X, op: "eq", outerColumn, outerTable }` becomes `{ operand: { column: X }, op: "eq", outerColumn, outerTable }`; every `{ column: X, op: "in", subquery }` becomes `{ operand: { column: X }, op: "in", subquery }`; `{ column: "id", op: "in", value: [] }` becomes `{ operand: { column: "id" }, op: "in", value: [] }`; the `negate` helper's `{ column: fk, op: "isNull", value: null }` becomes `{ operand: { column: fk }, op: "isNull", value: null }`.

In `buildScalar`: the three `{ column: ..., op: "eq", outerColumn, outerTable }` literals get `operand: { column: ... }`.

In `pluralAggregates`: `{ agg: "sum", column: pickColumn(pick, "sum") }` becomes `{ agg: "sum", operand: { column: pickColumn(pick, "sum") } }`, and likewise for avg, min, max. In `pathRef`: `{ column: Reflect_.snakeCase(prop) }` becomes `{ operand: { column: Reflect_.snakeCase(prop) } }`.

In `resolveAggregates`: `select` becomes `{ agg: entry.agg, operand: { column: picked!.column } }`; `spec` becomes `{ agg: entry.agg, operand: { column: picked.column } }`.

In `aggRefsFor`'s `make`: `spec` becomes `column === undefined ? { agg } : { agg, operand: { column } }`.

In `decodeScalar`:

```ts
const decodeScalar = (root: any, scalar: Query.Scalar, raw: unknown): unknown => {
  const select = scalar.select;
  const column =
    "operand" in select ? Query.Operand.columnName(select.operand) : undefined;
  if ("agg" in select) {
    if (select.agg === "count" || select.agg === "sum" || select.agg === "avg")
      return decodeAggregate(root, select, undefined, raw);
    if (column === undefined)
      throw new Error(
        `Cannot decode a ${select.agg} over a derived operand yet (derived ` +
          `scalar selects are a later adoption step).`,
      );
    const target = modelByName(root, scalar.model);
    return decodeAggregate(target, select, propForColumn(target, column), raw);
  }
  if (raw === null || raw === undefined) return null;
  if (column === undefined)
    throw new Error(
      `Cannot decode a derived singular-path operand yet (derived scalar ` +
        `selects are a later adoption step).`,
    );
  const target = modelByName(root, scalar.model);
  return columnDecoder(target, propForColumn(target, column))(raw);
};
```

`ResolvedProjectionEntry.value` becomes `Query.StatementOperand` (the two object forms it already holds are members of it; no literal changes).

In `orderEntryOf` and `defaultedOrder`:

```ts
  const defaultedOrder = (): readonly Query.OrderEntry[] =>
    state.order.length > 0
      ? state.order
      : [{ operand: { column: "id" }, direction: "asc" }];

  const orderEntryOf = (
    pick: (refs: any) => any,
    direction: "asc" | "desc",
  ): Query.OrderEntry => {
    const picked = pick(whereRefs(model));
    if (picked !== null && typeof picked === "object" && scalarSym in picked)
      return { operand: { scalar: picked[scalarSym] }, direction };
    if (picked !== null && typeof picked === "object" && columnSym in picked)
      return { operand: { column: picked[columnSym] }, direction };
    throw new Error(
      `order on model ${Reflect_.of(model).name} picks a column ref or an ` +
        `association scalar (an aggregate over a plural member, or a ` +
        `singular path's column).`,
    );
  };
```

In `find`: `{ column: "id", op: "eq", value: ids[0] }` and `{ column: "id", op: "in", value: ids }` get `operand: { column: "id" }`.

`decodeAggregate` reads `agg.agg` and `prop` only; unchanged. `aggregateServeKey` keeps taking the column name string; callers pass `picked?.column` as today.

- [ ] **Step 6: Builders in `src/model/Record.ts` and `src/model/Reflect.ts`**

Record.ts, the association load conditions (near line 1349):

```ts
    conditions.push(
      foreignValue === null || foreignValue === undefined
        ? { operand: { column: "id" }, op: "in", value: [] }
        : { operand: { column: "id" }, op: "eq", value: foreignValue },
    );
```

and the hasMany branch: `{ operand: { column: Reflect_.hasForeignKey(...) }, op: "eq", value: id }`. `throughCondition`: `{ operand: { column: first!.inFk }, op: "eq", value: ownerId }`, `{ operand: { column: hop.inFk }, op: "in", subquery }`, and the return `{ operand: { column: "id" }, op: "in", subquery }`. The aggregate spec near line 1604: `const spec: Query.GroupAggregate = { agg, operand: { column: picked!.column } };`. The id conditions near lines 1807 and 1889: `{ operand: { column: "id" }, op: "eq", value: id }`.

Reflect.ts `asRouting` (near line 284):

```ts
      const typeCondition: Query.Condition = {
        operand: { column: ref.typeColumn },
        op: "eq",
        value: ownerType,
      };
      return {
        foreignKey,
        ownerConditions: (ownerId) => [
          { operand: { column: foreignKey }, op: "eq", value: ownerId },
          typeCondition,
        ],
        typeCondition,
        via: undefined,
      };
```

Check the delimited and json layouts below it for the same `ownerConditions` shape and convert them the same way.

- [ ] **Step 7: The matcher (`src/query/Matcher.ts`)**

Replace the `subquery`, `scalar`, `outerColumn`, and `column` branches of `evaluate3` with one operand branch placed after the `scope` branch. Add two helpers inside `create`, after `kindOf`:

```ts
    /** The declared kind an operand yields: a column from the hook, a
     * derived node from itself, a scalar from its select (a singular column
     * or min/max carries that column's kind; count, sum, avg are numeric). */
    const operandKind = (
      operand: Query.StatementOperand,
      table: string | undefined,
    ): Column.Kind | undefined =>
      Query.Operand.fold<Column.Kind | undefined>(operand, {
        column: (name) => kindOf(table, name),
        scalar: (scalar) => {
          const select = scalar.select;
          return "operand" in select &&
            (!("agg" in select) || select.agg === "min" || select.agg === "max")
            ? operandKind(select.operand, scalar.table)
            : undefined;
        },
        derived: (_inner, node) => node.kind,
      });

    /** An operand's wire-form value for the current frame. */
    const operandValue = (
      operand: Query.StatementOperand,
      stack: readonly Frame[],
    ): unknown =>
      Query.Operand.fold<unknown>(operand, {
        column: (name) => stack[stack.length - 1]!.row[name],
        scalar: (scalar) => scalarValue(scalar, stack),
        derived: (_inner, node) => {
          throw new Error(
            `No in-memory evaluation for the derivation "${node.name}" yet.`,
          );
        },
      });
```

(Task 3 replaces the `derived` handler.) In `scalarValue`, the select reads become:

```ts
      const select = scalar.select;
      const selectColumn =
        "operand" in select ? Query.Operand.columnName(select.operand) : undefined;
      if ("operand" in select && selectColumn === undefined)
        throw new Error(
          `No in-memory evaluation for a derived scalar select yet.`,
        );
      if (!("agg" in select)) {
        if (matches.length > 1) throw new Error(/* unchanged text */);
        return matches.length === 0 ? null : (matches[0]![selectColumn!] ?? null);
      }
      if (select.agg === "count") return matches.length;
      const values = matches
        .map((row) => row[selectColumn!])
        .filter((value) => !isNullish(value));
      // ... unchanged, with `kindOf(scalar.table, selectColumn!)` for min/max
```

The new operand branch in `evaluate3` (replacing the four removed branches; keep `or`/`and`/`not`/`exists`/`native`/`custom`/`scope` as they are, and keep `exists` BEFORE it since it reads `needTables`):

```ts
      if ("operand" in condition) {
        const left = operandValue(condition.operand, stack);
        const kind = operandKind(condition.operand, stack[stack.length - 1]!.table);
        const evaluator = ops[condition.op];
        if (!evaluator)
          throw new Error(
            `No in-memory evaluator registered for operator "${condition.op}". ` +
              `Register one via Orm.configure({ matcher: { ops: { ${condition.op}: ... } } }) ` +
              `or through the adapter's \`matcher\` extension.`,
          );
        if ("subquery" in condition) {
          const sub = condition.subquery;
          const values = needTables()(sub.table)
            .filter((candidate) =>
              sub.conditions.every(
                (c) =>
                  evaluate3(c, [...stack, { table: sub.table, row: candidate }]) ===
                  true,
              ),
            )
            .map((candidate) => candidate[sub.select])
            .filter((value) => !isNullish(value));
          return ops["in"]!(left, values);
        }
        if ("outerColumn" in condition) {
          // A column leaf sits inside a subquery frame, so its outer scope
          // starts one frame out; a scalar leaf sits in the scope it
          // compares against (the builder's own table), so resolution
          // starts at the current frame. The leaf decides.
          const from = Query.Operand.hasScalar(condition.operand)
            ? stack.length - 1
            : stack.length - 2;
          const outerValue = resolveOuter(
            stack,
            condition.outerTable,
            condition.outerColumn,
            from,
          );
          return evaluator(left, outerValue, { kind });
        }
        return evaluator(left, condition.value, { kind });
      }
```

`supportsOne` replaces its `subquery`, `scalar`, and `column` lines with:

```ts
      if ("operand" in condition) {
        if (ops[condition.op] === undefined) return false;
        const leafOk = Query.Operand.fold<boolean>(condition.operand, {
          column: () => true,
          scalar: (scalar) =>
            tables !== undefined && scalar.conditions.every(supportsOne),
          derived: () => false, // Task 3 widens this
        });
        if (!leafOk) return false;
        if ("subquery" in condition)
          return tables !== undefined && condition.subquery.conditions.every(supportsOne);
        return true;
      }
```

`Query` becomes a value import in Matcher.ts.

- [ ] **Step 8: `src/query/Lower.ts`**

The three walkers (`hasExists`, `hasNative`, `hasScalar`) replace their `"scalar" in c` and `"subquery" in c` legs with operand-aware legs. Written once as a shared helper at the top of the namespace:

```ts
  /** Conditions nested under one condition: subquery and exists bodies,
   * and the conditions of any scalar leaf in the operand. */
  const nested = (c: Query.Condition): readonly Query.Condition[] =>
    "or" in c
      ? c.or
      : "and" in c
        ? c.and
        : "not" in c
          ? [c.not]
          : "exists" in c
            ? c.exists.conditions
            : "operand" in c
              ? [
                  ...("subquery" in c ? c.subquery.conditions : []),
                  ...Query.Operand.fold<readonly Query.Condition[]>(c.operand, {
                    column: () => [],
                    scalar: (scalar) => scalar.conditions,
                    derived: (inner) => inner,
                  }),
                ]
              : [];

  const hasExists = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) => "exists" in c || hasExists(nested(c)));

  const hasNative = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) => "native" in c || hasNative(nested(c)));

  const hasScalar = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some(
      (c) =>
        ("operand" in c && Query.Operand.hasScalar(c.operand)) ||
        hasScalar(nested(c)),
    );
```

`orderConditions` and `projectionConditions` reify an entry whose operand has a scalar leaf:

```ts
  const orderConditions = (
    order: readonly Query.OrderEntry[] | undefined,
  ): readonly Query.Condition[] =>
    (order ?? []).flatMap((entry) =>
      Query.Operand.hasScalar(entry.operand)
        ? [{ operand: entry.operand, op: "isNull", value: null } as Query.Condition]
        : [],
    );

  const projectionConditions = (
    projection: Query.Select["projection"],
  ): readonly Query.Condition[] =>
    (projection?.entries ?? []).flatMap((entry) =>
      Query.Operand.hasScalar(entry.value)
        ? [{ operand: entry.value, op: "isNull", value: null } as Query.Condition]
        : [],
    );
```

`Query` becomes a value import in Lower.ts.

- [ ] **Step 9: The kysely adapter (`src/adapters/kysely.ts`)**

Add `compileOperand` beside `compileScalar`:

```ts
  /** An operand as a kysely expression: a column is a reference, a scalar
   * is the subquery expression, a derived node is its mounted binding
   * applied to the compiled child (Task 4; refused here until then). */
  private compileOperand(
    eb: ExpressionBuilder<any, any>,
    operand: Query.StatementOperand,
  ): Expression<any> {
    return Query.Operand.fold<Expression<any>>(operand, {
      column: (name) => eb.ref(name),
      scalar: (scalar) => this.compileScalar(scalar),
      derived: (_inner, node) => {
        throw new Error(
          `KyselyAdapter: no binding for the derivation "${node.name}" yet.`,
        );
      },
    });
  }
```

`compileScalar`'s select handling:

```ts
    const select = scalar.select;
    const selected =
      "agg" in select
        ? from.select((eb: ExpressionBuilder<any, any>) =>
            (select.agg === "count"
              ? eb.fn.countAll()
              : (eb.fn as any)[select.agg](this.compileOperand(eb, select.operand))
            ).as("value"),
          )
        : from.select((eb: ExpressionBuilder<any, any>) =>
            this.compileOperand(eb, select.operand).as("value"),
          );
```

Note the singular select is now aliased `value` like the aggregate form; nothing reads the alias (the subquery is used as an expression), so this is safe.

`compile` replaces the `subquery`, `scalar`, `outerColumn`, and final column branches with one operand branch placed after the `scope` branch:

```ts
    if ("operand" in condition) {
      const left = this.compileOperand(eb, condition.operand);
      if ("subquery" in condition) {
        const { table, select, conditions } = condition.subquery;
        const inner = this.withConditions(
          this.raw.selectFrom(table).select(select),
          conditions,
        ).where(select, "is not", null);
        return eb(left, "in", inner);
      }
      const rhs =
        "outerColumn" in condition
          ? eb.ref(`${condition.outerTable}.${condition.outerColumn}`)
          : undefined;
      if (condition.op === "isNull")
        return eb(left, "is", null) as Expression<SqlBool>;
      if (condition.op === "in") {
        if (rhs !== undefined)
          throw new Error(
            `KyselyAdapter: operator "in" is not supported with a column reference.`,
          );
        const values = ("value" in condition ? condition.value : []) as readonly unknown[];
        return values.length === 0
          ? eb.lit(false)
          : (eb(left, "in", values.map(encodeValue)) as Expression<SqlBool>);
      }
      const operator = OPERATORS[condition.op as keyof typeof OPERATORS];
      if (!operator)
        throw new Error(`KyselyAdapter: unsupported operator "${String(condition.op)}".`);
      return eb(
        left,
        operator,
        rhs ?? encodeValue("value" in condition ? condition.value : null),
      ) as Expression<SqlBool>;
    }
    throw new Error(
      `KyselyAdapter: no compilation for a condition shaped ` +
        `${JSON.stringify(Object.keys(condition))}.`,
    );
```

`qualify`'s last leg becomes:

```ts
    : "operand" in condition
      ? { ...condition, operand: Query.Operand.mapColumn(condition.operand, (name) => `${table}.${name}`) }
      : condition;
```

(and the `"scalar" in condition ? condition` leg is deleted: a scalar leaf's own conditions live in the subquery's scope and `mapColumn` does not touch a scalar leaf). `aliasOuterRefs` replaces its `"scalar" in condition` leg with:

```ts
    : "operand" in condition
      ? {
          ...("outerColumn" in condition && condition.outerTable === from
            ? { ...condition, outerTable: to }
            : condition),
          operand: Query.Operand.mapScalar(condition.operand, (scalar) => ({
            ...scalar,
            conditions: scalar.conditions.map((c) => aliasOuterRefs(from, to, c)),
          })),
        }
      : condition;
```

Projection in `select`: `"column" in entry.value ? eb.ref(entry.value.column).as(...) : (this.compileScalar(...)).as(...)` becomes `(this.compileOperand(eb, entry.value) as any).as(\`$p:${index}\`)`. Both ORDER BY sites (in `select` and in `count`) become:

```ts
    for (const entry of query.order)
      qb = qb.orderBy(
        (eb: ExpressionBuilder<any, any>) => this.compileOperand(eb, entry.operand),
        entry.direction,
      );
```

If kysely's `orderBy` overload does not accept a callback in the installed version, use `qb.orderBy(this.compileOperand(this.raw.expressionBuilder(), entry.operand), entry.direction)`; check which compiles. `group`'s `aggExpr`:

```ts
    const aggExpr = (eb: ExpressionBuilder<any, any>, agg: Query.GroupAggregate) =>
      agg.operand === undefined
        ? eb.fn.countAll()
        : (eb.fn as any)[agg.agg](this.compileOperand(eb, agg.operand));
```

`Query` becomes a value import in kysely.ts.

- [ ] **Step 10: FakeAdapter (`tests/helpers/FakeAdapter.ts`)**

Ordering in `matchedOrdered`:

```ts
    for (const entry of [...query.order].reverse()) {
      const valueOf = (row: Row) =>
        Query.Operand.fold<unknown>(entry.operand, {
          column: (name) => row[name],
          scalar: (scalar) => matcher.scalar(scalar, row, query.table),
          derived: (_inner, node) => {
            throw new Error(`FakeAdapter: no evaluation for the derivation "${node.name}" yet.`);
          },
        });
      const kind = this.operandKind(entry.operand, query.table);
      rows = [...rows].sort(/* unchanged body */);
    }
```

with a private helper replacing `kindOf`'s callers:

```ts
  private operandKind(operand: Query.StatementOperand, table: string): Column.Kind | undefined {
    return Query.Operand.fold<Column.Kind | undefined>(operand, {
      column: (name) => this.kindOf(table, name),
      scalar: (scalar) => {
        const select = scalar.select;
        return "operand" in select &&
          (!("agg" in select) || select.agg === "min" || select.agg === "max")
          ? this.operandKind(select.operand, scalar.table)
          : undefined;
      },
      derived: (_inner, node) => node.kind,
    });
  }
```

Projection in `select`: `out[\`$p:${index}\`] = Query.Operand.fold(...)` with the same three handlers (column reads `row[name] ?? null`). In `group`'s `aggregate`: read `const column = agg.operand === undefined ? undefined : Query.Operand.columnName(agg.operand);` and throw a named error when `agg.operand !== undefined && column === undefined`; use `column` where `agg.column` was. `Query` becomes a value import.

- [ ] **Step 11: The plugins**

`lower-scalar-aggregates.ts`: `hasScalar`'s leg `"scalar" in c ? true : "subquery" in c ? hasScalar(c.subquery.conditions) : false` becomes `"operand" in c ? Query.Operand.hasScalar(c.operand) || ("subquery" in c && hasScalar(c.subquery.conditions)) : false`; `disqualified`'s last legs become `"operand" in c ? Query.Operand.hasScalar(c.operand) || ("subquery" in c && disqualified(c.subquery.conditions)) || "outerColumn" in c : false`. `classify`: `"column" in condition && "outerColumn" in condition` becomes `"operand" in condition && "outerColumn" in condition && Query.Operand.columnName(condition.operand) !== undefined`, and `routing` entries record `column: Query.Operand.columnName(condition.operand)!`. `validate`: `"scalar" in condition` becomes `"operand" in condition && Query.Operand.hasScalar(condition.operand)`, reading the scalar through `Query.Operand.leaf(condition.operand)`; `"subquery" in condition || "exists" in condition` is unchanged except `subquery` now sits on an operand arm (`"operand" in condition && "subquery" in condition`). `rewriteCondition`: `"scalar" in condition && "value" in condition` becomes `"operand" in condition && "value" in condition && Query.Operand.hasScalar(condition.operand)`. `spliced` takes the condition with `operand` and reads `const scalar = (Query.Operand.leaf(condition.operand) as { scalar: Query.Scalar }).scalar;` and, until Task 3, throws when `"derived" in condition.operand` (`"lower-scalar-aggregates: a derivation over a scalar has no decorrelation yet"`); its `inList` and NOT-IN arms become `{ operand: { column: shape.outerColumn }, op: "in", value }`. `projectedPlan`: `"scalar" in entry.value` becomes `Query.Operand.hasScalar(entry.value)`, `"column" in entry.value` becomes `Query.Operand.columnName(entry.value) !== undefined`, `innerEntries` push `{ key: "", value: { column: shape.outerColumn } }` (already operand-shaped). `execute`: `query.order.some((entry) => "scalar" in entry)` becomes `query.order.some((entry) => Query.Operand.hasScalar(entry.operand))`; `"scalar" in entry.value` becomes `Query.Operand.hasScalar(entry.value)`. `Routed.agg` type becomes `Extract<Query.Scalar["select"], { readonly agg: string }>` (unchanged) and `groupValues` passes it as the aggregate spec as today (its shape now carries `operand` instead of `column`, which `GroupAggregate` accepts).

`lower-uncorrelated-subqueries.ts`: the lowered form becomes `{ operand: c.operand, op: "in", value: await values(run, c.subquery) }`; the scalar leg `"scalar" in c` becomes `"operand" in c && Query.Operand.hasScalar(c.operand) ? { ...c, operand: Query.Operand.mapScalar(c.operand, (scalar) => ({ ...scalar, conditions: /* awaited */ })) }` (make the branch async-aware by awaiting the conditions first, then mapping); `knownEmpty` becomes `"operand" in c && !("subquery" in c) && !("outerColumn" in c) && c.op === "in" && Array.isArray(c.value) && c.value.length === 0`.

`lower-projection.ts` line 48: `const column = Query.Operand.columnName(entry.value); if (column === undefined) throw new Error("lower-projection: only bare column entries can be projected client-side; got a derived or scalar entry."); out[alias] = row[column] ?? null;`.

`flatten-scopes.ts`, `forward-scopes.ts`, `lower-scopes.ts`: each `if ("scalar" in c) return { ...c, scalar: { ...c.scalar, conditions: ... } }` becomes `if ("operand" in c && Query.Operand.hasScalar(c.operand)) return { ...c, operand: Query.Operand.mapScalar(c.operand, (scalar) => ({ ...scalar, conditions: scalar.conditions.map(/* same mapper */) })) };`; each `orderEntry` and `projection` helper uses `Query.Operand.hasScalar(entry.operand)` / `Query.Operand.hasScalar(entry.value)` and `Query.Operand.mapScalar` the same way; `lower-scopes.ts`'s `hasArm` leg `"scalar" in c ? hasArm(c.scalar.conditions)` becomes `"operand" in c ? Query.Operand.fold(c.operand, { column: () => false, scalar: (s) => hasArm(s.conditions), derived: (inner) => inner }) || ("subquery" in c && hasArm(c.subquery.conditions))`; `orderHasArm` and `projectionHasArm` read through the same fold.

- [ ] **Step 12: Typecheck and fix the residue**

Run: `npx tsc --noEmit`
Expected: errors only in test files with hand-built IR. Fix any src residue the compiler points at (a missed literal) before moving to fixtures.

- [ ] **Step 13: Update the test fixtures**

Every hand-built condition `{ column: "x", op, value }` becomes `{ operand: { column: "x" }, op, value }`, every `{ column: "x", op: "in", subquery }` and `{ column, op, outerColumn, outerTable }` likewise, every `{ scalar, op, value }` becomes `{ operand: { scalar }, op, value }`, every order entry `{ column: "x", direction }` becomes `{ operand: { column: "x" }, direction }` and `{ scalar, direction }` becomes `{ operand: { scalar }, direction }`, every scalar select `{ column: "x" }` becomes `{ operand: { column: "x" } }` and `{ agg, column }` becomes `{ agg, operand: { column } }`, every group aggregate `{ agg, column }` likewise. Files, by site count: `matcher.test.ts` (52), `relation.test.ts` (24), `scalar.test.ts` (14), `forwarded-scopes.test.ts` (12), `through.test.ts` (12), `correlated.test.ts` (8), `exists.test.ts` (8), `aggregate.test.ts` (7), `polymorphic-layouts.test.ts` (6), `columns.test.ts` (5), `projection-plugins.test.ts` (5), `aggregate-preloads.test.ts` (4), `polymorphic.test.ts` (4), `projection.test.ts` (4), `smoke.test.ts` (4), `scopes.test.ts` (3), `column-codec.test.ts` (2), `preloads.test.ts` (2), `tests/types/polymorphic.test-d.ts` (2), `tests/integration/kysely.test.ts` (1). A sed over `column: "` is NOT safe (projection entries and polymorphic refs also use the key); edit by hand with the compiler as the guide.

- [ ] **Step 14: Typecheck and run the full suite**

Run: `npx tsc --noEmit && npx vitest run`
Expected: typecheck clean; every test passes (the count before this task is the count after it, plus the 5 new operand tests).

- [ ] **Step 15: Stop for the user to commit**

Report the file list and the test count. Do not commit.

---

### Task 2: NULL placement follows the declared dialect

**Files:**
- Modify: `src/query/Adapter.ts` (add `Dialect` and `nullsFirst`)
- Modify: `src/adapters/kysely.ts` (`Dialect` re-exported from Adapter; ORDER BY emits `nulls` when the flag is set)
- Modify: `src/model/Relation.ts` (`order(pick, direction?, options?)` on both interfaces and both runtimes; `orderEntryOf` takes the flag)
- Modify: `tests/helpers/FakeAdapter.ts` (`dialect` option; sort mirrors `Adapter.nullsFirst` and the flag)
- Test: `tests/runtime/relation.test.ts`, `tests/integration/kysely.test.ts`

**Interfaces:**
- Produces:

```ts
// src/query/Adapter.ts
export type Dialect = "postgres" | "mysql" | "sqlite";
/** Where NULLs sort by default on a dialect, per direction. */
export const nullsFirst: (dialect: Dialect, direction: "asc" | "desc") => boolean;
```

- `relation.order(pick, direction = "asc", options?: { nulls?: "first" | "last" })`.

- [ ] **Step 1: Write the failing FakeAdapter tests**

Append to `tests/runtime/relation.test.ts`:

```ts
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
```

(`Note` and `seed` are already imported in that file; add them if not.)

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/runtime/relation.test.ts -t "NULL placement"`
Expected: FAIL (`dialect` option unknown; third `order` argument refused by types; sqlite ordering wrong).

- [ ] **Step 3: `Adapter.Dialect` and `Adapter.nullsFirst`**

In `src/query/Adapter.ts`, inside `namespace Adapter`, after `Row`:

```ts
  /** The database dialects core knows the semantics of. Declared on an
   * adapter at construction, never sniffed (driver-dates.md). */
  export type Dialect = "postgres" | "mysql" | "sqlite";

  /** Default NULL placement in ORDER BY, per dialect and direction:
   * Postgres sorts NULLs as larger than every value (last ascending, first
   * descending); MySQL and SQLite sort them as smaller (the opposite).
   * In-memory executors mirror the declared dialect with this, so an
   * ordered list agrees with SQL without the author saying anything; an
   * explicit `nulls` flag on the entry overrides it. */
  export const nullsFirst = (dialect: Dialect, direction: "asc" | "desc"): boolean =>
    dialect === "postgres" ? direction === "desc" : direction === "asc";
```

In `src/adapters/kysely.ts`, replace the local `export type Dialect = ...` with `export type Dialect = Adapter.Dialect;` (keeping the doc comment).

- [ ] **Step 4: The builder flag**

In `src/model/Relation.ts`, both `order` declarations (the `ProjectedRelation` one near line 857 and the `RelationBase` one near line 916) gain a third parameter:

```ts
  order(
    pick: (refs: WhereRefs<Inst>) => SomeOrderableRef | SomeOrderableScalarRef,
    direction?: "asc" | "desc",
    options?: { readonly nulls?: "first" | "last" },
  ): ...;
```

`orderEntryOf` takes `nulls` and spreads it when present:

```ts
  const orderEntryOf = (
    pick: (refs: any) => any,
    direction: "asc" | "desc",
    nulls?: "first" | "last",
  ): Query.OrderEntry => {
    const picked = pick(whereRefs(model));
    const placement = nulls === undefined ? {} : { nulls };
    if (picked !== null && typeof picked === "object" && scalarSym in picked)
      return { operand: { scalar: picked[scalarSym] }, direction, ...placement };
    if (picked !== null && typeof picked === "object" && columnSym in picked)
      return { operand: { column: picked[columnSym] }, direction, ...placement };
    throw new Error(/* unchanged */);
  };
```

Both runtime `order:` members (near lines 3125 and 3295) become `(pick, direction = "asc", options?: { nulls?: "first" | "last" }) => ... orderEntryOf(pick, direction, options?.nulls)`. `invert` flips `nulls` too: `nulls: entry.nulls === undefined ? undefined : entry.nulls === "first" ? "last" : "first"` (drop the key when undefined so fixtures stay exact: build the object conditionally).

- [ ] **Step 5: FakeAdapter**

Add `dialect?: Adapter.Dialect` to the options type and `readonly dialect: Adapter.Dialect;` set from `options?.dialect ?? "postgres"`. In the sort, replace the hardcoded null handling:

```ts
        const first =
          entry.nulls === undefined
            ? Adapter.nullsFirst(this.dialect, entry.direction)
            : entry.nulls === "first";
        const lNull = l === null || l === undefined;
        const rNull = r === null || r === undefined;
        if (lNull || rNull) {
          if (lNull && rNull) return 0;
          // `first` is about the final order, so apply it directly rather
          // than through the direction flip below.
          return (lNull ? -1 : 1) * (first ? 1 : -1);
        }
        const cmp = Column.compare(kind, l, r) ?? (l < r ? -1 : l > r ? 1 : 0);
        return entry.direction === "asc" ? cmp : -cmp;
```

- [ ] **Step 6: Kysely emits the flag**

In both ORDER BY loops:

```ts
    for (const entry of query.order) {
      const expression = (eb: ExpressionBuilder<any, any>) =>
        this.compileOperand(eb, entry.operand);
      qb =
        entry.nulls === undefined
          ? qb.orderBy(expression, entry.direction)
          : qb.orderBy(
              sql`${expression(this.raw.expressionBuilder())} ${sql.raw(entry.direction)} nulls ${sql.raw(entry.nulls)}`,
            );
    }
```

(`sql.raw` only ever receives one of four fixed words.) Extract this into a private `applyOrder(qb, order)` used by `select` and `count` so the two sites cannot drift.

- [ ] **Step 7: PGlite pin**

Append to `tests/integration/kysely.test.ts`, inside an existing describe over `adapter` with `resetTables` in `afterEach`:

```ts
  test("NULL placement: the dialect default and the nulls flag agree with FakeAdapter", async () => {
    await db.insertInto("notes").values({ id: 9, subject_type: null, subject_id: null, body: "n" }).execute();
    const ids = async (relation: { all(): Promise<readonly { id: number }[]> }) =>
      (await relation.all()).map((n) => n.id);
    expect(await ids(Note.on(adapter).order((n) => n.subjectId))).toEqual([1, 2, 9]);
    expect(await ids(Note.on(adapter).order((n) => n.subjectId, "desc"))).toEqual([9, 2, 1]);
    expect(await ids(Note.on(adapter).order((n) => n.subjectId, "asc", { nulls: "first" }))).toEqual([9, 1, 2]);
    const fake = new FakeAdapter({ ...seed(), notes: [...seed().notes!, { id: 9, subject_type: null, subject_id: null, body: "n" }] });
    expect(await ids(Note.on(fake).order((n) => n.subjectId))).toEqual([1, 2, 9]);
    expect(await ids(Note.on(fake).order((n) => n.subjectId, "asc", { nulls: "first" }))).toEqual([9, 1, 2]);
  });
```

Check the seeded notes' `subject_id` values first and adjust the expected id orders to the fixture (the two seeded notes in `seed()` must be read from `tests/helpers/models.ts`).

- [ ] **Step 8: Typecheck and run everything**

Run: `npx tsc --noEmit && npx vitest run`
Expected: clean and green.

- [ ] **Step 9: Stop for the user to commit**

---

### Task 3: The derivation contract and in-memory evaluation

A derivation is a named definition with declared input kinds, a declared output kind (fixed or computed from args), and an optional wire-in wire-out evaluator. The framework owns strict null and carries an evaluator's `undefined` (UNKNOWN) as null to the next node. The matcher resolves an evaluator by override table, then the in-process reference on the node, then core's built-in table (for nodes that crossed a JSON boundary).

**Files:**
- Create: `src/query/Derived.ts`
- Create: `src/model/Derivation.ts`
- Modify: `src/index.ts` (export `Derivation`)
- Modify: `src/query/Matcher.ts` (`Extension.derivations`, derived evaluation, `Instance.operand`)
- Modify: `tests/helpers/FakeAdapter.ts` (order and projection values through `matcher.operand`)
- Create: `tests/runtime/derivation.test.ts`
- Create: `tests/types/derivation.test-d.ts`

**Interfaces:**
- Produces:

```ts
// src/query/Derived.ts (internal, the CustomCondition.ts twin)
namespace Derived {
  /** Wire form in, wire form out. Never sees null. `undefined` = SQL UNKNOWN. */
  export type Evaluator<Args> = (value: unknown, args: Args) => unknown;
  export interface Definition<Args> {
    readonly name: string;
    readonly input: readonly Column.Kind[];
    readonly kind: Column.Kind | ((args: Args) => Column.Kind);
    readonly evaluate?: Evaluator<Args>;
  }
  export const ref: unique symbol;                       // on the Derived node object, in process only
  export type Carrier<Args> = { readonly [ref]: Definition<Args> };
  export const of: (node: object) => Definition<any> | undefined;
  export const builtins: ReadonlyMap<string, Definition<any>>;
  export const register: (definition: Definition<any>) => void;
  export const kindOf: (definition: Definition<any>, args: unknown) => Column.Kind;
  export const evaluate: (node: Query.Derived<unknown>, inner: unknown, evaluator: Evaluator<any>) => unknown;
  /** Builds a node, checking the input kind, and attaches the definition under `ref`. */
  export const node: <Leaf>(definition: Definition<any>, args: unknown, of: Query.Operand<Leaf>, ofKind: Column.Kind | undefined, what: string) => Query.Operand<Leaf>;
}

// src/model/Derivation.ts (public)
namespace Derivation {
  export function define<N extends string>(name: N): <Args extends object = Record<string, never>, K extends Column.Kind = Column.Kind>(definition: { input: readonly Column.Kind[]; kind: K | ((args: Args) => K); evaluate?: Derived.Evaluator<Args> }) => Defined<Args, K> | Defined<Args, K, true>; // two overloads
  export type Defined<Args, K extends Column.Kind = Column.Kind, Opaque extends boolean = false>;
  export const among: Defined<{ readonly list: readonly (string | number | boolean)[] }, "int32">;
}

// Matcher additions
Matcher.Extension.derivations?: { readonly [name: string]: Derived.Evaluator<any> };
Matcher.Instance.operand(operand: Query.StatementOperand, row, table?): unknown;
```

- [ ] **Step 1: Write the failing runtime tests**

Create `tests/runtime/derivation.test.ts`:

```ts
import { describe, expect, test } from "vitest";
import Derivation from "../../src/model/Derivation.js";
import Derived from "../../src/query/Derived.js";
import Lower from "../../src/query/Lower.js";
import Matcher from "../../src/query/Matcher.js";
import type Query from "../../src/query/Query.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { seed } from "../helpers/models.js";

// The derivation contract (derived-values.md): declared input kinds checked
// when a node is built, strict null owned by the framework, wire in and
// wire out, and resolution by override, then in-process reference, then
// core's built-in table for nodes that crossed a JSON boundary.

const twice = Derivation.define("test.twice")<{ readonly by: number }>({
  input: ["int32", "int64"],
  kind: "int64",
  evaluate: (value, { by }) => (typeof value === "number" ? value * by : undefined),
});

const opaque = Derivation.define("test.opaque")<Record<string, never>>({
  input: ["text"],
  kind: "text",
});

const node = (
  definition: Derived.Carrier<any>,
  args: unknown,
  of: Query.StatementOperand,
  ofKind: Parameters<typeof Derived.node>[3],
) => Derived.node(definition[Derived.ref], args, of, ofKind, "test");

describe("Derivation.define", () => {
  test("refuses an empty wire name", () => {
    expect(() => Derivation.define("")).toThrow(/wire name/);
  });

  test("builds a node with the computed kind and refuses the wrong input kind", () => {
    const built = node(twice, { by: 2 }, { column: "amount" }, "int32");
    expect(json(built)).toEqual({
      derived: { of: { column: "amount" }, name: "test.twice", args: { by: 2 }, kind: "int64" },
    });
    expect(() => node(twice, { by: 2 }, { column: "name" }, "text")).toThrow(
      /"test\.twice" takes int32\/int64 input, and the operand yields text/,
    );
    expect(() => node(twice, { by: 2 }, { column: "name" }, undefined)).toThrow(
      /yields an undeclared kind/,
    );
  });

  test("the wire form is plain JSON; the definition rides a symbol", () => {
    const built = node(twice, { by: 2 }, { column: "amount" }, "int32") as {
      derived: object;
    };
    expect(Derived.of(built.derived)).toBe(twice[Derived.ref]);
    expect(Object.keys(built.derived)).toEqual(["of", "name", "args", "kind"]);
  });
});

describe("matcher evaluation of derived operands", () => {
  const amountTwice = node(twice, { by: 2 }, { column: "amount" }, "int32");

  test("evaluates through the definition with no registration", () => {
    const m = Matcher.create();
    expect(m.evaluate({ operand: amountTwice, op: "gt", value: 10 }, { amount: 6 })).toBe(true);
    expect(m.evaluate({ operand: amountTwice, op: "gt", value: 12 }, { amount: 6 })).toBe(false);
    expect(m.operand(amountTwice, { amount: 6 })).toBe(12);
  });

  test("strict null: a null input never reaches the evaluator and compares UNKNOWN", () => {
    const seen: unknown[] = [];
    const spy = Derivation.define("test.spy")<Record<string, never>>({
      input: ["int32"],
      kind: "int32",
      evaluate: (value) => {
        seen.push(value);
        return value;
      },
    });
    const m = Matcher.create();
    const spied = node(spy, {}, { column: "amount" }, "int32");
    expect(m.operand(spied, { amount: null })).toBeNull();
    expect(m.evaluate({ operand: spied, op: "eq", value: 1 }, { amount: null })).toBe(false);
    expect(m.evaluate({ not: { operand: spied, op: "eq", value: 1 } }, { amount: null })).toBe(false);
    expect(seen).toEqual([]);
  });

  test("an evaluator's undefined is UNKNOWN and becomes null for the next node", () => {
    const m = Matcher.create();
    const chained = node(twice, { by: 3 }, amountTwice, "int64");
    expect(m.operand(chained, { amount: 2 })).toBe(12);
    expect(m.operand(amountTwice, { amount: "six" })).toBeNull();
    expect(m.operand(chained, { amount: "six" })).toBeNull();
    expect(m.evaluate({ operand: amountTwice, op: "isNull", value: null }, { amount: "six" })).toBe(true);
  });

  test("a rehydrated core derivation resolves by name from the built-in table", () => {
    const m = Matcher.create();
    const built = node(Derivation.among, { list: ["card", "bank"] }, { column: "kind" }, "text");
    const rehydrated = json({ operand: built, op: "eq", value: 1 }) as Query.Condition;
    expect(m.supports([rehydrated])).toBe(true);
    expect(m.evaluate(rehydrated, { kind: "bank" })).toBe(true);
    expect(m.evaluate(rehydrated, { kind: "card" })).toBe(false);
    // a miss is UNKNOWN, like array_position returning NULL
    expect(m.evaluate({ not: rehydrated }, { kind: "other" })).toBe(false);
  });

  test("a rehydrated third-party derivation needs an override, and says so", () => {
    const rehydrated = json({ operand: amountTwice, op: "gt", value: 1 }) as Query.Condition;
    const bare = Matcher.create();
    expect(bare.supports([rehydrated])).toBe(false);
    expect(() => bare.evaluate(rehydrated, { amount: 6 })).toThrow(
      /The derivation "test\.twice" has no in-memory semantics here/,
    );
    const overridden = Matcher.create({
      derivations: { "test.twice": (value, { by }) => (value as number) * by * 10 },
    });
    expect(overridden.supports([rehydrated])).toBe(true);
    expect(overridden.operand((rehydrated as { operand: Query.StatementOperand }).operand, { amount: 1 })).toBe(20);
  });

  test("an override wins over the definition's own evaluator", () => {
    const m = Matcher.create({ derivations: { "test.twice": () => 0 } });
    expect(m.operand(amountTwice, { amount: 6 })).toBe(0);
  });

  test("a definition without evaluate is unsupported and refuses loudly", () => {
    const m = Matcher.create();
    const built = node(opaque, {}, { column: "name" }, "text");
    expect(m.supports([{ operand: built, op: "eq", value: "x" }])).toBe(false);
    expect(() => m.operand(built, { name: "x" })).toThrow(/"test\.opaque" has no in-memory semantics/);
  });
});

describe("plugin survival with a derived operand", () => {
  // The IR-rewriting plugins pass a derived operand through unchanged or
  // refuse it by name; none may silently read it as a column.
  const amountTwice = node(twice, { by: 2 }, { column: "amount" }, "int32");
  const select = (extra: Partial<Query.Select>): Query.Select => ({
    type: "select",
    model: "Charge",
    table: "charges",
    conditions: [{ operand: amountTwice, op: "gte", value: 100 }],
    order: [{ operand: amountTwice, direction: "desc" }],
    includes: [],
    ...extra,
  });

  test("lower-uncorrelated-subqueries and lower-scalar-aggregates pass it through", async () => {
    const fake = new FakeAdapter(seed(), {
      plugins: [lowerUncorrelatedSubqueries(), lowerScalarAggregates()],
    });
    const rows = await Lower.select(fake, select({}));
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
  });

  test("the scope plugins pass it through", async () => {
    const fake = new FakeAdapter(seed(), {
      plugins: [flattenScopes(), lowerScopes({ models: [] })],
    });
    const rows = await Lower.select(fake, select({}));
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
  });

  test("lower-projection refuses a derived projection entry by name", async () => {
    const fake = new FakeAdapter(seed(), { plugins: [lowerProjection()] });
    await expect(
      Lower.select(fake, select({ projection: { entries: [{ key: "x", value: amountTwice }] } })),
    ).rejects.toThrow(/lower-projection: only bare column entries/);
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/runtime/derivation.test.ts`
Expected: FAIL (modules missing).

- [ ] **Step 3: `src/query/Derived.ts`**

```ts
import type Column from "../model/Column.js";
import type Query from "./Query.js";

/**
 * The shared machinery of DERIVATIONS (`Derivation.define`), the
 * dialect-independent half: what the public authoring surface
 * (model/Derivation.ts), the matcher (evaluation), the builders (node
 * construction with the input-kind check), and adapters (identity-first
 * binding lookup) reference. Internal: apps and packages touch only
 * `Derivation.define` and the adapters' mounting surfaces.
 */
namespace Derived {
  /** In-memory semantics of one derivation, under the wire-form contract:
   * `value` is the wire form of one of the declared input kinds (json
   * text, ISO text, a number), the result is the wire form of the declared
   * output kind. Never called with null (the framework returns null
   * first); returning `undefined` means SQL UNKNOWN, carried as null. */
  export type Evaluator<Args> = (value: unknown, args: Args) => unknown;

  declare const argsType: unique symbol;

  /** One definition, the identity unit bindings and built nodes reference.
   * The phantom keeps `Args` invariant so binding sites infer the exact
   * authored type even when `evaluate` is absent. */
  export interface Definition<Args> {
    readonly name: string;
    /** The kinds this derivation accepts; the builder refuses a node whose
     * operand yields anything else. */
    readonly input: readonly Column.Kind[];
    /** The kind the derivation yields, fixed or computed from the args. */
    readonly kind: Column.Kind | ((args: Args) => Column.Kind);
    readonly evaluate?: Evaluator<Args>;
    readonly [argsType]?: (args: Args) => Args;
  }

  /** The symbol a built node (`node.derived`) and a `Derivation.Defined`
   * value carry their definition under. Symbol-keyed so JSON.stringify
   * never sees it: the enumerable IR stays plain JSON. */
  export const ref = Symbol("orm.derived");

  export type Carrier<Args> = { readonly [ref]: Definition<Args> };

  export const of = (value: object): Definition<any> | undefined =>
    (value as any)[ref];

  /** Core's own derivations by wire name, so a node that crossed a JSON
   * boundary (no reference) still evaluates with no configuration. Third
   * party names resolve through the matcher's `derivations` override
   * table or report unsupported. */
  const registry = new Map<string, Definition<any>>();
  export const builtins: ReadonlyMap<string, Definition<any>> = registry;
  export const register = (definition: Definition<any>): void => {
    registry.set(definition.name, definition);
  };

  export const kindOf = (definition: Definition<any>, args: unknown): Column.Kind =>
    typeof definition.kind === "function" ? definition.kind(args) : definition.kind;

  /** One node's in-memory step: strict null first, then the evaluator,
   * whose UNKNOWN (`undefined`) is carried as null to the next node. */
  export const evaluate = (
    node: Query.Derived<unknown>,
    inner: unknown,
    evaluator: Evaluator<any>,
  ): unknown =>
    inner === null || inner === undefined ? null : (evaluator(inner, node.args) ?? null);

  /** Builds a derived operand over `of`, refusing an input kind the
   * definition does not accept (`ofKind` undefined means the operand's
   * kind is undeclared, refused too: declared over inferred). */
  export const node = <Leaf>(
    definition: Definition<any>,
    args: unknown,
    of: Query.Operand<Leaf>,
    ofKind: Column.Kind | undefined,
    what: string,
  ): Query.Operand<Leaf> => {
    if (ofKind === undefined || !definition.input.includes(ofKind))
      throw new Error(
        `${what}: the derivation "${definition.name}" takes ` +
          `${definition.input.join("/")} input, and the operand yields ` +
          `${ofKind ?? "an undeclared kind"}.`,
      );
    const derived = Object.assign(
      { of, name: definition.name, args, kind: kindOf(definition, args) },
      { [ref]: definition },
    );
    return { derived } as Query.Operand<Leaf>;
  };
}

export { Derived };
export default Derived;
```

- [ ] **Step 4: `src/model/Derivation.ts`**

```ts
import type Column from "./Column.js";
import Derived from "../query/Derived.js";

/**
 * Derivation authoring, its own public namespace like `Condition`: a
 * derivation is a named, portable, unary function from one column kind to
 * another that the IR can name in any value position (derived-values.md).
 * `define` (not `custom`: a condition is custom because built-in conditions
 * exist beside it; every derivation is a definition) declares the
 * dialect-independent half; adapters bind the dialect-bound half through
 * `Plugin.derivations`.
 */
namespace Derivation {
  declare const opaque: unique symbol;

  /** What `Derivation.define` returns: the definition carrier adapters bind
   * against and builders construct nodes from. `Opaque` is true for a
   * definition without `evaluate`: the matcher cannot evaluate its nodes,
   * so conditions built over them are opaque (derived preload serving
   * degrades to a lazy query), statically once a ref surface exists. */
  export type Defined<
    Args,
    K extends Column.Kind = Column.Kind,
    Opaque extends boolean = false,
  > = Derived.Carrier<Args> & {
    readonly name: string;
    readonly input: readonly Column.Kind[];
    readonly kind: K | ((args: Args) => K);
    readonly [opaque]?: Opaque;
  };

  /**
   * Declare a derivation:
   *
   *     export const twice = Derivation.define("app.twice")<{ by: number }>({
   *       input: ["int32", "int64"],
   *       kind: "int64",
   *       evaluate: (value, { by }) => (value as number) * by,
   *     });
   *
   * Three rules the framework enforces (derived-values.md): the builder
   * refuses a node whose operand kind is not in `input`; `evaluate` never
   * sees null and its `undefined` is SQL UNKNOWN; values in and out are
   * wire forms of the declared kinds. `evaluate` is optional: without it
   * the definition is opaque to the matcher.
   */
  export function define<N extends string>(name: N) {
    if (name === "")
      throw new Error(
        `Derivation.define needs a wire name, package-prefixed by ` +
          `convention, e.g. "app.twice".`,
      );
    function declare<Args extends object = Record<string, never>, K extends Column.Kind = Column.Kind>(definition: {
      readonly input: readonly Column.Kind[];
      readonly kind: K | ((args: Args) => K);
      readonly evaluate: Derived.Evaluator<Args>;
    }): Defined<Args, K>;
    function declare<Args extends object = Record<string, never>, K extends Column.Kind = Column.Kind>(definition: {
      readonly input: readonly Column.Kind[];
      readonly kind: K | ((args: Args) => K);
      readonly evaluate?: undefined;
    }): Defined<Args, K, true>;
    function declare<Args extends object, K extends Column.Kind>(definition: {
      readonly input: readonly Column.Kind[];
      readonly kind: K | ((args: Args) => K);
      readonly evaluate?: Derived.Evaluator<Args>;
    }): unknown {
      if (definition.input.length === 0)
        throw new Error(`Derivation "${name}" declares no input kinds.`);
      const shared: Derived.Definition<Args> = {
        name,
        input: definition.input,
        kind: definition.kind,
        ...(definition.evaluate ? { evaluate: definition.evaluate } : {}),
      };
      return {
        name,
        input: definition.input,
        kind: definition.kind,
        [Derived.ref]: shared,
      };
    }
    return declare;
  }

  /** Core's declaration-order derivation: the position of a value in a
   * literal list, 0-based; a miss is UNKNOWN (SQL NULL, matching
   * `array_position`). The kysely adapter binds it in its default plugin
   * set; `Column.declarationOrder` is the builder surface that emits it. */
  export const among = define("orm.list.among")<{
    readonly list: readonly (string | number | boolean)[];
  }>({
    input: ["text", "boolean", "int16", "int32", "int64"],
    kind: "int32",
    evaluate: (value, { list }) => {
      const index = list.indexOf(value as string | number | boolean);
      return index === -1 ? undefined : index;
    },
  });
  Derived.register(among[Derived.ref]);
}

export { Derivation };
export default Derivation;
```

Add to `src/index.ts`: `export { default as Derivation } from "./model/Derivation.js";` with the comment line extended to mention `Derivation.define(name)<Args>({ input, kind, evaluate })`.

- [ ] **Step 5: The matcher**

In `Matcher.Extension` add, after `conditions`:

```ts
    /**
     * Evaluator overrides for derivations, by wire name, the twin of
     * `conditions.custom`: for definitions you don't own, or nodes
     * rehydrated from JSON whose definition never traveled. Core's own
     * derivations resolve from a built-in table with no configuration. An
     * override wins over the definition's own `evaluate`.
     */
    readonly derivations?: {
      readonly [name: string]: Derived.Evaluator<any>;
    };
```

In `create`, collect them like `customs`: `const derivations: { [name: string]: Derived.Evaluator<any> } = {};` merged with `Object.assign(derivations, extension.derivations)`. Add a resolver and replace `operandValue`'s `derived` handler:

```ts
    const derivationEvaluator = (
      node: Query.Derived<unknown>,
    ): Derived.Evaluator<any> | undefined =>
      derivations[node.name] ??
      Derived.of(node)?.evaluate ??
      Derived.builtins.get(node.name)?.evaluate;

    // in operandValue:
        derived: (inner, node) => {
          const evaluator = derivationEvaluator(node);
          if (!evaluator)
            throw new Error(
              `The derivation "${node.name}" has no in-memory semantics ` +
                `here: its definition carries no \`evaluate\` (or never ` +
                `traveled) and no override is configured. Add \`evaluate\` ` +
                `at the Derivation.define declaration, or configure ` +
                `Orm.configure({ matcher: { derivations: { "${node.name}": ... } } }).`,
            );
          return Derived.evaluate(node, inner, evaluator);
        },
```

`supportsOne`'s `derived` leg becomes `(inner, node) => inner && derivationEvaluator(node) !== undefined`. Add to `Instance` and the returned object:

```ts
    /** One operand's wire-form value for a row: a column read, a scalar
     * through the tables hook, a derivation through its evaluator. What
     * in-memory adapters sort and project by. */
    operand(
      operand: Query.StatementOperand,
      row: { readonly [column: string]: unknown },
      table?: string,
    ): unknown;
    // ...
      operand: (operand, row, table) => operandValue(operand, [{ table, row }]),
```

Import `Derived` as a value in Matcher.ts.

- [ ] **Step 6: FakeAdapter reads values through `matcher.operand`**

Replace the local folds in `matchedOrdered` and the projection branch of `select` with `matcher.operand(entry.operand, row, query.table)` and `matcher.operand(entry.value, row, query.table) ?? null`. Keep `operandKind` for the sort's kind.

- [ ] **Step 7: Run the runtime tests**

Run: `npx vitest run tests/runtime/derivation.test.ts`
Expected: PASS (12 tests). Check the exported factory names of the scope plugins (`flattenScopes`, `lowerScopes`) and `lowerProjection` against their modules before running; FakeAdapter projects natively, so lower-projection's refusal must fire before delegation (read its intercept to confirm it inspects entries first).

- [ ] **Step 8: Write the type tests**

Create `tests/types/derivation.test-d.ts`:

```ts
import { describe, expectTypeOf, test } from "vitest";
import Derivation from "../../src/model/Derivation.js";
import type Derived from "../../src/query/Derived.js";

describe("Derivation.define types", () => {
  const twice = Derivation.define("test.twice")<{ by: number }>({
    input: ["int32"],
    kind: "int64",
    evaluate: (value, args) => {
      expectTypeOf(value).toEqualTypeOf<unknown>();
      expectTypeOf(args).toEqualTypeOf<{ by: number }>();
      return value;
    },
  });

  test("the declaration is the typed definition carrier", () => {
    expectTypeOf(twice).toEqualTypeOf<Derivation.Defined<{ by: number }, "int64">>();
    expectTypeOf(twice[Symbol.for("never") as unknown as typeof Derived.ref]).not.toBeAny();
  });

  test("kind may be computed from the args", () => {
    const cast = Derivation.define("test.cast")<{ kind: "int32" | "text" }>({
      input: ["text"],
      kind: (args) => args.kind,
      evaluate: (value) => value,
    });
    expectTypeOf(cast).toEqualTypeOf<Derivation.Defined<{ kind: "int32" | "text" }, "int32" | "text">>();
  });

  test("without evaluate the definition is the opaque variant, statically", () => {
    const opaque = Derivation.define("test.opaque")<{ id: number }>({ input: ["text"], kind: "text" });
    expectTypeOf(opaque).toEqualTypeOf<Derivation.Defined<{ id: number }, "text", true>>();
  });

  test("input kinds are checked against Column.Kind", () => {
    Derivation.define("test.bad")<Record<string, never>>({
      // @ts-expect-error not a kind
      input: ["integer"],
      kind: "int32",
      evaluate: (value) => value,
    });
  });

  test("core's among is a public definition", () => {
    expectTypeOf(Derivation.among).toEqualTypeOf<
      Derivation.Defined<{ readonly list: readonly (string | number | boolean)[] }, "int32">
    >();
  });
});
```

Drop the second assertion of the first test if the symbol access does not typecheck cleanly; it is a guard against `any`, not a behavior.

- [ ] **Step 9: Typecheck and run everything**

Run: `npx tsc --noEmit && npx vitest run`
Expected: clean and green.

- [ ] **Step 10: Stop for the user to commit**

---

### Task 4: The adapter binding facet and kysely compilation of derived operands

**Files:**
- Modify: `src/query/Adapter.ts` (`Plugin<P, E>`, `PluginEntry<P, E>`, `flattenPlugins`, `Derivations` namespace, `Base<P, E = P>` mounting and `derivedExpression`, `Base.Options<P, E>`)
- Modify: `src/adapters/kysely.ts` (`NativeExpression`, `Base<NativePredicate, NativeExpression>`, `KyselyAdapter.Derivation` static, `compileOperand` folds to `NativeExpression`)
- Test: `tests/integration/kysely.test.ts`, `tests/types/derivation.test-d.ts`

**Interfaces:**
- Produces:

```ts
// src/query/Adapter.ts
export namespace Derivations {
  export type Binding<E = unknown> = {
    readonly definition: Derived.Definition<any>;
    readonly compile: (args: any) => (of: E) => E;
  };
  export type Binder<E> = {
    define<Args>(definition: Derived.Carrier<Args>, compile: (args: Args) => (of: E) => E): Binding<E>;
  };
  export const binder: <E>() => Binder<E>;
}
export type Plugin<P = any, E = P> = { ...; readonly derivations?: readonly Derivations.Binding<E>[] };
export abstract class Base<P, E = P> { protected derivedExpression(node: Query.Derived<unknown>, inner: E): E; }

// src/adapters/kysely.ts
export type NativeExpression<DB, T> = (eb: ExpressionBuilder<DB, T>, sql: Sql) => Expression<any>;
class KyselyAdapter extends Adapter.Base<NativePredicate<any, any>, NativeExpression<any, any>> {
  static readonly Derivation = Adapter.Derivations.binder<NativeExpression<any, any>>();
}
```

- [ ] **Step 1: Write the failing integration tests**

Append to `tests/integration/kysely.test.ts` after the custom-conditions describe:

```ts
// A derivation's dialect-independent half and its kysely binding, mounted
// through the one extension entry like custom-condition bindings.
const twice = Derivation.define("test.twice")<{ readonly by: number }>({
  input: ["int32"],
  kind: "int64",
  evaluate: (value, { by }) => (value as number) * by,
});
const twiceKysely = KyselyAdapter.Derivation.define(
  twice,
  ({ by }) => (of) => (eb, sqlTag) => sqlTag`(${of(eb, sqlTag)} * ${by})`,
);
const twiceDerivations = { name: "test.twice-derivations", derivations: [twiceKysely] };
const amountTwice = (by: number): Query.StatementOperand =>
  Derived.node(twice[Derived.ref], { by }, { column: "amount" }, "int32", "test");

describe("derivations on real SQL", () => {
  test("a mounted binding compiles a derived operand in where and order", async () => {
    const mounted = new KyselyAdapter(db, { dialect: "postgres", plugins: [twiceDerivations] });
    // hand-built IR: no builder emits a third-party derivation yet
    const rows = await Lower.select(mounted, {
      type: "select",
      model: "Charge",
      table: "charges",
      conditions: [{ operand: amountTwice(2), op: "gte", value: 100 }],
      order: [{ operand: amountTwice(-1), direction: "asc" }],
      includes: [],
    });
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
  });

  test("an unmounted derivation is refused loudly, naming it", async () => {
    await expect(
      Lower.select(adapter, {
        type: "select",
        model: "Charge",
        table: "charges",
        conditions: [{ operand: amountTwice(2), op: "gte", value: 100 }],
        order: [],
        includes: [],
      }),
    ).rejects.toThrow(/no binding mounted for the derivation "test\.twice"/);
  });

  test("refuses two different definitions under one wire name at mount", () => {
    const impostor = Derivation.define("test.twice")<{ readonly by: number }>({ input: ["int32"], kind: "int64" });
    const impostorBinding = KyselyAdapter.Derivation.define(impostor, () => (of) => of);
    expect(
      () =>
        new KyselyAdapter(db, {
          dialect: "postgres",
          plugins: [twiceDerivations, { name: "test.impostor", derivations: [impostorBinding] }],
        }),
    ).toThrow(/two different derivations.*"test\.twice".*"test\.twice-derivations" and "test\.impostor"/s);
  });
});
```

Add the imports: `Derivation` from `../../src/model/Derivation.js`, `Derived` from `../../src/query/Derived.js`, `type Query` from `../../src/query/Query.js`. Check `seed().charges` (amounts 100, 50, 25 on ids 1, 2, 3) to confirm the expected ids: `amount * 2 >= 100` keeps 100 and 50, and ordering by `amount * -1` ascending puts 100 first.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/integration/kysely.test.ts -t "derivations on real SQL"`
Expected: FAIL (`KyselyAdapter.Derivation` undefined; `derivations` not a plugin key).

- [ ] **Step 3: `Adapter.Derivations` and the plugin facet**

In `src/query/Adapter.ts`, after the `Conditions` namespace:

```ts
  /** The derivation mounting vocabulary shared by every adapter that
   * COMPILES derived operands (`Derivation.define`): one binding shape, one
   * plugin facet (`Plugin.derivations`), the mount and resolve semantics of
   * `Plugin.conditions`. `E` is the adapter's own expression form (kysely:
   * `(eb, sql) => Expression<any>`); a binding turns args into a function
   * from the compiled child expression to the derived one. */
  export namespace Derivations {
    export type Binding<E = unknown> = {
      readonly definition: Derived.Definition<any>;
      readonly compile: (args: any) => (of: E) => E;
    };

    export type Binder<E> = {
      /** Bind a derivation (`Derivation.define(...)`) to this adapter's
       * compiler. `args` arrives exactly as authored; `of` is the compiled
       * child; the returned expression lives in DB space. */
      define<Args>(
        definition: Derived.Carrier<Args>,
        compile: (args: Args) => (of: E) => E,
      ): Binding<E>;
    };

    export const binder = <E>(): Binder<E> => ({
      define: (definition, compile) => ({
        definition: definition[Derived.ref],
        compile,
      }),
    });
  }
```

`Plugin` gains the type parameter and facet:

```ts
  export type Plugin<P = any, E = P> = {
    readonly name: string;
    readonly capabilities?: Adapter["capabilities"];
    readonly conditions?: readonly Conditions.Binding<P>[];
    /** Derivation bindings (`Derivations.Binding`), the third declarative
     * facet: mounting the plugin IS the mount, `Adapter.Base` collects
     * them at construction, identity-first resolution and wire-name
     * collision refusals as for conditions. */
    readonly derivations?: readonly Derivations.Binding<E>[];
    readonly execute?: ...; // unchanged
  };
  export type PluginEntry<P = any, E = P> = Plugin<P, E> | false | null | undefined | readonly PluginEntry<P, E>[];
  export const flattenPlugins = <P, E = P>(entries: readonly PluginEntry<P, E>[]): Plugin<P, E>[] => ...; // same body
```

`Base<P, E = P>`: `readonly plugins: readonly Plugin<P, E>[]`, the constructor's option and defaults types gain `E`, and beside the two custom-condition maps:

```ts
    private readonly derivations = new Map<Derived.Definition<any>, Derivations.Binding<E>>();
    private readonly derivationsByName = new Map<
      string,
      { readonly binding: Derivations.Binding<E>; readonly plugin: string }
    >();
```

mounted in the same constructor loop:

```ts
        for (const binding of plugin.derivations ?? []) {
          const name = binding.definition.name;
          const existing = this.derivationsByName.get(name);
          if (existing && existing.binding.definition !== binding.definition)
            throw new Error(
              `${this.constructor.name}: two different derivations are ` +
                `mounted under the wire name "${name}" (plugins ` +
                `"${existing.plugin}" and "${plugin.name}"). Wire names ` +
                `must be unique per adapter, so package-prefix them (e.g. ` +
                `"app.twice").`,
            );
          this.derivations.set(binding.definition, binding);
          this.derivationsByName.set(name, { binding, plugin: plugin.name });
        }
```

and the resolver beside `customPredicate`:

```ts
    /** Resolve one derived node to its expression in this adapter's form:
     * the mounted binding's compile applied to the args, then to the
     * compiled child. Identity-first; the name path serves rehydrated
     * nodes only; an impostor definition meeting a mounted name is
     * refused, and an unmounted derivation is refused by name. */
    protected derivedExpression(node: Query.Derived<unknown>, inner: E): E {
      const definition = Derived.of(node);
      const byName = this.derivationsByName.get(node.name);
      if (definition && byName && !this.derivations.has(definition))
        throw new Error(
          `${this.constructor.name}: the derivation "${node.name}" is not ` +
            `the one mounted under that wire name; two different ` +
            `definitions share it. Wire names must be unique, so ` +
            `package-prefix them (e.g. "app.twice").`,
        );
      const binding = definition ? this.derivations.get(definition) : byName?.binding;
      if (!binding)
        throw new Error(
          `${this.constructor.name}: no binding mounted for the derivation ` +
            `"${node.name}". Mount a plugin carrying it at construction: ` +
            `{ plugins: [{ name: "app.derivations", derivations: ` +
            `[YourAdapter.Derivation.define(theDerivation, (args) => (of) => ...)] }] }.`,
        );
      return binding.compile(node.args)(inner);
    }
```

`Base.Options<P, E = P>` types `plugins` with `PluginEntry<P, E>` and `Plugin<P, E>`. Import `Derived` as a value in Adapter.ts.

- [ ] **Step 4: The kysely side**

In `src/adapters/kysely.ts`, beside `NativePredicate`:

```ts
/** A value expression in this adapter's form, the derivation twin of
 * `NativePredicate`: a function of the expression builder and the `sql`
 * tag, so a binding can compose its child the same way. */
export type NativeExpression<DB, T extends keyof DB & string> = (
  eb: ExpressionBuilder<DB, T>,
  sql: Sql,
) => Expression<any>;
```

(Match the exact shape `NativePredicate` uses for its `DB`/`T` constraints.) The class extends `Adapter.Base<NativePredicate<any, any>, NativeExpression<any, any>>` and gains:

```ts
  /** The derivation authoring surface (`KyselyAdapter.Derivation.define`),
   * typed to this adapter's expression form: `(args) => (of) => (eb, sql)
   * => Expression`. Mounting, collision refusal, and resolution live on
   * `Adapter.Base`. */
  static readonly Derivation = Adapter.Derivations.binder<NativeExpression<any, any>>();
```

`compileOperand` folds into the expression form and applies it once:

```ts
  private compileOperand(
    eb: ExpressionBuilder<any, any>,
    operand: Query.StatementOperand,
  ): Expression<any> {
    const expression = Query.Operand.fold<NativeExpression<any, any>>(operand, {
      column: (name) => (builder) => builder.ref(name),
      scalar: (scalar) => () => this.compileScalar(scalar),
      derived: (inner, node) => this.derivedExpression(node, inner),
    });
    return expression(eb, sql);
  }
```

- [ ] **Step 5: Run the integration tests**

Run: `npx vitest run tests/integration/kysely.test.ts -t "derivations on real SQL"`
Expected: PASS (3 tests).

- [ ] **Step 6: Type pin for the binder**

Append to `tests/types/derivation.test-d.ts`:

```ts
import type { Expression, ExpressionBuilder, Sql } from "kysely";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Adapter from "../../src/query/Adapter.js";

describe("KyselyAdapter.Derivation types", () => {
  const twice = Derivation.define("test.twice")<{ by: number }>({
    input: ["int32"],
    kind: "int64",
    evaluate: (value) => value,
  });

  test("the binding infers args from the definition and types the child", () => {
    const binding = KyselyAdapter.Derivation.define(twice, (args) => (of) => (eb, sqlTag) => {
      expectTypeOf(args).toEqualTypeOf<{ by: number }>();
      expectTypeOf(eb).toEqualTypeOf<ExpressionBuilder<any, any>>();
      expectTypeOf(sqlTag).toEqualTypeOf<Sql>();
      expectTypeOf(of(eb, sqlTag)).toEqualTypeOf<Expression<any>>();
      return of(eb, sqlTag);
    });
    expectTypeOf(binding).toEqualTypeOf<Adapter.Derivations.Binding<KyselyAdapter.NativeExpression>>();
  });

  test("a plugin carrying bindings mounts on the adapter's plugins option", () => {
    const binding = KyselyAdapter.Derivation.define(twice, () => (of) => of);
    void ({ dialect: "postgres", plugins: [{ name: "x", derivations: [binding] }] } satisfies KyselyAdapter.Options<"postgres">);
  });
});
```

If `KyselyAdapter.NativeExpression` is not how the exported type is reachable, reference the module export `NativeExpression<any, any>` instead.

- [ ] **Step 7: Typecheck and run everything**

Run: `npx tsc --noEmit && npx vitest run`
Expected: clean and green.

- [ ] **Step 8: Stop for the user to commit**

---

### Task 5: `among` in the kysely default plugin set

Core's first derivation, mounted the way a third party would mount one, so the extension point is exercised by its own author. The kysely adapter composes `coreDerivations(dialect)` as its default set; the array form of `plugins` keeps it, the function form can drop it and then owns the refusal.

**Files:**
- Modify: `src/adapters/kysely.ts` (`coreDerivations`, the `super` call)
- Test: `tests/integration/kysely.test.ts`

**Interfaces:**
- Consumes: `Derivation.among`, `Adapter.Derivations.binder`, `Base<P, E>` defaults channel (second `super` argument).
- Produces: the kysely adapter compiles `{ derived: { name: "orm.list.among", args: { list }, ... } }` on every dialect it declares.

- [ ] **Step 1: Write the failing integration tests**

Append inside the "derivations on real SQL" describe:

```ts
  const kindAmong = (list: readonly string[]): Query.StatementOperand =>
    Derived.node(Derivation.among[Derived.ref], { list }, { column: "kind" }, "text", "test");

  test("among is mounted by default: 0-based position, NULL on a miss", async () => {
    const rows = await Lower.select(adapter, {
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [],
      order: [
        { operand: kindAmong(["card", "bank"]), direction: "asc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
      includes: [],
    });
    expect(rows.map((r) => r.id)).toEqual([1, 2, 3, 4]);
    const reversed = await Lower.select(adapter, {
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [{ operand: kindAmong(["bank", "card"]), op: "eq", value: 0 }],
      order: [{ operand: { column: "id" }, direction: "asc" }],
      includes: [],
    });
    expect(reversed.map((r) => r.id)).toEqual([3, 4]);
    // a value outside the list is NULL: it fails every comparison, and
    // sorts by the dialect's NULL placement (Postgres: last ascending)
    const partial = await Lower.select(adapter, {
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [],
      order: [
        { operand: kindAmong(["bank"]), direction: "asc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
      includes: [],
    });
    expect(partial.map((r) => r.id)).toEqual([3, 4, 1, 2]);
    const none = await Lower.select(adapter, {
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [{ operand: kindAmong(["bank"]), op: "gte", value: 0 }],
      order: [{ operand: { column: "id" }, direction: "asc" }],
      includes: [],
    });
    expect(none.map((r) => r.id)).toEqual([3, 4]);
  });

  test("dropping the defaults drops among, and the refusal names it", async () => {
    const bare = new KyselyAdapter(db, { dialect: "postgres", plugins: () => [] });
    await expect(
      Lower.select(bare, {
        type: "select",
        model: "PaymentMethod",
        table: "payment_methods",
        conditions: [],
        order: [{ operand: kindAmong(["card", "bank"]), direction: "asc" }],
        includes: [],
      }),
    ).rejects.toThrow(/no binding mounted for the derivation "orm\.list\.among"/);
  });
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/integration/kysely.test.ts -t "among is mounted"`
Expected: FAIL with the unmounted-derivation refusal (nothing binds it yet).

- [ ] **Step 3: The binding and the default set**

In `src/adapters/kysely.ts`, after the `dialectCapabilities` helper and before the class:

```ts
/** Core's derivations, bound for this adapter and mounted as its default
 * plugin set: the same path a third-party package takes, so the extension
 * point is exercised by its own author (derived-values.md). `among` is the
 * position of a value in a literal list, 0-based, NULL on a miss:
 * Postgres has `array_position` (1-based, hence the `- 1`); the other
 * dialects take the portable CASE, which is NULL on a miss by itself. */
const coreDerivations = (
  dialect: Dialect,
): Adapter.Plugin<NativePredicate<any, any>, NativeExpression<any, any>> => ({
  name: "orm.derivations",
  derivations: [
    Adapter.Derivations.binder<NativeExpression<any, any>>().define(
      Derivation.among,
      ({ list }) =>
        (of) =>
        (eb, sqlTag) =>
          dialect === "postgres"
            ? sqlTag`(array_position(array[${sqlTag.join(list)}], ${of(eb, sqlTag)}) - 1)`
            : sqlTag`(case ${of(eb, sqlTag)} ${sqlTag.join(
                list.map((value, index) => sqlTag`when ${value} then ${index}`),
                sqlTag` `,
              )} end)`,
    ),
  ],
});
```

The constructor passes it as the defaults channel: `super(options, [coreDerivations(options.dialect)]);`. Import `Derivation` from `../model/Derivation.js`. If PGlite reports an array element type mismatch for `array[$1, $2]` against a `text` column, cast the array: `array[${sqlTag.join(list)}]::text[]` for text lists, and in general pick the cast from the operand's kind (`node.kind` is not available inside a binding; use `typeof list[0]` to choose `text[]`, `integer[]`, or `boolean[]`). Pin whichever form PGlite accepts.

- [ ] **Step 4: Run the integration tests**

Run: `npx vitest run tests/integration/kysely.test.ts -t "derivations on real SQL"`
Expected: PASS (5 tests).

- [ ] **Step 5: Typecheck and run everything**

Run: `npx tsc --noEmit && npx vitest run`
Expected: clean and green. The existing "mounts ride into transactions" test still passes, which pins that the default set propagates through `transaction` (the `tx` constructor spreads `this.options`; confirm `coreDerivations` is re-mounted there, since defaults are a `super` argument and the tx path must call the same constructor).

- [ ] **Step 6: Stop for the user to commit**

---

### Task 6: `Column.declarationOrder`

A literal column opts into its declaration order. Every order-shaped surface honors it or refuses for a stated reason: `order()` lowers to `among`; `gt`/`gte`/`lt`/`lte` lower on both sides, the value side to its index at the door; `min`/`max` are refused at runtime (the type-level brand is custom-columns.md's deferred second cut); `eq`/`neq`/`in`/`like`/`isNull` and group keys stay by value.

**Files:**
- Modify: `src/model/Column.ts` (`Literal` records literals; `declarationOrder`; `Info.literals`, `Info.order`)
- Modify: `src/model/Relation.ts` (`whereRefs` comparisons, `orderEntryOf`, the three min/max pick sites)
- Create: `tests/runtime/declaration-order.test.ts`
- Modify: `tests/runtime/columns.test.ts` (the `Column.info` surface)
- Modify: `tests/integration/kysely.test.ts`

**Interfaces:**
- Produces: `Column.declarationOrder`, `Column.Info.literals?: readonly (string | number | boolean)[]`, `Column.Info.order?: "declaration"`.
- Consumes: `Derived.node`, `Derivation.among`.

- [ ] **Step 1: Write the failing column tests**

Append to `tests/runtime/columns.test.ts`:

```ts
describe("Column.declarationOrder", () => {
  test("Literal records its literals; declarationOrder marks the order", () => {
    expect(Column.info(Column.Literal("urgent", "normal", "low")).literals).toEqual([
      "urgent",
      "normal",
      "low",
    ]);
    const ordered = Column.Literal("urgent", "normal", "low").pipe(Column.declarationOrder);
    expect(Column.info(ordered)).toMatchObject({
      kind: "text",
      literals: ["urgent", "normal", "low"],
      order: "declaration",
    });
    // through Nullable, like every other declaration
    expect(Column.info(Column.Nullable(ordered)).order).toBe("declaration");
  });

  test("refuses a non-literal column, and a literal union with no declared kind", () => {
    expect(() => Column.String.pipe(Column.declarationOrder)).toThrow(
      /declarationOrder applies to Column\.Literal columns/,
    );
    expect(() => Column.Literal(1, 2, 3).pipe(Column.declarationOrder)).toThrow(
      /integer literal union has no declared kind/,
    );
  });
});
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/runtime/columns.test.ts -t declarationOrder`
Expected: FAIL (`Column.declarationOrder` undefined; `literals` absent from info).

- [ ] **Step 3: Column.ts**

`Literal` always records its literals:

```ts
    const schema = Schema.Literals(literals);
    const kind = literals.every((l) => typeof l === "string")
      ? "text"
      : literals.every((l) => typeof l === "boolean")
        ? "boolean"
        : undefined;
    return schema.annotate({
      "orm/literals": literals,
      ...(kind === undefined ? {} : { "orm/kind": kind }),
    }) as Schema.Literals<L>;
```

(Keep the return type annotation as it is; the cast keeps declaration emit naming the alias.) Add beside `dbType`:

```ts
  /** Opts a literal column into its DECLARATION order: `order()` sorts by
   * position in the list, `gt`/`lt` compare by position, `min`/`max` are
   * refused (they would return a position, not the literal), and
   * `eq`/`in`/group keys stay by value. Lowers to core's `orm.list.among`
   * derivation (derived-values.md), so it works on every dialect and in
   * memory. The name says which order it is. */
  export const declarationOrder = <S extends Schema.Top>(column: S): S["Rebuild"] => {
    const current = info(column);
    if (current.literals === undefined)
      throw new Error(
        `Column.declarationOrder applies to Column.Literal columns only; ` +
          `this column declares no literals.`,
      );
    if (current.kind === undefined)
      throw new Error(
        `Column.declarationOrder: this integer literal union has no ` +
          `declared kind (Column.Literal leaves integer widths undetermined), ` +
          `so its order cannot be derived. Declare string or boolean literals.`,
      );
    return column.annotate({ "orm/order": "declaration" });
  };
```

`Info` gains `readonly literals?: readonly (string | number | boolean)[];` and `readonly order?: "declaration";`, documented in the `Info` comment list, and `info` reads them: `if (Array.isArray(merged["orm/literals"])) out.literals = merged["orm/literals"] as readonly (string | number | boolean)[];` and `if (merged["orm/order"] === "declaration") out.order = "declaration";`.

- [ ] **Step 4: Run the column tests**

Run: `npx vitest run tests/runtime/columns.test.ts -t declarationOrder`
Expected: PASS.

- [ ] **Step 5: Write the failing builder tests**

Create `tests/runtime/declaration-order.test.ts`:

```ts
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { seed } from "../helpers/models.js";

// Column.declarationOrder (derived-values.md): a literal column's declared
// order reaches every order-shaped surface through core's `among`
// derivation, so the builder emits derived operands, FakeAdapter sorts and
// filters through the matcher's evaluation of them, and the IR stays plain
// JSON. The declared order here ("card" before "bank") is the reverse of
// alphabetical, so a wrong lowering shows.

class OrderedPaymentMethod extends Model.define(
  "OrderedPaymentMethod",
  "payment_methods",
  {
    id: Column.Int32,
    kind: Column.Literal("card", "bank").pipe(Column.declarationOrder),
    status: Column.Literal("ok", "expired"),
    chargesCount: Column.Int32,
  },
).base() {}

class OrderedNote extends Model.define("OrderedNote", "notes", {
  id: Column.Int32,
  subjectType: Column.Nullable(
    Column.Literal("PaymentMethod", "User").pipe(Column.declarationOrder),
  ),
  body: Column.String,
}).base() {}

const among = (list: readonly string[], column: string) => ({
  derived: { of: { column }, name: "orm.list.among", args: { list }, kind: "int32" },
});

describe("Column.declarationOrder", () => {
  test("order() sorts by declaration, and the IR carries among", async () => {
    const fake = new FakeAdapter(seed(), { models: [OrderedPaymentMethod] });
    const rows = await OrderedPaymentMethod.on(fake)
      .order((pm) => pm.kind)
      .order((pm) => pm.id)
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1, 2, 3, 4]);
    expect(json((fake.calls.at(-1) as { query: Query.Select }).query)).toMatchObject({
      order: [
        { operand: among(["card", "bank"], "kind"), direction: "asc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
    });
    const desc = await OrderedPaymentMethod.on(fake).order((pm) => pm.kind, "desc").order((pm) => pm.id).all();
    expect(desc.map((pm) => pm.id)).toEqual([3, 4, 1, 2]);
  });

  test("gt/lt compare by position, with the value side lowered to its index", async () => {
    const fake = new FakeAdapter(seed(), { models: [OrderedPaymentMethod] });
    const after = await OrderedPaymentMethod.on(fake).where((pm) => pm.kind.gt("card")).all();
    expect(after.map((pm) => pm.id).sort()).toEqual([3, 4]);
    expect(json((fake.calls.at(-1) as { query: Query.Select }).query.conditions)).toEqual([
      { operand: among(["card", "bank"], "kind"), op: "gt", value: 0 },
    ]);
    const upTo = await OrderedPaymentMethod.on(fake).where((pm) => pm.kind.lte("card")).all();
    expect(upTo.map((pm) => pm.id).sort()).toEqual([1, 2]);
  });

  test("eq, in, and criteria stay by value", async () => {
    const fake = new FakeAdapter(seed(), { models: [OrderedPaymentMethod] });
    const rows = await OrderedPaymentMethod.on(fake).where({ kind: "bank" }).all();
    expect(rows.map((pm) => pm.id).sort()).toEqual([3, 4]);
    expect(json((fake.calls.at(-1) as { query: Query.Select }).query.conditions)).toEqual([
      { operand: { column: "kind" }, op: "eq", value: "bank" },
    ]);
    const some = await OrderedPaymentMethod.on(fake).where((pm) => pm.kind.in(["card"])).all();
    expect(some.map((pm) => pm.id).sort()).toEqual([1, 2]);
  });

  test("a value outside the declared list is refused at the door", () => {
    expect(() =>
      OrderedPaymentMethod.where((pm) => pm.kind.gt("bogus" as "card")),
    ).toThrow(/"bogus" is not one of the declared literals of "kind" \(card, bank\)/);
  });

  test("min/max over a declaration-ordered column are refused", async () => {
    const fake = new FakeAdapter(seed(), { models: [OrderedPaymentMethod] });
    await expect(OrderedPaymentMethod.on(fake).min((pm) => pm.kind as never)).rejects.toThrow(
      /min over "kind" is refused: the column declares its order/,
    );
    expect(() =>
      OrderedPaymentMethod.on(fake).groupBy((pm) => pm.status).aggregate({ top: (a) => a.max((pm) => pm.kind as never) }),
    ).toThrow(/max over "kind" is refused/);
  });

  test("NULLs: UNKNOWN under gt, placed by the dialect under order", async () => {
    const notes = [
      { id: 1, subject_type: "User", subject_id: 1, body: "a" },
      { id: 2, subject_type: null, subject_id: null, body: "b" },
      { id: 3, subject_type: "PaymentMethod", subject_id: 1, body: "c" },
    ];
    const pg = new FakeAdapter({ notes }, { models: [OrderedNote] });
    expect((await OrderedNote.on(pg).order((n) => n.subjectType).all()).map((n) => n.id)).toEqual([3, 1, 2]);
    const sqlite = new FakeAdapter({ notes }, { models: [OrderedNote], dialect: "sqlite" });
    expect((await OrderedNote.on(sqlite).order((n) => n.subjectType).all()).map((n) => n.id)).toEqual([2, 3, 1]);
    const after = await OrderedNote.on(pg).where((n) => n.subjectType.gt("PaymentMethod")).all();
    expect(after.map((n) => n.id)).toEqual([1]);
    const notAfter = await OrderedNote.on(pg).where((n) => Model.not(n.subjectType.gt("PaymentMethod"))).all();
    expect(notAfter.map((n) => n.id)).toEqual([3]);
  });
});
```

Adjust the exact `min`/`max` surfaces to the relation API (`relation.min(pick)` and `groupBy(...).aggregate({ alias: (a) => a.max(pick) })` are the shapes in `Record.ts`/`Relation.ts`; if `min` on a relation refuses synchronously rather than rejecting, use `expect(() => ...).toThrow`).

- [ ] **Step 6: Run to verify failure**

Run: `npx vitest run tests/runtime/declaration-order.test.ts`
Expected: FAIL (order is alphabetical, no derived operand in the IR).

- [ ] **Step 7: The builder**

In `src/model/Relation.ts`, import `Derived` from `../query/Derived.js` and `Derivation` from `./Derivation.js`. Add two helpers above `whereRefs`:

```ts
/** A column's declaration-order facts, when it declares one: the literal
 * list and the kind `among` reads. Undefined for every other column. */
const declaredOrder = (
  model: any,
  prop: string,
): { readonly literals: readonly (string | number | boolean)[]; readonly kind: Column.Kind } | undefined => {
  const schema = Reflect_.of(model).columns[prop];
  if (schema === undefined) return undefined;
  const info = Column.info(schema);
  return info.order === "declaration" && info.literals !== undefined && info.kind !== undefined
    ? { literals: info.literals, kind: info.kind }
    : undefined;
};

/** The order-shaped operand of an own column: `among` over it when the
 * column declares its order, else the column itself. */
const orderedOperand = (
  model: any,
  prop: string,
  column: string,
  what: string,
): Query.StatementOperand => {
  const declared = declaredOrder(model, prop);
  if (declared === undefined) return { column };
  return Derived.node(
    Derivation.among[Derived.ref],
    { list: declared.literals },
    { column },
    declared.kind,
    what,
  );
};
```

In `whereRefs`'s column branch, after `encode` is defined:

```ts
        const declared = declaredOrder(model, prop);
        const what = `"${prop}" on ${Reflect_.of(model).name}`;
        // A declared order reaches the comparison operators too: both
        // sides lower to positions, the value side at the door. Leaving
        // gt/lt as text comparison on a column whose author declared an
        // order would be silent wrongness.
        const positional =
          (op: Query.Op) =>
          (value: unknown = null): Query.Condition => {
            if (outerRef(value) !== undefined)
              throw new Error(
                `${what}: comparing a declaration-ordered column against ` +
                  `another column isn't supported; compare against a literal.`,
              );
            const index = declared!.literals.indexOf(value as string | number | boolean);
            if (index === -1)
              throw new Error(
                `${what}: ${JSON.stringify(value)} is not one of the declared ` +
                  `literals of "${prop}" (${declared!.literals.join(", ")}).`,
              );
            return { operand: orderedOperand(model, prop, column, what), op, value: index };
          };
        const compare = declared === undefined ? op : positional;
```

and use `compare("gt")`, `compare("gte")`, `compare("lt")`, `compare("lte")` in the returned object. `in`, `like`, `eq`, `neq`, `isNull`, `isNotNull` keep `op`/their own bodies.

`orderEntryOf` lowers the column branch:

```ts
    if (picked !== null && typeof picked === "object" && columnSym in picked)
      return {
        operand: orderedOperand(
          model,
          picked[propSym],
          picked[columnSym],
          `order on model ${Reflect_.of(model).name}`,
        ),
        direction,
        ...placement,
      };
```

The three min/max pick sites refuse a declared column. Add a helper and call it where the verb is `min` or `max`:

```ts
/** min/max over a declaration-ordered column would return a position, not
 * the literal, and reconstructing the row's value is a different query
 * shape; the honest answer is a refusal (custom-columns.md applies the
 * same rule to path sort keys). */
const refuseDeclaredAggregate = (model: any, prop: string, verb: string): void => {
  if ((verb === "min" || verb === "max") && declaredOrder(model, prop) !== undefined)
    throw new Error(
      `${verb} over "${prop}" is refused: the column declares its order ` +
        `(Column.declarationOrder), and ${verb} would return a position, ` +
        `not the literal.`,
    );
};
```

Call sites: `resolveAggregatePick` (add a `verb` parameter or derive it from `what`; it is called from `resolveAggregates` and `Record.ts`'s `aggregateCall` with `entry.agg` / `agg` in hand, so thread the verb through), `pluralAggregates`'s `pickColumn(pick, verb)` (the target model is `target`, the prop is `picked[propSym]`), and `aggRefsFor`'s `pickColumn(pick, verb)` (model is `model`). The relation's own `min`/`max` verbs resolve through `aggRefsFor` or `resolveAggregatePick`; confirm by reading `Record.ts` near line 1604 and the relation `min`/`max` members, and cover each path that reaches a `GroupAggregate` or `Scalar.select` with `min`/`max`.

- [ ] **Step 8: Run the builder tests**

Run: `npx vitest run tests/runtime/declaration-order.test.ts`
Expected: PASS (6 tests).

- [ ] **Step 9: PGlite parity**

Append to `tests/integration/kysely.test.ts` (importing `OrderedPaymentMethod` by moving the class into `tests/helpers/models.ts` as a sibling fixture, or redefining it privately in the integration file as the custom-conditions tests do):

```ts
describe("Column.declarationOrder on real SQL", () => {
  test("order and gt agree with FakeAdapter", async () => {
    const sqlRows = await OrderedPaymentMethod.on(adapter).order((pm) => pm.kind).order((pm) => pm.id).all();
    const fake = new FakeAdapter(seed(), { models: [OrderedPaymentMethod] });
    const fakeRows = await OrderedPaymentMethod.on(fake).order((pm) => pm.kind).order((pm) => pm.id).all();
    expect(sqlRows.map((pm) => pm.id)).toEqual([1, 2, 3, 4]);
    expect(fakeRows.map((pm) => pm.id)).toEqual(sqlRows.map((pm) => pm.id));
    const after = await OrderedPaymentMethod.on(adapter).where((pm) => pm.kind.gt("card")).order((pm) => pm.id).all();
    expect(after.map((pm) => pm.id)).toEqual([3, 4]);
  });

  test("a declared-order column with NULLs sorts by the dialect rule on both executors", async () => {
    await db.insertInto("notes").values({ id: 9, subject_type: null, subject_id: null, body: "n" }).execute();
    const sqlIds = (await OrderedNote.on(adapter).order((n) => n.subjectType).order((n) => n.id).all()).map((n) => n.id);
    const fake = new FakeAdapter({ notes: await db.selectFrom("notes").selectAll().execute() }, { models: [OrderedNote] });
    const fakeIds = (await OrderedNote.on(fake).order((n) => n.subjectType).order((n) => n.id).all()).map((n) => n.id);
    expect(fakeIds).toEqual(sqlIds);
    expect(sqlIds.at(-1)).toBe(9);
  });
});
```

- [ ] **Step 10: Typecheck and run everything**

Run: `npx tsc --noEmit && npx vitest run`
Expected: clean and green.

- [ ] **Step 11: Stop for the user to commit**

---

### Task 7: Record what was built and review the whole diff

**Files:**
- Modify: `docs/designing/derived-values.md` (an "As built, slice 1" section)
- Modify: `docs/implemented/plugins.md` (one paragraph: the `derivations` facet beside `conditions`)
- Modify: `docs/designing/plugin-matcher.md` (note that `Matcher.Extension.derivations` landed as an extension field, ahead of the facet fold)

- [ ] **Step 1: The as-built record**

Append to `docs/designing/derived-values.md`, before "What remains a cost":

```markdown
## As built, slice 1 (2026-10-xx)

Step zero, the derivation contract, the adapter binding facet, `among`,
`Column.declarationOrder`, and dialect NULL placement. Not yet: `at` and
everything json (waits on json.md grain 1), derived group keys and their
alias, declared aggregate kinds, scalar leaves under derivations in the
builders, chaining methods on refs, and the type-level `min`/`max`
refusal for declared-order columns (runtime refusal only; the brand is
custom-columns.md's second cut).

- The IR: `Query.Operand<Leaf>`, `LocalOperand`, `StatementOperand`,
  `Derived<O>`; three operand condition arms; `OrderEntry.nulls`;
  `Group.keys` still column names. Helpers: `Query.Operand.fold`, `leaf`,
  `columnName`, `hasScalar`, `mapColumn`, `mapScalar`.
- The contract: `Derivation.define(name)<Args>({ input, kind, evaluate? })`
  (`define`, not `custom`: no built-in derivations exist beside it);
  `Derived.node` checks the input kind at construction; `Derived.evaluate`
  owns strict null and carries UNKNOWN as null. `Matcher.Extension.derivations`
  is the by-name override table; core's definitions resolve from
  `Derived.builtins` after a JSON round trip.
- The facet: `Plugin.derivations`, `Adapter.Derivations.binder<E>()`,
  `Adapter.Base<P, E = P>` with `derivedExpression`; kysely's
  `NativeExpression` and `KyselyAdapter.Derivation.define`; `among` bound
  in `coreDerivations(dialect)` as the default set.
- `Column.declarationOrder`: `order()` and `gt`/`lt` lower through
  `among` (value side to its index at the door), `min`/`max` refused at
  runtime, `eq`/`in`/group keys by value. `Column.Literal` now records
  `literals` in `Column.info`.
- NULL placement: `Adapter.nullsFirst(dialect, direction)`; FakeAdapter
  takes a `dialect` option (default postgres); `order(pick, direction,
  { nulls })` overrides.
```

Fill in the date. In `docs/implemented/plugins.md`, where the `conditions` facet is described, add one paragraph naming `derivations` as the third declarative facet with the same mount, collision, and resolution semantics, pointing at derived-values.md. In `docs/designing/plugin-matcher.md`, under "What folds", note that the `derivations` evaluator table exists today as `Matcher.Extension.derivations` and folds with `ops` and `conditions.custom`.

- [ ] **Step 2: Full-diff review**

Run `/code-review` over the working tree diff against the commit the user made before Task 1 (the user's workflow: inline execution, independent review at the domain boundary). Address confirmed findings; record skipped ones with the reason.

- [ ] **Step 3: Typecheck and run everything one last time**

Run: `npx tsc --noEmit && npx vitest run`
Expected: clean and green.

- [ ] **Step 4: Stop for the user to commit**
