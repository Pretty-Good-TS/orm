# Immutable records and record sharing

Status: IMPLEMENTED, built 2026-10-17 from the plan at
docs/superpowers/plans/2026-10-17-immutable-records.md; the "As built"
section at the end is the record. Dated 2026-10-16, decisions closed
2026-10-17. Amended 2026-10-22 by [writes.md](writes.md) §1: columns are
`readonly` on `RecordType` now that `record.update(changes)` exists (it
returns a new record built from the row the database returned), so the
runtime-writes rationale for `include.keepColumns` recorded below is
retired. The surface stays, for what it still does: it keeps the
receiver's column values and their narrowing and skips the refetch,
and values can no longer differ from what the record was materialized
with. The tests that wrote columns at runtime to prove the carve-out
were rewritten without runtime writes. Companion to [include-execution.md](include-execution.md):
that plan shares one child row object across the parents that reference
it; this one lets that sharing reach the records a caller holds, which is
only safe once a record's loadedness can no longer change under a
reference.

Examples use the test cast (tests/helpers/models.ts): `User` with
`paymentMethods = hasMany(PaymentMethod, { inverse: (p) => p.user })`, `profile = hasOne(Profile, { inverse: (p) => p.user })`,
and an `admins` scope declared with `narrows: true`; `Charge` with
`paymentMethod = belongsTo(PaymentMethod)`; `Note` with a polymorphic
`subject` on the columns layout; charges 1 and 2 reference payment method
1, charge 3 references payment method 3.

## Intent

A record's type says what it has loaded: `RecordType<Inst, I>` carries
the include tree `I`, and every served access, every lazy verb, and
`toJSON` are typed from it. The runtime today keeps that promise for a
reference the caller gets from a query, and breaks it in one place:
`record.include(spec)` writes the new branches into the receiver and
returns the same object. After

```ts
const user = await User.find(1);                       // RecordType<User, {}>
const more = await user.include({ paymentMethods: {} }); // RecordType<User, { paymentMethods: {} }>
```

`more === user`, so `user` is now loaded in a way its type does not say.
The runtime has to defend itself against the consequences: loadedness
may only ever grow, because a plain replacement could downgrade a branch
out from under a binding whose type still claims it. That rule guards
against a hazard the mutation itself creates. If `include` returned a
fresh record, the old reference would keep exactly the branches its type
names, the new one would carry the merge the return type names, and there
would be nothing to guard.

The same mutation is what makes sharing a record across parents unsafe.
When charges 1 and 2 both reference payment method 1, the adapter hands
back one row object under both charge rows, but materialization wraps it
twice, so `charges[0].paymentMethod !== charges[1].paymentMethod`. Sharing
one instance would mean `charges[0].paymentMethod.include(...)` silently
changes what `charges[1].paymentMethod` has loaded, with no type knowing.
Once `include` stops mutating, sharing is harmless and the row-level
sharing the reference plan already produces can surface at the record
level.

Decided: records are immutable with respect to loadedness; `include`
returns a new record; records are shared per row object within one load;
columns stay writable at runtime; `record.include(spec)` refetches the
receiver's own columns and drops query narrowing; the variant
`record.include.keepColumns(spec)` keeps the receiver's column values and
keeps narrowing, except for the columns associations route on. There is
no program-level or adapter-level default: the choice is made at the
call, one word away.

## Goals

- `record.include(...)` and `record.include.keepColumns(...)` never change
  the receiver. Each returns a new record of the same class carrying the
  merged include tree, the annotations, and the aggregates the merged
  demand resolves to.
- Within one load (one query result, or one `include` call), a row object
  the adapter attached under several parents materializes as ONE record
  instance, reachable from every parent.
- The include-tree half of the type contract is unchanged: both surfaces
  return `RecordType` over `MergeIncludes<I, I2>` and leave the receiver's
  type alone. The narrowing half becomes honest: the plain surface drops
  narrowing because it refetches; the `keepColumns` surface keeps it for
  exactly the columns it keeps.
