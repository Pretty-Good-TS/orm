# Gap analysis — what established ORMs have that we don't

Date: 2026-07-05. Comparison set: **ActiveRecord** (the ergonomic north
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

Summary of the big five, in the order they block real usage:

| # | Gap | Fit |
|---|---|---|
| 1 | Writes: create/save/update/destroy, dirty tracking | core |
| 2 | Many-to-many & `through` associations | core |
| 3 | Migrations / schema tooling | core (likely delegated) |
| 4 | Query projection, aggregation, relation filters | core/natural |
| 5 | Lifecycle hooks & validations | natural, needs a design stance |

---

## 1. Writes and the persistence lifecycle

The single largest gap: **the ORM cannot INSERT anything.** The IR has
`Select`/`Update`/`Delete` only; `updateAll`/`deleteAll` are the sole write
paths, and they are bulk, criteria-driven, and return counts. Everything
below is table stakes in all six comparison ORMs.

- **`create` / `insert` (single + bulk)** — needs a `Query.Insert` IR node,
  adapter support, RETURNING/last-insert-id handling to materialize the
  created record, and DB-default awareness (columns the database fills).
  *Fit: core.* The IR extension is mechanical; the interesting decision is
  what `create` returns (a materialized record ⇒ RETURNING must be modeled
  per adapter).
- **`save` on records, with dirty tracking** — new-vs-persisted state,
  changed-attribute tracking (`user.email = x; user.save()` issuing a
  partial UPDATE), `changes`/`isDirty`. Records today are decode-once
  snapshots with no persistence state. *Fit: core; touches `materialize`
  and record identity.*
- **`record.update(attrs)` / `record.destroy()`** — single-record verbs
  (AR, Prisma delegate `update`/`delete` by id). Trivial once Insert/dirty
  state exist; destroy needs association `dependent` semantics eventually.
- **`upsert` / `ON CONFLICT`** — Prisma `upsert`, AR `upsert_all`, Drizzle
  `onConflictDoUpdate`. Needs conflict-target modeling in the IR.
- **`findOrCreateBy` / `firstOrCreate`** — sugar over the above, plus the
  race-condition story (rescue unique violation and retry) which requires
  a typed error taxonomy (§7).
- **Association writes** — `user.paymentMethods.create({...})`,
  `post.comments << comment`, assigning `belongsTo` (setting the FK — and
  for polymorphic, the type/ref per storage layout), nested attributes /
  Prisma nested writes. *Fit: natural after single-record writes; the
  polymorphic ref-writing logic already exists in `Polymorphic.refValue`.*
- **Timestamps** — automatic `created_at`/`updated_at` maintenance, `touch`.
  Everyone has it. *Fit: natural (write-path concern).*
- **Locking** — optimistic (`lock_version` compare-and-swap) and pessimistic
  (`SELECT ... FOR UPDATE`, an IR flag adapters may honor). *Fit: natural.*
- **Counter caches** — AR `counter_cache`; our fixtures literally have a
  `chargesCount` column maintained by nothing. *Fit: natural after hooks.*

## 2. Association shapes

- **Many-to-many** — no `has_and_belongs_to_many` / join-table story at
  all, and no **`has_many :through`** (AR's more general form; Prisma
  implicit/explicit m-n; Drizzle `relations` many-through; TypeORM
  `@ManyToMany`). *Fit: core.* `through` composes well with the existing
  machinery (an IncludeNode chain through the join model already batches;
  the type-level handle is a plain `hasMany` to the far side), but preload
  serving and FK resolution need a real design pass. `hasOne :through`
  falls out of the same work.
- **Association options we lack**: `dependent:` (destroy/nullify/restrict
  — blocked on single-record writes), association-level default ordering
  (we deliberately exclude order from *preloads*, but AR also orders lazy
  loads), `readonly`, `strict` FK constraint declarations.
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
  `Model.or` exists).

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
delegated: the model definition currently has nowhere to *declare*
DB-level facts (indexes, uniqueness, defaults, FK constraints), so any
generator has nothing to consume. Deciding whether column schemas grow
that metadata (effect Schema annotations would fit) is the design
decision here.

## 4. Query capabilities

Read-side gaps against AR/Prisma/Kysely, roughly ordered by pain:

- **Filtering by associations** — AR `joins(:x).where(x: {...})` /
  `where.missing`, Prisma relation filters (`some`/`every`/`none`),
  MikroORM nested where. We can preload and filter *in memory*, but cannot
  express "users WHERE EXISTS a payment method with status ok" in the IR.
  *Fit: natural and high-value — an `exists`-subquery Condition kind
  referencing an association keeps the IR JSON and the matcher can
  evaluate it against loaded rows; scopes on the target model could be
  reused as the inner filter (`u.paymentMethods.some(PaymentMethod.scopes.ok)`).*
- **Projection** — `select`/`pluck`/`distinct`/`ids`. Adapters always
  `SELECT *`; there is no way to fetch two columns or a distinct set.
  *Fit: natural (IR field + typed pick), with one wrinkle: partially
  selected records must be typed as partial or be a different value shape
  (AR's half-loaded records are a known footgun; Prisma's `select` narrows
  the return type — ours should too).*
- **Aggregation** — only `count()`. No `sum`/`avg`/`min`/`max`, no
  `groupBy`/`having` (AR `group`+`calculate`, Prisma `aggregate`/
  `groupBy`). *Fit: natural IR extension.*
- **Batch iteration** — `find_each`/`in_batches` (AR), cursors/streaming
  (Prisma/Drizzle/Kysely). Nothing loads large tables safely today.
  *Fit: natural (keyset pagination over `id`).*
