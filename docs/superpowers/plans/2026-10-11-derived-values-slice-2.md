# Derived values, slice 2: applying definitions, aggregate kinds, and the remaining positions

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task (the user executes inline, with review agents at task boundaries). Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make a `Derivation.define` value applicable from the builder (`twice(r.amount, { by: 2 })`), declare every aggregate's kind and cast to it, and carry derived operands into group keys, group aggregates, scalar selects, derived-over-scalar comparisons, and projection entries, with parity between PGlite and the matcher in each.

**Architecture:** The definition reshapes to `define(name, input)<Args>(evaluate?)` then `.output(column)`, and the applicable value is a function that builds a derived ref over any ref whose kind is in `input`, inheriting the input's outer-reference classifier and root (column or scalar). The node carries its output column under a symbol annex beside its definition, so every decoding position reads it off the operand. Aggregates get a declared `kind` from one core table, the kysely adapter casts `count`, `sum`, and `avg` to it, group keys come back under `$g:<index>` like projection entries, and the two client-side plugins share one "evaluate an operand over a fetched row" seam.

**Tech Stack:** TypeScript (strict, `noUncheckedIndexedAccess`), effect Schema (`4.0.0-beta.59`), kysely (`^0.29`, peer `>=0.27`), vitest 4 (runtime tests under `tests/runtime`, type tests under `tests/types/*.test-d.ts`, PGlite integration under `tests/integration/kysely.test.ts`).

**Spec:** `docs/designing/derived-values.md` (rewritten in place 2026-10-11: "The definition contract", "Aggregate kinds", "The authoring surface", "Adoption" steps 3 to 5, "The plugin API this requires", "Sequencing & testing obligations"), with `docs/designing/json.md` grain 2 for `at`'s shape and `docs/designing/plugin-matcher.md` for the matcher context change.

## Global Constraints

- **Never run `git commit`.** The user commits. Each task ends with `pnpm typecheck` and `pnpm test` green, then stops so the user can commit.
- **The IR stays plain JSON.** No functions or class instances on enumerable keys; in-process references ride symbol keys only (`Derived.ref`, and the new `Derived.output`).
- **Wire forms everywhere.** Rows, condition values, derivation inputs and outputs, and aggregate results are wire forms of a declared `Column.Kind`.
- **Declared over inferred.** Aggregate kinds come from the core table, never from what a driver returned. A derivation's output kind comes from a column the author named, at the definition or at the use.
- **Constructors on the authoring surface, kind strings inside.** `define` takes columns, `.output` takes a column, `Defined.input` exposes columns, the evaluator's third argument is the output column, the matcher context hands overrides a column. `Column.Kind` strings appear only in `Query`, `Derived`, the matcher's internals, adapters, and `Column.info(...).kind`. At the type level the token is the value brand `orm/<kind>` read by `Column.KindOf<V>`.
- **Refusals name the thing.** Every new refusal names the derivation, column, position, or plugin involved, and the error text is pinned by a test.
- **Writing style** (user memory): no em dashes, no all-caps emphasis, sparing semicolons, in code comments, docs, and test names alike. Doc examples use generic names (`SomeModel`); test fixtures may use concrete ones.
- **Test the machinery once.** Per-position parity runs with the test derivation `twice` (and `twice` chained); `at` and `among` get leaf tests plus the position-specific pins named below, never a derivations-times-positions matrix.
- **Scope held out of this slice** (per the spec): json subtree extraction (`at` with a json output), the type-level `min`/`max` refusal for declaration-ordered columns, aggregate preloads and record handles over a derived pick (refused by name), `Plugin.matcher`, custom columns, MySQL or SQLite bindings beyond the CASE forms already in core.

## Review Focus

Input classes the spec implies that no task would otherwise test. Each has its pin added to the owning task below.

1. **`count` and `sum` cast to `int64` on PGlite**: the driver hands `int8` back as text or a bigint, and today's `Number(raw)` shim hides which. After the cast the value must decode through `Column.Int64.number` to a JS number on both the group and the scalar paths. Pinned in Task 5.
2. **A `Float64` ref passed to a derivation declared over integer columns**: refused at compile time by the kind brand and, for a ref the types cannot see (`any`, a rehydrated node), at construction naming both kinds. Pinned in Tasks 2 and 3.
3. **A derived group key that is NULL for some rows** (`at` over a path absent in some rows): those rows group together under one `$g:<i>` key of `null`, decode to `null`, and `groups.get(null)` finds them, on both executors. Pinned in Task 6.
4. **An opaque derivation reaching a client-side plugin**: `lower-projection` and `lower-scalar-aggregates` refuse it by name before any round trip rather than after fetching rows. Pinned in Task 8.
5. **The alias change reaching `translate-driver-dates`**: a plain (underived) temporal group key on a Date-minting driver still converts after keys move to `$g:<i>`. Pinned in Task 6.

---

## File structure

| File | Responsibility after this slice |
| --- | --- |
| `src/query/Query.ts` | `Operand.mapLeaf`, `Operand.replaceLeaf` (`mapColumn`/`mapScalar` become wrappers); `Query.Aggregate.kindOf`; `kind` on `GroupAggregate` and on the aggregate scalar select; `Group.keys: readonly LocalOperand[]`. |
| `src/query/Derived.ts` | `Definition<Args>` without `kind`; `Evaluator<Args>` taking the output kind; `Derived.output` annex symbol and `outputOf`; `node(definition, args, of, ofKind, output, what)`; `among` and `at` reshaped. |
| `src/model/Derivation.ts` | `define(name, input)<Args>(evaluate?)`, `Pending<Args, In, Opaque>` with `.output`, `Defined<Args, Out, Opaque>` applicable; `Derivation.among`. |
| `src/model/Relation.ts` | `applyDerivation` (the runtime of an applicable definition), `DerivedRef<V, Root, Opaque>`, `RefOperators<V, Opaque>`, the per-ref kind, schema, and classifier symbols, the pick floors widened or held, group keys by index, decode through the output annex, the push-inside rule, path refusals lifted. |
| `src/model/Column.ts` | every constructor brands its value type `orm/<kind>`; `Column.KindOf<V>`; `Column.ofKind(kind)` and `Column.decode(column, value)`. |
| `src/query/Matcher.ts` | `OpEvaluator` context `{ column?: Column.Any }`; `operandKind` reads aggregate `kind`; evaluators receive the node's kind. |
| `src/query/Lower.ts` | `Lower.operandOver(adapter, operand, row, table)`: the shared "evaluate an operand over a fetched row" seam with the opaque refusal. |
| `src/query/Adapter.ts` | `Derivations.Binding.compile(args, kind)`. |
| `src/adapters/kysely.ts` | aggregate casts for `count`/`sum`/`avg`; `$g:<i>` key aliases; `coreJson`'s `at` binding reads the kind argument. |
| `src/plugins/lower-scalar-aggregates.ts` | derived-over-scalar folded through `Lower.operandOver`; `normalizeAgg` deleted; keys read by alias. |
| `src/plugins/lower-projection.ts` | column-rooted derived entries evaluated through `Lower.operandOver`. |
| `src/plugins/translate-driver-dates.ts` | group keys walked through their aliases. |
| `src/query/Json.ts` | `Json.at` as a pending definition (`Json.at.output(Column.Int32)(ref, { path })`). |
| `tests/helpers/FakeAdapter.ts` | group keys by alias through `matcher.operand`; aggregates over operands. |
| `tests/runtime/derivation.test.ts` | the contract and the application, rewritten for the new shape. |
| `tests/runtime/derived-positions.test.ts` (new) | the generic composition suite: `twice` in every position on FakeAdapter. |
| `tests/types/derivation.test-d.ts` | the definition and application types. |
| `tests/integration/kysely.test.ts` | PGlite parity for every position, casts, aliases. |

---

### Task 1: The IR carries aggregate kinds, positional keys, and two more operand helpers

No SQL changes yet. Every aggregate node gains `kind` from one core table; `Group.keys` becomes operands; adapters keep returning keys by column name until Task 6 (the key is still a bare column everywhere, so `Query.Operand.columnName` reads it). `Column.ofKind` lands here because decode uses it.