- Columns stay plain writable properties at runtime, as today.
- A record built by the plain surface never carries a column value the
  database no longer has. A record built by `keepColumns` carries the
  receiver's current property values, runtime writes included, except
  the association-routing columns, which are always the fetched row's.

## Non-goals

- An identity map across loads. Two queries that return the same database
  row produce two records, as today. Sharing is per load, keyed by the
  adapter's row object, never by model and id.
- Freezing records. Columns are writable; annotation members keep their
  current definition (read-only when enumerable, a getter otherwise).
- Changing the merge. Both surfaces still merge the new spec with every
  branch the receiver has, and the merged demand is still refetched whole
  (the return type promises `I & I2`, so the new record must serve both).
  What goes is the in-place overwrite, not the merge.
- Sharing hasMany children. A child row belongs to one parent in the
  reference plan, so there is nothing to share; the memo covers it for
  free if an adapter ever shares one.
- A program-level or adapter-level default for `keepColumns`. A named
  variant at the call makes it unnecessary, and a type channel reading a
  registered default would either be unsound when the runtime side is
  forgotten or need a third surface for the opposite direction. A
  program that wants keeping everywhere writes the variant everywhere;
  enforcing that is a lint rule's job.
- Narrowing on the plain surface. Refetched columns may have changed, so
  the narrowing a scope or criteria established is gone by construction;
  the type says so.

## Anti-goals

- A reference whose type says a branch is loaded while the runtime says
  it is not, or the reverse. That is the failure immutability exists to
  remove; nothing here may reintroduce it, including through sharing.
- A reference whose type says a column is narrowed while the runtime
  holds a refetched value. The plain surface drops narrowing; the
  `keepColumns` surface drops it for the columns it refetches anyway,
  and refuses by name where it cannot tell at the type level which those
  are.
- Sharing two records with different loadedness because they have the
  same id. A payment method reached as `user.paymentMethods[0]` and the
  same payment method reached as `charge.paymentMethod` in one query come
  from two statements with two include trees, so they are two row objects
  and must stay two records.

## Constraints

- The project's writing style (no em dashes, no all-caps emphasis, plain
  voice) in code comments, docs, and test names.
- Declared over inferred: which columns are association-routing columns
  at the type level comes from a declared marker on the column
  (the discriminator phantom below), never from a naming convention.
- Record types stay homomorphic mapped types over the model's fields
  (renamable-references.md): the rename rig in tests/rename must pass
  unchanged, and hovers must not degrade into bare intersections.
- Public surfaces take constructors, never kind strings
  (constructors-not-kind-strings): the discriminator marker rides the
  `Column.PolymorphicRef` constructors.
- Only properly formed tests live in the repo.
- Baseline on 2026-10-17: 1187 tests, `pnpm typecheck` clean, the
  effect-first rework uncommitted on master's working tree. `pnpm lint`
  cannot run (no eslint config, pre-existing).
- The user never commits through the build; the build stops for the user
  to commit at task boundaries.

## The design

### Two surfaces, one builder

`include` stays a function-valued member defined on the record (the
`Object.defineProperty(record, "include", ...)` in `materialize`,
src/model/Record.ts near line 1268). It gains a property, so the value is
a function with `keepColumns` on it, the `Association.belongsTo.polymorphic`
shape:

```ts
record.include({ paymentMethods: {} })              // refetch columns, drop narrowing
record.include.keepColumns({ paymentMethods: {} })  // keep columns, keep narrowing
```

Both accept the same arguments as today's two overloads (a tree, or a
tuple of trees) and both return an `Orm.EffectPromise` of the new record.
Both route to one builder (`includeInto`) with a `keepColumns` flag.

`includeInto` keeps its shape: it reads the receiver's raw includes and
annotation specs, folds the new argument in, resolves the merged tree,
and runs one select by the receiver's id with the merged include nodes
and annotation entries. What changes is the tail. Instead of calling
`storePreload` and `storeAnnotations` on the receiver, it materializes a
new record from the fetched row with the merged tree and returns that.
The receiver's state, props, caches, and association handles are
untouched.

