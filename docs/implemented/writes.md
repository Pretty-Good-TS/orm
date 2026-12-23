# Writes

Status: IMPLEMENTED, built 2026-10-21/22 from the plan at
docs/superpowers/plans/2026-10-21-writes.md; the "As built" section at
the end is the record of every deviation. Designed 2026-10-21. Closes
gap #1 of [gaps.md](../gaps.md) (writes and the persistence lifecycle)
and the design stance gap #5 asked for (validations and hooks), on the
Effect substrate [effect.md](effect.md) built for exactly this ("writes
need the error channel"). The two write stand-ins that existed before,
`updateAll` and `deleteAll`, were placeholders and constrained nothing
here; one of their behaviors changed (encoding moved inside the effect,
see "Errors").

Examples use the test cast (tests/helpers/models.ts) where a concrete
association helps, generic names elsewhere.

## Intent

An application cannot be written on this library today because it
cannot insert a row. This design adds the full persistence lifecycle:
inserting, updating and deleting single rows and sets, nested writes
through associations, upserts, app-side value generation, model-level
validation and hooks, and the presence (required or optional) of
associations, which writes need and reads were lying about.

The design is shaped by three things the library already is:

1. **Records are immutable values** ([immutable-records.md](immutable-records.md)).
   `include` returns a new record. Writes follow: `update` returns a new
   record and the receiver stays what it was. There is no `save`, no
   dirty tracking, no assignment-then-persist. A write is a description
   of a change, which is also what the Effect view wants it to be.
2. **The Effect view is the real one** (effect.md §1). Every write is an
   `Orm.EffectPromise`; failures a correct program must handle ride E,
   requirements ride R, and hooks and generators add to both so a
   terminal's type tells the truth about what the write can fail with
   and needs. The promise view is the erasure, as everywhere.
3. **Declared over inferred.** Nothing about a write is read from a name
   or a value's shape. Which columns are generated, defaulted, immutable
   or timestamps is declared on the column; whether a hasOne is required
   is declared on the association; which of three things a value in a
   payload slot means is decided by what the value is, never by what it
   looks like.

The closest convention in Effect itself is `effect/schema`'s `Model`
module: one field declaration deriving `select`, `insert` and `update`
variants, with `GeneratedByDb`, `DateTimeInsert`, `DateTimeUpdate` and
`FieldExcept(["update"])` as the per-field markers, and
`insert.makeEffect` filling generated values from the Effect `Clock`.
This design is that idea in this library's vocabulary: the variants are
`Model.Values<T>` and `Model.Changes<T>`, derived from column brands,
and generation runs on the fiber.

## Goals

- `create`, `update`, `delete` on records, relations and handles, with
  `updateAll`, `deleteAll`, `insertAll`, `upsert`, `upsertAll` and
  `findOrCreateBy` as the set forms, all typed, all `EffectPromise`s.
- Payload types derived from the columns block, so a missing required
  column, an unknown key, a wrong type, a write to a generated or
  immutable column, or a mismatched identity tag is a compile error.
- Nested writes through associations to any depth, with the returned
  record loaded exactly as far as the payload built.
- Association presence that is true: a nullable key means `| undefined`,
  a required one means `R`, and a required reference that finds no row
  is a typed failure.
- App-side value generation (timestamps, ids, derived columns) that goes
  through the type check and the Effect `Clock`.
- Model-level validation and hooks as ordinary instance methods with
  real `this`, Effect-typed, running inside the write's transaction.
- One new statement kind and one flag on an existing one, so adapters
  and plugins see writes through the same onion as reads.

## Non-goals

- Dirty tracking, `save`, `Model.new` or any unsaved-instance state.
  Payloads are plain objects; `Model.Draft` (below) exists only for the
  duration of a hook call.
- `dependent` on associations (destroy, nullify, restrict on delete).
  The option is reserved; nothing reads it. Database foreign keys carry
  restrict semantics meanwhile.
- Default scopes and soft delete: [traits.md](../implemented/traits.md).
- Counter caches, pessimistic locking (`FOR UPDATE`), database-side
  expressions in payloads (`now()` as a value). A write carries wire
  values only.
- Declared virtual inputs (a `password` that becomes `passwordDigest`).
  `beforeCreate` covers it with a plain extra argument today; a declared
  `.inputs` chain step is a recorded follow-up.
- A compound write statement for forwarding adapters (an HTTP adapter
  running a nested write atomically on its far side). Multi-statement
  writes need `begin` for now; the compound form is a follow-up.
- Freezing records at runtime. Columns become readonly at the type
  level here; a runtime freeze is a follow-up because `materialize`
  replaces the `include` getter lazily and the record memo relies on
  defining properties after construction.
- `reload()`. `record.include({})` already refetches the row.

## Anti-goals

- A hook that silently changes what the caller asked to write, or that
  can halt a write without a typed failure. Before-hooks return explicit
  patches; vetoes are failures in E.
- Guessing a payload value's meaning from its shape (is this object a
  row to insert or a patch to apply?). Each meaning has its own value.
- A loaded association that lies: a hasMany branch that holds only the
  children a write appended, a belongsTo branch kept across a change to
  its key, a required member typed `R` over a `null` key.
- Reading presence, generation or immutability from column names.
- An adapter that silently drops `returning`, `onConflict` or a nested
  write it cannot run. Refuse or emulate, never skip (the IR contract).

## Constraints

- The IR stays plain JSON in wire form (`Wire.assert` on every row).
- The in-memory matcher and FakeAdapter stay the oracle: every statement
  core emits runs on FakeAdapter with the same semantics as SQL.
- Rename safety: every key a user writes in a payload, a generate block
  or a hook signature is a property key of a homomorphic type over the
  columns or the instance, never a string.
- The lint rule for the one closure-shape trap this design introduces
  goes to [eslint-plugin.md](../designing/eslint-plugin.md), not into the types.

---

## 1. Records are immutable, columns are readonly

`RecordType` maps columns as `readonly`. The immutable-records ruling
kept columns writable at runtime because nothing else could change a
value; with `update` that reason is gone, and the "runtime writes ride
`include.keepColumns`" carve-out is retired: `keepColumns` keeps the
receiver's column values, which can no longer differ from what it was
materialized with. The surface itself stays (it still keeps narrowing
and skips the refetch); only its runtime-writes rationale goes.

`record.update(changes)` returns a new record built from the row the
database returned (§8, `returning`). The receiver is unchanged and
stale. `record.delete()` returns `void`. A record passed into another
write (as a payload value, §4) is likewise a value and stays stale.

### What `update` keeps loaded

The new record keeps the receiver's loaded branches, annotations and
aggregates, except:

- a branch routed through a column that changed (a belongsTo whose key
  is in the changes, a polymorphic member whose type or id or ref column
  is) is dropped, at the type level (`Omit` over the members whose
  routing columns intersect `keyof C`, the `KeptNarrowing` precedent) and
  at runtime;
- a branch named in the payload (§4) comes back loaded with the rows as
  they are after the write;
- narrowing `N` is kept for columns not in the changes and replaced by
  the change's literal type for columns that are, folded with what a
  before-hook's patch can do to them. The patch's type is readable on
  the instance (the hook's return type, unwrapped from `Effect`,
  `Promise` and `void`), so per column `K` the narrowing is exact over
  the possible outcomes:
  - the patch cannot name `K`: the payload literal;
  - the patch always sets `K` (no `void` or `undefined` arm in the
    result, `K` required in it): the patch's type for `K`, since the
    caller's literal never survives;
  - the patch may set `K` (a `void` arm, or `K` optional): the payload
    literal, or the kept narrowing when the payload did not name `K`,
    unioned with the patch's type for `K`.
  So `ticket.update({ status: "closed" })` on a model whose
  `beforeUpdate` may return `{ status: "pending" }` reads `status:
  "closed" | "pending"`. The same fold applies to `create` with
  `beforeCreate`, to the `N[K]` typing of a relation's `create` (§2), and
  at every nesting level to the nested models' own hooks. A promise hook
  whose patch type is `any` counts as "may set anything", widening every
  column. (Builder check 2026-10-21; precision settled with the user.)

## 2. The verbs

| verb | lives on | returns | hooks | generation | nesting |
|---|---|---|---|---|---|
| `create(values)` | model, relation, handle | record | yes | yes | yes |
| `create([values, ...])` | model, relation, handle | records | yes, per row | yes | yes |
| `insertAll(rows, { onConflict? })` | model, relation, handle | count | no | yes | no |
| `update(changes)` | record | record | yes | yes | yes (§4) |
| `delete()` | record | void | yes | no | no |
| `updateAll(changes)` | model, relation, handle | count | no | `onUpdate` generators only | no |
| `deleteAll()` | model, relation, handle | count | no | no | no |
| `upsert(values, options)` | model, relation | record | no | yes | no |
| `upsertAll(rows, options)` | model, relation | count | no | yes | no |
| `findOrCreateBy(criteria, extra?)` | model, relation | record | create hooks, on the create path | yes | no |

`create`, `insertAll`, `upsert`, `upsertAll` and `findOrCreateBy` join
`relationMethods` and so the reserved scope names, as do `values` and
`changes` (§3). `update`, `delete`, `patch` (§6), the hook names (§6)
and the existing record members (`include`, `toJSON`) become reserved
COLUMN names, refused at `Model.define` like reserved scope names: a
column called `delete` would shadow the verb. (List confirmed with the
user 2026-10-21.)

Bulk verbs never run hooks, by contract; that is what the bulk verb is
for, as `update_all` is in ActiveRecord. `upsert` runs none because the
statement cannot say, on every dialect, whether it inserted or updated.
`updateAll` does apply `onUpdate` generators (`updatedAt`), because that
is the column's own contract, not a hook. A row-aware generator (§5,
the `.generate` step) with `onUpdate` has no row on a bulk verb, so
`updateAll`, `upsertAll` and the update arm of `upsert` are refused at
the type level (`Orm.TypeError` naming the column) on a model that
declares one, unless the changes supply every such column explicitly,
in which case no generator would have run anyway. Never skipped. (Builder
check 2026-10-21, my call.)

