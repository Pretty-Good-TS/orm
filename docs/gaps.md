# Gap analysis — what established ORMs have that we don't

Date: 2026-07-05 (updated 2026-07-07: `through`/many-to-many associations
and association existence filters shipped; their entries are removed, with
residual sub-gaps noted in place). Comparison set: **ActiveRecord** (the ergonomic north
star), **Prisma**, **Drizzle**, **TypeORM**, **Sequelize**, **MikroORM**,
plus **Kysely** where query-builder features are the benchmark.

How to read this: each gap notes who has it, what it would take *in this
architecture* (plain-JSON IR → adapter execution, typed preloads, matcher
parity), and a fit rating:

- **core** — expected of any ORM; its absence is the reason you couldn't
  ship an app on this today.
- **natural** — slots into the existing IR/adapter/type machinery without
  bending anything.
- **tension** — conflicts with an invariant (JSON IR, matcher↔SQL parity,
  homomorphic types, "the library never executes queries") and needs a
  design decision, not just work.
- **non-goal** — deliberately absent; the architecture covers the need a
  different way (see the last section).

Summary of the big four, in the order they block real usage:

| # | Gap | Fit |
|---|---|---|
| 1 | ~~Writes: create/update/delete, nested payloads, upserts~~ shipped 2026-10-22 ([writes.md](implemented/writes.md)) | core |
| 2 | Migrations / schema tooling | core (likely delegated) |
| 3 | Query projection & aggregation | core/natural |
| 4 | ~~Lifecycle hooks & validations~~ shipped 2026-10-22 (hooks as body methods, encode-on-write) | natural |

---

## 1. Writes and the persistence lifecycle

*Update 2026-10-22: BUILT ([writes.md](implemented/writes.md)). The
Insert IR, `create` (one or many, on models, relations and handles),
`record.update` and `record.delete` (records stay immutable: `update`
returns a new record), nested payloads (records, inline inserts,
`Target.changes`), `insertAll` with `onConflict: "skip"`, `upsert` and
`upsertAll` with conflict targets as a dialect capability,
`findOrCreateBy`, app-side generation (`Column.generate`, the `.generate`
chain step, `createdAt`/`updatedAt`), hooks as body methods, presence,
`Column.lockVersion`, and `Orm.ValidationFailed`/`Orm.StaleRecord`. What
remains below is marked.*

The single largest gap was: **the ORM could not INSERT anything.** The
IR had `Select`/`Update`/`Delete` only; `updateAll`/`deleteAll` were the
sole write paths, bulk, criteria-driven, returning counts.

- **A trait's piped generator on a host that declares the column itself**
  (type only, found 2026-12-21). A trait may pipe a generator on a
  required column: `Model.trait({ code: Column.String.pipe(Column.generate(make)) })`.
  A host that spreads `...T.columns` gets the generator, which is stored
  on the column schema. A host that declares `code: Column.String` itself
  passes `.with` (the requirement check compares kind and value type,
  not generators) and has no generator at runtime, so a `create` without
  `code` writes no value. Its types still say the column is generated
  (`Model.Values` makes it optional), because `.with` intersects the
  host's instance type with the trait's (`InstanceType<T> & Traits` in
  Define.ts), and the trait's `code` carries the `orm/generate` brand.
  Leaving the trait's column keys out of that intersection (`Omit`) turns
  the trait's methods into properties, which breaks host overrides
  (TS2425) and the abstract-member checks. Options: build the trait's
  instance type from columns without generator brands; or have `.with`
  copy the trait column's generator onto the host's column at runtime.
  *Fit: natural; needs the first option's type work or a decision for
  the second.*
- **Error and service types of an overridden `.generate` entry** (type
  only, found 2026-12-21). When a later `.generate` entry replaces an
  earlier one with `{ override: true }`, the column's type intersects the
  two generators' error and service types instead of keeping the later
  entry's, so an error can be lost (`never & Boom` is `never`). *Fit:
  natural; needs a type step that replaces the generator record on the
  column's value type.*
- ~~**`create` / `insert` (single + bulk)**~~ — shipped: `Query.Insert`,
  `returning` (emulated on MySQL), `create` materializes the returned
  row, database-generated columns declared with `Column.generated`.
- **`save` on records, with dirty tracking** — a NON-GOAL now: records
  are immutable values (columns readonly, no persistence state), and
  `record.update(changes)` with an explicit change set is the one way to
  change a row ([writes.md](implemented/writes.md) §1). There is nothing
  to track.
- ~~**`record.update(attrs)` / `record.destroy()`**~~ — shipped as
  `update` (a new record back) and `delete`. Association `dependent`
  semantics (destroy/nullify/restrict) remain open.
- ~~**`upsert` / `ON CONFLICT`**~~ — shipped; conflict targets are a
  typed dialect capability (Postgres and SQLite take one and default to
  the primary key, MySQL refuses it at the type level).
- ~~**`findOrCreateBy` / `firstOrCreate`**~~ — shipped as select,
  insert-skip, select; built on `onConflict`, never on catching a unique
  violation.
- ~~**Association writes**~~ — shipped: nested payloads (a record points,
  a plain object inserts, `Target.changes` patches), `handle.create` on
  hasMany handles and unloaded hasOne handles. A hasMany on `update` is
  deliberately not a slot (`handle.create` appends, `handle.updateAll`
  patches); through members are never slots.