The new record is always materialized from the fetched row: branches,
polymorphic classes, annotations, aggregates, and the stored row that
lazy loads read foreign keys and polymorphic refs from all come from the
statement, so they agree with each other. Then:

- **Plain `include`.** Nothing is overwritten. The new record's columns
  are the fetched row's, decoded fresh. A value written at runtime on the
  receiver does not carry over; the receiver still has it.
- **`include.keepColumns`.** The new record's column properties are
  overwritten with the receiver's current property values, EXCEPT the
  association-routing columns: a belongsTo foreign key
  (`Reflect_.belongsToForeignKey`), and the columns of a polymorphic
  reference (`Reflect_.polymorphicRef`: the type and id columns, or the
  single delimited or json column). Those stay the fetched row's, so the
  visible column, the served branch, and a lazy load from the new record
  agree on the target. Every other column is the receiver's, runtime
  writes included. Reflection returns database column names; the copy
  loop runs over property names (`meta.columnNames`), so the builder maps
  between the two.

Annotations and aggregates are computed values, not columns. They always
come from the fetched statement, on both surfaces: a stale count on the
receiver is refreshed on the new record, as today.

The id used for the statement is `record.id`, as today, and a receiver
without an id still refuses with the existing message. A row that no
longer exists still fails with the existing message, as a defect
(effect.md's ruling).

### Narrowing follows the columns

Query narrowing (a scope declared with `narrows: true`, or `where`
criteria on a literal-union column) rides on records as the third
ingredient of a result type: `Result<Inst, I, N>` is
`Overlay<RecordType<Inst, I>, N>` (src/model/Relation.ts:1003), and the
loaded branches apply the same overlay (`Record.ts` around lines 431 to
474; `Define.ts` `findBy` near line 186 is the other consumer). `include`
is declared inside `RecordType<Inst, I>` and returns
`RecordType<Inst, MergeIncludes<I, I2>>`, so it cannot see N and always
drops it. For the plain surface that is now correct. For `keepColumns` it
is wrong: the column values are the receiver's, so their narrowing still
holds.

The record type therefore carries N itself: `RecordType<Inst, I = {}, N = {}>`,
with the overlay applied inside the type over the column block, and
`Result<Inst, I, N>`, `findBy`, and the branch types become uses of it.
The two surfaces then return:

- plain: `RecordType<Inst, MergeIncludes<I, I2>, {}>`;
- `keepColumns`: `RecordType<Inst, MergeIncludes<I, I2>, KeptNarrowing<Inst, N>>`,
  where `KeptNarrowing` drops any key of N whose column is a polymorphic
  discriminator. Foreign keys are never literal unions, so criteria never
  narrow them and they need no dropping.

The homomorphism constraint applies to every type introduced here:
overlays stay mapped types over the fields, never bare intersections.

### The discriminator phantom

At the type level a polymorphic type column is today indistinguishable
from any other literal-union column: `Column.PolymorphicRef.Discriminator<Names>`
(src/model/Column.ts near line 621) is `Schema.brand<Schema.Literals<...>, "orm/text">`,
the same type `Column.Literal` produces, and the polymorphic marker
`orm/polymorphicTargets` is a runtime annotation only. `KeptNarrowing`
needs to see it, so `Discriminator` gains a type-level phantom beside the
kind brand (a second brand, say `orm/discriminator`, under the same rule
tags ride: `TagOf` already excludes `orm/`-prefixed brands, so the kind
machinery, `toJSON` keys, and `Column.Kind` reads are unaffected; the
builder confirms this against `KindOf` and `Serialize`). Both producers
carry it: the `Column.PolymorphicRef.columns` spread and
`Column.PolymorphicRef.discriminator(...)` for a hand-written pair. The
single-column presets (`delimited`, `json`) are text and json columns,
never literal unions, so they are never in N and need nothing.

A discriminator hand-written as a plain `Column.Literal(...)` has no
phantom, so the type level could not drop it; until 2026-10-23 such a
model was refused under `include.keepColumns` at runtime. Since then
(docs/superpowers/plans/2026-10-23-foreign-key-list.md, decision 4) a
polymorphic member's type column must be the discriminator preset,
refused by name at reflection otherwise, so every discriminator carries
the phantom and `keepColumns` has nothing to special-case.

### Record sharing per row object

`materialize` gains a memo: a `WeakMap` from adapter row object to the
record built over it, created once per load and threaded through every
nested materialization (`storePreload` calling `materialize` for children,
through branches, polymorphic branches). Before building a record for a
row, `materialize` looks the row up; a hit returns the existing instance.
One memo spans the whole result of a statement: the root rows of a
relation read (`runAll` in src/model/Relation.ts maps `materialize` over
them) share one memo, so a belongsTo child row the adapter attached under
two root rows becomes one record under both. `includeInto` creates its
own memo for its one fetched row.

The key is the row object, never the id. A row object is produced by
exactly one statement under exactly one include node, so everything the
record is built from (class, children tree, annotations) is the same at
every hit, and the memo never merges two different loadednesses. This is
why sharing cannot violate the anti-goal above.

Consequences, by design:

- `charges[0].paymentMethod === charges[1].paymentMethod` after
  `Charge.includes({ paymentMethod: {} }).all()` on an adapter whose plan
  shares the row (kysely today, the planned `lower-includes` plugin, and
  FakeAdapter after this change).
- A column written through one parent is visible through the other,
  since there is one record. That is what sharing means, and columns are
  writable by decision.
- `charges[0].paymentMethod.include(...)` returns a new PaymentMethod
  that neither charge holds. Both charges keep the shared old one. That
  is the immutability half doing its job.
- A hasMany child is never shared in the reference plan (one parent per
  child row); nothing to do.

### FakeAdapter shares belongsTo children

FakeAdapter's `attach` (tests/helpers/FakeAdapter.ts) builds a fresh
object per parent for a belongsTo match (`{ ...match }`, then its own
nested attach) and likewise for a polymorphic belongsTo match. It must
instead share the way the reference plan does: one attached object per
(include node, matched table row) across the WHOLE select, pointed at by
every parent that references it, for plain and polymorphic belongsTo
alike. The scope is the statement, not one `attach` call: kysely batches
a belongsTo node over every parent at its level, so in
`Organization.includes({ memberships: { user: {} } })` user 1 is one
object under memberships of two different organizations. `attach`
recurses per parent today, so the map lives on the select call and is
threaded down. It is keyed by node and table row, never by table row
alone: two nodes on the same table in one tree (`paymentMethod` on a
charge and `paymentMethod` under a nested refund, say) carry different
subtrees and must stay two objects, or the memo would hand one node's
record to the other node's parent, the anti-goal above. The map holds the
annotated-and-attached object (annotation copies are per node).
FakeAdapter is the oracle for every parity test; without this, record
sharing is only observable on PGlite and the runtime suite could not pin
it. hasMany and hasOne attachment are unchanged (one parent per child
row).

### What the caches become

`chains`, `lazy`, and `lazyAggregates` on `RecordState` are private memos
(handle identity, one round trip per awaited chain). They stay as they
are. A new record starts with empty caches. Nothing else in
`RecordState` is written after construction once `includeInto` stops
calling the two store functions on the receiver; the two store functions
are then construction-only and may be folded into `materialize` if the
builder finds that cleaner.

### Tests

Existing tests that depend on the mutation move to the returned
reference:

- tests/runtime/preloads.test.ts "record.include preloads after the fact
  in one round trip": `expect(loaded).toBe(user)` becomes
  `expect(loaded).not.toBe(user)`, plus a check that `user` still has
  nothing loaded (awaiting `user.paymentMethods` issues a query).
- tests/runtime/annotations.test.ts "record.include(spec) adds and
  refreshes annotation members": `expect(withN).toBe(pm)` becomes
  `not.toBe`; the refresh after pushing a charge is observed on the
  record the second `include` returns, not on `withN`; `withK` is built
  from `withN` and keeps `n` at the refreshed value because the merged
  demand refetches annotations.
- tests/runtime/polymorphic.test.ts "record.include({subject: {}}) loads
  after the fact": reads `subject` on the returned record.
- The monotonic-merge test in preloads.test.ts and the aggregate-merge
  test in aggregate-preloads.test.ts already use the returned reference
  and must pass unchanged.

New runtime tests (tests/runtime/immutable-records.test.ts):

- The receiver is untouched: after either surface, the receiver's
  association is still lazy, the receiver's `toJSON` has no branch, and
  the receiver has no annotation member.
- Plain `include` refetches columns: write `user.email = "changed"` at
  runtime and edit the FakeAdapter row to a third value, then `include`;
  the new record has the database value, the receiver still has
  `"changed"`.
- `include.keepColumns`: same setup returns `"changed"`.
- The association exception: change a charge's `payment_method_id` in the
  FakeAdapter row after loading the charge, then
  `include.keepColumns({ paymentMethod: {} })`; the new record's
  `paymentMethodId`, its served `paymentMethod`, and a lazy load from it
  all show the new target, while a non-routing column written at runtime
  carried over. The polymorphic twin on `Note`: change the
  `subject_type`/`subject_id` pair, then `include.keepColumns({ subject: {} })`;
  the discriminator columns and the served class follow the database.
- The hand-written discriminator refusal (retired 2026-10-23: a plain
  `Column.Literal` type column is refused at reflection now, so the
  `keepColumns` refusal and its test are gone).
- Annotations and aggregates refresh on both surfaces.
- Sharing: `Charge.includes({ paymentMethod: {} })` yields one
  PaymentMethod instance for charges 1 and 2 (`toBe`), a different one for
  charge 3; a column write through charge 1 is visible through charge 2;
  `include` on the shared child returns a new record neither charge
  holds.
- Sharing with nested children: `{ paymentMethod: { user: {} } }` yields
  one shared PaymentMethod whose `user` is one record reached from both.
- Sharing across levels: `Organization.includes({ memberships: { user: {} } })`
  yields one User 1 instance under memberships of organizations 1 and 2.
- Polymorphic sharing: `Note.includes({ subject: {} })` yields one User 1
  instance under notes 1 and 3.
- Sharing through a through path: a target reached under two join rows is
  one record (organization 1 under user 1's two memberships).
- Two nodes on one table stay two records: a tree naming the same target
  table under two different nodes gives different instances for the same
  id, each carrying its own node's children.
- Not shared across statements: two separate queries produce different
  instances for the same id.

Type tests (a new tests/types/immutable-records.test-d.ts):

- Both surfaces accept a tree and a tuple of trees; `include.keepColumns`
  is a property of `include`, not a method on the record.
- Narrowing: a record from `User.admins().first()` has `role: "admin"`;
  after `include({ paymentMethods: {} })` the result's `role` is the
  declared union again; after `include.keepColumns({ paymentMethods: {} })`
  it is still `"admin"` and `paymentMethods` is loaded.
- The discriminator drop: a `Note` narrowed by `where({ subjectType: "User" })`
  loses that narrowing through `include.keepColumns` while a sibling
  non-discriminator narrowing on the same record survives.
- A branch record keeps its narrowing shape through the new
  `RecordType<Inst, I, N>` (the existing scoped-preload type tests pass
  unchanged).
- The discriminator phantom does not leak: `KindOf`, `TagOf`, `toJSON`
  key selection, and `Column.Kind` reads on a `Column.PolymorphicRef.columns`
  model are unchanged (tests/types/polymorphic.test-d.ts and
  tests/types/columns.test-d.ts stay green).

Integration (tests/integration/kysely.test.ts): the sharing pin on PGlite
(one instance for charges 1 and 2), since kysely's plan is the one that
shares today.

### Docs to touch on build

- This document moves to docs/implemented/immutable-records.md with an
  "As built" section.
- docs/README.md: add it to the implemented list; remove it from the
  designing list.
- docs/implemented/effect.md: the `record.include` mention at line 78
  and the defect ruling at line 687 stay true; add a sentence that
  `include` returns a new record and name the variant.
- The `include` doc comment in src/model/Record.ts (above the two
  overloads near line 845) and the `includeInto` comment (near line 2057)
  say the receiver is untouched and describe `keepColumns`, the
  association exception, and the narrowing rule.
- docs/implemented/renamable-references.md's polymorphic column section,
  one sentence on the discriminator phantom.

### Left to the builder

- How the memo threads through `materialize`: an extra parameter, or a
  small materialization context object. Either is fine; it must not be
  module state.
- Whether `storePreload` and `storeAnnotations` fold into `materialize`
  once they are construction-only.
- How FakeAdapter keeps one attached object per (node, matched row)
  within a select (a `Map` keyed by node holding a `Map` from table row
  to attached object is the obvious shape).
- The exact plumbing of N through `RecordType` and the branch types,
  within the homomorphism constraint, and the name and placement of
  `KeptNarrowing`; how the `keepColumns` surface captures N (a `this`
  parameter on the variant's signature is the expected shape).
- The exact name of the discriminator phantom brand and where its reader
  lives.
- Test file organization within the names above.

## For the user

Settled with the user before the build (recorded here so the builder
never guesses):

- **Plain `include` refetches.** A record built by it never carries a
  column value the database no longer has. The first draft defaulted the
  other way and was reversed because of the stale-value hazard.
- **Association-routing columns are always fetched**, even under
  `keepColumns`, so the visible foreign key, the served branch, and lazy
  loads agree on the target.
- **Narrowing follows the columns.** Kept columns keep the receiver's
  query narrowing; refetched columns lose it. This is why the record
  type carries N from now on, and why discriminator columns get a
  type-level phantom (and, since 2026-10-23, why a polymorphic type
  column must be the preset that carries it).
- **No program-level or adapter-level default.** Two drafts had one (a
  Registry setting, then an adapter declaration); both were dropped once
  the variant became a named surface, since a default would need a third
  surface for the opposite direction and a type channel with its own
  soundness residual.
- **Naming.** `record.include.keepColumns(spec)`, a property on the
  `include` function (the `Association.belongsTo.polymorphic` shape).
  Alternatives considered and set aside: an options object
  `{ keepColumns: true }` (needs a conditional return type on an option
  literal and a non-literal case), `refetch` (names the common case
  rather than the exception), `retainColumns` and `preserveColumns`
  (longer, no more precise).

## As built

Built 2026-10-17, inline from the plan, with a code review after the
type-level work and a final full-diff review. 1215 tests (1187 at
baseline), `pnpm typecheck` clean.

- **The record type carries N.** `RecordType<Inst, I = {}, N = {}>` in
  src/model/Record.ts applies the narrowing in the mapped type's leaf arm
  (`K extends keyof N ? Inst[K] & N[K] : Inst[K]`), so the type stays one
  homomorphic mapped type over the model's fields. `Overlay` is deleted;
  `Result` (Relation.ts), `findBy` (Define.ts), the six branch arms of
  `ManySubHandle` and `OneSubHandle`, and `Model.RecordType` are uses of
  the third parameter.
- **The two surfaces.** `include` is a property typed `IncludeDoor<Inst, I, N>`:
  two call signatures (a tree, a tuple of trees) returning
  `RecordType<Inst, MergeIncludes<I, I2>, {}>`, plus `readonly keepColumns`
  with the same two signatures returning `KeptNarrowing<Inst, N>`. No
  `this` parameter was needed: N is in scope on the record type.
  `KeptNarrowing` maps N and drops every key whose column reads
  `Column.IsDiscriminator` true, and every key naming no column (the
  relation-level opacity mark never reaches a record). At runtime the door
  is built on first access and then replaces its getter, so a record that
  never calls `include` pays one closure, as before.
- **The discriminator phantom.** `Column.PolymorphicRef.Discriminator<Names>`
  is a second `Schema.brand`, `orm/discriminator`, over the text-kinded
  literal union; `discriminator(targets)` pipes it at runtime, and the
  `columns` spread goes through that function. `Column.IsDiscriminator<V>`
  reads it off `NonNullable<V>`'s brand keys, answering false for a wide
  (`string`) brand key. `KindOf` still reads `"text"`, `TagOf` still
  excludes it, and the serializer's key selection is unchanged (pinned in
  tests/types/polymorphic-ref-columns.test-d.ts).
- **The builder.** `includeInto(record, includes, keepColumns)` keeps its
  front half and materializes a new record from the fetched row with the
  merged tree. Under `keepColumns` it copies `record[prop]` for every
  property whose database column is not in `Reflect_.routingColumns(cls)`
  (plain belongsTo foreign keys, picked or conventional, and the columns a
  polymorphic reference reads). The refusal of a model with a hand-written
  discriminator under `keepColumns` (`Reflect_.handWrittenDiscriminators`)
  was deleted 2026-10-23 with the presets made mandatory at reflection.
  `storePreload` and `storeAnnotations` are
  construction-only: the cache deletes are gone and
  `RecordState.rawAnnotations` is readonly, set in the state literal.
- **The memo.** `MaterializeMemo = WeakMap<Adapter.Row, unknown>` is a
  required parameter of `materialize`, threaded through `storePreload`;
  one per relation read (`runAll`), per lazy statement (`loadStatement`),
  and per `includeInto` call. The record is memoized right after its state
  is attached, before its children materialize.
- **Ruling: served singular views are memoized on the child.** The spec
  described a served belongsTo value as "the record itself", but a served
  singular is a `Proxy` over the record (the `.query` anchor and scope-call
  chaining ride on it), and it was memoized per parent, so two parents
  sharing one record handed out two proxies and
  `charges[0].paymentMethod === charges[1].paymentMethod` was false even
  though `[$state]` was one. Decided with the user: `RecordState.views`
  memoizes the view on the target record per association key and chain
  key, captured by the first parent that serves it, for belongsTo and
  polymorphic belongsTo members only: their anchor conditions and lazy
  chains depend on the parent only through the foreign-key value, which is
  the child's id for every sharing parent, and the adapter, which is the
  load's. A hasOne or hasOneThrough target can be shared as well (a
  through path's last hop is a belongsTo node, so two owners' first
  membership can point at one organization row), but its anchor routes by
  the parent's id, so those views stay per parent; the final review caught
  this and a test pins it (the shared through target chains by its own
  parent with derived serving off). The user-visible promise stands as the
  spec wrote it. Known residual: `KeptNarrowing` drops discriminator and
  tagged keys, so a foreign key narrowed through the explicit `narrow<>`
  hatch is dropped when it is tagged; an untagged foreign key or
  polymorphic id column under `narrow<>` keeps a narrowing the refetch may
  invalidate, since no declaration marks it. The view memo retains the
  first parent for as long as the child is held, a bounded cost accepted
  as built.
- **FakeAdapter.** `attach` takes a `Shared` map
  (`Map<Query.IncludeNode, Map<Row, Row>>`) created per `select`; a
  belongsTo or polymorphic match resolves through `sharedChild`, one
  annotated-and-attached object per (node, matched table row). hasMany and
  hasOne attachment are unchanged.
- **Tests moved.** The three the spec named, plus one it missed:
  tests/runtime/serialize.test.ts "a record widened after load serializes
  what it now holds" asserted the receiver gaining the branch (the
  anti-goal) and now asserts the receiver's `toJSON` has no branch.
  Runtime column writes in tests need `as typeof record.col`, since value
  types are kind-branded; runtime writability is unchanged.
