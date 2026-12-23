# Association scalars: implementation design

Status: **BUILT 2026-07-10** (IR, capability, matcher, kysely +
FakeAdapter, `every`, aggregate/path surfaces — implementation record:
implementation-plan.md "Association scalars + `every`"). One deliberate
deviation from the emission sketch below: the chain is built
TARGET-ROOTED (`stepLevels`/`buildScalar` in Relation.ts), NOT by
peeling `existsRef`'s correlated emission — that chain roots at the
first hop, and an aggregate over join rows would double-count on
fan-out; the shared-routing refactor was dropped rather than shared
wrongly. Also: no `prop` field landed on the IR (errors name the
table); the matcher's scalar-arm outer refs resolve from the CURRENT
frame (a scalar compares against the scope it sits in); the path depth
cap is 4; the aggregate fold mirrors FakeAdapter's group fold semantics
without sharing its code. Follow-on shipped the same day: [aggregate
preloads](aggregate-preloads.md) reuse this emission verbatim as
`aggregate` include nodes (a scalar correlated to the parent table,
batched per level).

Original design (2026-07-09) follows. This doc turns
[joins.md](../partially-implemented/joins.md)'s "The primitive: association scalars" sketch — plus
its two read surfaces (ordering by association values; aggregate filters)
— into an implementation-ready design against the machinery that now
exists: the `whereRefs` scope-token discipline and `existsRef` routing
(correlated-subqueries.md, shipped 2026-07-06), the matcher's scope-stack
evaluation, `Lower`'s gate-vs-pick capability split, and
[projection.md](projection.md)'s entry-codec table. First principles,
worked examples, and the "no joins verb" rationale live in joins.md and
are not restated; where this doc decides something joins.md left open,
it says so.

Scope: the `Scalar` IR kind and its **read** positions — a condition
operand and an order entry. The **output** positions (projection
entries, `annotate`) are projection.md's; they consume this IR unchanged
and are only referenced here. `every` is independent sugar over shipped
IR (joins.md) and is not part of this design beyond sequencing.

Examples reuse joins.md's generic cast: `SomeModel` (table `some_models`,
columns `kind`/`value`/`threshold`) with `things = hasMany(Thing)`
(columns `kind`/`value`), `detail = hasOne(Detail)`,
`parent = belongsTo(Parent)` where `Parent.owner = belongsTo(Owner)`,
and `targets = hasMany(Target)` through `Link`.

## IR (final)

As sketched in joins.md, confirmed with one addition (`prop`, for the
matcher's loud singular error and remote decode) — plain JSON throughout:

```ts
export type Scalar = {
  /** Target model name — decode/validation across HTTP, like Exists. */
  readonly model: string;
  readonly table: string;
  readonly select:
    | { readonly column: string }                        // singular paths only
    | { readonly agg: "count" }                          // count(*)
    | { readonly agg: "max" | "min" | "sum" | "avg"; readonly column: string };
  /** Ordinary conditions. Correlation rides outerColumn/outerTable
   * conditions exactly as in Exists — the routing predicate is always one
   * of these (a scalar is correlated by construction). Through paths chain
   * one `exists` per hop in here (the correlated through emission
   * verbatim, never `Subquery` — its contract forbids outer refs). */
  readonly conditions: readonly Condition[];
};

// Condition gains two arms (beside column/subquery/exists/native):
| { readonly scalar: Scalar; readonly op: Op; readonly value: unknown }
| { readonly scalar: Scalar; readonly op: Op;
    readonly outerColumn: string; readonly outerTable: string }

// OrderEntry becomes a union:
| { readonly column: string; readonly direction: "asc" | "desc" }
| { readonly scalar: Scalar; readonly direction: "asc" | "desc" }
```

Decisions locked here:

- **No `distinct` field.** The aggregate runs over *target* rows reached
  through `exists` hops — `EXISTS` never multiplies, so `targets.count()`
  is distinct-by-id by construction (joins.md). A distinct flag would be
  dead weight and an invitation to join-shaped thinking.
- **No aliases, no nesting in `select`.** Singular chains flatten into ONE
  scalar over the terminal table with synthesized `exists` hops linking
  the intermediate associations (joins.md's `m.parent.owner.name`
  example). `Scalar.select` stays non-recursive.
- **`op` reuses `Query.Op`.** `isNull` composes too
  (`{ scalar, op: "isNull", value: null }` — "has no detail row" /
  "sum over empty set"); builders normalize nothing special here since a
  scalar ref's `.eq(null)` has no IS NULL ambiguity to fix — see the
  surface section (comparisons take `NonNullable` values; null-testing is
  the explicit `isNull()`/`isNotNull()` pair, mirroring `AggRef`'s
  having discipline).
- **NULL semantics are SQL's, everywhere** (restating joins.md as the
  test obligation): empty set → `count` 0, others NULL; missing singular
  row → NULL; comparisons touching a NULL scalar are UNKNOWN. The
  eq-null-means-IS-NULL builder normalization applies to condition
  VALUES on columns, never to computed data.

