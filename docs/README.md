# Docs, grouped by status

- **[implemented/](implemented/)** — design records of FULLY shipped
  machinery: aggregate-preloads, correlated-subqueries (its
  hydrate-and-filter compat layer is deliberately unbuilt, preserved as a
  future plugin design), inverse-associations, native-escape-hatch
  (`Condition.native` + `Condition.custom` + the opacity brand + the
  `matcher: { enabled }` setting; rung 2's core-IR form was DECLINED by
  decision, so nothing in it remains open), plugins, projection (the
  value world — `select`/`pluck`/`ids`/`distinct` plus the
  lower-projection and lower-scalar-aggregates plugins), scalar,
  forwarded-scopes (scopes traveling by NAME for backend-side
  resolution: the conditions-only contract, the `Query.scope` annex,
  and the flatten/forward/lower-scopes plugin trio), derived-values (the
  operand tree: `at`, `among`, derived scalars and projection), json
  (`Column.Json` with a plain schema as its authority, the `at`/`contains`/
  `has` predicates, `toJSON` and `Model.Serialized`), driver-dates (the
  column vocabulary with generic kinds and tags, Date out of core, and the
  translate-driver-dates plugin), effect (the
  Effect-first execution seam: every terminal an `Orm.EffectPromise`,
  adapter-typed failures, the adapter as a service, transactions over
  `begin`), immutable-records (`include` returns a new record,
  `include.keepColumns` keeps the receiver's columns and their narrowing,
  records shared per row object within one load), include-execution (the
  reference include plan as the `lower-includes` plugin every SQL adapter
  mounts; the collapse ladder is an exploration), writes (the persistence
  lifecycle: `create`/`update`/`delete` on immutable records, nested
  payloads, `insertAll`/`upsert`/`findOrCreateBy`, generation, hooks as
  chain blocks, presence, `ValidationFailed` and `StaleRecord`), row-locking
  (`lock()` on a relation and a record), traits
  (reusable bundles of model behavior: the `.associations` step as the
  one home for associations, requirement-checked columns, parameters,
  scopes and generators with override hatches, hooks as chain blocks on
  models and traits with `afterCommit`, collisions resolved by a pending
  override, `Model.Trait.With` for generic statics, composition),
  column-names (`Column.name`, the per-column override of the snake_case
  rule, read by the runtime and the types alike),
  has-one-relation-target (a `hasOne` whose target is a relation: with
  an order, the first row of that relation per parent, preloaded with a
  lateral join (a window function on SQLite) and read in `where` and `order` as an ordered scalar,
  behind the `firstRowPerGroup` and `firstRowSubqueries` capabilities,
  with no writes through it; with no order, an ordinary hasOne,
  polymorphic-narrowing (one target of a polymorphic member:
  `is(Target)` in queries on every reference layout, `Preload.is` in
  include trees, `is` on the record's member, and the type column
  narrowing the member's type),
  text-ordering (the adapter owns how text compares in memory: it reads
  its database's collation once, a column can state its own with
  `Column.collation`, and nothing declines over a text order),
  ordered-has-many (a relation as a `hasMany` target: its conditions
  select the member's rows and its order is the order of the member's
  array from an include, a lazy load and a write, behind the
  `orderedIncludes` capability).
- **[partially-implemented/](partially-implemented/)** — partially implemented; what shipped is
  recorded in place, and each residual names its owner:
  - [joins.md](partially-implemented/joins.md) — use-cases 1–4 shipped
    (4 completed by [projection](implemented/projection.md)); 5 is the
    native anchor by design.
  - [aggregation.md](partially-implemented/aggregation.md) — grains 1+3 shipped;
    grain 2 (annotations) is [annotations](implemented/annotations.md)'s,
    built 2026-10-14.
  - [array-columns.md](partially-implemented/array-columns.md) — slices
    1 and 2 shipped (`Column.Array`, its operators as a plugin, element
    predicates, derived arrays, aggregates of the elements, `pluck` per
    record and per group); slice 3 (grouping by element) is designed
    there and not built.
- **[designing/](designing/)** — designs awaiting build (typed
  capabilities, the eslint plugin,
  the plugin matcher, narrowed where-refs, adapter authoring, an ordered
  hasMany, and polymorphic doors).
  Implementation-ready or close; not started.
- **[exploration/](exploration/)** — explorations with NO decision to
  build (preloadable annotations, the include collapse ladder, required
  scope groups). Deliberately standalone: nothing links
  in, so deciding against one costs nothing.
- **[plans/](plans/)** — the dated implementation plans that finished work
  was built from. Records, not kept up to date: what was built is in
  `implemented/`.
- **Root** — the LIVING documents, not status-bound:
  [implementation-plan.md](implementation-plan.md) (the dated ledger —
  newest records at the end amend older ones) and [gaps.md](gaps.md)
  (the running gap analysis against established ORMs); and
  [releasing.md](releasing.md) (how a version is published to npm).

Docs move as their status headers flip — `designing/` → `partially-implemented/` →
`implemented/`; the header stays the source of truth, the directory is
the index.