- **New tests.** tests/runtime/immutable-records.test.ts (20: the receiver
  untouched, columns on both surfaces, the association exception for a
  conventional foreign key, a picked foreign key, a polymorphic pair and a
  null pair, the model-level refusal, annotation and aggregate refresh, and
  the eight sharing cases), tests/types/immutable-records.test-d.ts (7),
  additions to tests/types/polymorphic-ref-columns.test-d.ts, and the PGlite
  sharing pin in tests/integration/kysely.test.ts.

## As built: a list of records (2026-11-14)

`SomeModel.include(records, spec)` and
`SomeModel.include.keepColumns(records, spec)`: `record.include` for a
list. Dire calls the low-level Rails `Preloader` on arrays it already
holds in 7 places, and `record.include` costs one round trip per record.
The goals, non-goals and anti-goals above bind it unchanged.

```ts
const loaded = await SomeModel.include(records, { children: true });
const kept = await SomeModel.include.keepColumns(records, { children: true });
```

- **The result** is what `record.include(spec)` (or its `keepColumns`
  variant) returns for each input, in input order, as new records. The
  inputs are untouched. The call is lazy and dual like every read, with
  no adapter requirement, since records capture their adapter.
- **Statements.** `includeMany` (src/model/Record.ts) groups the inputs
  by adapter and loaded state and runs one select per group: `id in
  (...)` with the group's merged include nodes and annotation entries.
  The merge is the one `includeInto` uses, so each output serves its own
  `I & I2`, and a record never gains a branch from another record's
  state. An empty list runs no statement.