**An empty request is a no-op.** `record.update({})` and `updateAll({})`
run no statement and no hooks; the record form returns the receiver by
reference (the rule for any row a write did not touch, §3) and the bulk
form returns zero. `onUpdate` generators fire only when the caller's
request is non-empty, so an empty update never becomes a touch of
`updatedAt` on one row, let alone on every row of a relation. A
deliberate touch is spelled explicitly, `record.update({ updatedAt:
now })`, which the type allows since an app-generated column accepts an
explicit value. (Settled with the user 2026-10-21.)

### Relation and handle `create`

A relation's `create` inherits its equality conditions as defaults
(implementation-plan.md "NOTES FOR THE WRITES DESIGN", item 1): at
runtime every `eq` arm at the top-level AND of the relation's
conditions, descending into `and` groups (scope call groups included),
never into `or` groups, fills a column the payload leaves out. An
explicit value wins. At the type level the relation's narrowing `N`
(declared `narrows`, criteria on literal columns) makes those keys
optional in the payload and types them as `N[K]`; `N` is always a
subset of the runtime equalities (a declared `narrows` must be implied
by the body), so the optionality is sound.

Association handles carry `create` where the routing is a key on the
child:

- **hasMany handles, in every state**, plain or scoped
  (`user.paymentMethods.cards().create({...})`): the foreign key, the
  polymorphic type filter of a polymorphic inverse, and the chain's equalities
  are the defaults. On a loaded handle the array you hold does not grow;
  the new child is the return value.
- **unloaded hasOne handles** (`user.profile.create({ bio })`): the same
  routing. Loaded and present, the member is the record itself; loaded
  and absent, it is `undefined` and the door is `Profile.create({ user })`.
  The absent branch stays `undefined` (truthiness checks and the
  lazy-form assignability depend on it) and never becomes a handle.
- **belongsTo and polymorphic handles do not.** Creating the target is
  half the job; the receiver's key must then change, which is a write to
  the receiver that returns a new record. That is `charge.update({
  paymentMethod: {...} })` (§4).
- **through handles refuse it** (and `insertAll`): the join row needs
  values of its own. `updateAll` and `deleteAll` on through handles stay
  as they are.

### `upsert` and `findOrCreateBy`

```ts
SomeModel.upsert({ id, ...values })                                   // conflict on the primary key: `id` required in the payload
SomeModel.upsert(values, { conflict: (c) => [c.email] })              // conflict on a declared unique set
SomeModel.upsert(values, { conflict: (c) => [c.email], update: (c) => [c.name] })
SomeModel.upsertAll(rows, { conflict: (c) => [c.email] })             // count back, same options
SomeModel.insertAll(rows, { onConflict: "skip" })                     // import that skips rows already present
SomeModel.findOrCreateBy({ email }, { name })                         // insert-skip, then select by the criteria
```

Settled with the user 2026-10-21 after a survey of ActiveRecord, Ecto,
Drizzle, Kysely, TypeORM, Sequelize, MikroORM and Prisma: the
dialect-faithful shape (Drizzle, Kysely), ActiveRecord's primary-key
default, refusal at compile time rather than at runtime (ActiveRecord,
Ecto) or silently (TypeORM, Sequelize, MikroORM), and Prisma's
non-atomic select-then-write fallback deliberately absent.

- **The conflict target is a typed DIALECT capability**,
  `conflictTargets`, the `orderableDurations` precedent: Postgres and
  SQLite have it (`ON CONFLICT (cols) DO UPDATE`), MySQL does not (`ON
  DUPLICATE KEY UPDATE` fires on any unique key). Where the registered
  dialect has it, `conflict` is optional and defaults to the primary
  key, read from `Column.primaryKey` (a declaration); when it is
  omitted, `id` becomes required in the payload, since a row with
  nothing to conflict on is a plain insert and is spelled as one. Where
  the dialect lacks it, `conflict` is refused with an `Orm.TypeError`
  naming the dialect, and the statement applies to any unique key.