## Capability: `scalarSubqueries` gates

A scalar's value varies per outer row — no literal to splice, no
client-side plan (same force as `exists`, and the same reason the flag is
NOT `correlatedSubqueries`: capability names enumerate the IR an adapter
accepts, and widening a deployed flag's meaning would silently break
honest forwarding adapters).

- `Lower.assertCapabilities` grows a third walker (`hasScalar`),
  descending `or`/`and`/`not`, `exists` conditions, `subquery`
  conditions, and both scalar arms' inner conditions — **and, new
  obligation, the statement's `order` entries and include-node
  conditions**. Today `assertCapabilities` receives conditions +
  includes only; the signature extends to take order entries (scalars are
  the first condition-like IR that can appear there). Scope bodies are
  ordinary builders, so a scalar condition can reach an include node
  through a scoped preload — the walker must cover it, like `hasExists`
  does.
- **The lower-uncorrelated-subqueries plugin's walkers must descend scalar conditions.** An
  uncorrelated `subquery` nested inside a scalar's conditions (an
  aggregate's `some()`-style filter, on an adapter that mounts
  `@pretty-good/orm/plugins/lower-uncorrelated-subqueries`) is context-free and lowers in place, exactly as
  inside `exists` — `hasSubquery`/`condition` in the plugin gain a
  scalar-arm branch when this ships. The scalar node itself passes
  through unlowered.