- **Comparing loaded states** (`sameLoadedState`): the same raw spec
  value under every branch key, and the same annotation specs. Plain
  trees (`{}`, nested plain objects) compare by shape, so bare records,
  records a write built, and records loaded with the same plain includes
  in separate queries all share a statement. A scoped branch, an array
  value and an annotation spec compare by identity only: records of one
  query share them, and two queries that spelled them separately are two
  states. That costs a statement and can never hand a record the wrong
  branch, which judging scope expressions equal by shape could.
- **Not done.** An empty list checks its spec and runs nothing. The ids
  of a group go in one `in` list with no chunking (as `find` does), so a
  very large list can exceed a driver's parameter limit. `includeInto`
  was left as it is, not rebuilt over `includeMany`. Records loaded
  inside a transaction stay bound to it, so `SomeModel.include` on them
  after the commit is refused like any other read through them.
- **Sharing follows the per-load rule.** One memo per statement, so a
  row materializes once: shared belongsTo children are one record, and
  on the plain surface two inputs with one id share one output. Under
  `keepColumns` every input gets its own output (the second is
  materialized from a copy of the root row, over the same child rows),
  since each keeps its own column values. The routing-column exception
  is `includeInto`'s.
- **Refusals**, as defects like `includeInto`'s: an element that is not
  a record, a record of another model (naming that model's `include`),
  a record with no `id`, all before any statement, and rows that no
  longer exist, naming every missing id of the whole call.
- **Types.** `Record_.ListIncludeDoor`: the record surface's two doors
  (a tree, or an array of trees) on both surfaces. `Inst`, `I`, `N` and
  the loadedness mode are inferred once from the list's element type
  (`readonly RecordType<Inst, I, N, L>[]`, which works because query
  results are instantiations of that alias), and the result is a list
  of `RecordType<Inst, MergeIncludes<I, I2>, ...>`, the plain surface
  with `{}` narrowing and `keepColumns` with `KeptNarrowing<Inst, N>`.
  A list mixing loaded states does not infer one `I` and is a type
  error. Type it by the accepting form.
- **The model is not checked against the records at the type level.**
  `SomeModel.include.keepColumns` is a property read, so its `this` is
  the door, not the class, and the model's instance type is not in reach
  there. Both surfaces therefore take `Inst` from the records, and the
  spec is checked against it. A wrong model with a spec valid for the
  records' model compiles and is refused at runtime by name. At runtime
  the static is a getter that binds the class it was read from.
- **Matching rows to inputs** goes through the wire form of the decoded
  id (`Column.encode`), on both sides, so a codec on `id` and a driver
  that spells the key differently both match. The `id in` values are
  encoded the same way. `includeInto` still sends its one id unencoded
  (the gap noted for `find` in effect.md §14).
- **Tests.** tests/runtime/include-list.test.ts,
  tests/types/immutable-records.test-d.ts ("SomeModel.include over a
  list"), two sites in the rename harness (a tree, and the array door on
  `keepColumns`), and a PGlite case in tests/integration/kysely.test.ts.