- **`update` picks which supplied columns are written on the conflict
  branch; the values are always the payload's** (`SET name =
  excluded.name`). Default: every supplied column except the target
  columns, insert-only generated columns (`createdAt`, an app-generated
  id) and `Column.immutable` columns, plus `onUpdate` generators
  (`updatedAt`), which join the set whether or not `update` is given.
  Picking a target column is refused at the type level; an empty pick
  is a type error, not "do nothing". A column the payload did not
  supply is never touched on either branch. Row-aware `onUpdate`
  generators from `.generate` are refused here as on `updateAll` (§2).
- **No "do nothing" arm on `upsert`.** Insert-or-skip is `insertAll`
  with `onConflict: "skip"` (Postgres and SQLite `ON CONFLICT DO
  NOTHING`, MySQL the no-op `ON DUPLICATE KEY UPDATE id = id`, never
  `INSERT IGNORE`, which also swallows unrelated errors), so the two
  intentions never share a spelling. `upsert` returns the row through
  `returning`; `upsertAll` and `insertAll` return counts.
- **`findOrCreateBy(criteria, extra?)`** runs three steps: a select by
  the criteria (the fast path; found means one read, no write attempted,
  no sequence value consumed), then an insert of `{ ...criteria,
  ...extra }` with `onConflict: { action: "nothing" }` (the criteria
  columns as the target where the dialect takes one) and `returning`,
  then a select by the criteria again when no row came back (the winner
  of a race). Correctness rests on the insert-skip step alone, so the
  first select never makes it racy; it is the shape Django's
  `get_or_create` and Laravel's `firstOrCreate` converged on, and the
  insert-first-only shape of Rails' `create_or_find_by` without the
  rescue (settled with the user 2026-10-21 after a survey). It needs a
  unique constraint over the criteria columns: Postgres and SQLite
  refuse a conflict target with no index at the statement, so a missing
  index is loud there; on MySQL it is a documented obligation. Create
  hooks run on the create path only (`afterCreate` only when a row came
  back from the insert).
- **A `null` criterion is refused at the type level** (`findOrCreateBy`'s
  criteria type is the equality criteria with `null` removed from every
  value): a unique index treats NULLs as distinct, so the insert-skip
  would never see a conflict and would insert a duplicate on every call
  with no error anywhere. The nullable column belongs in `extra`. The
  same rule refuses a nullable column in an `upsert` conflict target,
  for the same reason. (Settled with the user 2026-10-21.)

## 3. Payload types

Two types, derived from the columns block and the association members:

```ts
Model.Values<SomeModel>    // what create takes
Model.Changes<SomeModel>   // what update takes
```

A column is **required** in `Values` unless it is nullable
(`Column.Nullable`), database-generated (`Column.generated`),
app-generated (`Column.generate`, §5, which `createdAt`/`updatedAt` are),
defaulted (`Column.defaultTo`), or made optional by the relation's
narrowing (§2). Every column is optional in `Changes`, and
database-generated and `Column.immutable` columns are absent from it.
Values are `Column.Untagged` (the `ColumnValues` rule) and identity tags
are checked at the door (`ValidTags`). `Changes` is the one type the
`updateAll` stand-in already used, under its new name.

For the declarations to be visible at the type level, the metadata
combinators that were identity types gain brands under the `orm/`
prefix, which `TagOf`, `Untagged`, `KindOf`, `toJSON` keys and the kind
machinery already exclude:

| combinator | brand | `Values` | `Changes` |
|---|---|---|---|
| `Column.generated` | `orm/generated` | optional (an explicit value is allowed, for seeding) | absent |
| `Column.generate(make, opts)` | `orm/generate` carrying the generator's E and R | optional | optional |
| `Column.defaultTo(v)` | `orm/default` | optional | optional |
| `Column.immutable` | `orm/immutable` | as the base | absent |

`Column.createdAt` and `Column.updatedAt` are presets (§5) and so carry
`orm/generate`; `createdAt` also carries `orm/immutable`. The fixtures'
plain `id: Column.Int32` declarations must gain `Column.generated`, or
`create` demands an id, which is the right loud failure.

### Association members in payloads

Every association member whose routing a write can set is a key in
`Values` and `Changes`. A slot takes one of three values, each with one
meaning:

- **a record of the target**: point the association at that row, by
  writing the key on whichever side holds it (the receiver's column for
  a belongsTo, the child's column for a has side, the declared layout's
  columns for a polymorphic member or a has side whose inverse is one).
  Writing a child's
  key is an update of the child: its `update` pipeline runs (generation,
  hooks, `validate`). A child that already points at the receiver (its
  key equals the receiver's id, and under a polymorphic inverse the type matches)
  is not written at all: no statement, no `updatedAt`. (My call,
  2026-10-21.)
- **an inline values object** (`Model.Values<Target>`, nested to any
  depth), or `Target.values({...})` for a polymorphic member, whose
  target a plain object cannot name: insert that row, then point at it.
  `Target.values` is a static on every model returning the branded plain
  object, so a single-target member may use it too when a reader wants
  the class spelled out.
- **`Target.changes({...})`** (`Model.Changes<Target>`, branded):
  update the row the association currently reaches, through the target's
  full `update` pipeline. `update` only, singular members only.

| member | `create` | `update` |
|---|---|---|
| belongsTo, polymorphic | record or inline insert | record, inline insert, `changes`, or `null` on a nullable key |
| hasOne | record or inline insert | record, inline insert, or `changes` |
| hasMany | records and inline inserts, the full set | not accepted: `handle.create` appends, `handle.updateAll` patches |
| through | not accepted | not accepted: `handle.updateAll` |

Why the holes are holes: a hasMany on `update` would be an append, and
the only honest return leaves the branch unloaded and drops the new
records, where the handle's `create` hands them back; a `changes` on a
plural member is "the same patch on every row", which the handle's
`updateAll` already spells; a through slot has no join row to write.
`changes` on `create` has nothing to reference and is refused by the
type.

**Exactly one of a member and its key.** `Values` makes both optional,
and two checks intersected at the door (the `ValidTags` pattern) refuse
at the member, naming it. "Both" (`Payload.NoDoubleReference`, amended
2026-10-23) is refused on every door that takes a member slot, for every
belongsTo and polymorphic member, required or optional: `create` (the
statics, a relation, `Target.values`, a handle's `create` for the child's
own references), `record.update` and `Target.changes`; a reference has
one source of truth. "Neither" (`Payload.RequiredReferences`) is refused
on `create` alone, for a required member only (a non-nullable belongsTo
key, a non-nullable polymorphic pair, a non-nullable single-column ref,
whose column is never a payload key so the member is the one way). A
nullable key makes both optional with no neither rule, each accepting
`null`. The key columns are the picked ones by their stamped names, else
the convention ones (`Payload.ReferenceKeyColumns`). Both rules fold over
the elements of a nested slot (`Payload.NestedReferences`, 2026-10-23):
every inline insert in a payload, singular or a tuple element, plain or
`Target.values`, is checked as a payload of its target with the columns
the owner injects through a has-side slot counted as supplied, and the
fold recurses through the element's own slots. The runtime's
`Write.disagreement` keeps the typed-around case. A required hasOne (§7)
is a required member of `Values`.

**Order of a nested create.** For one node: inline belongsTo and
polymorphic members build first (recursively), then the node's own
generation, before-hook, `validate`, encode and insert, then has-side
members with the key injected (recursively), then the node's
`afterCreate`, which receives the record with its nested members loaded.
Everything runs in one transaction (§9). On `update`, singular members
given as records, inserts or `changes` run before the receiver's own
statement, in the same order.

**The returned record is loaded as far as the payload built**:
`RecordType.Strict<Inst, IncludesOf<C>, N>` where `IncludesOf<C>` maps
each association key present in `C` to what its value became: the tree
an inline insert built (recursively), `{}` for `changes`, and for a
record, the record's own type as described next. Rows the write touched
come from `returning`.

**A record in a slot comes back as itself when its row was not written,
and as a new record when it was** (the immutable-records principle,
applied to the write that just ran; settled 2026-10-21):

- A belongsTo or polymorphic slot given a record writes the receiver's
  key and touches no row of the target. The branch IS the passed record,
  by reference (`charge.paymentMethod === pm`), with its own loaded tree,
  narrowing, annotations and adapter, and `IncludesOf<C>` carries its
  type through unchanged. No extra select, so a plain create stays one
  statement. **Amended 2026-12-22 (Patrick), for polymorphic slots
  only:** the member is a view over the passed record, not the same
  object, so `note.subject === user` is false. The view adds
  `is(Target)`, which every loaded polymorphic member has
  ([polymorphic-narrowing.md](../partially-implemented/polymorphic-narrowing.md));
  its columns, loaded branches and annotations are the passed record's.
  A plain belongsTo slot is unchanged: its member is still the passed
  record itself. A record keeps the adapter it was loaded through, so a
  graph assembled across a transaction boundary is mixed only because
  the caller mixed it; the doc says so.
- A has-side slot given a record writes the child's key, so the child's
  row changed and `pm` is stale (its key column, and its inverse branch
  if loaded, name the old parent). The branch is a new record built from
  the child's returned row, typed as `update` types it (§1): the passed
  record's loaded tree minus every branch routed through the changed key
  (the inverse), narrowing kept except the key column. A child that
  already pointed at the receiver was not written and comes back by
  reference.

**A plural slot's element type is the union of what each element
became**: the records as themselves (or as their re-parented
replacements), each inline insert as the tree it built. Nothing is
collapsed and nothing inserted comes back lazy. Where elements differ
the hover reads as a union and `yield*` on a member that is loaded on
one constituent and lazy on another needs a narrowing first
(`Array.isArray`, `Association.load`); that cost lands only on a payload
that mixed. (Supersedes the common-subtree rule chosen earlier the same
day.)

**No referent is a failure.** `changes` on a nullable key holding `null`,
or on an optional hasOne with no child, fails with `Orm.StaleRecord`
naming the member; a polymorphic `changes` whose target class differs
from the stored type fails the same way. Required members cannot reach
this case.

**A has-side record on `update` or `create`** re-parents the child; a
previous child keeps pointing at the receiver, exactly as with an inline
insert. Whether that is allowed is the child's unique index to say, as
for `handle.create` on a hasOne.

## 4. Nesting rules (summary)

Restated as one rule each, because the builder will encode them as
types:

1. A plain object in a member slot is always an insert.
2. A record in a member slot always points the association at that row.
3. `Target.changes(...)` always patches the one reached row; singular
   members, `update` only.
4. `Target.values(...)` is the inline insert for a polymorphic member
   and an optional spelling elsewhere.
5. Plural slots exist on `create` only, as the full set.
6. Through slots do not exist.
7. The returned record is loaded exactly as far as the payload named;
   a record you passed comes back as itself unless its row was written,
   then as a new record typed as `update` would type it.

## 5. Generation

### `Column.generate`

```ts
Column.String.pipe(Column.generate(() => crypto.randomUUID()))
Column.Instant.pipe(Column.generate(now, { onUpdate: true }))
```

`make` returns the column's decoded type or an `Effect` of it (E and R
free); piping it onto a column whose type the return does not match is
a compile error (`generate<S>(make: () => S["Type"] | Effect<S["Type"],
E, R>)`). It runs on create when the payload leaves the column out, and
with `{ onUpdate: true }` also on `update`, `updateAll` and the update
arm of `upsert` when the changes leave it out. An explicit value always
wins (Effect's `Overrideable`). The brand carries E and R so they reach
the terminals (§6).

`Column.createdAt` is `Column.Instant.pipe(Column.generate(now),
Column.immutable)` and `Column.updatedAt` is `Column.Instant.pipe(
Column.generate(now, { onUpdate: true }))`, where `now` reads
`Clock.currentTimeMillis` and builds a `Temporal.Instant`, so `TestClock`
controls them. Instant only: a zoneless kind needs a zone the column
cannot know; write `Column.generate` by hand for those.

### The `.generate` chain step

A generator that needs the rest of the row cannot live on a column,
which is declared before the model exists. It lives where everything
that needs the columns lives, a chain step:

```ts
class Post extends Model.define("Post", "posts", { ... })
  .scope({ ... })
  .generate({
    slug: (draft) => slugify(draft.title),
    position: Model.generate(
      (draft, q) => q.where({ parentId: draft.parentId }).max((p) => p.position)
        .pipe(Effect.map((m) => (m ?? 0) + 1)),
      { onUpdate: false },
    ),
  })
  .base() {}
```

- Keys are column names, excess-property checked, renaming with the
  column. Each function returns the column's decoded type or an Effect
  of it. The plain function form has no options; `Model.generate(fn,
  options)` carries them, mirroring `Model.scope(fn, options)`.
- `draft` is `Model.Draft<Columns>` (§6): the would-be row with
  database-generated and defaulted columns possibly `undefined`.
- `q` is the model's own relation, typed with the scopes of EARLIER
  blocks, so a generator may query without the class naming itself
  inside its own heritage expression (TS2506). It runs on the write's
  fiber, inside its transaction.
- Semantics are `Column.generate`'s: fill when absent, explicit wins,
  `onUpdate` opt-in, and on update only when the request is non-empty
  (§2, "An empty request is a no-op").
- Column-level generators run first, then each `.generate` block in
  chain order, and a block sees the draft filled by earlier blocks. A
  same-block sibling is not visible, the scope-block rule. The step is
  repeatable.
- A column's generator is declared in one place (user ruling
  2026-12-22): an entry for a column with a generator piped on it
  (`Column.generate`) is refused by name, in the types and at runtime,
  with or without `{ override: true }`. Column generators run before
  every block and fill the column, so the entry would never run. The
  same holds for a trait's own step, and at `.with` for a trait's entry
  over a host column with a piped generator. One case only the runtime
  refuses: a trait's entry that returns nothing but `null` (or `any`).
- The step marks its columns `orm/generate` in the chain's columns
  type, so `Values` makes them optional and E and R thread exactly as
  for the column form.

The name is `generate`, not `derive`: "derived" already names the
query-side operand tree ([derived-values.md](derived-values.md)).

### Columns typed by a type parameter (2026-12-21)

A column built inside a generic function has a type that depends on the
function's type parameter: a trait factory `PublicId.trait(prefix)`
declares `publicId` typed `${Prefix}${string}`. Both generator doors
must accept a generator on such a column and still refuse a wrong one
(`() => "abc"` typed `string` is not `${Prefix}${string}`).

The check used to be `[T] extends [Column.Untagged<V>]`, the generator's
value `T` against the column's value type `V` with its brands stripped.
`Untagged` strips them with an `infer` conditional, which the compiler
leaves unresolved while `V` is generic, and nothing is assignable to an
unresolved conditional, so every generator on such a column was refused.

The one check now is `Column.GeneratorFits<V, T, Message>`: it copies
the column's brand map onto `T` (an indexed `Pick`, no conditional) and
compares that with `V` as it stands. Over concrete types it agrees with
the `Untagged` test, which stays second as a floor. Over generic types
the compiler accepts it when it holds with the type parameters held
fixed, its rule for relating to an unresolved conditional. The `.generate`
step (model and trait) reads each entry's value by inference
(`Column.GeneratorValue`, `infer T | Effect<infer T>`) and carries the
check as the block type parameter's constraint
(`G extends GenerateBlock<...> & GeneratorsFit<G, Columns>`). In the
parameter's type, a conditional over `G[K]` fixed `G` to its constraint
before an entry with an untyped `(draft) => ...` was inferred. The
entry's contextual return type keeps the column's literals (so
`() => "draft"` stays a literal) beside an open arm, and leaves the
decision to the check. A wrong entry is refused at the entry, naming
it: `.generate: the entry for "slug" does not return its column's type`.