- **Operator breadth** — missing vs the field: `notIn`, `between` sugar,
  case-insensitive match (`ilike`), string sugar (`startsWith`/`contains`),
  array-column ops, JSON path ops (we have JSON *equality* with matcher
  parity; nothing else), full-text search. *Fit: natural, but every new op
  carries the matcher-parity obligation — each one must be defined for
  in-memory evaluation too, or explicitly rejected by the matcher with the
  "register an evaluator" error.*
- **Raw SQL escape hatch** — `find_by_sql`, `$queryRaw`, `sql` fragments
  (every comparison ORM has one). *Fit: tension.* Raw strings in the IR
  would break the HTTP-adapter portability and the matcher-parity
  invariant. The architecture's answer is custom Condition kinds plus
  adapter-side extensions (the matcher already supports registering
  evaluators for custom kinds), but no adapter exposes a way in yet — and
  a documented story here is what makes "the IR is closed" livable.
  *Update 2026-07-06: that story is now designed —
  [native-escape-hatch.md](native-escape-hatch.md) (named custom kinds,
  raw SQL fragments, forwarded native predicates, and the opacity
  semantics that keep both invariants restatable).*
- **Cursor/keyset pagination helpers** — Prisma `cursor`, various
  paginator gems. Composes from `where`+`order`+`limit` today, by hand.
- **Ordering by association columns**, `NULLS FIRST/LAST`.
- **Composite / custom primary keys** — `id` is hardcoded in `find`,
  include batching, lazy loads, and `record.include`. String ids work;
  renamed or composite PKs do not. AR/Prisma/TypeORM all support at least
  custom PK names. *Fit: natural but invasive (touches every load path
  and the IR's include nodes).*

## 5. Validations and lifecycle hooks

- **Validations** — AR/Sequelize/MikroORM validate on save (presence,
  uniqueness, format, custom); Prisma pushes this to the schema layer. We
  validate **on read** (effect Schema decode) and not at all on write —
  because there is no write path. When writes land, the natural stance:
  effect Schema already carries per-column constraints and transforms, so
  encode-on-write through the same schema gives symmetrical validation
  for free; uniqueness stays a DB constraint surfaced through the error
  taxonomy rather than a pre-write SELECT.
- **Hooks/callbacks** — AR callbacks, Sequelize hooks, TypeORM
  subscribers, Prisma client extensions/middleware, MikroORM event
  subscribers. We have zero interception points: nothing observes a query
  being built, executed, or a record being materialized. *Fit: natural at
  two clean seams (adapter-call middleware; materialization hook), tension
  if modeled as AR-style model callbacks (before_save mutating state is
  the classic complexity source — a deliberate design stance is needed on
  whether we want them at all).*

## 6. Record/instance conveniences

- **`reload()`** — refetch by id in place. Trivial; missing.
- **Serialization** — `as_json`/`toJSON`/serializable_hash with
  include/except trees. Our `Preload.Resolved` types make serializer
  *inputs* safe but there is no serializer *output* helper. (A
  `toJSON` that walks loaded associations only — never lazy ones — would
  compose beautifully with the loadedness types.)
- **Enum helpers** — AR `enum` generates predicates (`user.admin?`),
  bang-setters, and scopes per value. We have `Model.Literal` columns and
  criteria narrowing, but no generated helpers.
- **JSON/serialized column helpers** — no `Model.Json` column type (users
  can pass any effect Schema, but nothing documented); AR `store`,
  Prisma `Json`, Drizzle `jsonb` are first-class.
- **Soft deletes** — `deleted_at` conventions (Sequelize paranoid, AR
  gems). Blocked on default-scope semantics; plugin territory.
- **`readonly` records / freezing**, **`dup`/`clone`** semantics.
- **Attribute API** — AR `attribute :x, CustomType`; we get most of this
  from effect Schema (custom codecs work today) but it is undocumented
  and untested as a public path.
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
- **Error taxonomy** — `RecordNotFound` (we return `undefined` — a
  legitimate choice, but there is no `findOrFail`/`sole` for the
  throwing style), unique-violation mapping, typed constraint errors,
  stale-object errors. Prerequisite for `findOrCreateBy` and optimistic
  locking.
- **Multiple databases / replicas** — per-model `adapter` override and
  `.on(adapter)` cover manual routing well (arguably cleaner than AR
  `connects_to`), but there is no automatic read/write splitting, role
  switching, or shard selection.
- **Query caching** — AR per-request query cache, prepared-statement
  caches (adapter concern, but nothing coordinates it).
- **Live queries** — the `Adapter.subscribe` capability exists and is
  guarded in transactions, but **no consumer surface exists** (no
  `relation.subscribe(cb)` / `watch`). The IR-as-data design was chosen
  partly for this (ElectricSQL/PGlite); it is designed-for but unbuilt.
- **HTTP adapter** — same status: the whole IR is JSON specifically so a
  frontend can POST it, and no such adapter exists yet. (Row 10 of the
  README status table.)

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
- **Query execution, pooling, dialects** → adapters, on purpose.
  The library will never own a connection.
- **Callbacks as the extension mechanism** → undecided (§5), but the bar
  is a seam that cannot silently mutate query semantics — the AR
  experience is the cautionary tale, not the spec.

## Suggested order of attack

1. **Writes** (§1: Insert IR → create → dirty save/update/destroy →
   timestamps → upsert) — unblocks real applications and most of §5/§6.
2. **`has_many :through` + many-to-many** (§2) — the largest read-side
   modeling hole.
3. **Association `exists` filters + projection + aggregation** (§4) — the
   three query features users will hit first; all natural IR extensions.
4. **Instrumentation seam + error taxonomy** (§7) — cheap, and
   prerequisites for several §1 conveniences.
5. **Schema story decision** (§3) — decide delegate-vs-own before the
   column metadata question (indexes/defaults) accretes ad hoc.