- Kysely and FakeAdapter declare the flag; an HTTP forwarder would too.
- Defined from birth to cover scalars in **every** position: condition,
  order entry, projection entry, `computed` (projection.md already
  states this; recorded here as the flag's contract).
- *(Update 2026-07-10: "no client-side plan" is now nuanced. The
  eq-routed aggregate shape DOES have one — decorrelate via one `group`
  round trip keyed by the routing FK and splice the qualifying outer ids
  as a literal `in` list; the outer statement, count and writes
  included, then runs natively. That cure is a planned PLUGIN
  (lower-scalar-aggregates), deliberately separate from the
  hydrate-and-filter correlated fallback — same gate, different plan;
  edges and sizing in [plugins.md](plugins.md) "Planned plugins". The
  gate itself is unchanged: absent both flag and plugin, core refuses.)*

## Surface: the extended refs

### Plural members: aggregates only

`ExistsRef<TI>` grows the aggregate family beside `some`/`none`:

```ts
export type PluralRef<TI> = {
  some(filter?: Scope.ExprFor<TI> | WhereBuild<TI>): WhereExpr;
  none(filter?: Scope.ExprFor<TI> | WhereBuild<TI>): WhereExpr;
  count(filter?: Scope.ExprFor<TI> | WhereBuild<TI>): ScalarRef<number>;
  sum(pick: (refs: WhereRefs<TI>) => RefOf<number>,
      filter?: Scope.ExprFor<TI> | WhereBuild<TI>): ScalarRef<number | null>;
  avg(/* same shape */): ScalarRef<number | null>;
  min<V extends string | number | Date | TemporalValues.Any | null>(
      pick: (refs: WhereRefs<TI>) => ColumnRef<V, any>,
      filter?: ...): ScalarRef<NonNullable<V> | null>;
  max(/* same shape */): ScalarRef<NonNullable<V> | null>;
};
```

- *Update 2026-12-23: `pluck(pick, filter?, { order?, distinct? })` joins
  the family, giving the target's values as an array
  ([array-columns.md](../partially-implemented/array-columns.md)). Without
  a filter the options can stand second.*
- The `filter` argument is `some`'s, verbatim — a target scope
  expression or a nested builder, resolved through
  `existsFilterConditions` with the same parent scope, so correlated
  refs inside an aggregate's filter classify (and refuse) identically.
- Picks are the house key-echo selector; `sum`/`avg` constrained
  numeric, `min`/`max` returning values from the column's domain —
  the `AggRefs` shapes reused verbatim.
- `count()` alone is `ScalarRef<number>` — never null (SQL: 0 over the
  empty set).
- A plural member's target *columns* remain a type error (no "the
  value" — joins.md). `WhereRefs`' mapped type gives plural members
  `PluralRef` and nothing else.

### `ScalarRef`: the comparison-and-order surface

```ts
declare const scalarBrand: unique symbol;
export type ScalarRef<T> = {
  readonly [scalarBrand]: true;         // required, not optional — see below
  readonly [aggValue]?: (value: T) => T; // invariance phantom, AggRef's trick
  eq(value: NonNullable<T> | RefOf<NonNullable<T>>): WhereExpr;
  neq(value: NonNullable<T> | RefOf<NonNullable<T>>): WhereExpr;
  gt(value: NonNullable<T> | RefOf<NonNullable<T>>): WhereExpr;
  gte(/* … */): WhereExpr;  lt(/* … */): WhereExpr;  lte(/* … */): WhereExpr;
  in(values: readonly NonNullable<T>[]): WhereExpr;
} & (null extends T ? { isNull(): WhereExpr; isNotNull(): WhereExpr } : {});
```

- Comparison args take `NonNullable<T>` (the `AggRef` discipline): a
  null scalar fails every comparison as SQL UNKNOWN; asking "is it
  null" is the explicit `isNull()` arm. `count`'s `T = number` never
  offers them.
- **Ref arguments invert the same-token rule.** A plain column op
  refuses a same-builder ref (no IR form). A scalar op *classifies* it
  as the useful case — from the subquery's viewpoint the builder's own
  column IS an enclosing-scope ref:

  | ref handed to a scalar comparison | emits |
  |---|---|
  | same token (the builder the scalar was built in) | second arm, `outerTable` = that builder's table |
  | parent token (one level out — a scalar built inside a `some()` builder, compared to the enclosing builder's column) | second arm, `outerTable` = parent's table (still one level out *from the ref's builder*; SQL scoping and the matcher stack both resolve through intermediate frames) |
  | anything else | refuse — correlation reaches exactly one level |

  Both accepted rows get the **shadow check extended to the new arm**:
  the referenced table must not appear anywhere in the scalar's own
  chain (target table + hop tables) — same silent-innermost-wins hazard,
  same refusal text pointing at the native anchor.
- **`scalarBrand` is required, not an optional phantom** — a `ScalarRef`
  is only ever produced by the library (a cast at the builder), so a
  required brand costs nothing and is what keeps scalar refs
  *assignable nowhere they don't belong* (a structural `SomeColumnRef`
  check alone would let one leak into `groupBy`).

### Singular paths: the target's columns, one proxy level

Singular members (belongsTo, hasOne, hasOneThrough) expose, beside
`some`/`none`: the target's column refs and the target's association
members, recursively —

```ts
SomeModel.where((m) => m.detail.createdAt.gte(t0));   // scalar condition
SomeModel.order((m) => m.parent.owner.name);          // scalar order entry
SomeModel.where((m) => m.parent.things.count().gte(3)); // plural at path end
```

- **Path grammar**: `(singular member)* → (target column | plural
  aggregate)`. Each singular step is one synthesized `exists` hop; the
  terminal column becomes `select: { column }`, a terminal plural
  aggregate becomes the aggregate select with the plural's routing as
  the innermost hop. Hops are synthesized, never user-written, so any
  depth is sound — but the TYPE recurses, so the surface caps path
  depth the way handle chains cap scope-call depth (a `PathAtCap`
  tuple guard; start at the same constant discipline, re-run the
  poisoning-order fixtures when tuning). Past the cap the type stops
  offering members; the runtime keeps working.
- A path column ref types as `ScalarRef<V | null>` **plus** order
  admissibility (below): `| null` unconditionally — a missing row on
  any hop makes the scalar NULL, whatever the column's own nullability.
- Path refs deliberately do NOT extend `some`/`none` one level down
  (`m.parent.some(...)` stays top-level-only; nested existence already
  composes through `some`'s nested builder). Aggregating and reading
  are the new capabilities; existence filtering isn't.
- **`refName` is never carried** by a path ref or aggregate ref — group
  keys require the property-name phantom (grouping narrows records by
  their own column), so scalar refs fail `groupBy`'s pick at the type
  level, and `pickColumn`'s `columnSym` check refuses them at runtime
  with "group keys are own columns."

### Order picks

```ts
order(pick: (refs: WhereRefs<Inst>) => SomeColumnRef | ScalarRef<any>,
      direction?: "asc" | "desc")
```

The runtime forks on `scalarBrand in picked` → `{ scalar, direction }`
entry; otherwise the existing `columnSym` path. NULL placement is the
dialect's default until the separate `NULLS FIRST/LAST` gap is built
(joins.md). Two details from the existing surface that carry over
unchanged: order is not a preload concept, and `relation.filter` is
rows-only — order entries (scalar or not) never travel through filters.

## Runtime emission

One new builder-side constructor, `scalarRef(model, key, association,
scope, select, filter)`, sharing `existsRef`'s bones — the refactor is
the point:

- **Factor the correlated routing emission out of `existsRef`.** The
  correlated branches of `existsRef` already build exactly the condition
  lists a scalar needs — belongsTo (`id = outer.fk`), has-side
  (`fk = outer.id` + `as`-routing type conditions), through (the
  exists-per-hop chain with the owner ref on hop 0). A scalar node is
  that emission with the outermost `exists` wrapper peeled off and
  replaced by the `Scalar` node (same table, same conditions, plus
  `select`). Extract a `correlatedRouting(model, key, association,
  scope)` helper returning `{ model, table, conditions }`; `existsRef`
  wraps it in `{ exists }`, `scalarRef` adds `select` — one routing
  implementation, two consumers, refusals shared by construction.
- **Refusals carried over verbatim**: polymorphic members (no single
  table), single-column polymorphic layouts (`via` — computed refs),
  unsettled code-split targets, the self-shadow refusal and the
  adjacent-hop same-table refusal. Plus one NEW instance of the shadow
  rule: joins.md's tree-table note — a self-targeting singular path
  (`node.parent.name`) trips the shadow refusal (owner table inside its
  own chain), landing on the native anchor. No new mechanism; the
  existing check fires because the scalar is correlated by
  construction.
- Aggregate filters resolve through `existsFilterConditions(target,
  filter, scope)` — scope expressions and nested builders both, parent
  scope threaded so refs classify correctly.
- Emission is synchronous like `existsRef` (conditions are plain data;
  code-split targets must have settled — same error text).

## Execution

### Kysely

- **Compile**: a `compileScalar(eb, scalar)` sibling of the exists
  compilation — `selectFrom(scalar.table)` + the aggregate or column
  select + `withConditions` over `scalar.conditions` (outer refs already
  compile via `eb.ref`). Condition arms compare the subquery expression
  against the literal (first arm) or `eb.ref(outerTable.outerColumn)`
  (second arm). Order entries: `orderBy(compileScalar(eb, s), direction)`.
- **`filterAs` rewriting**: `aliasOuterRefs` descends the two scalar
  arms — both the arm's own `outerTable` (second arm) and outer refs
  inside `scalar.conditions` — recursively, exactly as through exists
  nodes.
- Binding: first-arm values bind through the ordinary condition-value
  path (Temporal values as ISO text, like every comparison against a
  temporal column; `min`/`max` values are column-domain values, `sum`/
  `avg`/`count` plain numbers). No decode on results — the database
  compares; nothing comes back.

### Matcher

New branch in `evaluate3`, and the placement is load-bearing (the
existing comment at the subquery branch already anticipates it): the
scalar arms carry `op` **without** `column` — the first arm would fall
through to nothing, but the second carries `outerColumn`, which the
existing outer-ref branch would misread (it does `row[condition.column]`
→ `undefined`, silently UNKNOWN instead of correct). **The `"scalar" in
condition` branch must precede the `"outerColumn"` branch.** A type
fixture pins this (a scalar-vs-outer-column condition evaluated in
memory must select correctly, not vacuously fail).

Evaluation (per outer row, scope stack in hand):

1. Probe `tables(scalar.table)` (the same `needTables` gate as
   exists/subquery — no hook, loud error naming the extension).
2. Keep candidates passing `scalar.conditions` with the candidate's
   frame pushed — outer refs resolve against the stack exactly as
   today (hop refs reach two+ scopes out; user refs were bounded at
   build time).
3. Fold `select`:
   - `{ agg: "count" }` → matches.length;
   - column aggregates → over **non-null** values of the column
     (SQL: NULL data never contributes), empty → `null`; `sum`/`avg`
     numeric, `min`/`max` via the house compare (Temporal included —
     the same static-compare discipline as FakeAdapter's group fold;
     share the helper rather than duplicating it);
   - `{ column }` (singular) → 0 rows → `null`; **>1 rows → throw**,
     loudly, naming the path — SQL errors on a multi-row scalar
     subquery and the matcher must too (hasOne discipline), never pick
     one;
4. Compare through `ops[condition.op]` with 3VL intact: first arm
   against `condition.value`, second against the stack-resolved outer
   value. A null fold result is UNKNOWN through every comparison, and
   `isNull` works on it — all inherited from the evaluators.

`supports()`: scalar arms supported iff `tables` is present AND inner
conditions are supported (mirrors exists) — so derived preload serving
degrades to a lazy query, never throws mid-property-access, unchanged.

**Shared evaluator, exported**: the fold in step 3 is the same
aggregate semantics FakeAdapter's `group` implements. Extract it
(matcher-internal module scope is fine; FakeAdapter already imports
Matcher) so scalar conditions, scalar order (below), and the group fold
agree by construction — and so projection.md's `annotate` serving can
reuse it later. Matcher's `Instance` gains a `scalar(scalar, row,
table)` method for adapters that sort in memory.

### FakeAdapter

- Declares `scalarSubqueries`.
- `select`'s sort: an order entry with `scalar` evaluates per row
  through the matcher instance's `scalar()` (it holds its own tables);
  the existing comparator (Temporal static-compare, nulls per its
  current convention) takes the evaluated values. Rows-then-sort, no
  new machinery.
- Records `{ method, query }` as usual; the isomorphism tests do the
  rest.

## Decode and encode

Nothing new — the point of reusing positions:

- **Read positions return no scalar values** (conditions and order
  compare inside the executor), so projection.md's entry-codec table is
  not consumed here; it activates when projection/`annotate` land. The
  one obligation this design leaves them: `Scalar` carries enough
  (`model`, `select`) for the codec table to pick the column codec for
  `min`/`max`/singular columns — hence `model` staying mandatory.
- Matcher-side aggregation runs over whatever the `tables` hook
  supplies — the standing hook contract (rows as the adapter holds
  them; FakeAdapter holds decoded-domain JS values). The one cross-type
  coercion (raw driver `Date` vs `Temporal.Instant`) already lives in
  the compare helpers this design reuses.

## Refusal matrix

All at build time (`.where`/`.order` call), all loud, all pointing at
the escape hatch:

| input | refusal |
|---|---|
| polymorphic member on any path step | no single table — filter/read per target model |
| `as` association under a single-column polymorphic layout | computed refs — native anchor |
| unsettled code-split target/hop | await any query touching it once |
| owner table reappearing in the scalar's chain (incl. self-targeting paths like `node.parent.name`) | shadow — native anchor |
| adjacent through hops binding one table | shadow — native anchor |
| ref from an unrelated/two-out builder in a scalar comparison | one level of correlation |
| plural member column access (`m.things.value`) | type error — aggregates only |
| scalar ref in a `groupBy` pick | type error (no `refName`); runtime "group keys are own columns" |
| scalar anywhere, adapter without `scalarSubqueries` | `Lower.assertCapabilities`, before any round trip |
| >1 rows under a singular-path scalar | runtime error in EVERY executor (SQL's own error; matcher throws to match) |

## Tests

- **Isomorphism** (the suite that matters): same relation, kysely vs
  FakeAdapter — count/sum/min/max filters (incl. empty-set NULL → row
  excluded), scalar-vs-own-column, singular-path order with NULL
  placement, through-count with a scope filter (distinct by
  construction: seed duplicate join rows), aggregate filter args
  (scope expr AND nested builder AND correlated nested builder).
- **Matcher branch order**: scalar-vs-outer-column evaluated in memory
  (the misread hazard above).
- **Singular >1**: seed two `Detail` rows for one owner; both executors
  must throw, same error family.
- **Types** (`tests/types`): plural column access refused; groupBy
  scalar-key refused; two-level ref refused; `NonNullable` comparison
  args (`count().eq(null)` refused, `sum(...).isNull()` offered);
  path-depth cap stops offering members without erroring; re-run the
  poisoning-order fixtures after adding the recursive path type (the
  serves-phantom comparisons must stay fast-failing).
- **Preload serving degrade**: a scoped preload whose scope carries a
  scalar condition, accessed on a record whose matcher lacks `tables` →
  lazy query, no throw.
- **Capability gate**: fixture adapter minus `scalarSubqueries` →
  refusal before any round trip, in condition AND order AND include-node
  positions.

## Sequencing

1. **`every`** — unchanged from joins.md: sugar over shipped IR,
   independent, can land before or alongside.
2. **IR + capability + emission core**: `Scalar` type, two condition
   arms, order-entry arm; `correlatedRouting` factored out of
   `existsRef`; `scalarRef`; `Lower` walker (+ order-entry coverage);
   matcher branch + fold + `supports` + `Instance.scalar`; kysely
   compile + `filterAs` descent; FakeAdapter flag + sort.
3. **Surfaces**: `PluralRef` aggregates, singular path refs with the
   depth cap, `ScalarRef` + classification table, order-pick union,
   groupBy exclusions. (2 and 3 are one PR's worth split for review —
   the IR is testable through hand-built conditions before the refs
   exist.)
4. **Projection/`annotate`** ride this unchanged — projection.md's
   sequencing, not this doc's.

## Resolved and deferred

Resolved from joins.md's open list: `avg` widening (projection.md's
entry codecs — not consumed by read positions at all); the
`scalarSubqueries` naming and force (gate, new flag, all positions from
birth).

Deferred, on demand: scalar-vs-scalar comparison (two paths — needs an
IR arm whose two sides are both scalars; nothing above precludes it);
own-table aggregates in `order` (`count(*)` windows — GROUP BY
territory, out of scope); `NULLS FIRST/LAST` (orthogonal OrderEntry
flag, its own small gap); exposing `some`/`none` on path refs (compose
through `some`'s nested builder instead until a real want shows up).