Not covered: `Model.define` itself inside a generic function. Its
`SelfIdAgrees` check has the same unresolved-conditional shape, so a
whole model with a generic column cannot be defined there; a trait
factory, the case that occurs, is unaffected.

## 6. Hooks

*As built 2026-10-28 (the traits build, Phase B; design record
[traits.md](../implemented/traits.md) "Hooks: a chain step"): hooks are
`.hooks({...})` chain blocks on models and traits alike, repeatable,
running in chain order, with `afterCommit` as an eighth hook. The text
below is amended to the built form; the 2026-10-22 body-method form it
replaces is summarized at the end of the section.*

Hooks are blocks on the definition chain, each typed over the chain's
columns and associations at that step, with the draft or record as the
first argument and one context object second, free E and R, running
inside the write's transaction. Nothing is discovered by name: a
misspelled hook name is a type error, and the hook names are not
reserved column names.

```ts
class User extends Model.define("User", "users", { ... })
  .associations((Base) => class extends Base {
    profile = Association.hasOne.required(Profile, { inverse: (p) => p.user });
  })
  .hooks({
    // before-hooks: the draft first; return a patch, nothing, or an Effect of either
    beforeCreate: (draft, { tx }) => draft.patch({ slug: draft.slug ?? slugify(draft.title) }),
    beforeUpdate: (draft, { previous, changes }) => {
      if (previous.status === "closed" && changes.status === "open")
        return Effect.fail(new Reopened({ id: previous.id }));
    },
    // validation on the final draft, create and update alike; `previous`
    // and `changes` are present on update and both absent on create
    validate: (draft, { previous, changes }) =>
      draft.email.includes("@")
        ? Effect.void
        : Effect.fail(new Orm.ValidationFailed({ model: "User", issues: [{ path: ["email"], message: "needs an @" }] })),
    beforeDelete: (record, { tx }) => ...,          // veto by failing
    afterCreate: (record, { tx }) => ...,           // the created record, over the transaction
    afterUpdate: (record, { previous, changes, tx }) =>  // `changes` is exactly what was written
      AuditLog.on(tx).create(
        Object.keys(changes).map((column) => ({ column, from: previous[column], to: changes[column] })),
      ),
    afterDelete: (record, { tx }) => ...,
    afterCommit: (record, { previous, changes }) => ...,  // after the transaction committed; no `tx`
  })
  .base() {}
```

- **`Model.Draft<T>`** is the would-be row as an instance of the class:
  on create the values after generation, with database-generated and
  defaulted columns `| undefined`; on update the receiver's columns
  merged with the changes. It has methods but no adapter and no handles,
  and `Model.record(draft)` (below) refuses it at the type level, which
  is right: a draft cannot load anything. It is the first argument of
  `validate`, `beforeCreate` and `beforeUpdate`; the record over the
  transaction (`Model.RecordType<T>`) is the first argument of the rest.
- **One context object per hook, after the subject.** Every field means
  one thing wherever it appears, and appears only where it means
  something (settled with the user 2026-10-21):
  - `tx`, the transaction adapter, on every hook but `afterCommit`
    (`Model.Hook.Context<T>` is `{ tx: Orm.DefaultAdapter }`).
  - `previous`, the receiver as it was, on every update-side hook.
  - `changes`, the RESOLVED change set: the caller's request merged
    with `onUpdate` generation and with before-hook patches as they
    come to exist, keyed by the columns that will be, or were, sent to
    the database. In `beforeUpdate` it is resolved up to that block
    (request plus generation plus the earlier blocks' patches; the
    block's own patch merges after it, being what the block produces),
    and the draft is `previous` with it applied, so the two agree. In
    `validate`, `afterUpdate` and `afterCommit` it is fully resolved; in
    `afterUpdate` it is exactly what was written. A column the caller
    set to the value it already had stays in it (it was written); a
    column only the database changed (a trigger) is not in it (it was
    not sent). `Object.keys(changes)` with `previous` is the whole "what
    changed" vocabulary: there is no diff helper.
  - `Model.Update<T>` is `Model.Hook.Context<T> & { previous:
    Model.RecordType<T>; changes: Model.Changes<T> }`, the one type for
    `beforeUpdate` and `afterUpdate`. `Model.Hook.Validate<T>` is the
    same with the pair optional together (`{ previous?: undefined;
    changes?: undefined }` on create), so `validate` destructures
    cleanly and `if (previous)` narrows to the update arm.
    `afterCommit`'s context is the pair the same way, without `tx`.
    (`Query.Update`, the IR statement, is a different namespace with its
    own job.)
- **Patches.** `beforeCreate` returns a partial of `Values` without
  database-generated columns (it may set immutable ones); `beforeUpdate`
  a partial of `Changes`. A patch merges OVER the caller's values, the
  model asserting its invariant, and it is typed, so a hook can only
  write real columns at the right types. `void` means no patch. The
  patch's literal types feed the returned record's narrowing (§1):
  `draft.patch({ status: "pending" })` is the documented spelling, a
  const-generic identity that keeps the literal and checks the keys; a
  bare object literal keeps its literal too, through the block's
  contextual return type, and a value outside a column's union is
  refused. Across several blocks the patch type is the union of the
  blocks' patches: a column one block always sets reads as may-set
  when another block exists, which is sound.
- **Blocks and order.** Blocks run in chain order, exactly as written:
  a trait's block runs where its `.with` sits. Each before-hook sees
  the draft as the earlier blocks left it, patches merging in order.
  `validate` runs every block and concatenates the `ValidationFailed`
  issues into one failure naming the host, so a caller sees every
  problem at once; every other hook stops at the first failure. E and R
  union across the blocks onto the terminal.
- **Order of a write**: generation (§5) → before-hooks → `validate` on
  the final draft → encode (§8) → statement → after-hooks, all inside
  the write's transaction (§9) → commit → `afterCommit`. A failing hook
  before the commit rolls the write back.
- **`afterCommit`.** Runs after the write's transaction committed, with
  the record and the update pair, outside any transaction, so a failure
  in it cannot roll anything back: it surfaces as the hook's own failure
  on the owning terminal, the rows committed. A write that opened its
  own transaction runs the queue after its commit, before returning; a
  write that joined an enclosing `Orm.transaction` enqueues onto that
  transaction's queue, which runs after the OUTER commit and is
  discarded on its rollback. The record it receives is built over the
  adapter the transaction was opened over, so it is usable after the
  commit. A model whose only hook is `afterCommit` still writes
  transactionally.
- **After-commit from application code** (built 2026-11-14). A service
  that must act after the commit (enqueue a job, send a message) queues
  onto the same commit queue the hook uses, with no model involved:

  ```ts
  // promise form: on the transaction adapter, beside tx.transaction(fn)
  await Orm.transaction(async (tx) => {
    const record = await SomeModel.on(tx).create({ ... });
    tx.afterCommit((adapter) => enqueue(record.id));
  });

  // Effect form: ambient, inside an Effect transaction body
  Orm.transaction(
    Effect.gen(function* () {
      const record = yield* SomeModel.create({ ... });
      yield* Orm.afterCommit(Effect.sync(() => enqueue(record.id)));
    }),
  );
  ```

  (`Effect.sync` fits a synchronous `enqueue`. For one that returns a
  promise use `Effect.promise`, or the promise would not be awaited.)

  - One queue per opened transaction. Application entries and hook
    entries run after the outermost commit in the order they were
    queued, interleaved. A rollback discards them. A nested (joined)
    transaction queues onto the outermost one.
  - `tx.afterCommit(fn)`: `fn` receives the adapter the transaction was
    opened over, which is usable after the commit. It may return a plain
    value, a promise, or an Effect that cannot fail and needs no
    services (`Effect<A, never, never>`, checked by
    `Orm.AfterCommitOutcome`): nothing after the commit could type that
    failure or provide those services. A rejection or a throw follows a
    promise hook's rules (the "Promise hooks" bullet below). Only the
    transaction adapter carries the method. `Orm.transaction`'s promise
    callback receives `Orm.TransactionAdapter`, the registered adapter
    plus `afterCommit`, and its `tx.transaction(fn)` hands the nested
    callback the same type. The registered adapter type itself has no
    such member. A hook's `tx` stays typed as `Orm.DefaultAdapter` (the
    method is there at runtime, and a hook that wants the commit has the
    `afterCommit` hook).
  - `Orm.afterCommit(effect)` reads the transaction from the ambient
    `Orm.Adapter`. It takes `Effect<unknown, never, R>` and returns
    `EffectPromise<void, never, R | Orm.Adapter>`. The effect must
    handle its own failures, like a finalizer: it runs after the code
    that queued it has returned, so an `E` on the call could be caught
    there in the types while the failure still reached the terminal.
    The call is lazy like every terminal, and being an `EffectPromise`
    a dropped call is visible to the floating-promise lint, and an
    awaited one (which would run at the promise edge, outside the
    transaction) is refused instead of queueing nowhere.
  - The Effect form's entry runs with the services it was queued under,
    captured at the call, with three exceptions. `Orm.Adapter` is the
    adapter the transaction was opened over, as for a hook's entries.
    The entry gets a scope of its own, closed when it finishes, because
    the scope it was queued under may have closed. Its parent span is
    the transaction's caller's, because the span it was queued under
    has ended. A service whose lifetime ended with the body (a scoped
    layer provided inside it) is still captured and is the caller's to
    avoid.
  - Records from inside the transaction stay bound to it. An entry may
    read their columns, but a lazy load or a write through one is
    refused after the commit ("This transaction has completed"). Load
    the record again over the adapter the entry receives
    (`SomeModel.on(adapter).find(record.id)`, or `SomeModel.find` in the
    Effect form). The `afterCommit` hook does this for its own record.
  - A failing entry behaves as a failing `afterCommit` hook: the rows
    are committed, every later entry still runs, and the failures
    combine into the outermost terminal's failure. At the promise edge
    the combined cause rejects as one error.
  - Outside an open transaction both forms are refused, naming the cure
    (open a transaction, or run the work directly). Neither ever runs
    the entry immediately: an entry that silently ran before the commit
    is the bug this surface exists to prevent. A completed transaction
    refuses the same way.
  - Inside a driver transaction the ORM did not open
    (`Adapter.Transaction.joined`) both forms are refused, since the ORM
    never sees that commit.
  - An interruption (a timeout, `Fiber.interrupt`) that lands after the
    commit and before the queue has run drops the remaining entries
    while the rows stay committed. The queue runs outside the
    uninterruptible commit step, for hook entries as well. Open
    question for the user, recorded 2026-11-14: running the queue
    uninterruptibly would close this and would also make a hung entry
    impossible to time out.
  - Internals: the package-internal enqueue is `Orm.queueAfterCommit(tx,
    entry, from)` (it was `Orm.afterCommit` until the public Effect form
    took the name). `Execute.callback` lifts a call into application
    code for hooks and for `tx.afterCommit` alike.