- ~~**Timestamps**~~ — shipped as `Column.createdAt`/`Column.updatedAt`
  over Effect's `Clock`; an explicit `touch` is `record.update({
  updatedAt: now })` (an empty update is a no-op, never a touch).
- **Locking** — optimistic shipped (`Column.lockVersion`: compare-and-swap
  on `update` and `delete`, `Orm.StaleRecord` on a mismatch); pessimistic
  (`SELECT ... FOR UPDATE`) is designed, not built:
  [row-locking.md](designing/row-locking.md), waiting on four answers: the
  IR shape, how core knows it is inside a transaction, SQLite, and what
  `record.lock()` keeps loaded. Until then, inside `Orm.transaction`:
  `tx.query(User).select.selectAll().where(...).forUpdate()`.
- **Counter caches** — no built-in; hooks and `.generate` now give an
  app the means (an `afterCreate` on the child updating the parent in
  the same transaction). *Fit: a trait. Update 2026-10-28: traits BUILT
  ([traits.md](implemented/traits.md), "As built"); a counter cache is an
  app trait with an `afterCreate` block on the child, with the one
  caveat the record names (an eager read of the parent's own has-many
  from the parent's chain body needs an annotated return type).*

## 2. Association shapes

- ~~Many-to-many / `has_many :through`~~ — shipped 2026-07-06 as explicit
  `Association.via` door paths (multi-hop, `hasOne` through included; HABTM
  deliberately absent — join models are real classes). Residual: a final
  **hasMany** link (AR's `has_many :bookings, through: :organizations`,
  i.e. `through` referencing an own hasMany member) is composition
  territory and unbuilt — the TS7022 probe for own-member references is
  still open (see implementation-plan.md, "Through paths").
- **Association options we lack**: `dependent:` (destroy/nullify/restrict
  — blocked on single-record writes), association-level default ordering
  (we deliberately exclude order from *preloads*, but AR also orders lazy
  loads), `readonly`, `strict` FK constraint declarations.
- ~~`has_one` with a scope and an order (`has_one :primary_branch, -> {
  order(:id) }`)~~ — shipped 2026-12-21 as a `hasOne` whose target is a
  relation
  ([has-one-relation-target.md](implemented/has-one-relation-target.md)):
  the first row per parent in one preload statement, where AR's preload
  loads every candidate row and keeps the first. Open, each with its
  reason in that record's "Not built":
  - **The same through a path** (`has_one :x, -> { order(...) }, through:
    :y`). Refused by name. The preload needs the first target row per
    owner across a join table, and the IR has no join; sorting loaded
    rows in memory is not faithful for text.
  - ~~**An ordered `hasMany`**~~ — shipped 2026-12-23
    ([ordered-has-many.md](implemented/ordered-has-many.md)). Open
    there: the same through a path, and `limit` in the target (the
    first N rows per parent).
  - **The native `.query` anchor of a first-row member.** MySQL refuses
    an update whose WHERE reads its own table in a subquery.
  - **A client-side plan for `Select.first`** (adapters without window
    functions or lateral joins).
- **Single Table Inheritance / delegated types** — AR STI (`type` column
  dispatching to subclasses), delegated types, Prisma/TypeORM inheritance
  patterns. Our polymorphic machinery covers the *reference* side but not
  "one table, many classes." *Fit: natural-ish; `Reflect_` metadata is
  per-class and the type-column dispatch already exists for polymorphic
  targets, but `Includes`/scope surfaces across a hierarchy need thought.*
- **Default scopes** — AR `default_scope` (with `unscoped`). Arguably an
  anti-feature (AR folklore agrees), but its absence is a difference.
  Related relation verbs we lack: `rewhere`, `reorder`, `unscope`,
  `merge`, relation-level `.or(otherRelation)` (condition-level
  `Model.or` exists). *Update 2026-07-11: scope bodies were decided
  CONDITIONS-ONLY
  ([forwarded-scopes.md](implemented/forwarded-scopes.md) "Decided
  here"; ENFORCED since 2026-07-12 — the first-application probe and
  the filter-shaped body type) — a scope cannot set order/limit, so
  `reorder`/`unscope` have nothing to undo by construction; canned
  order+limit queries are static methods.*

## 3. Migrations and schema tooling

We are code-first with **no schema pipeline at all**: no migration
generation or runner (AR migrations, Prisma Migrate, Drizzle Kit,
TypeORM migrations), no introspection/`db pull` (Prisma, Drizzle, Kysely
codegen), no diff/`db push`, no seed runner, no index/constraint/composite-
key declarations on the model definition.

*Fit: core need, but plausibly a **delegated** one* — the pillar "execution
is someone else's job" extends naturally to "schema is someone else's job":
pair with Drizzle Kit or raw kysely migrations, and optionally generate
`Model.define` column blocks from an introspected schema. What can't be
delegated: the model definition needs somewhere to *declare* DB-level facts
so a generator has something to consume. *Update 2026-07-07: that design
decision is made and partially built — column metadata rides effect Schema
annotations via pipe-able `Column` combinators (`primaryKey`, `generated`,
`defaultTo`, `dbType`), introspectable through `Model.columns(cls)`. Still
missing for a generator: table-level declarations (indexes, uniqueness, FK
constraints, composite keys) and the generator itself. Update 2026-12-21:
`Model.columns` (and `Column.info`) report `nullable: true` for a
`Column.Nullable` column, which a schema-drift check against
`information_schema` needs beside `kind` (asked for by the first consumer,
whose test compares both ways). The other direction, models to the query
builder's schema type, is built too: `KyselyAdapter.Database<Models, Wire>`
and `KyselyAdapter.Table<M, Wire>` derive the Kysely schema an app registers,
so a codegen step is optional.*

- **`KyselyAdapter.Database` in the Registry** (found 2026-12-23 by the
  first consumer). Registering `KyselyAdapter<KyselyAdapter.Database<typeof
  list>>` is circular when a model has a scope written as an expression and
  an association to a model that points back. Traced in the compiler: a
  scope's callback is checked while its class's base is being resolved; it
  reads `Registry["adapter"]`, whose type argument is resolved at once; the
  table names come from `Models[number]["table"]`, so TypeScript asks for
  `typeof Owner`, whose base is the one being resolved.
  Works today, with no library change: an interface that names the tables
  and derives each with `KyselyAdapter.Table` (README; pinned by
  `tests/registry/derived` under both compilers). In the probes it compiled
  wherever hand-written tables did.
  Options:
  (A) keep that form as the documented one, as now;
  (B) support `interface Tables extends KyselyAdapter.Database<typeof list> {}`.
  An interface's members resolve lazily, and a probe compiled under both
  compilers once `Orm.DefaultAdapter` checked only the adapter's
  `capabilities` and `Adapter.QueryEntry` did not ask `T extends keyof M`.
  That changes the public `Adapter.queryTypes` contract from a map by table
  to a type applied to a table name, and moves the "no surface for this
  table" error from the anchor onto its members.
  A `type Tables = ...` alias cannot work under either: TypeScript resolves an
  alias's arguments when it reads the alias. *Fit: natural; (B) needs a
  ruling.*
- ~~**Column naming overrides**~~ — *Update 2026-12-21: BUILT as
  `Column.name("legacy_col")` ([column-names.md](implemented/column-names.md)).
  The name reaches the type level as the `orm/column:<name>` brand, the
  channel `define`'s `orm/prop:` stamp uses, rather than the ordering
  declaration's; the record says why.* Before: `Reflect_.snakeCase` was applied
  unconditionally (Reflect.ts:77) with no per-column escape; `Column.dbType`
  pins the physical type, associations take `foreignKey` pickers, and
  polymorphic layouts are declared by `Column.PolymorphicRef` presets
  ([renamable-references.md](implemented/renamable-references.md)), but
  nothing maps a property to a legacy column name. *Fit: natural, with
  one hard constraint. A GLOBAL naming strategy cannot work: `Naming.SnakeCase`
  is a type-level twin of the runtime function, pinned against it by tests,
  and a runtime-mounted strategy means giving up rename-safe column
  references (`Model.cols`, `ColumnCompatible`). A PER-COLUMN override is
  type-expressible and stays rename-safe — `Column.name("legacy_col")` beside
  `Column.dbType`, the shape of Prisma's `@map` — but the literal has to reach
  the type level, so it needs the same phantom-on-the-schema channel the
  ordering declaration in [custom-columns.md](implemented/custom-columns.md)
  uses. A design with a known mechanism, not a quick win.*
- **Kind to physical type as an extension point** — mapping `Column.Kind`
  to a dialect's spelling is plugin-shaped in principle, but there is
  nothing for it to serve until migrations exist. It hits the same wall as
  the rejected duration comparison plugin: no DDL layer.

## 4. Query capabilities

Read-side gaps against AR/Prisma/Kysely, roughly ordered by pain:

- **Filtering by associations** — the core shipped 2026-07-06: `some`/
  `none` on belongsTo (NULL fk counts as none), hasMany/hasOne (incl.
  `as` on multi-column layouts), and through paths incl. multi-hop; the
  inner filter is a target scope or a nested builder, nesting to any
  depth; uncorrelated filters lower client-side on incapable adapters.
  Still missing or refused:
  - Prisma's **`every`** (all associated rows match) and aggregate
    relation filters (count comparisons) — unbuilt. *Update 2026-07-07:
    designed — [joins.md](partially-implemented/joins.md) (`every` as sugar over shipped IR;
    aggregate filters via association scalars).* *Update 2026-07-10:
    BUILT — `every` plus the Scalar primitive ([scalar.md](implemented/scalar.md)):
    aggregate filters, singular-path columns, scalar ordering; and the
    same scalars power [aggregate preloads](implemented/aggregate-preloads.md)
    (`Preload.aggregate(Target, (p) => p.someScope().count())` demands,
    `Aggregate.Loaded<T>` serving, handle aggregate verbs).*
  - **Polymorphic members** — multi-target belongsTo is refused
    (existence filters need a single target), and associations riding a
    single-column `Column.PolymorphicRef` preset are refused (ref values
    are computed — no semi-join over a raw column). *Update 2026-12-21:
    designed — [polymorphic-narrowing.md](implemented/polymorphic-narrowing.md):
    `r.member.is(Target)` narrows a multi-target member to one target in
    refs, on every layout (the single-column layouts parse the stored
    reference strictly into the target id, `orm.polymorphic.id`), and
    include trees
    take one entry per target, `Preload.is(Target, value)`; the member
    answers `is(Target)` loaded or not. Has sides and through doors over
    polymorphic members, every layout, are designed in
    [polymorphic-doors.md](designing/polymorphic-doors.md), which lifts
    the single-column refusal above.* *Update 2026-12-23: BUILT for every
    layout: `is` in filters, orders, annotations and projections, in
    include trees (`Preload.is`) and on the record
    (`row.member.is(Target)`); and `where({ templateType: X.modelName })`
    narrows the type of `row.template`. What is left:*
    - **Reading one column from whichever target the member names**
      (`order((b) => b.template.name)` across targets): needs a value
      read from every target, `COALESCE` of one scalar per target, which
      the operand tree cannot express (one leaf per operand). Native
      anchor meanwhile.
    - **Narrowing to the targets that apply a trait** (`is(Taggable)`):
      `is` takes one declared target.
    - **A single-column `is` filter over a whole table scans it**: the
      filter parses the stored reference, which a plain index on that
      column cannot serve (181 ms per 1,000,000 rows on Postgres, against
      0.4 ms for a comparison that could use it, and `some` parses each
      reference twice, about 1.5 to 1.9 times the time of one parse). A
      hand-written expression index over the parsed id helps the first
      parse; the ORM has no way to declare one (polymorphic-narrowing.md,
      "Measurement").
    - **The MySQL form of a single-column `is` has never run on a MySQL
      server**: only its SQL text is tested.
    - **Non-canonical single-column references read and compare
      differently**: the read path parses `Owner:01` (or a JSON id
      stored as text) leniently and loads the record, while queries
      compare the whole reference exactly and do not match it. Only
      references the ORM never writes are affected.
    - **The has side's include batch on MySQL** compares delimited
      references as literals under the column's collation, which is
      case-insensitive by default; the matcher compares bytes.
  - **Correlation limits** — outer references reach exactly one level;
    same-builder column-vs-column comparisons have no IR form; and
    self-referential correlation (the outer table reappearing anywhere
    in the subquery chain, or adjacent hops binding one table) is
    refused toward the native anchor, because the IR carries no aliases.
  - The **hydrate-and-filter compat layer** for adapters without
    `correlatedSubqueries` is deliberately unbuilt
    (see correlated-subqueries.md). *Update 2026-07-10: the scalar cure
    is a SEPARATE planned plugin (lower-scalar-aggregates, decorrelation
    via one `group` round trip — keeps count/writes native), never one
    monolithic fallback — plugins.md "Planned plugins".*
- **Criteria narrowing skips nullable literal columns** — `CriteriaNarrow`
  tests `IsLiteralUnion`, which fails once `null` is in the column's type,
  so `where({ kind: "a" })` on a nullable `Column.Literal` column (or a
  nullable polymorphic type column) does not narrow the record, although
  the filter excludes null. Found 2026-12-21 by a probe for
  polymorphic-narrowing.md, where it limits the type-column narrowing to
  non-nullable pairs.
- **Projection** — `select`/`pluck`/`distinct`/`ids`. Adapters always
  `SELECT *`; there is no way to fetch two columns or a distinct set.
  *Fit: natural (IR field + typed pick), with one wrinkle: partially
  selected records must be typed as partial or be a different value shape
  (AR's half-loaded records are a known footgun; Prisma's `select` narrows
  the return type — ours should too).* *Update 2026-07-08: designed —
  [projection.md](implemented/projection.md) (records are all-or-nothing: `select`
  leaves the record world for plain typed rows, `annotate` keeps records
  and adds computed scalars, `distinct` exists only in the projected
  world, and per-entry codecs own the aggregate decode).* *Update
  2026-07-11: `annotate` split out to
  [annotations.md](implemented/annotations.md) — a fork record,
  deliberately deferred (aggregate preloads absorbed the headline
  case); projection ships the value world only.* *Update 2026-07-11
  (later): BUILT — `select`/`pluck`/`ids`/`distinct`, scalar entries,
  entry codecs, plus the two lowering plugins
  (`@repo/orm/plugins/lower-projection`, `@repo/orm/plugins/lower-scalar-aggregates`);
  the doc moved to implemented/. The hardcoded-PK note (`ids()` reads
  `id`) stays open with the rest of this section's PK gap.*
- **Aggregation** — only `count()`. No `sum`/`avg`/`min`/`max`, no
  `groupBy`/`having` (AR `group`+`calculate`, Prisma `aggregate`/
  `groupBy`). *Fit: natural IR extension.* *Update 2026-07-08: sketched
  in [aggregation.md](partially-implemented/aggregation.md) at all three grains —
  whole-relation verbs (a zero-key grouping), per-record aggregates as
  projected association scalars, and single-model grouping — `groupBy`
  alone returns buckets of records (a client-side reshape, zero IR);
  `.aggregate` collapses to typed group rows (a new statement kind whose
  results are deliberately not records); all ride the
  [projection design](implemented/projection.md).* *Update 2026-07-08 (later): grains
  1 and 3 BUILT — `sum`/`avg`/`min`/`max`, `groupBy` buckets with narrowed
  lookups, and `aggregate`/`having` via the `group` statement and the
  adapters' `group` method; grain 2 (`annotate`) still waits on joins.md's
  Scalar primitive.* *Update 2026-07-10: the Scalar primitive is built,
  and per-record aggregates now exist in two forms short of `annotate`:
  where-side association scalars ([scalar.md](implemented/scalar.md)) and
  [aggregate preloads](implemented/aggregate-preloads.md) (handle verbs +
  `Preload.aggregate(...)` demands); `annotate` (typed members) remains
  the projection-world residual.* *Update 2026-07-11: that residual is
  now its own fork record — [annotations.md](implemented/annotations.md),
  split from projection.md and deliberately deferred; `Select.computed`
  decided against (annotations would ride aggregate include nodes).*
  *Update 2026-10-14: design decided and BUILT the same day. An
  `annotations` entries list on each level's fetch (needed by derived
  values: an own-column derivation cannot be a correlated scalar), with
  `Preload.annotate` as the face and the relation verb as sugar; the
  aggregate-include-node ruling is reversed; the doc moved to
  implemented/.*
- **Batch iteration** — `find_each`/`in_batches` (AR), cursors/streaming
  (Prisma/Drizzle/Kysely). Nothing loads large tables safely today.
  *Fit: natural (keyset pagination over `id`). Update 2026-11-14: BUILT as
  `relation.batches({ size })`, one verb yielding arrays of records, a
  Stream and an async iterable at once
  ([effect.md](implemented/effect.md) "The dual stream"). Each batch is an
  ordinary select, so there is no new IR. Still open: driver cursors and
  row streaming, a per-record variant (declined: loop over the batch), and
  paging by anything other than `id` (the hardcoded-PK gap).*
- **Array columns on MySQL and SQLite, emulated over a JSON column** —
  ticketed 2026-12-21, not designed, not started. Array columns
  (`Column.Array(element)`, on Postgres, behind the `arrayColumns`
  capability) have no native type on MySQL or SQLite. The ticket is to
  serve the same column declaration there from a JSON column: the codec
  reads and writes a JSON array, and each array operation (`has`,
  `contains`, `containedBy`, `overlaps`, `length`, `at`, and whatever the
  later array slices add) lowers to that dialect's JSON functions with
  the same in-memory matcher semantics as the Postgres form. The field:
  Django's `ArrayField` is Postgres only; Prisma's scalar lists are not
  available on MySQL or SQLite; TypeORM's `simple-array` stores delimited
  text with no operators. Depends on the Postgres array columns,
  [array-columns.md](partially-implemented/array-columns.md) (slice 1
  built 2026-12-22), whose section "The emulation ticket stays open" says what
  an emulating adapter adds. Until built, developers on those databases
  declare `Column.Json` with an array schema. *Fit: natural (a typed
  dialect capability plus a lowering plugin), with the matcher-parity
  obligation per operator; open points are element types JSON cannot
  carry losslessly (bigint, numeric, instants) and null-element
  semantics.*
- **Array columns: left out by the design** — each item below is a
  ticket of its own, recorded 2026-12-21 with the Postgres design
  ([array-columns.md](partially-implemented/array-columns.md), slices 1
  and 2 built 2026-12-23). None is designed or started.
  - **Nested arrays** (`Column.Array(Column.Array(...))`, Postgres'
    multi-dimensional arrays). Refused at the declaration. Postgres
    requires rectangular shapes and subscripts across dimensions, which
    the operators, the codec and the matcher would each have to model.
    Until built: `Column.Json` with a nested array schema. The same
    ticket covers `pluck` of an array column per record or per group,
    which would be an array of arrays; a whole relation's `pluck` of one
    works.
  - **Json elements** (`Column.Array(Column.Json(...))`, `jsonb[]`).
    Refused at the declaration; a json array column (`Column.Json` with
    an array schema) covers the need with json's operators. The same
    ticket covers `pluck` of a json value per record or per group.
  - **Arrays of foreign keys as associations** (a `tagIds` array
    behaving as a hasMany). Out of scope by decision; the column works as
    a plain array, and `some`/`every` over its elements work.
  - **Ordering by a whole array** (and `gt`/`lt` on arrays, `min`/`max`
    over whole arrays, `Column.sortKey` on an array). Refused by
    decision. Postgres orders arrays element by element; the matcher
    would mirror it with each element kind's order and the text-order
    rule. Until built: order by `length()` or `at(0)`.
  - **`distinct` with an order over another pick in `pluck`**. Postgres
    requires a DISTINCT aggregate's ORDER BY to use only the aggregated
    value; the general case needs a subquery that deduplicates first, and
    a rule for which duplicate's order counts.
  - **More than one `element()` key in one grouping** (the cross product
    of two arrays). Refused by name.
  - **A client-side cure for `arrayAggregates`** (a plugin computing a
    per-record or per-group `pluck` from one extra fetch, for an adapter
    without the capability).
  - **A client-side cure for `elementGroupKeys`** (a plugin fanning out
    and aggregating in memory; design C in the record).
  - **Arrays whose lower bound is not 1** (`'[0:1]={1,2}'`). Text with a
    bounds decoration is refused at decode; a parsed one loses its bound
    (a pinned divergence for `eq` and `at`).
  - **Array slicing** (Django's `tags__0_2`, Postgres' `col[a:b]`), a
    derivation not yet designed.
- **Derivations over an aggregate in `having`** — found 2026-12-23,
  not started. The statement, the kysely adapter and the matcher take any
  derivation over an aggregate; the refs offer an array's own operators
  over `pluck` and nothing else, so `having((g) =>
  Time.startOf(g.max(...), ...))` cannot be written. *Fit:
  natural.*
- ~~**The matcher's `min` and `max` of a text column**~~ — cured
  2026-12-23 by [text-ordering.md](implemented/text-ordering.md): text
  compares in memory by the adapter's collation, or the column's own.
  `pluck` and the `min`/`max` of an array's text elements follow it too.
- **Equal `numeric` texts are two group keys in memory** — found
  2026-12-23, not started. `eq` holds `"1.5"` equal to `"1.50"`, but
  `groups.get("1.5")` misses the group Postgres returned as `"1.50"`, and a
  distinct projection computed in memory keeps both. The cure is one key
  per number (`Column.keyOf`), kept apart where the database stores decimals
  as text, as durations are. *Fit: natural.*
- **A temporal value with nanoseconds does not equal its stored row in
  memory** — found 2026-12-23, not started. Postgres rounds to
  microseconds when it stores or compares, and the matcher compares all nine
  digits. `Temporal.Now` in the polyfill gives milliseconds, so it takes a
  value from elsewhere or a native Temporal. *Fit: natural.*
- **NULLs last by default in `order()`** — **decided against**
  (Patrick, 2026-12-23). An `order()` entry that states no placement
  leaves it to the database: Postgres puts NULLs last ascending and first
  descending, MySQL and SQLite the opposite. `{ nulls: "last" }` states it
  where it matters. A default would make every descending `order()` with a
  limit on a nullable Postgres column sort the table, because `DESC NULLS
  LAST` cannot use an ordinary index, and it would change the results of
  released queries. `pluck` and the row a hasOne picks keep their
  own rule, NULLs last
  ([derived-values.md](implemented/derived-values.md) "NULL placement").
- **`Column.declarationOrder` on a Postgres enum column** — found
  2026-12-22, not started. The compiled `array_position(text[], column)`
  has no match for an enum type, so the query fails in the database. A
  text column works. The cure is a cast of the column to `text`. *Fit:
  natural.*
- **Operator breadth** — missing vs the field: `notIn`, `between` sugar,
  case-insensitive match (`ilike`), string sugar (`startsWith`/`contains`),
  array-column ops, JSON path ops (we have JSON *equality* with matcher
  parity; nothing else), full-text search. *Fit: natural, but every new op
  carries the matcher-parity obligation — each one must be defined for
  in-memory evaluation too, or explicitly rejected by the matcher with the
  "register an evaluator" error. Update 2026-07-11: the JSON slice is
  designed — [json.md](implemented/json.md) grain 2 (`orm.json.*` custom
  conditions, kysely bindings in the default plugin set, parity via
  `matches`). Update 2026-08-01: narrowed by
  [derived-values.md](implemented/derived-values.md), which gives the IR a
  uniform operand tree (`at`, `among`) so path comparison rides the
  existing op set and only `contains`/`has` stay custom conditions.
  That design also
  reaches the ordering, grouping, and aggregation slices of this entry,
  and the literal-union declaration order under "Enum helpers". Update
  2026-10-11: derived values are BUILT in full (every position, parity on
  PGlite and the matcher), json grain 2 (`at`, `contains`, `has`) with
  them; a new operator is now a definition plus a binding
  (`Derivation.define`), with the matcher-parity obligation carried by
  the definition's `evaluate`. Update 2026-12-21: array-column ops
  designed for Postgres in [array-columns.md](partially-implemented/array-columns.md)
  (three slices: `Column.Array` with `has`/`contains`/`containedBy`/
  `overlaps`/`length`/`at` as derivations; element predicates, derived
  arrays, element aggregates and `pluck` per record and per group;
  grouping by element), behind the `arrayColumns`, `arrayAggregates` and
  `elementGroupKeys` capabilities. Update 2026-12-22: the array operators'
  definitions, evaluators and SQL are designed as a plugin the kysely
  adapter mounts by default on Postgres, not as core derivations; a
  boolean-valued operand becomes a condition through one new form,
  `predicate`, which json's `contains`/`has` move to. Update 2026-12-22,
  later: slice 1 is BUILT (the column, `has`/`contains`/`containedBy`/
  `overlaps`/`length`/`at`, and the `predicate` form); slices 2 and 3 are
  not.*
- **Raw SQL escape hatch** — `find_by_sql`, `$queryRaw`, `sql` fragments
  (every comparison ORM has one). *Fit: tension.* Raw strings in the IR
  would break the HTTP-adapter portability and the matcher-parity
  invariant. The architecture's answer is custom Condition kinds plus
  adapter-side extensions (the matcher already supports registering
  evaluators for custom kinds), but no adapter exposes a way in yet — and
  a documented story here is what makes "the IR is closed" livable.
  *Update 2026-07-06: that story is now designed —
  [native-escape-hatch.md](implemented/native-escape-hatch.md) (named custom kinds,
  raw SQL fragments, forwarded native predicates, and the opacity
  semantics that keep both invariants restatable).*
  *Update 2026-07-07: forwarded native predicates are BUILT
  (`Condition.native`, moved from `Model.native` 2026-07-10 — see that
  doc's "What was built"); raw SQL rides the
  adapter's surface through them (the kysely adapter passes its `sql` tag
  into the callback) rather than existing as a core IR kind.*
  *Update 2026-07-10: the graduation path is BUILT too — custom conditions
  (`Condition.custom`: named, package-distributable, matcher-evaluable via
  definition-site `matches`, compiled per adapter via mounted bindings) —
  see that doc's "Custom conditions" section. Later the same day the
  type-level opacity brand landed as well (with the `matcher: { enabled }`
  setting — one exact-vs-derived split): this gap is CLOSED.*
- **Cursor/keyset pagination helpers** — Prisma `cursor`, various
  paginator gems. Composes from `where`+`order`+`limit` today, by hand,
  and the multi-column cursor needs an or-tree by hand. *The condition
  half is designed: `Condition.composite(r.publishedAt, r.id).lt([...])`
  in [custom-columns.md](implemented/custom-columns.md), "Composite
  comparison". A paginator helper over it is still open.*
- **Ordering by association columns** — *designed 2026-07-07:
  [joins.md](partially-implemented/joins.md) (per-row association scalars in `OrderEntry`;
  singular paths expose columns, plural paths aggregates only)* — and
  `NULLS FIRST/LAST`, which stays its own small `OrderEntry` flag.
- **Composite / custom primary keys** — `id` is hardcoded in `find`,
  include batching, lazy loads, and `record.include`. String ids work;
  renamed or composite PKs do not. AR/Prisma/TypeORM all support at least
  custom PK names. *Fit: natural but invasive (touches every load path
  and the IR's include nodes).*

## 5. Validations and lifecycle hooks

- ~~**Validations**~~ — shipped 2026-10-22 as the stance predicted:
  every write encodes through the column schemas, so a failing value is
  `Orm.ValidationFailed { model, issues }` in the error channel (the
  Standard Schema issue shape, paths prefixed with the slot key for
  nested rows), symmetric with decode on read; a `validate` hook raises
  the same error for model-level rules; uniqueness stays a database
  constraint surfaced as the adapter's `UniqueViolation` reason.
- ~~**Hooks/callbacks**~~ — shipped 2026-10-22 with the stance settled
  ([writes.md](implemented/writes.md) §6): hooks are ordinary instance
  methods discovered by reserved name (`validate`, `beforeCreate`,
  `beforeUpdate`, `beforeDelete`, `afterCreate`, `afterUpdate`,
  `afterDelete`), running inside the write's transaction with real
  `this`, free E and R. Before-hooks never mutate in place: they return a
  typed PATCH that merges over the payload, and the record returned is
  narrowed by what the patch can do. Query-side interception is the
  adapter plugin seam ([plugins.md](implemented/plugins.md)), already
  shipped; a materialization hook remains unbuilt.

## 6. Record/instance conveniences

- **`reload()`** — refetch by id in place. Trivial; missing.
- **Serialization** — `as_json`/`toJSON`/serializable_hash with
  include/except trees. Our `Preload.Resolved` types make serializer
  *inputs* safe but there is no serializer *output* helper. (A
  `toJSON` that walks loaded associations only — never lazy ones — would
  compose beautifully with the loadedness types.) *Update 2026-07-11:
  designed — [json.md](implemented/json.md) grain 3 (loaded-only walk,
  typed `Serialized` output; include/except trees deliberately deferred
  to a Column-annotation follow-up).* *Update 2026-10-12: BUILT
  ([json.md](implemented/json.md) "As built, slice 3"): `toJSON` on every
  record, loaded-only, typed as `Model.Serialized`; the options tree
  (only/except/methods) remains the follow-up.*
- **Enum helpers** — AR `enum` generates predicates (`user.admin?`),
  bang-setters, and scopes per value. We have `Column.Literal` columns and
  criteria narrowing, but no generated helpers.
- **JSON/serialized column helpers** — no `Model.Json` column type (users
  can pass any effect Schema, but nothing documented); AR `store`,
  Prisma `Json`, Drizzle `jsonb` are first-class. *Update 2026-07-11:
  designed — [json.md](implemented/json.md) grain 1 (`Column.Json` in
  phantom/validated forms, jsonb-by-default, the array-binding fiat and
  rich-value refusal). Update 2026-10-09: revised from first principles;
  json is kind `"json"` with canonical text as its wire form (door
  encodes, adapter binds raw, driver hands text back), top-level null
  excluded, operators gated by a column brand, whole-value equality a
  typed dialect capability (`jsonEquality`, developer-liftable by
  declaring `canonicalJson`), the array fiat gone; 2026-10-10 the phantom and bare forms dropped, `Column.Json(schema)` is the one form with `Schema.Json` as the explicit freeform spelling. Update 2026-10-10: grain 1 BUILT (json.md "As built, slice 1"). Update 2026-10-11: grain 2 BUILT on the where and order positions (json.md "As built, slice 2"). Update 2026-10-12: "json is json" BUILT (json.md "Revised 2026-10-12" and its as-built section): a json schema is a plain effect schema, column constructors inside it are refused, conversion is the developer's codec, `at` takes no column and reads the leaf at both levels, bigint ids under the polymorphic json layout ride as JSON strings. Update 2026-10-12: grain 3 (`toJSON`) BUILT (json.md "As built, slice 3"); the design is complete and the doc moved to docs/implemented/.*
- **Soft deletes** — `deleted_at` conventions (Sequelize paranoid, AR
  gems). Blocked on default-scope semantics; plugin territory. *Update
  2026-07-06: the plugin mechanism itself is designed —
  [traits.md](implemented/traits.md) (requirement-checked columns, scopes,
  members; re-derived 2026-10-25). Update 2026-10-28: traits BUILT; the
  reference `SoftDelete` trait (a nullable `deletedAt`, `active` and
  `deleted` scopes, `restore`, `restoreAll`) is the fixture in
  `tests/helpers/traits.ts` and the README's example. Default filtering
  stays declared, never implicit: the alternative to a default scope is
  recorded in [required-scope-groups.md](exploration/required-scope-groups.md).*
- ~~**`readonly` records / freezing**~~ — records are immutable values
  since 2026-10-17 (`include` returns a new record) and columns are
  readonly at the type level since 2026-10-22 (`update` returns a new
  record). **`dup`/`clone`** semantics remain open (a copy is
  `Model.create({ ...record })` minus the generated columns by hand).
  **Decoded json values are not frozen at run time** (ticketed
  2026-12-21): records are shared per row object within one load, so a
  json value mutated through a cast changes every holder of that row.
  Array columns ([array-columns.md](partially-implemented/array-columns.md))
  freeze decoded arrays; json values should follow (a deep freeze, so
  its cost on large documents is the open point).
- **Attribute API** — AR `attribute :x, CustomType`; we get most of this
  from effect Schema (custom codecs work today) but it is undocumented
  and untested as a public path, and two of its seams are silently wrong
  (group keys collapse into one bucket, the binder stringifies an
  instance). *Built 2026-10-13 ([custom-columns.md](implemented/custom-columns.md)),
  after a first-principles re-evaluation on 2026-10-12 and 2026-10-13
  against the built json and derived values. A custom column is
  an effect codec piped onto a base column (`Column.decodeTo(target, {
  decode, encode })`, the target a schema, a class spelled
  `Schema.instanceOf`), orders as its base by default, declares a sort
  key over a json base with `Column.sortKey` (which lowers through the
  `declarationOrder` channel), and drops `like`. The temporal and json
  columns move onto the same codec primitive, group keys intern by wire
  form through the column, and one non-JSON refusal covers the binder
  and the group key. The same doc designs `Condition.composite`, SQL row
  value comparison, which tuple sort keys lower to and keyset pagination
  wants on plain columns. Multi-column properties (`composed_of`) are
  not planned. Nothing blocks it.*
- **Identity map / unit of work** — MikroORM (and Hibernate-family) give
  one instance per row per context and flush-on-commit. Ours materializes
  fresh records per query (memoized identity only *within* a record's
  handles). This is a paradigm choice, not an omission to patch — but it
  belongs on the list because MikroORM users will look for it.

## 7. Runtime infrastructure

- **Instrumentation/logging** — AR notifications, Prisma `log`/tracing,
  Sequelize `logging`, Drizzle logger. We have no way to observe a query.
  *Fit: natural and cheap: one wrapper seam where relations hand IR to
  adapters (`Orm.configure({ onQuery })`), plus adapter-level timing.*
  *Update 2026-07-08, built 2026-10-15:
  [effect.md](implemented/effect.md) "The execution seam" (one attributed
  span per statement, OpenTelemetry database attributes, internals as
  `Effect.fn`; promise users see spans through
  `Orm.configure({ context })`). No separate `onQuery` hook.*
- **Error taxonomy** — `RecordNotFound` (we return `undefined` — a
  legitimate choice, but there is no `findOrFail`/`sole` for the
  throwing style), unique-violation mapping, typed constraint errors,
  stale-object errors. Prerequisite for `findOrCreateBy` and optimistic
  locking. *Update 2026-07-08, built 2026-10-15:
  [effect.md](implemented/effect.md) "Errors". The failure type is the
  adapter's, read through the Registry (`Adapter.FailureOf`), following
  Effect's one-error-with-a-`reason`-union convention; the kysely adapter
  declares `effect/sql/SqlError`, whose reasons cover unique violations,
  the constraint family and the retryable cases. Core owns only
  `QueryFailed` and `DecodeFailed`. No `RecordNotFound` and no
  `findOrFail`: `Effect.filterOrFail` is the Effect form, `undefined`
  checks the promise form.*
- **Multiple databases / replicas** — `.on(adapter)` covers manual routing
  well (arguably cleaner than AR `connects_to`); the mutable per-model
  override was deleted 2026-10-18 and its declared form, a per-model
  adapter service, is a recorded follow-up ([effect.md](implemented/effect.md)
  "Follow-ups"). No automatic read/write splitting, role switching, or
  shard selection.
- **Query caching** — AR per-request query cache, prepared-statement
  caches (adapter concern, but nothing coordinates it).
- **Live queries** — the `Adapter.subscribe` capability exists and is
  guarded in transactions, but **no consumer surface exists** (no
  `relation.subscribe(cb)` / `watch`). The IR-as-data design was chosen
  partly for this (ElectricSQL/PGlite); it is designed-for but unbuilt.
- **HTTP adapter** — same status: the whole IR is JSON specifically so a
  frontend can POST it, and no such adapter exists yet. (The "HTTP / live
  / wrapper adapters" row of the README status table.) *Update
  2026-07-11: the wire's SCOPE story is designed; 2026-07-12: BUILT —
  [forwarded-scopes.md](implemented/forwarded-scopes.md): every scope
  call emits its conditions as an ordinary `and` group carrying the
  call's identity as an inert symbol annex (`Query.scope`); a
  forwarding edge swaps groups for by-name arms
  (`@repo/orm/plugins/forward-scopes`, for a forwarding adapter's
  default set) and the backend resolves them against ITS defs
  (`@repo/orm/plugins/lower-scopes`) — no authoring surface, no
  executor changes, native-bodied scopes become remotely executable,
  and the backend gets the whitelist wire contract; the HTTP adapter
  itself remains unbuilt, and the two-edge round trip is simulated in
  tests over a JSON hop.*
- **forward-scopes and lower-scopes on the same adapter never finish** —
  mounted as `plugins: [forwardScopes(), lowerScopes({ models })]`, any
  query that calls a scope runs until the process is out of memory, with
  no error that names the cause. Found 2026-12-23; older than polymorphic
  narrowing and independent of it. The cause: forward-scopes replaces the
  scope's conditions with the scope's name; lower-scopes replaces the name
  with the conditions again and, by design, runs the new statement from the
  first plugin (`context.run`), so that the capability checks see it;
  forward-scopes then replaces the conditions with the name again. The
  comment in lower-scopes that says this ends assumes no plugin before it
  puts names back. In the other order the query fails with a clear error
  (the scope name reaches the adapter unresolved). The two plugins belong
  on different adapters, the client's and the backend's, so this is a
  setup mistake; the gap is that nothing refuses it by name. A check for
  both plugins when the adapter's plugins are mounted would do that.

## 8. Tooling & ecosystem

Not library code, but part of why the comparison ORMs feel complete:

- **Codegen from an existing DB** (Prisma introspect, Drizzle pull,
  kysely-codegen) — inverse of §3.
- **Data browser / studio** (Prisma Studio, Drizzle Studio).
- **Factories/fixtures for tests** (factory_bot; our `seed()` helper is
  bespoke per test suite).
- **Lint/diagnostics** (N+1 detectors like Bullet — largely obsoleted by
  typed preloads, but nothing catches an *over*-preload).
- **Docs site / generated API reference.**

## Covered differently (do not port)

Gaps someone might list that we consider solved by design — recorded so
they don't get "fixed":

- **`strict_loading` / N+1 detection** → lazy-by-default `Promise` typing
  plus `Preload.Resolved` demands make N+1 a *compile-time* error;
  runtime detectors are the workaround we don't need.
- **Association scopes (`has_many :recent_posts, -> { recent }`)** →
  scoped preloads (`includes({ posts: Post.scopes.recent })`) with
  subset-serving; AR's variant silently redefines what `user.posts`
  means, which the loadedness types make structurally impossible here.
- **`inverse_of`** → typed inverse selectors on the belongsTo side.
- **A `.generate` entry on a column that pipes its own generator** → not
  supported, by decision (user ruling 2026-12-22): a column's generator is
  declared in one place, either piped on the column (`Column.generate`) or
  as a `.generate` entry. The types and the runtime refuse the entry by
  name on a model, on a trait, and at `.with` when a trait's entry meets
  a host column with a piped generator; `{ override: true }` does not
  change that. To replace a piped generator, remove it from the column
  ([writes.md](implemented/writes.md) §5).
- **Query execution, pooling, dialects** → adapters, on purpose.
  The library will never own a connection.
- **Callbacks as the extension mechanism** → undecided (§5), but the bar
  is a seam that cannot silently mutate query semantics — the AR
  experience is the cautionary tale, not the spec.

## Suggested order of attack

1. ~~**Writes** (§1)~~ — shipped 2026-10-22 ([writes.md](implemented/writes.md)),
   with §5 (validations and hooks) in the same slice.
2. **Projection + aggregation** (§4) — the query features users will hit
   first; natural IR extensions. (`through` associations and association
   `exists` filters, formerly here, shipped 2026-07-06; aggregation
   grains 1+3 2026-07-08; projection 2026-07-11 — the residual is the
   deferred annotations fork.)
3. **Instrumentation seam + error taxonomy** (§7) — cheap, and
   prerequisites for several §1 conveniences.
4. **Schema story decision** (§3) — decide delegate-vs-own before the
   column metadata question (indexes/defaults) accretes ad hoc.
