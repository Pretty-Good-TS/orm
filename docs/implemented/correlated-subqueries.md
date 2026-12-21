# Correlated subqueries: design record

Dates: sized 2026-07-06 (pre-decision), **implemented 2026-07-06** in the
minimal form below. One piece remains deliberately unbuilt and is recorded
at the end (client-side compatibility fallback) — do not delete that
section; it is the design to reach for if incapable adapters materialize.

## What shipped

Correlated existence filters: a `some`/`none` builder may reference the
ENCLOSING builder's columns, one level out:

```ts
// child column vs parent column — the case with no uncorrelated rewrite
PaymentMethod.where((pm) => pm.charges.some((c) => c.amount.gt(pm.chargesCount)));
// belongsTo direction, through associations (refs skip the join level):
Doc.where((d) => d.owner.some((o) => o.minAmount.lt(d.amount)));
Student.where((s) => s.courses.some((c) => c.level.lte(s.grade)));
```

### IR

Two additive condition kinds beside the uncorrelated `subquery`:

- `{ exists: { model, table, conditions } }` — SQL `EXISTS`, truth per
  outer row, no projection.
- `{ column, op, outerColumn, outerTable }` — column-vs-column against an
  enclosing scope, valid only inside an `exists`. `outerTable` is carried
  PER CONDITION (not per node): nested exists levels may reference
  different enclosing scopes (a through filter's owner ref skips the join
  level), compile stays context-free, and alias rewriting is a targeted
  walk. Comparisons touching NULL **data** are SQL UNKNOWN in every
  executor. *(As written 2026-07-06, an eq-null condition VALUE meant
  IS NULL by executor convention, guarded in the matcher; removed
  2026-07-07 — `isNull` is the IR's only IS NULL form, builders normalize
  `.eq(null)` to it, and NULL on either side of eq/neq is uniformly
  UNKNOWN. See implementation-plan.md, "isNull is the IR's only IS NULL
  form".)*

### Emission (Relation.existsRef)

`some`/`none` build the inner conditions first and fork on
`hasOuterRefs(inner, ownerTable)`:

- **No outer refs → `subquery` (IN) form, exactly as before.** The
  lowering guarantee is preserved wherever correlation isn't used;
  correlation is paid for only where it appears. A correlated exists
  nested under an uncorrelated `some` rides INSIDE the subquery (its
  refs point at the subquery's own scope) and survives lowering intact.
- **Outer refs → `exists` form**, join predicate as an outer-ref condition
  (`fk = outer.id`, or `id = outer.fk` for belongsTo; through emits one
  exists per hop). belongsTo `none` keeps its `IS NULL` arm — harmless
  under exists (NOT EXISTS is already orphan-inclusive) and load-bearing
  under IN.

### Scope discipline (whereRefs tokens)

Every builder invocation mints a scope token; refs carry it. Operators
accept refs (`eq(value: V | RefOf<V>)` — `RefOf` allows nullability drift,
and a phantom function-typed PROPERTY on `ColumnRef` makes it invariant in
`V`, since methods alone are bivariant and `ColumnRef<string>` would
otherwise sneak into `ColumnRef<"card" | "bank">`). Classification:

- same token → **refuse** ("same builder" — column-vs-column within one
  scope has no IR form yet; add `{ column, op, otherColumn }` if wanted);
- parent token → correlated outer ref (`outerTable` = parent's table);
- anything else → **refuse** (correlation reaches exactly ONE level).

**Self-shadow refusal**: the IR carries no aliases, so an outer ref to a
table that appears again inside the subquery chain would resolve to the
inner occurrence in SQL (innermost scope wins) — silently wrong. The
builder refuses (self-referential associations + correlation → use the
native anchor, where kysely aliases fix it).

### Execution

- **Kysely**: `eb.exists(selectFrom(table) … )`; outer refs compile as
  `eb(column, op, eb.ref("outerTable.outerColumn"))`. `filterAs(alias)`
  rewrites `outerTable === modelTable` refs to the alias, recursively
  through exists nodes (`aliasOuterRefs`) — uncorrelated subqueries never
  contain refs to the model's table (the builder emits exists whenever one
  exists), so they're skipped, which also keeps self-referential
  uncorrelated chains correct.
- **Matcher**: evaluation carries a SCOPE STACK (frames of {table, row});
  subquery/exists push a frame per candidate row; outer refs resolve
  innermost-first by table name. The old `Extension.subquery` values hook
  became `Extension.tables: (name) => rows` — the matcher owns ALL
  semantics (IN over non-null projections, EXISTS truth, outer-ref 3VL);
  the hook only supplies rows. `evaluate/evaluateAll` gained an optional
  root-table argument (all internal callers pass it). `supports()` covers
  the new kinds → preload-serving degrade keeps working unchanged.
- **Lowering**: exists nodes pass through UNLOWERED (their truth varies
  per outer row — no literal to splice), but the walkers descend into them
  so a nested uncorrelated subquery still lowers in place. *(Update
  2026-07-09: lowering moved out of core into the `@pretty-good/orm/plugins/lower-uncorrelated-subqueries`
  PLUGIN — `plugins: [lowerUncorrelatedSubqueries()]`, statement middleware; see
  [plugins.md](plugins.md). The `subqueryConditions` capability was
  deleted with it: mounting the plugin IS the declaration, and adapters
  that compile subqueries inline need no flag.)*
- **`correlatedSubqueries` capability — a GATE.** No fallback is possible
  (see below), so the flag exists purely to communicate the limitation
  clearly: core (Lower's `assertCapabilities`, on every execution path,
  statement conditions AND include-node conditions) refuses a query
  carrying an `exists` up front — before any round trip — with an error
  naming the capability, instead of failing somewhere inside the adapter.
  *(As written 2026-07-06 this was "the first gating capability", in
  contrast to plan-picking `subqueryConditions`; since 2026-07-09 gating
  is what a capability IS — anything with a client-side plan is a plugin,
  and the gates consult the stack's effective capabilities, adapter ∪
  plugin contributions.)* Kysely and FakeAdapter declare it; an HTTP
  forwarder would too. Uncorrelated queries are unaffected — the gate is
  per-query.

### Bounds (all refused loudly, at `.where` build time)

- one level of correlation (immediate parent builder only);
- no same-scope column comparisons;
- no self-shadowing chains;
- everything the uncorrelated filters already refuse (polymorphic members,
  `as` under single-column layouts, unsettled code-split targets).

## What does NOT need correlation (route elsewhere)

- **`every(X)`** ≡ `none(not X)` — uncorrelated.
- **Aggregates vs CONSTANTS** ("more than 3 payment methods") —
  uncorrelated `groupBy`/`having` on `Subquery` when aggregation (gaps §4)
  lands. Mind the **count bug** (Kim 1982) if ever rewriting to joins:
  zero-child parents vanish from inner-join forms.
- **Aggregates vs parent columns** ("count > u.quota") — BUILT 2026-07-10
  as scalar subqueries ([scalar.md](scalar.md)):
  `u.things.count().gt(u.quota)` emits the scalar-vs-outer-column arm.
- **Hot paths** — denormalize (counter caches, gaps §1).

## Compatibility layer: NOT built (kept for later)

If an adapter that cannot execute `exists` ever matters (a KV/document
backend — note an HTTP adapter is NOT this; it forwards), the client-side
plan is **hydrate-and-filter**, and it was sized before being cut:

Uncorrelated lowering works because a subquery reduces to a LITERAL, valid
in any condition position, statement otherwise unchanged. Correlated truth
varies per outer row, so the only client-side plan is: strip every
top-level conjunct containing an exists (removal must only WIDEN — under
`not`/`or` the whole branch goes; pushdown can degrade to a scan), run the
weakened statement, batch-fetch children by FK, matcher-evaluate the
stripped conjuncts per row (the matcher's scope stack + tables hook can
already do the evaluation half). Sound for `all()`, but:

- `limit`/`offset` break (post-filter after LIMIT is wrong → iterative
  over-fetch or refusal);
- `count()` becomes fetch-and-count;
- `updateAll`/`deleteAll` become two-phase select-then-write — a RACE
  WINDOW that doesn't exist today.

Sizing at the time: ~1.5× the (uncorrelated) exists feature, PLUS those
permanent semantic caveats. The `correlatedSubqueries` capability now
exists as a hard GATE (core throws up front when it's absent); if this
layer is ever built, it is a PLUGIN (the delivery mechanism settled
2026-07-09 — [plugins.md](plugins.md)): it mounts on the limited adapter,
contributes `correlatedSubqueries` to the stack's effective capabilities
so the gate passes, and intercepts the statements carrying an exists —
with the pagination/count/write semantics documented loudly. Until then:
the gate communicates the limitation, and the denormalization rung covers
genuinely limited backends.

*(Update 2026-07-10 — two refinements, recorded with the planned-plugin
entries in [plugins.md](plugins.md) "Planned plugins". First, the
fetch-and-count caveat is a property of this PLAN, not the backend: a
native count only counts what native filters can select, and the
correlated predicate is exactly what the backend cannot filter — so no
count-capability split recovers it. Second, scalar subqueries must NOT
be absorbed into this fallback monolithically: `Query.Scalar`'s routing
predicate is an association-key equality by construction, so the common
aggregate shape has a strictly better cure — decorrelation via one
`group` round trip and a literal `in` splice, which keeps the outer
statement fully native (count and single-statement writes included).
That is its own planned plugin (lower-scalar-aggregates); this hydrate
plan remains the general cure for `exists` and for the scalar shapes
decorrelation refuses.)*