- **After-hooks see the transaction; the caller sees its own adapter.**
  An after-hook's record is materialized over the guarded transaction
  adapter, so lazy loads and writes through it stay inside. The record
  the verb RETURNS is materialized over the adapter the write resolved
  from (`.on(adapter)`, the enclosing transaction's guarded adapter when
  it joined one, else the `Orm.Adapter` service), because a transaction
  the write opened itself has completed by the time the caller holds the
  record, and a record over it would refuse every later load. Two record
  objects over one row object when the write opened its own transaction;
  one when it joined or ran none. (Builder check 2026-10-21, my call.)
- **Promise hooks.** An `async` function, or one returning a plain
  value, is a hook too. It contributes nothing to E or R; a rejection is
  a defect (it still rolls back and rejects the caller's `await`),
  except a failure the stack produced and the hook rethrew, which passes
  through as itself (`Execute.isFailure`, the `Orm.transaction` rule). A
  promise hook gets no services.
- **`tx` rides every hook's context.** Effect hooks never need it: the
  body runs with the transaction adapter provided as `Orm.Adapter`, so
  `yield* Other.create(...)` joins. Promise hooks must write
  `Other.on(tx).create(...)`, because `await Other.create(...)` consumes
  through the promise edge and escapes the transaction. Reads and writes
  through the record are safe in both styles (a record captures its
  adapter).
- **E and R thread from the blocks.** The chain carries its blocks on
  the instance as a tuple phantom (`Record_.Hooks`), and the readers fold
  over it: `create`'s E is `WriteError | DecodeFailed | ValidationFailed
  | HookE<Inst> | GeneratorE<Inst>`, with the nested models'
  contributions unioned in by `IncludesOf<C>`; R is `Orm.Adapter |
  HookR<Inst> | GeneratorR<Inst>` likewise. `update` and `delete` add
  `StaleRecord`; record verbs have `Orm.Adapter` out of R (records
  capture their adapter). Bulk verbs carry `ValidationFailed` (encoding)
  and generator E and R only.
- **The parent side.** A hook on a PARENT whose body eagerly reaches the
  child class (`Comment.on(tx).create(...)`) or the parent's own has-many
  (`record.comments`) cycles at the type level (TS2506): the child's
  heritage names the parent, and the block's return type is inferred
  while the parent's base resolves. Two spellings avoid it, since an
  annotated body or a statement body is checked after every base
  resolved: annotate the hook's return type (`(t, { tx }):
  Effect.Effect<void, Orm.WriteError, Orm.Adapter> => Effect.gen(...)`),
  or write a promise hook with a statement body (`async (t, { tx }) => {
  await Comment.on(tx).create(...); }`). The child-to-parent direction
  (a counter cache) needs neither. Pinned in `tests/types/hooks.test-d.ts`.
- **`Model.record(this)`** is an identity function that lifts `this` in
  any instance method to `Model.RecordType<this>`, so `this.paymentMethods`
  reads as a handle rather than the association descriptor. It is a
  general fix for instance methods, not hook-specific.
- **`Model.HookBlock<T>`** types a block outside the chain.
- **Lint.** The `hook-this-is-draft` rule (eslint-plugin.md) is
  withdrawn: the draft is an argument, there is no `this` to retype.
- **What this replaced (2026-10-22 to 2026-10-28).** Hooks were body
  methods discovered by reserved name, `this` retyped as the draft
  through `this: Model.Draft<this>`, the base declaring each as an
  optional method. Reopened by traits.md: trait hooks must chain with
  the host's, and no member-based route does (a host method shadows a
  trait's silently, keeping trait hooks as members constrains the
  host's signature, and no type operator strips a member from a class
  instance without turning every other method into a property). The
  step also removed two accepted costs: a misspelled name is a type
  error instead of an inert method, and the hook names left the
  reserved column names. What it gave up: a hook's `this` seeing the
  host's class-body methods; a hook that wants a body helper calls a
  static or a plain function.

## 7. Presence

Today a belongsTo handle is typed present over a nullable key, a
polymorphic handle likewise, and a dangling non-null key loads as
`undefined` under a type that says `R`. Writes need presence to decide
what `Values` requires, so reads get the truth at the same time.

- **belongsTo reads presence from its key column.** The picker returns
  the picked column's value type, and the default `<member>Id` is a
  lookup on the instance, so `null extends Key` is computable. The
  descriptor gains the key's value type as a parameter for the type
  level to read.
- **polymorphic reads presence from its columns**: the spread's
  `.nullable`, or `Nullable` around a single-column preset, by picker or
  by convention lookup the same way.
- **hasOne declares it**: `Association.hasOne(T)` is optional,
  `Association.hasOne.required(T, options)` is required. Optional by
  default because the database cannot express "a child must exist", so
  it is the only default that is true without the app's cooperation. No
  registry-level default: a declaration must mean one thing wherever it
  is read.
- **hasMany is never required. Scoped singular sub-handles stay
  `| undefined`** in every case, since a filter can always make one
  absent. The same holds for a required hasOne under a SCOPED include
  branch (`includes({ profile: Profile.scopes.withBio })`): the loaded
  branch is `| undefined` and the drift failure below is raised only on
  the plain node. (Builder check 2026-10-21.)

Presence flows everywhere the member appears: the loaded handle, the
lazy value, the accepting form, `Preload.Resolved`, the include door,
`Model.Serialized` and `toJSON` (`R` rather than `R | null`), `Model.is`,
and the payload types (a required member or key must be supplied on
create; an optional one accepts `null`).

**A required member that finds no row is drift**, the `DecodeFailed`
convention: a new structured cause `Orm.DecodeFailed.MissingRequiredAssociation
{ model, key, id }` (the referencing row's model and member, and the key
value where there is one), raised on the lazy path, the include path
(core's materialize sees a required member with a null child; no
adapter change) and the nested-write path. A nullable key holding `null`
is `undefined`, as today.

## 8. Errors and encoding

Core grows from two errors to four, all `Schema.TaggedError` (wire-codable,
yieldable):

- **`Orm.ValidationFailed { model, issues: readonly { path: readonly
  PropertyKey[]; message: string }[] }`**. Raised by core when a payload
  fails its column schemas' encode direction at the door (the
  `SchemaError`'s issues flattened to this shape) and by user code from
  `validate` or anywhere else, so every validation failure in a program
  has one shape a form layer can render. A hook may still fail with its
  own domain error.
- **`Orm.StaleRecord { model, id, member? }`**. A `record.update` or
  `record.delete` whose statement affected zero rows (the row is gone,
  or `Column.lockVersion` did not match), a nested `changes` with no
  referent (`member` names it), a polymorphic `changes` whose class
  differs from the stored type.
- `QueryFailed` and `DecodeFailed` as today; `DecodeFailed` gains the
  cause in §7.

`Orm.WriteError` widens to `Failure | DecodeFailed | ValidationFailed |
StaleRecord`: everything core can raise from a write, short of a model's
own hooks and generators. The terminals stay precise by inference
(`deleteAll` is the adapter's failure alone, `updateAll` adds
`ValidationFailed`, the record verbs add `StaleRecord`, `create` adds
`DecodeFailed`); the alias exists for hand-written annotations, where
wider compiles and over-claims harmlessly while narrower rejects the
body. One name, no `RecordWriteError`; the exact E of one verb is
extracted from the terminal as for any Effect function. The adapter's
failure keeps the unique violations and the constraint family as its
reasons; core has no unique error of its own, and `findOrCreateBy` is
built on `onConflict`, not on catching one. (Settled with the user
2026-10-21.)

**Encoding runs inside the effect.** The `updateAll` stand-in encoded at
the call and threw; that was builder-misuse thinking. A payload is
runtime data, so a value failing its schema is `ValidationFailed` in E
for every write verb, bulk included. Values pass through the column's
encode direction (`Column.encode`), which grows to run the full schema
encode on plain columns too (today it runs only codec columns through
their encoder), so every schema check runs and validation on write is
symmetric with decode on read. `Wire.assert` then
refuses anything not JSON, as for condition values.

**`Column.lockVersion`** marks an integer column as the optimistic lock:
`update` and `delete` add `lock_version = <current>` to the row's
condition and `update` sets `lock_version + 1`; zero affected rows is
`StaleRecord`. The brand makes the column absent from `Changes` and
optional in `Values` (defaulting to zero).

## 9. Transactions

A write that runs more than one statement, or any hook, runs inside a
transaction: `Orm.transaction` joins the current one when there is one
and opens one otherwise. A single plain statement (a `create` with no
nesting and no hooks on a model with no generators needing a query, an
`updateAll`) never opens one. An adapter without `begin` refuses a
multi-statement write before any round trip, naming the write and the
cure (a database-backed adapter, or a single-statement form). Records
loaded or returned inside keep the guarded adapter, as today.

A hook or generator that fails, or an interruption, rolls back every
statement of the write, nested rows included.

A `.generate` block does not by itself open a transaction (my call,
builder check 2026-10-21): its queries run before the statement, so
there is nothing of theirs to roll back, and a read-then-insert race is
not closed by a transaction at the default isolation anyway. A
query-backed generator on an otherwise single-statement write runs its
query through the resolved adapter, joining a transaction when one is
open, which also keeps such models usable on an adapter without
`begin`. Hooks always open one, because after-hooks write.

## 10. IR and the adapter contract

```ts
export type Insert = {
  readonly type: "insert";
  readonly model: string;
  readonly table: string;
  /** Rows in wire form, keyed by database column name; one statement. */
  readonly rows: readonly { readonly [column: string]: unknown }[];
  /** Hand back the inserted rows (every column, as the database holds
   * them) instead of a count. */
  readonly returning?: boolean;
  readonly onConflict?: {
    /** Database column names; required where the dialect has
     * `conflictTargets`, absent where it does not. */
    readonly target?: readonly string[];
    readonly action: "nothing" | { readonly update: readonly string[] };
  };
};
// Update gains `returning?: boolean` with the same meaning. Delete is unchanged.
```

- `Adapter.Request` gains `{ kind: "insert"; query: Query.Insert }`;
  `Adapter.Result` for `insert` and `update` is rows when `returning` is
  set and a count otherwise, keyed on the request type (a conditional
  over the query's `returning` flag), not on two request kinds, so an
  adapter author writes one `insert` method (settled with the user
  2026-10-21). `Adapter.Base`
  declares `insert` abstract; FakeAdapter implements it with
  auto-increment ids on `generated` integer columns, and the matcher
  table gains nothing (inserts evaluate no conditions).
- **Returning is emulated, not gated.** Postgres and SQLite run
  `RETURNING *`. MySQL has none, and the kysely adapter emulates: one
  insert per row then a select by the insert id (so a multi-row
  returning insert is N statements there), and for `update` a select by
  the row's identity, read from the `id` `eq` arm the single-row forms
  core emits (never by the full conditions: a `lockVersion` arm no longer
  matches after the update), refusing with `Adapter.Refusal` when no id
  arm is present. Adapter-local; the IR does not change. No capability
  flag: every adapter can honor it.
- **`conflictTargets`** is a typed dialect capability on
  `DialectCapabilities<D>` (true for postgres and sqlite), read at the
  type level by the `upsert` options (§2), with the runtime table and
  MySQL's `ON DUPLICATE KEY UPDATE` / `INSERT IGNORE` as the lowering.
- **Plugins see inserts.** The onion runs around `insert` like every
  statement; the shipped plugins dispatch on `request.kind` and pass
  other kinds through, which the build pins. Spans: `orm.insert`;
  `Effect.fn` names `orm.Model.create`, `orm.Record.update`,
  `orm.Record.delete` and the nested-write walk.
- `Wire.assert` on every row and change, the IR contract that an adapter
  executes or throws, and the matcher's role as oracle are unchanged.

## 11. The promise view

Nothing new to learn: every verb is an `EffectPromise`, `await` works,
hooks may be `async`, and the two costs are the ones effect.md already
charges, untyped failures (a tagged error still arrives as the
rejection) and explicit `.on(tx)` at the model statics inside a hook.
Services a generator or an Effect hook needs come through
`Orm.configure({ context })`.

## 12. What the build must cover

Types (tests/types):

- `Model.Values` and `Model.Changes` derivation across every brand, with
  negative pins: a missing required column, a database-generated column
  in `Changes`, an immutable column in `Changes`, an unknown key, a wrong
  type, a mismatched tag, the exactly-one-of key/member check both ways,
  `changes` on `create`, a plural slot on `update`, a through slot, a
  plain object on a polymorphic member, `null` on a non-nullable key.
- Relation `create` optionality from `N`; handle `create` on hasMany in
  every state and on unloaded hasOne only; absent on belongsTo,
  polymorphic, loaded-present hasOne and through handles.
- The returned record's `IncludesOf<C>` at depth, a record slot
  carrying the passed record's own type (belongsTo) or its re-parented
  type with the inverse dropped (has side), the union element type of a
  mixed plural slot, and `update`'s kept and dropped branches.
- Presence: every surface in §7 for a nullable key, a non-nullable key,
  the three polymorphic layouts nullable and not, `hasOne` and
  `hasOne.required`, the scoped sub-handle.
- Patch-aware narrowing: a payload literal on a model with no
  before-hook, with an always-set patch, with a may-set patch (`void`
  arm, and optional key), a column the payload did not name under a
  may-set patch, `this.patch` keeping literals and a bare return failing
  the signature check, the same fold on relation `create` and on a
  nested model.
- E and R threading: a hook's E on `create`, `update`, `delete`; a
  generator's R; a nested model's hook E on the parent's `create`; a
  promise hook contributing nothing; bulk verbs carrying encoding and
  generation only.
- `Column.generate` refusing a mismatched return type; the `.generate`
  block's keys and return types; `q` typed with earlier scopes only.
- `Model.Draft<this>` in a hook signature; `Model.record(this)` refusing
  a draft; a wrong hook signature refused.
- `upsert` options under postgres (target optional, `id` required when
  omitted, a target column refused in `update`) and mysql (target
  refused), the latter in an isolated registry program like
  `tests/registry/dialect-durations`.
- Readonly columns on records.

Runtime (tests/runtime, FakeAdapter):

- Every verb's IR pin; wire form of rows; `Wire.assert` refusing an
  unencoded value; encoding failure as `ValidationFailed` inside the
  effect.
- Nested create order (belongsTo first, has side after, keys injected),
  mixed records and inserts in a hasMany slot, a belongsTo record slot
  returning the same reference with no extra statement, a has-side
  record re-parented (a new record, the inverse branch dropped, the
  child's update pipeline run) and one already pointing at the receiver
  left unwritten, `changes` on each singular member, the no-referent and
  wrong-type `StaleRecord` cases, the returned record's loadedness at
  depth.
- Relation `create` defaults from equalities through and-groups and not
  or-groups, explicit wins; handle `create` routing including the polymorphic
  type filter.
- Generation: column-level before blocks, block order, same-block
  isolation at runtime (documented, not relied on), explicit wins,
  `onUpdate` on `update`, `updateAll` and `upsert`, `TestClock` driving
  `createdAt`/`updatedAt`, a query-backed generator inside the
  transaction.
- Hooks: order of a write, patch merge (hook wins), a failing hook
  rolling back nested rows, `validate` on create and update with the
  right context (`previous` and `changes` absent on create, present on
  update), `beforeUpdate` seeing `changes` as request plus generation
  and `this` as the draft, `validate` and `afterUpdate` seeing the fully
  resolved `changes` (patches merged, a same-value column present, a
  trigger-changed column absent), after-hooks seeing the loaded record
  and `previous`,
  promise hooks (defect, passthrough of a stack failure, `.on(tx)`
  staying inside), bulk verbs skipping hooks, `findOrCreateBy` running
  create hooks only when it created.
- `update` keeping and dropping branches; `delete` and `update` on a
  vanished row; `Column.lockVersion` mismatch.
- Presence drift: a dangling required key and a required hasOne with no
  child on the lazy and include paths.
- Transactions: joining, opening, refusal without `begin`, single
  statements opening none.
- `upsert`, `upsertAll`, `insertAll` with `onConflict: "skip"` and
  `findOrCreateBy` on FakeAdapter (unique constraints declared on the
  fake's tables), the default update set excluding target, insert-only
  generated and immutable columns and including `updatedAt`.

Integration (PGlite): `RETURNING` on insert and update, a nested create
end to end, `ON CONFLICT` both actions, `findOrCreateBy` under a unique
index, a unique violation surfacing as the adapter's reason, `TestClock`
timestamps landing as text. The MySQL emulation is pinned at the
statement level (the compiled SQL and the follow-up select) since no
MySQL runs in tests.

Rename rig (tests/rename): payload keys, `.generate` keys, hook
signatures and hook context destructuring rename with their columns and
associations.

Docs on build: README status table and a "Writes" section; gaps.md §1,
§5, §6; effect.md §4 (four core errors) and §11; traits.md (hooks are
body members); eslint-plugin.md (the tier-1 rule); immutable-records.md
(readonly columns, the retired carve-out); plugins.md and
adapter-authoring.md (the insert kind, returning, conflict targets);
the implementation-plan ledger entry; fixtures gain `Column.generated`.

## 13. Left to the builder

- The exact brand encodings (`orm/generate` carrying E and R, the
  `.generate` step marking the columns type) and the `IncludesOf<C>`,
  `HookE`, `HookR`, `GeneratorE`, `GeneratorR` extractions.
- The belongsTo descriptor's new key-type parameter and the
  convention-bound lookup for polymorphic layouts.
- The lint rule's exact detection; the design only names the trap.
- The shape of `Orm.ValidationFailed.issues` paths for nested payloads
  (the member key prefixed, so a nested row's issue names its path).

## 13a. Calls made after the builder check (2026-10-21)

A reviewer read the document cold and asked six questions; each is
settled in place above and listed here so a reader can check them while
reading:

- A record returned by a write is over the adapter the write resolved
  from; an after-hook's `this` is over the transaction (§6).
- Bulk verbs are refused on a model with a row-aware `onUpdate`
  generator unless the changes supply those columns (§2).
- A record in a slot comes back by reference when its row was not
  written (belongsTo; a polymorphic one as a view over it, §3) and as a new record from `returning`
  when it was (has side), typed as `update` would type it; a child
  already pointing at the receiver is not written (§3, settled with the
  user).
- A plural slot's element type is the union of what each element became;
  no common-subtree collapse (§3, the user's call, superseding the
  earlier choice the same day).
- Payload literals narrow, folded exactly with the before-hook's patch
  type per column (always-set: the patch's type; may-set: payload or
  kept narrowing unioned with the patch's type) (§1, precision the
  user's call over widening).
- The MySQL update-returning emulation selects by the id arm, not the
  conditions (§10); `.generate` blocks never open a transaction on their
  own (§9); a required hasOne under a scoped include stays `| undefined`
  (§7); `keepColumns` stays as a surface (§1).
- From the plan walkthrough, all settled with the user: an empty request
  is a no-op and never a touch (§2); `Orm.WriteError` is one wide alias
  (§8); `findOrCreateBy` is select, insert-skip, select, with `null`
  criteria and nullable conflict-target columns refused (§2); the
  reserved column names include `patch` (§2); `Adapter.Result` keys on
  the `returning` flag (§10); the plan runs straight through in one
  session.

## 14. Rulings made in discussion (2026-10-20/21)

Each accepted by the user, recorded so the build does not relitigate:

- Immutable all the way: no `save`, columns readonly at the type level.
- `update` keeps loaded branches except those routed through a changed
  column.
- Hooks and generation in scope now, as body methods and a chain step
  respectively; the `.hooks` chain step is not built.
- Before-hooks kept, as patch-returning transforms, for the cases a
  column cannot see: other values, queries, virtual inputs, before/after
  guards.
- `.generate` as the row-aware twin of `Column.generate`.
- hasOne optional by default, `hasOne.required` explicit, no registry
  default; belongsTo and polymorphic presence from the columns.
- A required member finding no row fails as decode drift.
- Three payload values with one meaning each; has-side records
  re-parent; `changes` singular only; no plural slots on `update`; no
  through slots.
- `create` on hasMany handles in every state and on unloaded hasOne
  handles; not on belongsTo or polymorphic handles.
- Upserts in the first slice, conflict targets a typed dialect
  capability with the primary key as the default target; `update`
  picks columns, values stay the payload's; insert-or-skip is
  `insertAll` with `onConflict: "skip"`; `findOrCreateBy` on
  `onConflict`.
- `updateAll` applies `onUpdate` generators; `upsert` runs no hooks.
- `User.values({...})` and `User.changes({...})` as the branded inline
  forms.
- Promise hooks: no E or R, defects, `tx` as the last argument.
- Dependent deletes wait; `ValidationFailed` and `StaleRecord` as the
  two new core errors.

## 15. As built (2026-10-22)

Built in ten tasks, inline, with code reviews after Tasks 4, 7 and 9
and over the whole diff at the end; the rulings are in the plan's ledger
and summarized here. 1424 tests, typecheck and lint clean. Every
section above holds as written except where this section says otherwise.

**Deviations from the design, and why:**

- **Hook types ride a define-time phantom.** `Model.Draft<this>`, the
  patch constraint, `changes` and the columns of `previous` cannot be
  derived from the polymorphic `this` inside a method signature
  (deferred conditional types over `this` never resolve for the body's
  reads). The base class carries a type-only phantom member
  (`Payload.HookTypes<Props<Columns>>[hookTypesKey]`) computed from the
  column block at define time, and the hook-facing types index into it.
  `previous` is the columns exactly plus the rest of the record in the
  accepting form; `Model.record<Ticket>(this)` is the spelling that
  lifts `this` (the class named, since `this` stays polymorphic).
- **`if (previous)` narrows on the context object**, not on a
  destructured pair: TypeScript does not correlate destructured
  bindings, so the design's `{ previous, changes }` example reads
  `changes` as possibly undefined in `validate`; `context.previous`
  then `context.changes` narrows.
- **A `.generate` block's draft types same-block siblings and later
  blocks' columns by their declared type** while the runtime leaves
  them undefined (the scope-block rule). Typing them `| undefined`
  would need the block order in the type; documented, not relied on.
- **Upsert pick refusals ride the RETURN type** (`Payload.UpsertResult`,
  an `Orm.TypeError` where the record would be), and the options come in
  three overloads by shape (none; update only; with a conflict target):
  a check that mentions the picked keys on either parameter fixes them to
  their constraint before the context-sensitive picker is typed, which
  made every argument-side check vacuous. The picks are inferred from
  the pickers' return types (`T`, `U`), `NoPick` marks absence and an
  empty pick is refused by `never[]`.
- **Nullable columns and union narrowing in `Values`.** A column the
  relation's narrowing fixes to ONE value is optional; a column narrowed
  to a union of values (an in-list) stays required, since no default can
  supply it. The convention key columns of a belongsTo or polymorphic
  member are optional (the member may be supplied instead) and the
  exactly-one-of check holds at the door.
- **`create` exists on the EXACT unloaded hasOne form only**: the
  accepting form may hold the loaded record, which has no `create`. (The
  first cut typed the unloaded member `| undefined` in every state,
  which forced `user.profile!.create`; corrected 2026-10-22: an optional
  member's absence is the load's result and lives inside the lazy value,
  `Lazy<R | undefined>`, and only the accepting form's unloaded arm adds
  `| undefined`, since a value of that type may be loaded and absent.
  The polymorphic handle always worked this way.)
- **Handle `create`'s optional columns follow the chain's DECLARED
  narrowing** (`narrows`), the Task 6 rule for relation `create`; the
  runtime fills every equality either way. `paymentMethods.ok().create`
  leaves `status` out, `paymentMethods.cards().create` (a plain `where`)
  still asks for `kind`.
- **The injected keys are the named inverse's key** (amended
  2026-10-22, superseding the first cut's "the association's own routing
  columns, else the one owner-tagged column, else the owner-name
  convention"): a has side carries the member it named as `inverse`, and
  `Payload.InjectedKeys<Child, A>` is that member's key column(s), the
  belongsTo's convention `<member>Id` or its picked key by its stamped
  name, or the polymorphic member's convention columns. Nothing is scanned
  or guessed from tags. The handle `create` door applies the exactly-one-of
  check for the child's OTHER references with the injected columns counted
  as supplied. At runtime a child created under a parent (handle `create`
  or `insertAll`, a has-side slot) that supplies an injected column with a
  value other than the parent's is refused as `ValidationFailed` on the
  child at that column.
- **Every has-side child the write built carries the parent as its
  inverse**, loaded (user ruling 2026-10-22, superseding both the
  design's "routed members are lazy again" and the first cut's accepting
  form): the write holds the parent's row on every path (the parent being
  created, the receiver being updated, the receiver a child already
  pointed at), so the members routed through the injected columns (the
  named inverse, belongsTo or polymorphic) are served from it as a bare exact
  record of the owner class (`Payload.InversePayload`, folded into the
  child's include tree by `Payload.BuiltIncludes`; for a polymorphic inverse
  that is the one owner class, not the polymorphic union). This covers record
  slots, inline inserts, plural elements and `handle.create`. One
  consequence for §3's "comes back by reference": a has-side child that
  already pointed at the receiver is still not written, but it comes back
  as a NEW record over the same row (the passed record's state inherited,
  the inverse served), since a record is never changed in place.
  A belongsTo record slot is untouched (`charge.paymentMethod === pm`),
  and a polymorphic one is a view over the passed record (§3). The dropped-branches rule of `update` keeps its reason
  everywhere else: a changed key names a row the write has not seen.
- **An inline insert in a singular slot comes back as the record itself**
  (`RecordSlot`), never the optional handle a load would give, since the
  row exists; a belongsTo record slot is the passed record by reference
  at runtime too (`PreloadBranch.bare`), with no view proxy around it.
- **A nested payload opens a transaction only when its slots add a
  statement** (§9's rule read literally): a belongsTo or polymorphic
  record slot sets the receiver's key and adds none; a has-side record on
  create always does (the parent's id does not exist yet); on update one
  already pointing at the receiver adds none. Hooks always open one.
- **`Target.values(...)`/`Target.changes(...)` return a copy with a
  non-enumerable symbol-keyed mark**, so spreads, `Object.keys` and JSON
  never see it; `Model.payloadOf(value)` reads it.
- **The MySQL update-returning emulation returns `[]` for zero affected
  rows**, so `StaleRecord` fires there as elsewhere; the do-nothing
  conflict action never reads `LAST_INSERT_ID`.
- **`Column.encode` runs the full schema encode on plain columns too**, so
  a `Date` or wrong-kinded value is refused on write as on read; the
  group-key path wraps the refusal naming the key.
- **The `Write.transactional` pre-check without `begin` is a defect**
  (the codebase's refusal shape), naming the write and the cure in front
  of `Orm.transactionOver`'s own message.

- **The slot-less doors take `Payload.RowValues`**, the columns-only
  payload: `insertAll`, `upsert`, `upsertAll` and `findOrCreateBy` carry
  no association slots, so a required hasOne is not demanded there and a
  reference key column is a plain required column (no member can stand
  in for it). `Model.Values` keeps the slots for `create`.
- **`upsert`'s record narrows by the columns written on BOTH branches**
  (`Payload.UpsertNarrowed`), not by the whole payload as the design had
  it: the conflict target (the literal on insert, what the existing row
  matched on otherwise) and the update set (the explicit `update` pick,
  else the default set mirroring the runtime's). A supplied column
  outside them keeps the existing row's value on the conflict branch and
  reads as declared; with no target (MySQL) only the update set narrows.
  The column form's `onUpdate` flag is runtime-only, so a supplied
  `Column.updatedAt` reads as declared though it is written; a `.generate`
  block's `onUpdate` rides the phantom and counts.
- **A belongsTo's picked key is the member's key for the type too, by
  name** (amended 2026-10-22): `define` stamps every tagged column with
  its property name (`Column.Named`, read by `Column.NameOf`), the
  belongsTo's `key` phantom carries the picked column's value type, and
  `Payload.ReferenceKeyColumns` reads the name off it, else the convention
  `<member>Id`. So `create({ pay })` leaves `payRef` out and the
  exactly-one-of rule reads the picked column, and a second column tagged
  with the same target is a plain column of its own (the first cut's
  "unique owner-tagged column" guess is gone; it broke when a second key
  was added). A picked key must carry its target's tag
  (`Association.OwnForeignKey`), so every picked key is stamped.
- **A disagreeing pair is refused at runtime** (2026-10-22): a payload
  that supplies a reference member (a record, inline values, or
  `Target.changes`) AND that member's key column with a different value
  fails with `Orm.ValidationFailed` at the key column, naming both, before
  any statement; inline values beside a key always disagree (the row has
  no id yet), `changes` compares with the key the receiver currently
  holds. The same check runs per node of a nested payload, with the slot
  key prefixed on the path. The type refuses "both" where it can see the
  key; this closes the typed-around case.
- **The handle bulk verbs** (`updateAll`, `deleteAll` on hasMany and
  through handles, `insertAll` on hasMany handles) landed in the final
  review's fix pass; the first cut shipped `create` alone while the verbs
  table and §3 promised them.

**Amended 2026-10-23 (polymorphic tags,
docs/superpowers/plans/2026-10-23-polymorphic-tags.md):**

- **"Both" is refused on every door** (`Payload.NoDoubleReference`, §3):
  the member beside any of its key columns, required or optional, on the
  statics' `create`/`values`/`changes`, a relation's `create`, a handle's
  `create` (the child's own references) and `record.update`;
  `RequiredReferences` keeps the "neither" half for a required member on
  `create`. The runtime disagreement check stays for the typed-around
  case (nested slot elements are folded since 2026-10-23, below).
- **A polymorphic member's picked columns are its keys by their stamped
  names.** The stamp covers an identity tag, the `orm/discriminator`
  brand and the `orm/polymorphicRef` brand, so the `{ type, id }` and
  `{ ref }` picks are named at the type level
  (`PolymorphicBelongsTo<Ts, Key, TypeKey>`), and `ReferenceKeyColumns`
  and `RoutedMembers` read them before the convention names; the
  belongsTo arm of `RoutedMembers` reads the stamped key before the
  convention `<member>Id` too (the `SameTypeAs` fallback is gone). A
  single-column ref is never a payload key, so a required ref member is
  demanded as the member.
- **The polymorphic id column is a union** of single-target foreign keys
  (superseded the same day by the list form, below), so `user.id` passes
  into it and its value does not pass into `User.find`; the column-level
  `onUpdate` flag rides
  the generate phantom (`Column.IsUpdateGenerated`), so a supplied
  `updatedAt` counts as written in an upsert's default update set and
  narrows (the "runtime-only" note above is superseded).
- **The stored reference is a reader on the unloaded polymorphic handle**:
  `note.subject.ref` (renamable-references.md), typed per target, no
  statement; each arm's `id` is that target's id (`User["id"]` under
  `ref.type === "User"`, so it passes into `User.find`) in every layout
  (2026-10-24: the value-type rule of `Column.foreignKey` makes the pair's
  id column equal to every target's id, so the owner-column typing of
  the pair layout and `Association.ReferenceId` are gone).
- **`Write.transactional` is a thin call** of `Orm.transactionOver(base,
  use, { what, why })`, one refusal text for both paths; `serveParent`
  materializes the parent once per branch (the children of one branch
  share one served parent record); `Reflect_.inverseMember` memoizes per
  descriptor once the inverse's target settled; the has-side item's dead
  `ref` arm and the duplicate disagreement helper are gone.

**Amended 2026-10-23 (the foreign-key list form,
docs/superpowers/plans/2026-10-23-foreign-key-list.md):**

- **The polymorphic id column is the list form of `Column.foreignKey`**
  (`Column.foreignKey(() => [User, Team])`, one brand whose key is every
  target's tag, lazy; renamable-references.md), replacing the
  `Schema.Union` form. `user.id` passes into it, its value does not pass
  into `User.find`, and a stacked tag (a shared primary key) passes on one
  overlap (`Column.StackedTags` against `Column.ListedTags` in
  `Relation.TagsAgree`).
- **The stamp covers `id`.** `Column.NameOf<User["id"]>` is `"id"`, so a
  belongsTo picking `() => this.id` has `"id"` as its key
  (`ReferenceKeyColumns`) and the neither/both rules and `RoutedMembers`
  see it.
- **Polymorphic pickers take the presets only**: the `{ type, id }`
  pickers demand the `orm/discriminator` brand and every target's tag at
  the type level, and the runtime refuses a plain literal type column at
  reflection and an id column missing a tag at resolution, so a picked
  polymorphic column is always stamped and `ReferenceKeyColumns` reads
  the stamped names whenever a picker is given.

**Amended 2026-10-23 (review fixes,
`.superpowers/sdd/2026-10-23-review-fixes/progress.md`):**

- **A has-side child's inverse is typed as served.** A record passed as
  the inverse of a has-side create (`user.paymentMethods.create({ ...,
  user: loadedUser })`, or the same element under a nested slot) does
  not keep its loaded tree in the type: the member is the bare exact
  owner record the runtime serves (the §15 rule above). `BuiltIncludes`
  marks the inverse members `Served` in its intersection with the
  payload and `Payload.Outcome` yields the bare parent for a value so
  marked.
- **The has-side disagreement is refused at the member.** A child
  created under a parent (handle `create`, `insertAll`, a nested slot)
  whose inverse member points elsewhere fails with `Orm.ValidationFailed`
  at that member, naming the member, the parent it is created under and
  the injected column with both values; a null member and an inline
  insert through the inverse are refused the same way. The injected key
  column stays the path only when the payload supplied that column
  itself.
- **`serveParent` builds the parent once per node**, shared by every
  has-side branch of the node (the "once per branch" above is
  superseded), and takes the caller's injected columns.
- **The spread names its columns by property key**
  (`Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, ...)`),
  so the payload keys of a polymorphic pair rename with the declaration.

**Type-system findings worth keeping (probed with an instrumented tsc):**

- Every fold over a slot value (`IncludesOf`, `NestedError`,
  `NestedRequirements`, `NestedReferences`) is non-distributive and stops at a union: the
  slot's constraint is the union of every form, which TypeScript
  substitutes when it compares two signatures, and recursing into it
  walked the model graph forever. The key filters of `Values` and
  `Changes` read the association KIND, never the slot type.
- Empty phantom pieces in a record or handle intersection resolve to
  `unknown`, never `{}`: TypeScript's recursion limiter counts stack
  entries sharing a recursion identity, every empty object type shares
  one, and three include levels (User, PaymentMethod, Charge) reached the
  limit, after which a shallow record passed for a deep demand.
  `HandleCreate` is a mapped type over the target's instance for the
  same reason (a type literal shares one identity across its
  instantiations; a homomorphic mapped type takes its model's).
- The record type's template names the include tree only as an alias
  argument (`RecordMember`, `Payload.SlotMember`, `Payload.UpdatedIncludes`):
  a conditional on `I[K]` in the template is deferred under the tree
  `update` returns and two record types over equal include literals
  stopped being identical.
- `Payload.RecordMark` carries the instance type only; carrying the
  include tree made a plain loaded branch a non-subtype of a scoped
  demand, which the serves-phantom is supposed to decide.

**Amended 2026-10-23 (the remaining minors,
docs/superpowers/plans/2026-10-23-minors.md):**

- **The reference rules fold over the elements of a nested slot**
  (`Payload.NestedReferences`, intersected on every door that carries
  `RequiredReferences` or `NoDoubleReference`: the statics' `create`,
  `values` and `changes`, a relation's `create`, a handle's `create` and
  `record.update`). Every inline insert a payload carries, a plain object
  or `Target.values`, in a singular slot or as an element of a plural
  one, is checked as a payload of its target: "neither" with the columns
  the owner injects through a has-side slot counted as supplied
  (`InjectedKeys`, the `HandleCreate` precedent; a belongsTo or
  polymorphic slot injects nothing, so an inline `PaymentMethod` under
  `Charge.create` must name its `user` or `userId`), "both" as the element
  spells it, and the fold recurses through the element's own slots. A
  record, `Target.changes` and `null` contribute nothing. Built as
  `NestedError` is built: non-distributive, over a tuple's elements only
  and `unknown` at a union or a non-tuple array (the slot's constraint),
  so the hook-type cycle guard holds; the elements are keyed by index as
  a plain object rather than a second tuple, since intersecting two
  tuples drags the array methods into the comparison and the fresh
  literal fails the excess-property check there. `Target.values({...})`
  on its own still carries no "neither" rule (its key may be injected
  wherever it lands); as an element, the fold demands its other
  references. The refusal lands at the element, under the slot's key,
  naming the member.

**Left open (ledgered as deferred minors):** `Column.encode`'s full
encode on the read-side callers that only needed codec columns (no
measured cost; the design asked for the full encode); association
`dependent` semantics; a `.hooks` step (judged not needed here; decided
needed 2026-10-27, see [traits.md](../implemented/traits.md)); the lint
rule `hook-this-is-draft` (withdrawn 2026-10-27 with the step,
[eslint-plugin.md](../designing/eslint-plugin.md)).