**Files:**
- Modify: `src/query/Query.ts`
- Modify: `src/model/Column.ts`
- Modify: `src/model/Relation.ts` (pluralAggregates, aggRefsFor, resolveAggregates, groupQuery, resolveGroupPick's consumers, decodeAggregate)
- Modify: `src/model/Record.ts` (the aggregate spec near `aggregateCall`'s lazy path)
- Modify: `src/query/Matcher.ts` (`operandKind`'s scalar handler)
- Modify: `src/adapters/kysely.ts`, `tests/helpers/FakeAdapter.ts`, `src/plugins/lower-scalar-aggregates.ts`, `src/plugins/translate-driver-dates.ts` (read `keys` through `columnName`)
- Modify: hand-built IR fixtures (`grep -rln 'agg: "' tests` and `grep -rln 'keys: \[' tests`)
- Test: `tests/runtime/operand.test.ts`, `tests/runtime/aggregate.test.ts`, `tests/runtime/columns.test.ts`

**Interfaces:**
- Produces:

```ts
// src/query/Query.ts
export namespace Operand {
  export const mapLeaf: <O extends Operand<any>>(operand: O, f: (leaf: { column: string } | { scalar: Scalar }) => { column: string } | { scalar: Scalar }) => O;
  export const replaceLeaf: <O extends Operand<any>>(operand: O, leaf: { column: string } | { scalar: Scalar }) => O;
}
export namespace Aggregate {
  export type Verb = "count" | "sum" | "avg" | "min" | "max";
  /** The declared kind of an aggregate over an operand of `operandKind` (the spec's table); undefined when the operand's kind is unknown or not aggregable. */
  export const kindOf: (agg: Verb, operandKind: Column.Kind | undefined) => Column.Kind | undefined;
}
export type GroupAggregate = { readonly agg: Aggregate.Verb; readonly operand?: LocalOperand; readonly kind?: Column.Kind };
// Scalar.select aggregate arms gain `readonly kind?: Column.Kind` the same way.
export type Group = { ...; readonly keys: readonly LocalOperand[] };

// src/model/Column.ts
/** The canonical column of a kind: what a value with only a kind decodes and compares through. */
export const ofKind: (kind: Kind) => Any;
```

- [ ] **Step 1: Write the failing helper tests**

Append to `tests/runtime/operand.test.ts` inside the existing `describe("Query.Operand")`:

```ts
  test("mapLeaf rewrites the leaf under any depth; replaceLeaf swaps it", () => {
    expect(
      Query.Operand.mapLeaf(derived({ column: "amount" }), (leaf) =>
        "column" in leaf ? { column: `${leaf.column}_2` } : leaf,
      ),
    ).toEqual(derived({ column: "amount_2" }));
    expect(Query.Operand.replaceLeaf(derived(derived({ scalar })), { column: "value" })).toEqual(
      derived(derived({ column: "value" })),
    );
    expect(Query.Operand.replaceLeaf({ column: "a" }, { scalar })).toEqual({ scalar });
  });
```

Add a new describe at the end of the file:

```ts
describe("Query.Aggregate.kindOf", () => {
  // derived-values.md "Aggregate kinds": count int64; min and max the
  // operand's kind; integer sum int64; float sum and every avg float64;
  // numeric is not aggregable yet; an unknown operand kind stays unknown.
  test("the declared kind table", () => {
    expect(Query.Aggregate.kindOf("count", undefined)).toBe("int64");
    expect(Query.Aggregate.kindOf("min", "text")).toBe("text");
    expect(Query.Aggregate.kindOf("max", "instant")).toBe("instant");
    expect(Query.Aggregate.kindOf("sum", "int16")).toBe("int64");
    expect(Query.Aggregate.kindOf("sum", "int64")).toBe("int64");
    expect(Query.Aggregate.kindOf("sum", "float32")).toBe("float64");
    expect(Query.Aggregate.kindOf("avg", "int32")).toBe("float64");
    expect(Query.Aggregate.kindOf("avg", "float64")).toBe("float64");
    expect(Query.Aggregate.kindOf("sum", "numeric")).toBeUndefined();
    expect(Query.Aggregate.kindOf("sum", "text")).toBeUndefined();
    expect(Query.Aggregate.kindOf("sum", undefined)).toBeUndefined();
  });
});
```

Append to `tests/runtime/columns.test.ts`:

```ts
describe("Column.ofKind", () => {
  test("names the canonical column of every kind", () => {
    const kinds: Column.Kind[] = [
      "int16", "int32", "int64", "float32", "float64", "numeric", "text", "boolean",
      "instant", "plainDateTime", "plainDate", "plainTime", "duration", "json",
    ];
    for (const kind of kinds) expect(Column.info(Column.ofKind(kind)).kind).toBe(kind);
    // int64 is the number reading: what count and sum decode through
    expect(Column.decode(Column.ofKind("int64"), "42")).toBe(42);
  });
});
```

(`Column.decode` is new in this task, the reader twin of `Column.encode`; Step 4 adds it.)

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/runtime/operand.test.ts tests/runtime/columns.test.ts`
Expected: FAIL (`mapLeaf`, `replaceLeaf`, `Query.Aggregate`, `Column.ofKind` undefined).

- [ ] **Step 3: `Query.ts`**

Replace `mapColumn` and `mapScalar` with one fold and two wrappers, and add `replaceLeaf`:

```ts
    /** The one leaf rewrite: the leaf under any depth replaced by `f`'s
     * result, the derivation chain kept. `mapColumn`, `mapScalar`, and
     * `replaceLeaf` are instances. */
    export const mapLeaf = <O extends Operand<any>>(
      operand: O,
      f: (
        leaf: { readonly column: string } | { readonly scalar: Scalar },
      ) => { readonly column: string } | { readonly scalar: Scalar },
    ): O => {
      const o: Operand<any> = operand;
      return ("derived" in o
        ? { derived: { ...o.derived, of: mapLeaf(o.derived.of, f) } }
        : f(o)) as O;
    };

    export const mapColumn = <O extends Operand<any>>(
      operand: O,
      f: (name: string) => string,
    ): O => mapLeaf(operand, (leaf) => ("column" in leaf ? { column: f(leaf.column) } : leaf));

    export const mapScalar = <O extends Operand<any>>(
      operand: O,
      f: (scalar: Scalar) => Scalar,
    ): O => mapLeaf(operand, (leaf) => ("scalar" in leaf ? { scalar: f(leaf.scalar) } : leaf));

    export const replaceLeaf = <O extends Operand<any>>(
      operand: O,
      leaf: { readonly column: string } | { readonly scalar: Scalar },
    ): O => mapLeaf(operand, () => leaf);
```

(The spread `{ ...o.derived }` copies the enumerable symbol annexes `Derived.ref` and `Derived.output`, so a rewritten node keeps its definition.)

Add the aggregate namespace after `Operand`:

```ts
  export namespace Aggregate {
    export type Verb = "count" | "sum" | "avg" | "min" | "max";

    const integer: ReadonlySet<Column.Kind> = new Set(["int16", "int32", "int64"]);
    const float: ReadonlySet<Column.Kind> = new Set(["float32", "float64"]);

    /** The declared kind of an aggregate (derived-values.md "Aggregate
     * kinds"): `count` is int64; `min` and `max` yield the operand's kind;
     * `sum` of an integer kind is int64, of a float kind float64; `avg` of
     * either is float64. `numeric` is not aggregable until a decimal
     * representation exists; an unknown operand kind stays unknown. The
     * builder sets this on every aggregate node and adapters cast to it. */
    export const kindOf = (
      agg: Verb,
      operandKind: Column.Kind | undefined,
    ): Column.Kind | undefined => {
      if (agg === "count") return "int64";
      if (operandKind === undefined) return undefined;
      if (agg === "min" || agg === "max") return operandKind;
      if (integer.has(operandKind)) return agg === "sum" ? "int64" : "float64";
      if (float.has(operandKind)) return "float64";
      return undefined;
    };
  }
```

Change the types:

```ts
  export type GroupAggregate = {
    readonly agg: Aggregate.Verb;
    readonly operand?: LocalOperand;
    /** The declared result kind (Aggregate.kindOf); adapters cast count,
     * sum, and avg to it. Optional on the wire for hand-built IR. */
    readonly kind?: Column.Kind;
  };
```

`Scalar.select`:

```ts
    readonly select:
      | { readonly operand: LocalOperand }
      | { readonly agg: "count"; readonly kind?: Column.Kind }
      | {
          readonly agg: "max" | "min" | "sum" | "avg";
          readonly operand: LocalOperand;
          readonly kind?: Column.Kind;
        };
```

`Group.keys`:

```ts
    /** Ordered key operands. Every key comes back under its positional
     * alias `$g:<index>` (Task 6; until then adapters return bare column
     * keys by name, and every key IS a bare column). */
    readonly keys: readonly LocalOperand[];
```

- [ ] **Step 4: `Column.ofKind`**

In `src/model/Column.ts`, after `Json`:

```ts
  /** The canonical column of a kind: what a value that carries only a kind
   * (an aggregate result, a derived node rehydrated from JSON) decodes and
   * compares through. Closed over `Kind`; `int64` is the number reading. */
  export const ofKind = (kind: Kind): Any => {
    switch (kind) {
      case "int16": return Int16;
      case "int32": return Int32;
      case "int64": return Int64.number;
      case "float32": return Float32;
      case "float64": return Float64;
      case "numeric": return Numeric();
      case "text": return String;
      case "boolean": return Boolean;
      case "instant": return Instant;
      case "plainDateTime": return PlainDateTime;
      case "plainDate": return PlainDate;
      case "plainTime": return PlainTime;
      case "duration": return Duration;
      case "json": return Json(Schema.Json);
    }
  };
```

(Check `Numeric`'s signature; if it takes options, pass none.) Beside `encode`, the reader:

```ts
  /** A wire value decoded through a column: the one entry point every
   * position that holds only a column (an aggregate result, a derived
   * value, a group key) decodes with. */
  export const decode = (column: Any, value: unknown): unknown =>
    Schema.decodeUnknownSync(column as any)(value);
```

- [ ] **Step 5: Builders set `kind`**

In `src/model/Relation.ts`, `pluralAggregates`: `pickColumn` returns the column and its kind:

```ts
  const pickColumn = (pick: unknown, verb: string): { column: string; kind: Column.Kind | undefined } => {
    // ... unchanged checks ...
    refuseDeclaredAggregate(target, (picked as any)[propSym] as string, verb);
    const schema = Reflect_.of(target).columns[(picked as any)[propSym] as string];
    return {
      column: (picked as any)[columnSym] as string,
      kind: schema === undefined ? undefined : Column.info(schema).kind,
    };
  };
  const aggregate = (verb: Exclude<Query.Aggregate.Verb, "count">, pick: unknown): Query.Scalar["select"] => {
    const { column, kind } = pickColumn(pick, verb);
    return { agg: verb, operand: { column }, kind: Query.Aggregate.kindOf(verb, kind) };
  };
  return {
    count: (filter?: unknown) => ref("count", { agg: "count", kind: "int64" }, filter),
    sum: (pick: unknown, filter?: unknown) => ref("sum", aggregate("sum", pick), filter),
    avg: (pick: unknown, filter?: unknown) => ref("avg", aggregate("avg", pick), filter),
    min: (pick: unknown, filter?: unknown) => ref("min", aggregate("min", pick), filter),
    max: (pick: unknown, filter?: unknown) => ref("max", aggregate("max", pick), filter),
  };
```

`aggRefsFor`'s `make` takes the kind: `make(agg, column?, prop?)` computes `const schema = prop === undefined ? undefined : Reflect_.of(model).columns[prop]; const spec: Query.GroupAggregate = column === undefined ? { agg, kind: "int64" } : { agg, operand: { column }, kind: Query.Aggregate.kindOf(agg, schema === undefined ? undefined : Column.info(schema).kind) };`. `resolveAggregates` (the aggregate-preload resolver, `select` and `spec` near `aggregateServeKey`) and `Record.ts`'s lazy `spec: Query.GroupAggregate = { agg, operand: { column: picked!.column } }` do the same through `Reflect_.of(target).columns[picked.prop]`. `groupQuery` takes `keys: readonly Query.LocalOperand[]` and the caller passes `pick.entries.map((e) => ({ column: e.column }))`.

`decodeAggregate` decodes count, sum, and avg through the declared kind:

```ts
export const decodeAggregate = (
  model: any,
  agg: Query.GroupAggregate,
  prop: string | undefined,
  raw: unknown,
): unknown => {
  if (agg.agg === "count") return Column.decode(Column.ofKind("int64"), raw ?? 0);
  if (raw === null || raw === undefined) return null;
  if (agg.agg === "sum" || agg.agg === "avg")
    return Column.decode(Column.ofKind(agg.kind ?? "float64"), raw);
  return columnDecoder(model, prop!)(raw);
};
```

(Int64.number decodes a number or its text; confirm `Column.decode(Column.ofKind("int64"), 3)` returns 3 and `"3"` returns 3 in a quick test if unsure, since drivers differ.) `foldAggregate` in Relation.ts (the served fold) is unchanged.

- [ ] **Step 6: Consumers read keys through `columnName`**

Everywhere `query.keys` was a string: `src/adapters/kysely.ts` `group` (`select` and `groupBy` lists), `tests/helpers/FakeAdapter.ts` `group` (`jsonKey`, the row key, the output row), `src/plugins/lower-scalar-aggregates.ts` `groupValues` (`keys: [{ column: shape.fk }]`), `src/plugins/translate-driver-dates.ts` (no key access today; unchanged). Each reads `Query.Operand.columnName(key)` and throws a named error when it is undefined (`"<consumer>: a derived group key is not supported yet"`), so the behavior is unchanged in this task. In `Matcher.operandKind`, the scalar handler returns `select.kind` when present and falls back to the existing column rule otherwise:

```ts
        scalar: (scalar) => {
          const select = scalar.select;
          if ("agg" in select && select.kind !== undefined) return select.kind;
          return "operand" in select &&
            (!("agg" in select) || select.agg === "min" || select.agg === "max")
            ? operandKind(select.operand, scalar.table)
            : undefined;
        },
```

- [ ] **Step 7: Typecheck, fix fixtures, run everything**

Run: `pnpm typecheck`
Expected: errors only in test files with hand-built IR (`keys: ["kind"]` becomes `keys: [{ column: "kind" }]`; aggregate fixtures compared with `toEqual` gain `kind`, e.g. `{ agg: "count", kind: "int64" }`, `{ agg: "sum", operand: { column: "charges_count" }, kind: "int64" }`). Fix them by hand with the compiler and failing assertions as the guide.

Run: `pnpm typecheck && pnpm test`
Expected: clean and green; the new tests pass.

- [ ] **Step 8: Stop for the user to commit**

---

### Task 2: Kind brands on every column's value type

The json column already brands its value type (`orm/json`), `Column.Untagged` strips every brand at value doors, and `Column.TagOf` ignores `orm/` brands. This task makes that the rule for every kind, so a ref's value type names its kind at the type level and the application in Task 3 can refuse a `Float64` ref to an integer derivation at compile time. Record fields read as `number & Brand<"orm/int32">` on hover, as tagged ids and json fields already do; criteria, projections, aggregates, and group keys keep stripping the brand.

**Files:**
- Modify: `src/model/Column.ts` (every constructor, `Branded`, `KindOf`)
- Modify: `src/model/Relation.ts` (`IsJson` reads `KindOf`)
- Modify: `tests/types/*.test-d.ts` (the pins that name a bare `number`/`string` on a record field)
- Test: `tests/types/columns.test-d.ts`

**Interfaces:**
- Produces:

```ts
// src/model/Column.ts
export type Branded<T, K extends Kind> = T & Brand.Brand<`orm/${K}`>;
/** The kind a value type was declared with, from its brand; never for a plain value. */
export type KindOf<V> = NonNullable<V> extends Brand.Brand<infer B> ? (B extends `orm/${infer K}` ? (K extends Kind ? K : never) : never) : never;
// Column.Int32's Type is Branded<number, "int32">, and so on for every constructor.
```

- [ ] **Step 1: Write the failing type test**

Append to `tests/types/columns.test-d.ts`:

```ts
describe("kind brands", () => {
  test("every constructor's value type names its kind", () => {
    expectTypeOf<Column.KindOf<typeof Column.Int32.Type>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.KindOf<typeof Column.Float64.Type>>().toEqualTypeOf<"float64">();
    expectTypeOf<Column.KindOf<typeof Column.String.Type>>().toEqualTypeOf<"text">();
    expectTypeOf<Column.KindOf<typeof Column.Instant.Type>>().toEqualTypeOf<"instant">();
    expectTypeOf<Column.KindOf<number>>().toEqualTypeOf<never>();
    // Nullable and tags leave the kind readable; Untagged strips it
    expectTypeOf<Column.KindOf<Schema.NullOr<typeof Column.Int32>["Type"]>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.KindOf<Column.Untagged<typeof Column.Int32.Type>>>().toEqualTypeOf<never>();
    expectTypeOf<Column.Untagged<typeof Column.Int32.Type>>().toEqualTypeOf<number>();
  });

  test("a record field carries the brand; criteria do not", () => {
    void User.where((u) => u.id.eq(1)); // a plain literal is accepted at the door
    void User.where({ email: "a@x.com" });
    expectTypeOf<Column.KindOf<User["email"]>>().toEqualTypeOf<"text">();
    expectTypeOf<Column.KindOf<User["id"]>>().toEqualTypeOf<"int32">(); // beside its tag
  });
});
```

(`User` and `Schema` imports as the file already has them.)

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/types/columns.test-d.ts -t "kind brands"`
Expected: FAIL (`Column.KindOf` undefined).

- [ ] **Step 3: Brand the constructors**

In `Column.ts`, one helper and one application per constructor:

```ts
  export type Branded<T, K extends Kind> = T & Brand.Brand<`orm/${K}`>;

  /** The kind a value type was declared with, read from its `orm/<kind>`
   * brand (every constructor applies one; `Untagged` strips it at value
   * doors). `never` for a plain value, which is how the refs tell a
   * declared column from an arbitrary number. */
  export type KindOf<V> = NonNullable<V> extends Brand.Brand<infer B>
    ? B extends `orm/${infer K}`
      ? K extends Kind ? K : never
      : never
    : never;

  const kinded = <S extends Schema.Top, K extends Kind>(schema: S, kind: K) =>
    schema.annotate({ "orm/kind": kind }).pipe(Schema.brand(`orm/${kind}` as const));
```

Each constructor becomes `export const Int32 = kinded(Schema.Number, "int32");` with its declared type updated to the branded form (the explicit annotations exist so declaration emit names the alias; write them as `Schema.brand<typeof Schema.Number, "orm/int32">`, mirroring `Json`'s declared type). `Literal` brands `orm/text` or `orm/boolean` when it has a kind and not otherwise. `Int64.number` and `Int64.bigint` both brand `orm/int64`. The temporal constructors brand through the same helper after their `annotate`. `Json` is already branded; leave it. `Numeric` brands `orm/numeric`.

`TagOf` already excludes `orm/${string}`; `Untagged` strips every brand through `Brand.Unbranded`. A doubly branded value (`orm/int32` plus `User.id`) must still untag to `number`; the type test pins it.

- [ ] **Step 4: `IsJson` reads the kind**

In `Relation.ts`: `type IsJson<V> = Column.KindOf<V> extends "json" ? true : false;`. The `orm/json` brand stays as the json kind's brand, so nothing else in the json surface changes.

- [ ] **Step 5: Typecheck and update the pins**

Run: `pnpm typecheck`
Expected: errors in the type tests that pin a bare `number` or `string` on a record field (nineteen pins across nine files: `grep -rn "toEqualTypeOf<number>()\|toEqualTypeOf<string>()" tests/types`). For each, decide which surface it pins: a record field becomes `Column.Branded<number, "int32">` (or `typeof Column.Int32.Type`); a projection value, aggregate result, group key, or criteria type stays plain because those go through `Untagged`. A pin on a plain surface that now fails is a finding, not a pin to loosen: a door stopped stripping the brand, and the fix is at the door.

Run: `pnpm typecheck && pnpm test`
Expected: clean and green.

- [ ] **Step 6: Stop for the user to commit**

---

### Task 3: The definition reshape and the applicable value

**Files:**
- Modify: `src/query/Derived.ts`
- Modify: `src/model/Derivation.ts`
- Modify: `src/query/Json.ts` (`Json.at`)
- Modify: `src/query/Adapter.ts` (`Derivations.Binding.compile(args, kind)`)
- Modify: `src/adapters/kysely.ts` (`coreJson`'s `at` binding; `compileOperand` passes `node.kind`)
- Modify: `src/query/Matcher.ts` (`Derived.evaluate` call site, nothing else)
- Modify: `src/model/Relation.ts` (`applyDerivation`, ref symbols, `DerivedRef<V, Root, Opaque>`, `RefOperators<V, Opaque>`, `jsonPredicatesFor`'s `at`, `orderedOperand`, `outerRef` classifiers exposed on refs)
- Modify: `tests/runtime/derivation.test.ts`, `tests/types/derivation.test-d.ts`, `tests/integration/kysely.test.ts` (the `twice` definitions), `tests/runtime/json.test.ts` (`Json.at.input` pin)
- Create: `tests/runtime/derived-positions.test.ts` (the first describe: where and order)

**Interfaces:**
- Produces:

```ts
// src/query/Derived.ts
export type Evaluator<Args, In = unknown> = (value: In, args: Args, output: Column.Any) => unknown;
export interface Definition<Args> { readonly name: string; readonly input: readonly Column.Kind[]; readonly evaluate?: Evaluator<Args>; }
export const output: unique symbol;                 // the output column annex on a node
export const outputOf: (node: object) => Column.Any | undefined;
export const node: <Leaf>(definition: Definition<any>, args: unknown, of: Query.Operand<Leaf>, ofKind: Column.Kind | undefined, output: Column.Any, what: string) => Query.Operand<Leaf>;
export const among: Definition<{ readonly list: readonly (string | number | boolean)[] }>;
export const at: Definition<{ readonly path: readonly (string | number)[] }>;

// src/model/Derivation.ts
export function define<N extends string, const In extends Column.Any | readonly Column.Any[]>(name: N, input: In): <Args extends object = Record<string, never>>(evaluate?: Derived.Evaluator<Args, InputValue<In>>) => Pending<Args, InputValue<In>, Opaque>;
export type Pending<Args, In, Opaque extends boolean> = Derived.Carrier<Args> & { readonly name: string; readonly input: readonly Column.Any[]; output<Out extends Column.Any>(column: Out): Defined<Args, In, Out, Opaque> };
export type Defined<Args, In, Out extends Column.Any, Opaque extends boolean = false> = Derived.Carrier<Args> & { readonly name: string; readonly input: readonly Column.Any[]; readonly output: Out } & Apply<Args, In, Out, Opaque>;
// Apply: (ref: InputRef<In>, args: Args) => DerivedRef<OutputOf<Out>, RootOf<ref>, Opaque>, with args optional when Args is Record<string, never>.
export const among: Defined<{ readonly list: readonly (string | number | boolean)[] }, string | number | boolean, typeof Column.Int32>;

// src/model/Relation.ts
export type DerivedRef<V, Root extends "column" | "scalar" = "column", Opaque extends boolean = false>;
export const applyDerivation: (definition: Derived.Definition<any>, output: Column.Any, ref: unknown, args: unknown, what: string) => any;

// src/query/Adapter.ts
export type Binding<E> = { readonly definition: Derived.Definition<any>; readonly compile: (args: any, kind: Column.Kind) => (of: E) => E };
```

- [ ] **Step 1: Rewrite the runtime tests for the new shape**

Replace the top of `tests/runtime/derivation.test.ts` (the definitions and the `node` helper) with:

```ts
const twice = Derivation.define("test.twice", [Column.Int32, Column.Int64])<{
  readonly by: number;
}>((value, { by }) => value * by).output(Column.Int64);

const opaque = Derivation.define("test.opaque", Column.String)<Record<string, never>>().output(
  Column.String,
);

const node = (
  definition: Derived.Carrier<any> & { readonly output?: Column.Any },
  args: unknown,
  of: Query.StatementOperand,
  ofKind: Column.Kind | undefined,
  output: Column.Any = definition.output!,
) => Derived.node(definition[Derived.ref], args, of, ofKind, output, "test");
```

and replace the `Derivation.define` describe with:

```ts
describe("Derivation.define", () => {
  test("refuses an empty wire name and an empty input list", () => {
    expect(() => Derivation.define("", Column.Int32)).toThrow(/wire name/);
    expect(() => Derivation.define("test.none", [])).toThrow(/declares no input/);
  });

  test("builds a node carrying the output kind on the wire and the column in process", () => {
    const built = node(twice, { by: 2 }, { column: "amount" }, "int32");
    expect(json(built)).toEqual({
      derived: { of: { column: "amount" }, name: "test.twice", args: { by: 2 }, kind: "int64" },
    });
    expect(Derived.of((built as any).derived)).toBe(twice[Derived.ref]);
    expect(Derived.outputOf((built as any).derived)).toBe(Column.Int64.number);
    expect(Object.keys((built as any).derived)).toEqual(["of", "name", "args", "kind"]);
  });

  test("refuses an input kind outside the declared list, naming both", () => {
    expect(() => node(twice, { by: 2 }, { column: "name" }, "text")).toThrow(
      /"test\.twice" takes int32\/int64 input, and the operand yields text/,
    );
    expect(() => node(twice, { by: 2 }, { column: "name" }, undefined)).toThrow(
      /yields an undeclared kind/,
    );
  });

  test("the input list is the columns, and their kinds read through Nullable", () => {
    expect(twice.input).toEqual([Column.Int32, Column.Int64]);
    const nullable = Derivation.define("test.nullable", Column.Nullable(Column.Int32))<
      Record<string, never>
    >((value) => value).output(Column.Int32);
    expect(nullable.input.map((c) => Column.info(c).kind)).toEqual(["int32"]);
  });

  test("a pending definition is not applicable until output is applied", () => {
    const pending = Derivation.define("test.pending", Column.String)<{ readonly n: number }>(
      (value) => value,
    );
    expect(typeof pending).toBe("object");
    expect(typeof pending.output(Column.String)).toBe("function");
    expect(pending.output(Column.String)[Derived.ref]).toBe(pending[Derived.ref]);
  });
});
```

Every other test in the file that builds a node passes the output column implicitly (the `node` helper's default); the `among` tests pass `Column.Int32`: `node(Derivation.among, { list: [...] }, { column: "kind" }, "text")` works unchanged because `Derivation.among.output` is `Column.Int32`. The `test.spy` and `test.counted` definitions move to the new shape:

```ts
    const spy = Derivation.define("test.spy", Column.Int32)<Record<string, never>>((value) => {
      seen.push(value);
      return value;
    }).output(Column.Int32);
```

- [ ] **Step 2: Write the application tests**

Create `tests/runtime/derived-positions.test.ts`:

```ts
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import Derived from "../../src/query/Derived.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { Charge, PaymentMethod, seed } from "../helpers/models.js";

// The generic composition suite (derived-values.md "Sequencing & testing
// obligations"): one test derivation, applied in every position, on the
// in-memory executor. The PGlite twin lives in tests/integration.

export const twice = Derivation.define("test.twice", [Column.Int32, Column.Int64])<{
  readonly by: number;
}>((value, { by }) => value * by).output(Column.Int64);

const twiceNode = (of: Query.StatementOperand, by: number) =>
  json({ derived: { of, name: "test.twice", args: { by }, kind: "int64" } });

describe("applying a definition: where and order", () => {
  test("over an own column, with chaining", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge] });
    const rows = await Charge.on(fake)
      .where((c) => twice(c.amount, { by: 2 }).gte(100))
      .order((c) => twice(twice(c.amount, { by: 2 }), { by: -1 }))
      .all();
    expect(rows.map((c) => c.id)).toEqual([1, 2]); // 100 first (-400), then 50 (-200)
    const query = (fake.calls.at(-1) as { query: Query.Select }).query;
    expect(json(query.conditions)).toEqual([
      { operand: twiceNode({ column: "amount" }, 2), op: "gte", value: 100 },
    ]);
    expect(json(query.order)).toEqual([
      { operand: twiceNode(twiceNode({ column: "amount" }, 2), -1), direction: "asc" },
    ]);
  });

  test("the value side encodes through the output column, and null is UNKNOWN", async () => {
    const fake = new FakeAdapter(
      { ...seed(), charges: [...seed().charges!, { id: 9, payment_method_id: 1, amount: null }] },
      { models: [Charge] },
    );
    const some = await Charge.on(fake).where((c) => twice(c.amount, { by: 2 }).lt(150)).all();
    expect(some.map((c) => c.id).sort()).toEqual([2, 3]);
    const none = await Charge.on(fake).where((c) => twice(c.amount, { by: 2 }).isNull()).all();
    expect(none.map((c) => c.id)).toEqual([9]);
  });

  test("a derived ref is never a comparison value, and refuses by name", () => {
    expect(() => Charge.where((c) => c.amount.gt(twice(c.amount, { by: 2 }) as never))).toThrow(
      /A derived ref .* cannot be a comparison value/,
    );
  });

  test("the wrong input kind is refused at the application, naming both", () => {
    expect(() => PaymentMethod.where((pm) => twice(pm.kind as never, { by: 2 }).gt(1))).toThrow(
      /"test\.twice" takes int32\/int64 input, and the operand yields text/,
    );
  });

  test("a float ref the types cannot see is refused by name at construction", () => {
    class Reading extends Model.define("Reading", "readings", {
      id: Column.Int32,
      value: Column.Float64,
    }).base() {}
    expect(() => Reading.where((r: any) => twice(r.value, { by: 2 }).gt(1))).toThrow(
      /"test\.twice" takes int32\/int64 input, and the operand yields float64/,
    );
  });

  test("an argument-less definition applies with one argument", async () => {
    const negate = Derivation.define("test.negate", [Column.Int32, Column.Int64])<
      Record<string, never>
    >((value) => -value).output(Column.Int64);
    const fake = new FakeAdapter(seed(), { models: [Charge] });
    const rows = await Charge.on(fake).order((c) => negate(c.amount)).all();
    expect(rows.map((c) => c.id)).toEqual([1, 2, 3]);
  });

  test("an output applied at the use: among as a pending definition", async () => {
    const position = Derivation.define("test.position", Column.String)<{
      readonly list: readonly string[];
    }>((value, { list }, output) => {
      expect(Column.info(output).kind).toBe("int32");
      const index = list.indexOf(value);
      return index === -1 ? undefined : index;
    });
    const fake = new FakeAdapter(seed(), { models: [PaymentMethod] });
    const rows = await PaymentMethod.on(fake)
      .order((pm) => position.output(Column.Int32)(pm.kind, { list: ["card", "bank"] }))
      .order((pm) => pm.id)
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1, 2, 3, 4]);
  });

  test("an opaque definition is unsupported in memory and refused by name", async () => {
    const upper = Derivation.define("test.upper", Column.String)<Record<string, never>>().output(
      Column.String,
    );
    const fake = new FakeAdapter(seed(), { models: [PaymentMethod] });
    await expect(
      PaymentMethod.on(fake).where((pm) => upper(pm.kind).eq("CARD")).all(),
    ).rejects.toThrow(/"test\.upper" has no in-memory semantics/);
    const condition = (fake.calls.at(-1) as { query: Query.Select }).query.conditions[0]!;
    expect(Matcher.create(fake.matcher).supports([condition])).toBe(false);
  });
});
```

(Import `Matcher` from `../../src/query/Matcher.js`. FakeAdapter records the call before evaluating, so the condition is readable after the rejection.)

- [ ] **Step 3: Run to verify failure**

Run: `npx vitest run tests/runtime/derivation.test.ts tests/runtime/derived-positions.test.ts`
Expected: FAIL (`Derivation.define` takes one argument; `twice` is not a function; `.output` undefined).

- [ ] **Step 4: `Derived.ts`**

Change `Evaluator`, `Definition`, add the output annex, reshape `node`, `among`, `at`:

```ts
  /** In-memory semantics of one derivation, under the wire-form contract:
   * `value` is the wire form of one of the declared input kinds, `output`
   * the column the node yields (what the result must be the wire form of;
   * `at`'s cast reads its kind), the result is that wire form. Never called
   * with null (the framework returns null first); returning `undefined`
   * means SQL UNKNOWN, carried as null. */
  export type Evaluator<Args, In = unknown> = (value: In, args: Args, output: Column.Any) => unknown;

  export interface Definition<Args> {
    readonly name: string;
    /** The kinds this derivation accepts; the builder refuses a node whose
     * operand yields anything else. */
    readonly input: readonly Column.Kind[];
    readonly evaluate?: Evaluator<Args>;
    readonly [argsType]?: (args: Args) => Args;
  }

  /** The output column annex on a built node, beside `ref`: the column the
   * author named (`.output`, or at the use), what the application encodes
   * comparison values through and every decoding position decodes
   * through. In process only; the wire carries `kind`. */
  export const output = Symbol("orm.derived.output");
  export const outputOf = (node: object): Column.Any | undefined => (node as any)[output];
```

`among` loses `kind`; `at` loses `kind` from its args and reads the third evaluator argument:

```ts
  export const among: Definition<{ readonly list: readonly (string | number | boolean)[] }> = {
    name: "orm.list.among",
    input: ["text", "boolean", "int16", "int32", "int64"],
    evaluate: (value, { list }) => {
      const index = list.indexOf(value as string | number | boolean);
      return index === -1 ? undefined : index;
    },
  };

  export const at: Definition<{ readonly path: readonly (string | number)[] }> = {
    name: "orm.json.at",
    input: ["json"],
    evaluate: (text, { path }, output) => {
      // ... body unchanged except the final line reads the parameter:
      return castScalar(Column.info(output).kind!, value);
    },
  };
```

`evaluate` passes the kind, `kindOf` is deleted, `node` takes the output column:

```ts
  export const evaluate = (
    node: Query.Derived<unknown>,
    inner: unknown,
    evaluator: Evaluator<any>,
  ): unknown =>
    inner === null || inner === undefined
      ? null
      : (evaluator(inner, node.args, outputOf(node) ?? Column.ofKind(node.kind)) ?? null);

  /** Builds a derived operand over `of`, refusing an input kind the
   * definition does not accept (`ofKind` undefined means the operand's
   * kind is undeclared, refused too: declared over inferred). The output
   * column decides the node's kind and rides the annex. */
  export const node = <Leaf>(
    definition: Definition<any>,
    args: unknown,
    of: Query.Operand<Leaf>,
    ofKind: Column.Kind | undefined,
    outputColumn: Column.Any,
    what: string,
  ): Query.Operand<Leaf> => {
    if (ofKind === undefined || !definition.input.includes(ofKind))
      throw new Error(
        `${what}: the derivation "${definition.name}" takes ` +
          `${definition.input.join("/")} input, and the operand yields ` +
          `${ofKind ?? "an undeclared kind"}.`,
      );
    const kind = Column.info(outputColumn).kind;
    if (kind === undefined)
      throw new Error(
        `${what}: the output column of "${definition.name}" declares no column ` +
          `kind; pass a Column constructor (Column.Int32, Column.String).`,
      );
    const derived = Object.assign(
      { of, name: definition.name, args, kind },
      { [ref]: definition, [output]: outputColumn },
    );
    return { derived } as Query.Operand<Leaf>;
  };
```

`Derived.ts` imports `Column` as a value now (`import Column from "../model/Column.js"`); check for an import cycle at module evaluation (Column.ts does not import Derived; Json.ts imports both, which is fine).

- [ ] **Step 5: `Derivation.ts`**

```ts
import Column from "./Column.js";
import Derived from "../query/Derived.js";
import { applyDerivation, type DerivedRef, type InputRef } from "./Relation.js";

namespace Derivation {
  declare const opaque: unique symbol;

  /** The value type the input columns share, brands kept: what the
   * application's ref parameter is constrained to, so a Float64 ref does
   * not satisfy an integer derivation at compile time (Task 2's kind
   * brands); the construction check covers refs the types cannot see. */
  export type InputValue<In> = In extends readonly (infer C)[]
    ? C extends Column.Any ? NonNullable<C["Type"]> : never
    : In extends Column.Any ? NonNullable<In["Type"]> : never;

  export type OutputValue<Out extends Column.Any> = NonNullable<Out["Type"]>;

  /** The application: a function from an input ref (and args) to a derived
   * ref rooted where the input is rooted. Args are optional when empty. */
  export type Apply<Args, In, Out extends Column.Any, Opaque extends boolean> =
    Record<string, never> extends Args
      ? <R extends InputRef<In>>(ref: R, args?: Args) => DerivedRef<OutputValue<Out>, RootOf<R>, Opaque>
      : <R extends InputRef<In>>(ref: R, args: Args) => DerivedRef<OutputValue<Out>, RootOf<R>, Opaque>;

  /** A definition whose output is applied: the carrier adapters bind
   * against and the function builders call. */
  export type Defined<
    Args,
    In,
    Out extends Column.Any,
    Opaque extends boolean = false,
  > = Derived.Carrier<Args> &
    Apply<Args, In, Out, Opaque> & {
      readonly name: string;
      readonly input: readonly Column.Any[];
      readonly output: Out;
      readonly [opaque]?: Opaque;
    };

  /** A definition before its output: not applicable; `.output(column)`
   * makes it so, at the definition (`among`) or at the use (`at`). */
  export type Pending<Args, In, Opaque extends boolean = false> = Derived.Carrier<Args> & {
    readonly name: string;
    readonly input: readonly Column.Any[];
    readonly [opaque]?: Opaque;
    output<Out extends Column.Any>(column: Out): Defined<Args, In, Out, Opaque>;
  };

  const columnsOf = (input: Column.Any | readonly Column.Any[], name: string): readonly Column.Any[] => {
    const columns = Array.isArray(input) ? input : [input];
    if (columns.length === 0) throw new Error(`Derivation "${name}" declares no input columns.`);
    return columns;
  };

  const kindsOf = (columns: readonly Column.Any[], name: string): Column.Kind[] =>
    columns.map((column) => {
      const kind = Column.info(column).kind;
      if (kind === undefined)
        throw new Error(
          `Derivation "${name}": an input column declares no column kind; use a ` +
            `Column constructor (Column.Int32, Column.String).`,
        );
      return kind;
    });

  /** The pending carrier over a definition object; `Derivation.among` and
   * `Json.at` are built from core's definitions through this, naming the
   * input columns the definition's kinds stand for. */
  export const pending = <Args, In, Opaque extends boolean = false>(
    definition: Derived.Definition<Args>,
    input: readonly Column.Any[] = definition.input.map(Column.ofKind),
  ): Pending<Args, In, Opaque> => ({
    name: definition.name,
    input,
    [Derived.ref]: definition,
    output: <Out extends Column.Any>(column: Out) =>
      applicable<Args, In, Out, Opaque>(definition, input, column),
  });

  const applicable = <Args, In, Out extends Column.Any, Opaque extends boolean>(
    definition: Derived.Definition<Args>,
    input: readonly Column.Any[],
    column: Out,
  ): Defined<Args, In, Out, Opaque> => {
    if (Column.info(column).kind === undefined)
      throw new Error(
        `Derivation "${definition.name}": the output column declares no column kind; ` +
          `use a Column constructor (Column.Int32, Column.String).`,
      );
    const apply = (ref: unknown, args: unknown = {}) =>
      applyDerivation(definition, column, ref, args, `applying "${definition.name}"`);
    return Object.assign(apply, {
      name: definition.name,
      input,
      output: column,
      [Derived.ref]: definition,
    }) as unknown as Defined<Args, In, Out, Opaque>;
  };

  /**
   * Declare a derivation (derived-values.md "The definition contract"):
   *
   *     export const twice = Derivation.define("app.twice", [Column.Int32, Column.Int64])<{
   *       by: number;
   *     }>((value, { by }) => value * by).output(Column.Int64);
   *
   * Name and inputs, then arguments and behavior, then result. `evaluate`
   * is optional; without it the definition is opaque to the matcher.
   */
  export function define<N extends string, const In extends Column.Any | readonly Column.Any[]>(
    name: N,
    input: In,
  ) {
    if (name === "")
      throw new Error(
        `Derivation.define needs a wire name, package-prefixed by convention, e.g. "app.twice".`,
      );
    const columns = columnsOf(input, name);
    const kinds = kindsOf(columns, name);
    function declare<Args extends object = Record<string, never>>(
      evaluate: Derived.Evaluator<Args, InputValue<In>>,
    ): Pending<Args, InputValue<In>>;
    function declare<Args extends object = Record<string, never>>(): Pending<Args, InputValue<In>, true>;
    function declare<Args extends object>(evaluate?: Derived.Evaluator<Args, InputValue<In>>): unknown {
      const definition: Derived.Definition<Args> = {
        name,
        input: kinds,
        ...(evaluate ? { evaluate: evaluate as Derived.Evaluator<Args> } : {}),
      };
      return pending(definition, columns);
    }
    return declare;
  }

  /** Core's declaration-order derivation, applicable: the position of a
   * value in a literal list, 0-based; a miss is UNKNOWN. The definition
   * object lives in query/Derived.ts (registered there as a built-in). */
  export const among = pending<
    { readonly list: readonly (string | number | boolean)[] },
    | Column.Branded<string, "text">
    | Column.Branded<boolean, "boolean">
    | Column.Branded<number, "int16" | "int32" | "int64">
  >(Derived.among, [Column.String, Column.Boolean, Column.Int16, Column.Int32, Column.Int64]).output(
    Column.Int32,
  );
}
```

The cycle `Derivation.ts` imports `Relation.ts` imports `Derivation.ts` is fine: `Relation.ts` uses `Derivation.among` only inside functions, and `Derivation.ts` uses `applyDerivation` only inside `apply`. `Derivation.among` is built at module load from `Derived.among` and `Column.Int32`, neither of which comes from `Relation`.

`Json.at` becomes `export const at = Derivation.pending<{ readonly path: readonly (string | number)[] }, Column.Branded<unknown, "json">>(Derived.at, [Column.Json(Schema.Json)]);` (any json ref satisfies the brand; the typed-path sugar stays the typed route). The json test's `Json.at.input` pin becomes `expect(Json.at.input.map((c) => Column.info(c).kind)).toEqual(["json"])`.

- [ ] **Step 6: The ref runtime in `Relation.ts`**

Symbols. Beside `operandSym`:

```ts
/** On every ref: the kind it yields (undefined when undeclared), the column
 * it decodes and encodes through (undefined for count/sum/avg scalars), and
 * the outer-reference classifier its comparisons use. What `applyDerivation`
 * reads, so a derived ref inherits its input's root and rules. */
const refKindSym = Symbol("orm.ref.kind");
const refSchemaSym = Symbol("orm.ref.schema");
const outerRefSym = Symbol("orm.ref.outerRef");
```

`whereRefs`'s column branch adds `[refKindSym]: schema === undefined ? undefined : Column.info(schema).kind, [refSchemaSym]: schema, [outerRefSym]: outerRef`. `scalarRef` adds `[refKindSym]: Matcher-style kind` computed as `"agg" in select ? select.kind : schema === undefined ? undefined : Column.info(schema).kind`, `[refSchemaSym]: schema`, `[outerRefSym]: classifyOuter`. `whereRefs` builds the base ref object first (symbols plus `operatorsFor`) and passes it to `jsonPredicatesFor(model, prop, base, schema)`, whose `at` returns `applyDerivation(Derived.at, output, base, { path }, what)` after resolving `output` exactly as today. `orderedOperand` passes `Column.Int32` as the output to `Derived.node`.

The application:

```ts
/** The runtime of an applicable definition (Derivation.Defined): a derived
 * ref over any ref whose kind is in the definition's input, rooted where
 * the input is rooted (derived-values.md "The authoring surface"). */
export const applyDerivation = (
  definition: Derived.Definition<any>,
  outputColumn: Column.Any,
  ref: unknown,
  args: unknown,
  what: string,
): any => {
  if (ref === null || typeof ref !== "object" || !(outerRefSym in ref))
    throw new Error(
      `${what}: the first argument must be a column ref, a derived ref, or an ` +
        `association scalar from the builder callback (r.column, ` +
        `r.association.count()).`,
    );
  const input = ref as any;
  const kind = input[refKindSym] as Column.Kind | undefined;
  const classifier = input[outerRefSym] as OuterRef;
  const build = (of: Query.StatementOperand) =>
    Derived.node(definition, args, of, kind, outputColumn, what);
  let operand: Query.StatementOperand;
  let scalar: Query.Scalar | undefined;
  if (operandSym in input) {
    // A derived ref: chain, keeping the root.
    operand = build(input[operandSym]);
    scalar = input[scalarSym];
  } else if (scalarSym in input) {
    const node = input[scalarSym] as Query.Scalar;
    if ("agg" in node.select) {
      // An aggregate: the derivation wraps the scalar (max(f(x)) differs
      // from f(max(x))).
      operand = build({ scalar: node });
      scalar = node;
    } else {
      // A singular path: the derivation pushes inside the select (one row,
      // same value either way; the select then carries the output kind).
      const inner = Derived.node(definition, args, node.select.operand, kind, outputColumn, what);
      scalar = { ...node, select: { operand: inner } };
      operand = { scalar };
    }
  } else {
    operand = build({ column: input[columnSym] as string });
  }
  return {
    [operandSym]: operand,
    [refKindSym]: Column.info(outputColumn).kind,
    [refSchemaSym]: outputColumn,
    [outerRefSym]: classifier,
    ...(scalar === undefined ? {} : { [scalarSym]: scalar }),
    ...operatorsFor(operand, outputColumn, classifier),
  };
};
```

`operatorsFor` is unchanged. In `whereRefs`'s `outerRef` and `scalarRef`'s `classifyOuter`, the derived-ref refusal reads `operandSym in value` and says `A derived ref (${definition name}) cannot be a comparison value; compare it on its own methods.` (read the name through `Query.Operand.fold` or the outermost node: `(value as any)[operandSym].derived?.name ?? "a scalar's derivation"`).

`orderEntryOf` checks `operandSym` before `scalarSym` (a scalar-rooted derived ref carries both). `declaredPathSym` handling stays until Task 7.

- [ ] **Step 7: The ref types**

In `Relation.ts`:

```ts
export type DerivedRef<
  V,
  Root extends "column" | "scalar" = "column",
  Opaque extends boolean = false,
> = {
  readonly [refValue]?: (value: Column.Untagged<V | null>) => Column.Untagged<V | null>;
  readonly [derivedSym]: true;
} & (Root extends "scalar"
  ? { readonly [scalarSym]: Query.Scalar; readonly [scalarValue]?: (value: Column.Untagged<V | null>) => Column.Untagged<V | null> }
  : { readonly [scalarSym]?: never }) &
  RefOperators<V | null, Opaque>;

/** What an application accepts: a ref whose value is one of the input
 * columns' values. The three ref families, by their markers. */
export type InputRef<In> =
  | ColumnRef<In | null, any>
  | ColumnRef<In, any>
  | DerivedRef<In, "column", any>
  | DerivedRef<In, "scalar", any>
  | ScalarRef<In | null>
  | ScalarRef<In>;

export type RootOf<R> = R extends { readonly [scalarSym]: Query.Scalar } ? "scalar" : "column";
```

(`ColumnRef`'s second parameter is the refName phantom; pass `any` or whatever the alias's declaration requires. If `InputRef` over `In = unknown` admits everything, that is intended for `Json.at`'s plain application.)

`RefOperators<V, Opaque extends boolean = false>` threads the flag: every method that returned `WhereExpr` returns `WhereExpr & (Opaque extends true ? OpaqueWhereExpr : {})`. Define `type Where<Opaque extends boolean> = WhereExpr & (Opaque extends true ? OpaqueWhereExpr : {})` once and use it in `Equality`, `Comparable`, the `like` member, the json predicates, and the null tests; `ColumnRef` passes `false`, `ScalarRef` is unchanged (it does not share the block). The `order` picks already accept `SomeOrderableDerivedRef`; make `SomeDerivedRef = { readonly [derivedSym]: true }` (drop `[scalarSym]?: never`) so both roots pass `order`.

- [ ] **Step 8: Binding compile receives the kind**

`src/query/Adapter.ts`:

```ts
    export type Binding<E = unknown> = {
      readonly definition: Derived.Definition<any>;
      /** Args in, the node's output kind beside them (an output applied at
       * the use is not in the args), a function from the compiled child to
       * the derived expression out. */
      readonly compile: (args: any, kind: Column.Kind) => (of: E) => E;
    };
    export type Binder<E> = {
      define<Args>(
        definition: Derived.Carrier<Args>,
        compile: (args: Args, kind: Column.Kind) => (of: E) => E,
      ): Binding<E>;
    };
```

`Base.derivedExpression` calls `binding.compile(node.args, node.kind)(inner)`. In `kysely.ts`, `coreJson`'s `at` binding becomes `({ path }, kind) => (of) => (eb, sqlTag) => { const type = postgresTypes[kind]; ... }`. The integration test's `twiceKysely` is unchanged in body; its `twice` definition moves to the new shape:

```ts
const twice = Derivation.define("test.twice", Column.Int32)<{ readonly by: number }>(
  (value, { by }) => value * by,
).output(Column.Int64);
```

and `amountTwice` passes `Column.Int64` to `Derived.node`. The impostor in "refuses two different definitions under one wire name" becomes `Derivation.define("test.twice", Column.Int32)<{ readonly by: number }>().output(Column.Int64)`.

- [ ] **Step 9: Type tests**

Rewrite `tests/types/derivation.test-d.ts`:

```ts
import type { Expression, ExpressionBuilder, Sql } from "kysely";
import { describe, expectTypeOf, test } from "vitest";
import { KyselyAdapter, type NativeExpression } from "../../src/adapters/kysely.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import type { DerivedRef, OpaqueWhereExpr, WhereExpr } from "../../src/model/Relation.js";
import type Adapter from "../../src/query/Adapter.js";
import { Charge, PaymentMethod } from "../helpers/models.js";

describe("Derivation.define types", () => {
  const twice = Derivation.define("test.twice", [Column.Int32, Column.Int64])<{ by: number }>(
    (value, args, output) => {
      expectTypeOf(value).toEqualTypeOf<
        Column.Branded<number, "int32"> | Column.Branded<number, "int64">
      >();
      expectTypeOf(args).toEqualTypeOf<{ by: number }>();
      expectTypeOf(output).toEqualTypeOf<Column.Any>();
      return value;
    },
  ).output(Column.Int64);

  test("a pending definition is not applicable; output makes it so", () => {
    const pending = Derivation.define("test.pending", Column.String)<{ n: number }>((v) => v);
    // @ts-expect-error not applicable before output
    pending(PaymentMethod.where((pm) => pm.kind) as never, { n: 1 });
    expectTypeOf(pending.output(Column.Int32)).toBeFunction();
    expectTypeOf(twice.output).toEqualTypeOf<typeof Column.Int64>();
  });

  test("the application is typed by the input and output columns", () => {
    void Charge.where((c) => {
      const ref = twice(c.amount, { by: 2 });
      expectTypeOf(ref).toEqualTypeOf<DerivedRef<Column.Branded<number, "int64">>>();
      expectTypeOf(ref.gt(1)).toEqualTypeOf<WhereExpr>();
      expectTypeOf(twice(ref, { by: 3 })).toEqualTypeOf<DerivedRef<Column.Branded<number, "int64">>>();
      return ref.isNull();
    });
    void PaymentMethod.where((pm) => {
      // @ts-expect-error kind is a string column
      return twice(pm.kind, { by: 2 }).gt(1);
    });
    class Reading extends Model.define("Reading", "readings", {
      id: Column.Int32,
      value: Column.Float64,
    }).base() {}
    void Reading.where((r) => {
      // @ts-expect-error a float64 ref is outside int32 | int64, by brand
      return twice(r.value, { by: 2 }).gt(1);
    });
  });

  test("a scalar input yields a scalar-rooted ref", () => {
    void PaymentMethod.where((pm) => {
      const ref = twice(pm.charges.count(), { by: 2 });
      expectTypeOf(ref).toEqualTypeOf<DerivedRef<Column.Branded<number, "int64">, "scalar">>();
      return ref.gte(2);
    });
  });

  test("an argument-less definition applies with one argument", () => {
    const negate = Derivation.define("test.negate", Column.Int32)<Record<string, never>>(
      (v) => -v,
    ).output(Column.Int32);
    void Charge.where((c) => negate(c.amount).lt(0));
  });

  test("without evaluate the definition is opaque and its comparisons carry the brand", () => {
    const upper = Derivation.define("test.upper", Column.String)<Record<string, never>>().output(
      Column.String,
    );
    expectTypeOf(upper).toMatchTypeOf<Derivation.Defined<Record<string, never>, string, typeof Column.String, true>>();
    void PaymentMethod.where((pm) => {
      const where = upper(pm.kind).eq("CARD");
      expectTypeOf(where).toMatchTypeOf<WhereExpr & OpaqueWhereExpr>();
      return where;
    });
  });

  test("core's among is applicable with an int32 output", () => {
    expectTypeOf(Derivation.among.output).toEqualTypeOf<typeof Column.Int32>();
    void PaymentMethod.where((pm) => Derivation.among(pm.kind, { list: ["card", "bank"] }).gt(0));
  });
});

describe("KyselyAdapter.Derivation types", () => {
  const twice = Derivation.define("test.twice", Column.Int32)<{ by: number }>((v) => v).output(
    Column.Int64,
  );

  test("the binding infers args, receives the kind, and types the child", () => {
    const binding = KyselyAdapter.Derivation.define(twice, (args, kind) => (of) => (eb, sqlTag) => {
      expectTypeOf(args).toEqualTypeOf<{ by: number }>();
      expectTypeOf(kind).toEqualTypeOf<Column.Kind>(); // adapter side: kinds are its vocabulary
      expectTypeOf(eb).toEqualTypeOf<ExpressionBuilder<any, any>>();
      expectTypeOf(sqlTag).toEqualTypeOf<Sql>();
      expectTypeOf(of(eb, sqlTag)).toEqualTypeOf<Expression<any>>();
      return of(eb, sqlTag);
    });
    expectTypeOf(binding).toEqualTypeOf<Adapter.Derivations.Binding<NativeExpression<any, any>>>();
  });

  test("a plugin carrying bindings mounts on the adapter's plugins option", () => {
    const binding = KyselyAdapter.Derivation.define(twice, () => (of) => of);
    void ({
      dialect: "postgres",
      plugins: [{ name: "x", derivations: [binding] }],
    } satisfies KyselyAdapter.Options<"postgres">);
  });
});
```

Where `toEqualTypeOf` misreads a readonly array behind a symbol key (slice 1's finding), use the local mutual-assignability `Equal<A, B>` helper from the current file instead; the pins that matter are the three refusals (`@ts-expect-error`), the ref types, and the opaque brand.

Also update `tests/types/json.test-d.ts` if it names `DerivedRef<number>` for `at` results: that alias is unchanged (`DerivedRef<V>` defaults to column-rooted, transparent).

- [ ] **Step 10: Typecheck and run everything**

Run: `pnpm typecheck && pnpm test`
Expected: clean and green. The old `kind: (args) => ...` type test is gone with the shape; the json tests pass unchanged except the `Json.at` carrier assertions.

- [ ] **Step 11: Stop for the user to commit**

---

### Task 4: The matcher hands overrides the column

**Files:**
- Modify: `src/query/Matcher.ts`
- Modify: `tests/helpers/FakeAdapter.ts` (`having` evaluator call)
- Modify: `docs/implemented/*` nothing; `docs/designing/plugin-matcher.md` already says it
- Test: `tests/runtime/matcher.test.ts`

- [ ] **Step 1: Write the failing test**

Append to `tests/runtime/matcher.test.ts`:

```ts
describe("operator overrides receive the column", () => {
  test("an override reads the kind through Column.info, never a kind string", () => {
    const seen: (Column.Kind | undefined)[] = [];
    const m = Matcher.create({
      columns: (table) => (table === "charges" ? { amount: Column.Int32 } : undefined),
      ops: {
        eq: (a, b, context) => {
          seen.push(context?.column === undefined ? undefined : Column.info(context.column).kind);
          expectTypeOf(context).toEqualTypeOf<{ readonly column?: Column.Any } | undefined>();
          return a === b;
        },
      },
    });
    m.evaluate({ operand: { column: "amount" }, op: "eq", value: 1 }, { amount: 1 }, "charges");
    m.evaluate({ operand: { column: "other" }, op: "eq", value: 1 }, { other: 1 }, "charges");
    expect(seen).toEqual(["int32", undefined]);
  });
});
```

(Import `Column` and `expectTypeOf` if the file lacks them.)

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/runtime/matcher.test.ts -t "operator overrides"`
Expected: FAIL (`context.column` undefined; type mismatch on `kind`).

- [ ] **Step 3: The context**

In `Matcher.ts`:

```ts
  export type OpEvaluator = (
    columnValue: unknown,
    conditionValue: unknown,
    /** The column the left side decodes and compares through, when known:
     * the `columns` hook's schema for a column, the output column of a
     * derived node (or the kind's canonical column after a JSON round
     * trip), the declared kind's column for an aggregate. Values are wire
     * forms, so ordering reads `Column.compare` through this. */
    context?: { readonly column?: Column.Any },
  ) => boolean | undefined;
```

`defaults` read `context?.column === undefined ? undefined : Column.info(context.column).kind` through one local `const kindIn = (context?: { readonly column?: Column.Any }) => ...`. Inside `create`, replace `operandKind` with `operandColumn(operand, table): Column.Any | undefined`:

```ts
    const operandColumn = (
      operand: Query.StatementOperand,
      table: string | undefined,
    ): Column.Any | undefined =>
      Query.Operand.fold<Column.Any | undefined>(operand, {
        column: (name) => (table === undefined ? undefined : columns?.(table)?.[name]),
        scalar: (scalar) => {
          const select = scalar.select;
          if ("agg" in select) return select.kind === undefined ? undefined : Column.ofKind(select.kind);
          return operandColumn(select.operand, scalar.table);
        },
        derived: (_inner, node) => Derived.outputOf(node) ?? Column.ofKind(node.kind),
      });
```

`operandKind` becomes `const column = operandColumn(...); return column === undefined ? undefined : Column.info(column).kind;` and stays on `Instance` (FakeAdapter uses it for its sort). The three evaluator call sites pass `{ column: operandColumn(condition.operand, table) }`. `scalarValue`'s min/max fold keeps `kindOf`. FakeAdapter's `having` evaluation passes `{ column: ... }` the same way (add `operandColumn` to `Instance` beside `operandKind`, or compute `Column.ofKind(kind)`; the former is cleaner).

- [ ] **Step 4: Typecheck and run everything**

Run: `pnpm typecheck && pnpm test`
Expected: clean and green.

- [ ] **Step 5: Stop for the user to commit**

---

### Task 5: Aggregate casts

**Files:**
- Modify: `src/adapters/kysely.ts` (`group`'s `aggExpr`, `compileScalar`'s aggregate form; a `postgresTypes`-keyed cast; CASE dialects use `cast(... as ...)` with their own names)
- Modify: `src/plugins/lower-scalar-aggregates.ts` (delete `normalizeAgg`)
- Test: `tests/integration/kysely.test.ts`, `tests/runtime/projection-plugins.test.ts` or wherever the scalar plugin's comparison caveat is pinned (`grep -rn "caveat\|normalizeAgg" tests`)

- [ ] **Step 1: Write the failing integration test**

Inside `describe("aggregation on real SQL")`:

```ts
  test("count, sum, and avg carry their declared kind and decode through it", async () => {
    // int8 comes back from the driver as text or a bigint depending on the
    // parser; the cast plus the Int64.number decode makes that invisible.
    const whole = await PaymentMethod.on(adapter).sum((pm) => pm.chargesCount);
    expect(whole).toBe(19);
    expect(typeof whole).toBe("number");
    expect(await PaymentMethod.on(adapter).avg((pm) => pm.chargesCount)).toBe(4.75);
    const grouped = await PaymentMethod.on(adapter)
      .groupBy((pm) => pm.kind)
      .aggregate((g) => ({ n: g.count(), total: g.sum((pm) => pm.chargesCount), mean: g.avg((pm) => pm.chargesCount), top: g.max((pm) => pm.chargesCount) }))
      .all();
    expect(grouped.get("card")).toEqual({ n: 2, total: 10, mean: 5, top: 10 });
    const sql = capturedSql.at(-1)!;
    expect(sql).toMatch(/count\(\*\)::bigint/);
    expect(sql).toMatch(/sum\("charges_count"\)::bigint/);
    expect(sql).toMatch(/avg\("charges_count"\)::double precision/);
    expect(sql).not.toMatch(/max\("charges_count"\)::/);
  });
```

`capturedSql` comes from a `withPlugin` capture, the MySQL NULL-placement test's precedent, placed at the top of the file:

```ts
const capturedSql: string[] = [];
const capturing = (db: Kysely<any>) =>
  db.withPlugin({
    transformQuery: (args) => args.node,
    transformResult: async (args) => args.result,
  });
```

is not enough on its own, since `transformQuery` sees the node, not the text; capture the text at the driver instead: the `pgliteDialect` helper takes a client, so wrap its `createDriver` with a driver whose `executeQuery` pushes `compiledQuery.sql` to `capturedSql` before delegating (`tests/helpers/PGliteDialect.ts` exposes `PGliteDriver`; subclass it in the test file with a ten-line override). The test then constructs `new KyselyAdapter(new Kysely({ dialect: capturingDialect() }), { dialect: "postgres" })` over the same PGlite client as `db`.

Pin the scalar path too, inside `describe("association scalars on real SQL")`:

```ts
  test("a count scalar compares as int64 and decodes to a number", async () => {
    const rows = await PaymentMethod.on(adapter)
      .select((pm) => ({ n: pm.charges.count() }))
      .order((pm) => pm.id)
      .all();
    expect(rows.map((r) => r.n)).toEqual([2, 0, 1, 0]);
    expect(rows.every((r) => typeof r.n === "number")).toBe(true);
  });
```

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/integration/kysely.test.ts -t "declared kind"`
Expected: FAIL on the SQL assertions (no casts emitted).

- [ ] **Step 3: The cast**

In `kysely.ts`, one helper used by both sites:

```ts
  /** An aggregate expression cast to its declared kind where the dialect's
   * natural result differs from it: count, sum, and avg always; min and
   * max never (their kind is the operand's own). The type name comes from
   * the dialect's closed table. */
  private aggregateExpression(
    eb: ExpressionBuilder<any, any>,
    agg: { readonly agg: Query.Aggregate.Verb; readonly operand?: Query.LocalOperand; readonly kind?: Column.Kind },
  ): Expression<any> {
    const bare =
      agg.operand === undefined
        ? eb.fn.countAll()
        : (eb.fn as any)[agg.agg](this.compileOperand(eb, agg.operand));
    if (agg.agg === "min" || agg.agg === "max" || agg.kind === undefined) return bare;
    const type = this.typeNames[agg.kind];
    if (type === undefined) return bare;
    return sql`${bare}::${sql.raw(type)}`;
  }
```

where `typeNames` is the per-dialect table: `postgresTypes` as is, and a `sqliteTypes`/`mysqlTypes` table with `int64: "bigint"`, `float64: "double"` (MySQL: `cast(x as signed)`/`as double` differ in syntax; since no MySQL adapter is tested, emit `cast(${bare} as ${type})` for non-Postgres dialects with `signed` for int64 and `double` for float64, and leave a comment that the names are untested outside Postgres). `group` uses `this.aggregateExpression(eb, agg)` for the select list and for `having`; `compileScalar`'s aggregate branch uses it too (`select.agg === "count"` goes through the same path since `operand` is absent).

- [ ] **Step 4: Delete `normalizeAgg`**

In `lower-scalar-aggregates.ts`, `spliced` compares `raw` directly: `evaluate(raw, condition.value, { column: Column.ofKind(shape.agg.kind ?? "int64") })` (import `Column`); `groupValues` keeps `row["value"]`. Replace the caveat comment with: "Both sides are wire forms of the aggregate's declared kind (the adapter casts), so no normalization is needed." Find the test that pinned the old caveat (`grep -rn "caveat\|normalizeAgg" tests docs/implemented`) and replace it with one asserting the splice compares through the declared kind's column: mount a plugin inside the stack that rewrites group results' `value` to text (`{ ...row, value: String(row.value) }`), then `where((pm) => pm.charges.sum((c) => c.amount).gte(150))` on the lowered FakeAdapter still selects id 1 only, because `"150"` compares as int64 through `Column.ofKind("int64")`.

- [ ] **Step 5: Typecheck and run everything**

Run: `pnpm typecheck && pnpm test`
Expected: clean and green.

- [ ] **Step 6: Stop for the user to commit**

---

### Task 6: Group keys by position, derived keys and aggregates

**Files:**
- Modify: `src/model/Relation.ts` (`resolveGroupPick`, `grouped().aggregate().all`, `GroupPick`/`SomeGroupableRef`, `AggRefs`, `NumericRef`/`OrderedColumnRef` picks, `aggRefsFor`, `wholeAggregate`, `resolveAggregatePick` refusal by name)
- Modify: `src/adapters/kysely.ts` (`group` selects `$g:<i>`)
- Modify: `tests/helpers/FakeAdapter.ts` (`group`)
- Modify: `src/plugins/lower-scalar-aggregates.ts` (`groupValues` reads `$g:0`)
- Modify: `src/plugins/translate-driver-dates.ts` (group keys through aliases)
- Modify: `src/model/Record.ts` (`aggregateCall`/lazy path refusal message for a derived pick)
- Test: `tests/runtime/derived-positions.test.ts`, `tests/runtime/aggregate.test.ts`, `tests/integration/kysely.test.ts`, `tests/runtime/driver-dates.test.ts` (or wherever translate-driver-dates group keys are tested: `grep -rln "translateDriverDates" tests`)

**Interfaces:**
- Produces: every adapter's `group` returns rows `{ "$g:0": ..., "$g:1": ..., <alias>: ... }`; `Query.Group.keys` may hold derived operands; `GroupAggregate.operand` may be derived.

- [ ] **Step 1: Write the failing tests**

Append to `tests/runtime/derived-positions.test.ts`:

```ts
describe("applying a definition: group keys and aggregates", () => {
  test("a derived key buckets by the derived value and decodes through the output column", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge] });
    const groups = await Charge.on(fake)
      .groupBy((c) => twice(c.amount, { by: 2 }))
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect([...groups.keys()].sort()).toEqual([50, 100, 200]);
    expect(groups.get(200)).toEqual({ n: 1 });
    const query = (fake.calls.at(-1) as { query: Query.Group }).query;
    expect(json(query.keys)).toEqual([twiceNode({ column: "amount" }, 2)]);
  });

  test("every key comes back under its positional alias; the pick shape reshapes", async () => {
    const fake = new FakeAdapter(seed(), { models: [PaymentMethod] });
    const byTuple = await PaymentMethod.on(fake)
      .groupBy((pm) => [pm.kind, twice(pm.chargesCount, { by: 1 })])
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(byTuple.get(["card", 10])).toEqual({ n: 1 });
    const byObject = await PaymentMethod.on(fake)
      .groupBy((pm) => ({ k: pm.kind, c: twice(pm.chargesCount, { by: 1 }) }))
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(byObject.get({ k: "bank", c: 7 })).toEqual({ n: 1 });
    // the adapter's rows carry $g:<i>, never a column name
    const rows = await fake.group((fake.calls.at(-1) as { query: Query.Group }).query);
    expect(Object.keys(rows[0]!).sort()).toEqual(["$g:0", "$g:1", "n"]);
  });

  test("a NULL derived key groups the null rows together", async () => {
    const fake = new FakeAdapter(
      { ...seed(), charges: [...seed().charges!, { id: 9, payment_method_id: 1, amount: null }] },
      { models: [Charge] },
    );
    const groups = await Charge.on(fake)
      .groupBy((c) => twice(c.amount, { by: 2 }))
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(groups.get(null)).toEqual({ n: 1 });
  });

  test("aggregates over a derivation carry the declared kind and fold the derived value", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge] });
    const groups = await Charge.on(fake)
      .groupBy((c) => c.paymentMethodId)
      .aggregate((g) => ({
        total: g.sum((c) => twice(c.amount, { by: 2 })),
        top: g.max((c) => twice(c.amount, { by: 2 })),
      }))
      .having((g) => g.sum((c) => twice(c.amount, { by: 2 })).gt(100))
      .all();
    expect(groups.get(1)).toEqual({ total: 300, top: 200 });
    expect(groups.get(3)).toBeUndefined();
    const query = (fake.calls.at(-1) as { query: Query.Group }).query;
    expect(json(query.aggregates)).toEqual({
      total: { agg: "sum", operand: twiceNode({ column: "amount" }, 2), kind: "int64" },
      top: { agg: "max", operand: twiceNode({ column: "amount" }, 2), kind: "int64" },
    });
    expect(await Charge.on(fake).sum((c) => twice(c.amount, { by: 2 }))).toBe(350);
  });

  test("a scalar-rooted derived ref is refused as a group key and an aggregate pick", () => {
    expect(() =>
      PaymentMethod.groupBy((pm) => twice(pm.charges.count(), { by: 2 }) as never),
    ).toThrow(/group keys are own column references or derivations over them/);
    expect(() =>
      PaymentMethod.groupBy((pm) => pm.kind).aggregate((g) => ({
        x: g.sum((pm) => twice(pm.charges.count(), { by: 2 }) as never),
      })),
    ).toThrow(/sum on model PaymentMethod must pick a column reference or a derivation over one/);
  });

  test("the buckets form keys by the derived value through the matcher", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge] });
    const buckets = await Charge.on(fake).groupBy((c) => twice(c.amount, { by: 2 })).all();
    expect([...buckets.keys()].sort()).toEqual([50, 100, 200]);
    expect(buckets.get(200)!.map((c) => c.id)).toEqual([1]);
    const opaqueKey = Derivation.define("test.opaqueKey", Column.Int32)<
      Record<string, never>
    >().output(Column.Int32);
    await expect(Charge.on(fake).groupBy((c) => opaqueKey(c.amount)).all()).rejects.toThrow(
      /groupBy on model Charge: the derivation "test\.opaqueKey" has no in-memory semantics/,
    );
  });

  test("a record handle with a derived pick is never served and runs the lazy query", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const pm = (await PaymentMethod.on(fake).find(1))!;
    const calls = fake.calls.length;
    expect(await (pm.charges as any).sum((c: any) => twice(c.amount, { by: 2 }))).toBe(300);
    expect(fake.calls.length).toBe(calls + 1);
  });

  test("an aggregate preload refuses a derived pick by name", () => {
    expect(() =>
      PaymentMethod.includes({
        charges: Preload.aggregate(Charge, (p) => p.sum((c: any) => twice(c.amount, { by: 2 }))),
      } as never),
    ).toThrow(/preloaded sum on "charges" of PaymentMethod: a derived pick cannot be served/);
  });
});
```

Add to `tests/integration/kysely.test.ts` a `describe("derived positions on real SQL")` using the same `twice` (import it from the runtime test file, or redefine privately with the same name and shape) with: the derived key test and the aggregates-over-derivation test above, run against `adapter`, with the same expectations.

For Review Focus 5, add to the translate-driver-dates test file a group-key case if one is missing: a Date-minting FakeAdapter wrapped with the plugin, `groupBy((m) => m.createdAt).aggregate(...)`, asserting the key is a `Temporal.Instant` after the alias change.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/runtime/derived-positions.test.ts -t "group"`
Expected: FAIL (`groupBy` refuses the derived ref; aggregate picks refuse it).

- [ ] **Step 3: The builder**

`ResolvedGroupPick.entries[]` becomes `{ alias: string | undefined; operand: Query.LocalOperand; decode: (raw: unknown) => unknown; prop: string | undefined }`; `resolveGroupPick`'s `entry`:

```ts
  const entry = (ref: any, alias: string | undefined) => {
    if (ref !== null && typeof ref === "object" && operandSym in ref && !(scalarSym in ref)) {
      const output = ref[refSchemaSym] as Column.Any;
      return {
        alias,
        operand: ref[operandSym] as Query.LocalOperand,
        decode: (raw: unknown) => (raw === null || raw === undefined ? null : Column.decode(output, raw)),
        prop: undefined,
      };
    }
    if (ref === null || typeof ref !== "object" || !(columnSym in ref))
      throw new Error(
        `groupBy on model ${Reflect_.of(model).name}: group keys are own column ` +
          `references or derivations over them (association members and ` +
          `scalars cannot key a group).`,
      );
    const prop = ref[propSym] as string;
    return { alias, operand: { column: ref[columnSym] as string }, decode: columnDecoder(model, prop), prop };
  };
```

`grouped().all()` (the buckets form) reads `record[e.prop]` for column entries and, for a derived entry, evaluates the operand over the record's wire row, `Lower.operandOver(adapter, e.operand, Reflect_.rowOf(record), table)` then `e.decode` (the path derived preload serving already takes over loaded records), after `Lower.assertEvaluable(adapter, e.operand, \`groupBy on model ${name}\`)` so an opaque derivation is refused by name before any row loads. `Lower.operandOver` and `assertEvaluable` are written in this task, in `Lower.ts`, exactly as Task 7 Step 4 shows them; Task 7 then reuses them. `aggregate().all()` reads `row[\`$g:${i}\`]` and decodes through `e.decode`. The alias-collision check compares against `$g:` prefixed aliases (an aggregate alias starting with `$g:` is refused by name; column-name collisions no longer exist).

Picks: `aggRefsFor.pickColumn` accepts a column-rooted derived ref: returns `{ operand, kind, prop?, schema }` where a derived ref gives `operand = ref[operandSym]`, `kind = ref[refKindSym]`, `schema = ref[refSchemaSym]`; a scalar-rooted one (`scalarSym in ref`) is refused with `${verb} on model ${name} must pick a column reference or a derivation over one (association scalars cannot aggregate).` `make` takes the operand and the schema for min/max encoding. `pluralAggregates.pickColumn` does the same over the target. `decodeAggregate` for min/max over a derived operand decodes through `Derived.outputOf(node)` of the outermost node: add a branch before `columnDecoder`: `if (agg.operand !== undefined && "derived" in agg.operand) { const output = Derived.outputOf(agg.operand.derived); return output === undefined ? raw : Column.decode(output, raw); }`.

`resolveAggregatePick` (aggregate preloads and handles) returns `{ operand, kind, prop?, column? }`: a column pick as today, a column-rooted derived pick with `operand = ref[operandSym]`, `kind = ref[refKindSym]`, and no `prop`. Its callers diverge. `resolveAggregates` (the preload resolver) refuses a derived pick: `${what}: a derived pick cannot be served; an aggregate preload's served overload is keyed on a column name (derived-values.md). Compute it on a relation instead: Target.on(adapter).where(...).sum(...).` The handle verb (`aggregateCall` in Record.ts) skips the served lookup when `picked.prop` is undefined (no serve key can match, no served branch can fold) and goes straight to `lazyValue`, whose `lazyAggregate` builds the group spec from `picked.operand` and `Query.Aggregate.kindOf(agg, picked.kind)`.

Types: `SomeGroupableRef = { eq(value: never): unknown; readonly [scalarSym]?: never; readonly [jsonGateSym]?: never }` (drops the derived exclusion); `NumericRef = (RefOf<number> | DerivedRef<number, "column", any>) & { readonly [jsonRefSym]?: never }`; `OrderedColumnRef<V>` gains `| DerivedRef<NonNullable<V>, "column", any>` in its non-json arm. `SomeColumnRef` and `ColumnPick` keep `[derivedSym]?: never` (the preload exclusion).

- [ ] **Step 4: The executors**

`kysely.ts` `group`:

```ts
    let qb = this.raw.selectFrom(query.table).select((eb) => [
      ...query.keys.map((key, index) => this.compileOperand(eb, key).as(`$g:${index}`)),
      ...Object.entries(query.aggregates).map(([alias, agg]) => this.aggregateExpression(eb, agg).as(alias)),
    ]);
    qb = this.withConditions(qb, query.conditions);
    if (query.keys.length > 0)
      qb = qb.groupBy((eb) => query.keys.map((key) => this.compileOperand(eb, key)));
```

(`compileOperand(...).as(...)` needs the `as any` cast slice 1 used for the scalar select; `groupBy` with a callback returning expressions is supported in 0.29; if the installed version rejects it, pass `query.keys.map((key) => this.compileOperand(expressionBuilder(), key))`.)

`FakeAdapter.group`: the row key becomes `JSON.stringify(query.keys.map((key, i) => normalize(parsedIfJson(matcher.operand(key, row, query.table)))))` with `jsonKey[i]` read through `matcher.operandKind(key, query.table) === "json"`; the output row sets `row[\`$g:${i}\`]` to the first group row's evaluated key; `aggregate` reads values through `matcher.operand(agg.operand, row, query.table)` instead of `row[column]`, and min/max order by `matcher.operandKind(agg.operand, query.table)`.

`lower-scalar-aggregates.groupValues` reads `row["$g:0"]`. `translate-driver-dates`'s group branch walks keys: for each `query.keys[i]`, the kind is `Column.info(cls.columns[prop]).kind` for a bare column (map the column name back through `columnsFor`) or `node.kind` for a derived key, and the value under `$g:${i}` converts when the kind is one of the four; aggregates are skipped as before. Write it as a small `walkGroup(rows, modelName, keys)` beside `walk`.

`Record.ts`'s lazy aggregate (`spec: Query.GroupAggregate`) is unchanged (its pick is already refused when derived).

- [ ] **Step 5: Typecheck and run everything**

Run: `pnpm typecheck && pnpm test`
Expected: clean and green. Existing group tests that read adapter rows by column name (`grep -rn "lastGroup\|\.group(" tests/runtime/aggregate.test.ts`) move to `$g:<i>`.

- [ ] **Step 6: Stop for the user to commit**

---

### Task 7: Scalars: inside the select, over an aggregate, and the plugin fold

**Files:**
- Modify: `src/model/Relation.ts` (`pathRef`'s terminal, `declaredPathSym` deleted, `scalarRef` kind/schema symbols, `decodeScalar`, `resolveProjectionEntry` stays for Task 7)
- Modify: `src/query/Lower.ts` (`operandOver`)
- Modify: `src/plugins/lower-scalar-aggregates.ts` (`scalarOf` accepts derived-over-scalar; `spliced` and `projectedPlan` fold through `Lower.operandOver`)
- Modify: `tests/runtime/declaration-order.test.ts` (the path test flips from refusal to lowering)
- Test: `tests/runtime/derived-positions.test.ts`, `tests/integration/kysely.test.ts`, `tests/runtime/scalar.test.ts`

**Interfaces:**
- Produces:

```ts
// src/query/Lower.ts
/** One operand's value over a fetched row, through the adapter's matcher extension: the seam the client-side plugins evaluate derived operands with. Refuses an opaque derivation by name BEFORE any round trip when called with `probe: true`. */
export const operandOver: (adapter: Adapter, operand: Query.StatementOperand, row: Adapter.Row, table: string) => unknown;
export const assertEvaluable: (adapter: Adapter, operand: Query.StatementOperand, what: string) => void;
```

- [ ] **Step 1: Write the failing tests**

Append to `tests/runtime/derived-positions.test.ts`:

```ts
describe("applying a definition: scalars", () => {
  test("through a singular path the derivation pushes inside the select", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const rows = await Charge.on(fake)
      .where((c) => twice(c.paymentMethod.chargesCount, { by: 2 }).gte(20))
      .order((c) => c.id)
      .all();
    expect(rows.map((c) => c.id)).toEqual([1, 2]);
    const condition = json((fake.calls.at(-1) as { query: Query.Select }).query.conditions[0]);
    expect(condition).toMatchObject({
      operand: {
        scalar: {
          table: "payment_methods",
          select: { operand: twiceNode({ column: "charges_count" }, 2) },
        },
      },
      op: "gte",
      value: 20,
    });
  });

  test("a declaration-ordered column through a path orders and compares by position", async () => {
    class OrderedPaymentMethod extends Model.define("OrderedPaymentMethod", "payment_methods", {
      id: Column.Int32,
      kind: Column.Literal("card", "bank").pipe(Column.declarationOrder),
    }).base() {}
    class OrderedCharge extends Model.define("OrderedCharge", "charges", {
      id: Column.Int32,
      paymentMethodId: Column.Int32.pipe(Column.tag("OrderedPaymentMethod.id")),
      amount: Column.Int32,
    }).base() {
      paymentMethod = Association.belongsTo(OrderedPaymentMethod);
    }
    const fake = new FakeAdapter(seed(), { models: [OrderedCharge, OrderedPaymentMethod] });
    const ordered = await OrderedCharge.on(fake)
      .order((c) => c.paymentMethod.kind, "desc")
      .order((c) => c.id)
      .all();
    expect(ordered.map((c) => c.id)).toEqual([3, 1, 2]); // bank (3) before card (1, 2)
    const after = await OrderedCharge.on(fake).where((c) => c.paymentMethod.kind.gt("card")).all();
    expect(after.map((c) => c.id)).toEqual([3]);
  });

  test("an aggregate over a derivation inside a plural pick", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const rows = await PaymentMethod.on(fake)
      .where((pm) => pm.charges.sum((c) => twice(c.amount, { by: 2 })).gte(300))
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1]);
    const scalar = json((fake.calls.at(-1) as { query: Query.Select }).query.conditions[0]) as any;
    expect(scalar.operand.scalar.select).toEqual({
      agg: "sum",
      operand: twiceNode({ column: "amount" }, 2),
      kind: "int64",
    });
  });

  test("a derivation over an aggregate scalar wraps it, compares against own columns, and orders", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const rows = await PaymentMethod.on(fake)
      .where((pm) => twice(pm.charges.count(), { by: 10 }).gte(pm.chargesCount))
      .order((pm) => twice(pm.charges.count(), { by: -1 }))
      .order((pm) => pm.id)
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1, 3, 2, 4]);
    const condition = json((fake.calls.at(-1) as { query: Query.Select }).query.conditions[0]) as any;
    expect(condition.operand.derived.of.scalar.select).toEqual({ agg: "count", kind: "int64" });
    expect(condition).toMatchObject({ op: "gte", outerColumn: "charges_count", outerTable: "payment_methods" });
  });

  test("a scalar-rooted derived ref keeps the column refusal for a derived column input", () => {
    expect(() =>
      Charge.where((c) => twice(c.amount, { by: 2 }).gt(c.id as never)),
    ).toThrow(/Comparing two columns of the same builder isn't supported/);
  });

  test("the scalar plugin folds a derivation over the group value and refuses an opaque one by name", async () => {
    const lowered = new FakeAdapter(seed(), {
      models: [Charge, PaymentMethod],
      capabilities: { scalarSubqueries: false },
      plugins: [lowerScalarAggregates()],
    });
    const rows = await PaymentMethod.on(lowered)
      .where((pm) => twice(pm.charges.count(), { by: 10 }).gte(20))
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1]);
    const upper = Derivation.define("test.tenfold", Column.Int64)<Record<string, never>>().output(Column.Int64);
    await expect(
      PaymentMethod.on(lowered).where((pm) => upper(pm.charges.count()).gte(2)).all(),
    ).rejects.toThrow(/lower-scalar-aggregates: the derivation "test\.tenfold" has no in-memory semantics/);
    expect(lowered.calls.filter((c) => c.method === "group")).toHaveLength(1);
  });
});
```

(Import `Association` and `lowerScalarAggregates`.) Add PGlite twins for the first, third, and fourth tests to the integration describe. Update `tests/runtime/declaration-order.test.ts`'s "through a singular path" test: it now expects the lowering (order `[3, 1, 2]` descending, `gt("card")` giving `[3]`) and that `eq` still compares by value; drop the refusal assertions.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/runtime/derived-positions.test.ts -t "scalars"`
Expected: FAIL (path refusal still fires; the plugin refuses the derived-over-scalar).

- [ ] **Step 3: The builder**

`pathRef`'s terminal passes no `declaredRefusal`; instead, when `declaredOrder(target, prop)` is defined, it applies `among` inside: the select becomes `{ operand: Derived.node(Derived.among, { list }, { column }, kind, Column.Int32, what) }` for the ref's `[refKindSym]`/ordering positions. To keep `eq`/`in` by value while `gt`/`lt`/`order` go by position, build the scalar ref over the bare select and hand `scalarRef` the `positional` argument `operatorsFor` already understands (`literals`, `operand: () => ({ scalar: { ...node, select: { operand: amongNode } } })`, `what`, `prop`). Add one symbol beside `operandSym`, `const positionalSym = Symbol("orm.ref.positional")`, carried by any ref built with a `positional` argument (column refs today, path scalar refs now) and holding `positional.operand`; `orderEntryOf` reads it first, before `operandSym`, so both the own-column and the path forms order by position through one check, and the `orderedOperand` call in the column branch goes away. Delete `declaredPathSym`. `scalarRef` itself: replace `cmp` with `operatorsFor({ scalar: node }, schema, classifyOuter, positional)` so the two builders share the block (the scalar's `in`/`like` members follow the same rules as a column's).

`decodeScalar`: the two "later adoption step" throws become decodes through `Derived.outputOf`: for a derived singular select, `Column.decode(Derived.outputOf(select.operand.derived)!, raw)`; for min/max over a derived operand, the same through the operand's outermost node.

- [ ] **Step 4: `Lower.operandOver` and the plugin**

In `Lower.ts` (written in Task 6 for the buckets form; the full reference):

```ts
  /** A derivation the adapter's matcher cannot evaluate: no `evaluate`,
   * no override, no built-in. Client-side plugins ask BEFORE any round
   * trip, so an opaque derivation is refused by name at statement entry. */
  export const assertEvaluable = (
    adapter: Adapter,
    operand: Query.StatementOperand,
    what: string,
  ): void => {
    const matcher = Matcher.create(adapter.matcher);
    Query.Operand.fold<void>(operand, {
      column: () => undefined,
      scalar: () => undefined,
      derived: (_inner, node) => {
        if (!matcher.evaluable(node))
          throw new Error(
            `${what}: the derivation "${node.name}" has no in-memory semantics ` +
              `here (no evaluate, no override), so it cannot be computed ` +
              `client-side. Execute through an adapter that binds it.`,
          );
      },
    });
  };

  /** One operand's value over a fetched row through the adapter's matcher:
   * what the client-side plugins project and compare with. */
  export const operandOver = (
    adapter: Adapter,
    operand: Query.StatementOperand,
    row: Adapter.Row,
    table: string,
  ): unknown => Matcher.create(adapter.matcher).operand(operand, row, table);
```

`Matcher.Instance` gains `evaluable(node: Query.Derived<unknown>): boolean`, which is `derivationEvaluator(node) !== undefined` exposed (the by-name resolution `supports` already runs per node). `Lower.ts` imports `Matcher` as a value; `Matcher.ts` does not import `Lower`, so there is no cycle.

`lower-scalar-aggregates.ts`: `scalarOf` returns the leaf scalar for any operand (`Query.Operand.leaf`), and `spliced`/`projectedPlan` compute each group's value as `Lower.operandOver(adapter, Query.Operand.replaceLeaf(condition.operand, { column: "value" }), row, scalar.table)` over the group row (`row` is `{ "$g:0": key, value: raw }`), after `Lower.assertEvaluable(adapter, operand, PREFIX)` in `validate` (which needs the adapter: thread `context.adapter` into `validate`). The plugin's `execute` gets `context.adapter` already.

- [ ] **Step 5: Typecheck and run everything**

Run: `pnpm typecheck && pnpm test`
Expected: clean and green.

- [ ] **Step 6: Stop for the user to commit**

---

### Task 8: Projection entries and the lower-projection cure

**Files:**
- Modify: `src/model/Relation.ts` (`resolveProjectionEntry`, `ProjectionPick`, `ProjectedValue`, `pluck`'s pick type)
- Modify: `src/model/Define.ts` (the static `select`/`pluck` pick types mirror Relation's)
- Modify: `src/plugins/lower-projection.ts`
- Test: `tests/runtime/derived-positions.test.ts`, `tests/runtime/projection-plugins.test.ts`, `tests/integration/kysely.test.ts`, `tests/types/projection.test-d.ts` (or the file that pins `ProjectedRow`)

- [ ] **Step 1: Write the failing tests**

Append to `tests/runtime/derived-positions.test.ts`:

```ts
describe("applying a definition: projection", () => {
  test("select and pluck decode a derived entry through its output column; distinct dedupes", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const rows = await Charge.on(fake)
      .select((c) => ({ id: c.id, twice: twice(c.amount, { by: 2 }), n: twice(c.paymentMethod.chargesCount, { by: 1 }) }))
      .order((c) => c.id)
      .all();
    expect(rows).toEqual([
      { id: 1, twice: 200, n: 10 },
      { id: 2, twice: 100, n: 10 },
      { id: 3, twice: 50, n: 2 },
    ]);
    expect(await Charge.on(fake).pluck((c) => twice(c.paymentMethodId, { by: 1 }))).toEqual([1, 1, 3]);
    const distinct = await Charge.on(fake)
      .select((c) => ({ pm: twice(c.paymentMethodId, { by: 1 }) }))
      .distinct()
      .all();
    expect(distinct.map((r) => r.pm).sort()).toEqual([1, 3]);
  });

  test("lower-projection evaluates a column-rooted derived entry in memory and refuses an opaque one first", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge], plugins: [lowerProjection()] });
    const rows = await Charge.on(fake)
      .select((c) => ({ twice: twice(c.amount, { by: 2 }) }))
      .order((c) => c.id)
      .all();
    expect(rows.map((r) => r.twice)).toEqual([200, 100, 50]);
    const upper = Derivation.define("test.id", Column.Int32)<Record<string, never>>().output(Column.Int32);
    const before = fake.calls.length;
    await expect(Charge.on(fake).select((c) => ({ x: upper(c.amount) })).all()).rejects.toThrow(
      /lower-projection: the derivation "test\.id" has no in-memory semantics/,
    );
    expect(fake.calls.length).toBe(before);
  });
});
```

(Import `lowerProjection`.) Add the PGlite twin of the first test to the integration describe. In the projection type test file, pin `ProjectedRow` for a derived entry: `expectTypeOf(rows[0]!.twice).toEqualTypeOf<number | null>()` on a `select` with `twice(c.amount, { by: 2 })`.

- [ ] **Step 2: Run to verify failure**

Run: `npx vitest run tests/runtime/derived-positions.test.ts -t "projection"`
Expected: FAIL (`select` refuses the derived ref).

- [ ] **Step 3: The builder and the plugin**

`resolveProjectionEntry`: a ref with `operandSym` (checked first) becomes `{ key, value: ref[operandSym], decode: (raw) => raw === null || raw === undefined ? null : Column.decode(ref[refSchemaSym], raw) }`. `ProjectionPick`'s value union and `pluck`'s `E` gain `SomeDerivedRef`; `ProjectedValue` reads a derived entry's `refValue` phantom (already `V | null`) before the scalar arm, so no new arm is needed if `RefValueOf` resolves first; check the type test. `Define.ts` mirrors the pick types.

`lower-projection.ts`: entries are classified before the round trip: a bare column reads `row[column]`; a column-rooted derived entry is checked with `Lower.assertEvaluable(context.adapter, entry.value, "lower-projection")` and later evaluated with `Lower.operandOver(context.adapter, entry.value, row, query.table)`; a scalar-rooted entry keeps the existing scalar refusal. The plugin's `execute` signature gains the `context` parameter (the lower-scalar-aggregates precedent).

- [ ] **Step 4: Typecheck and run everything**

Run: `pnpm typecheck && pnpm test`
Expected: clean and green.

- [ ] **Step 5: Stop for the user to commit**

---

### Task 9: The as-built record and the independent review

**Files:**
- Modify: `docs/designing/derived-values.md` ("As built, slice 2" after "As built, slice 1"; the "Deliberately not doing" list; the contract's `Evaluator` sentence)
- Modify: `docs/designing/json.md` (as-built slice 2 note: `Json.at` is pending, `at.output(...)`)
- Modify: `docs/implemented/plugins.md` (the binding's compile receives the kind; `Lower.operandOver` as the plugins' evaluation seam)
- Modify: `docs/designing/plugin-matcher.md` (the context change landed)
- Check: `docs/designing/annotations.md` (the revisit note already records the buckets-form hand-off; update its "slice 2" facts only if a ruling changed them)

- [ ] **Step 1: Record the deviations**

Append to `derived-values.md` after "As built, slice 1":

```markdown
## As built, slice 2 (2026-10-11)

Applying definitions, aggregate kinds and casts, positional group keys,
derived group keys and aggregates, scalar selects through paths and
aggregates over derivations, derived-over-aggregate comparisons, projection
entries, the two plugin cures, and the matcher's column context. Not yet:
json subtree extraction, the type-level `min`/`max` refusal for
declaration-ordered columns, aggregate preloads and handles over a derived
pick (refused by name), `Plugin.matcher`.

- **The evaluator receives the output column** as its third argument and
  the binding's compile the output kind as its second: an output applied
  at the use is in neither the args nor the definition, `at`'s cast needs
  it on both sides, and an adapter's vocabulary is kinds where an
  author's is columns.
- **Kind brands on every column's value type** (`orm/<kind>`, read by
  `Column.KindOf<V>`) give the application its compile-time input check;
  `Untagged` strips them at every value door as it strips tags, so record
  fields show the brand and nothing else does.
- **`Json.at` is a pending definition**; the typed-path sugar is its
  typed application, `Json.at.output(Column.Int32)(r.data, { path })` the
  plain one. `Derivation.pending(definition)` is how core wraps a
  definition object from `query/Derived.ts`.
- **Refs carry their kind, schema, and outer-reference classifier under
  symbols** (`refKindSym`, `refSchemaSym`, `outerRefSym`), which is what
  lets an application inherit its input's root and rules without
  re-deriving them.
- **`Column.ofKind`** names the canonical column per kind, used where only
  a kind is known: aggregate results, rehydrated nodes, the matcher's
  context.
- **The buckets form** (`groupBy(...).all()`) keys a derived entry by
  evaluating it over each loaded record's wire row through the matcher,
  the path derived preload serving already takes; an opaque derivation is
  refused by name before any row loads. It moves onto a Select-level
  annotation arm when one exists (annotations.md, revisit note
  2026-10-11), which lifts that restriction.
- **Record handle verbs with a derived pick are never served**: they skip
  the serving lookup and run the lazy query. Only `Preload.aggregate`
  refuses a derived pick, because its served overload is a type-level
  promise keyed on a column name.
```

Record anything else the ledger's `Ruling:` lines say, in the same list. Update the contract section's evaluator sentence to mention the third argument. In `json.md`'s "As built, slice 2", add the pending-definition note. In `plugins.md`, one sentence each for the compile signature and `Lower.operandOver`. In `plugin-matcher.md`, mark the context change as landed.

- [ ] **Step 2: Full-diff review**

Run `/code-review` over the working-tree diff against the commit the user made before Task 1. Fix Critical and Important findings test-first; ledger the rest.

- [ ] **Step 3: Typecheck and run everything one last time**

Run: `pnpm typecheck && pnpm test`
Expected: clean and green.

- [ ] **Step 4: Stop for the user to commit**
