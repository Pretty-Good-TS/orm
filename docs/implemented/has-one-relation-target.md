# A `hasOne` whose target is a relation

Status: IMPLEMENTED. Designed and built 2026-12-21, then amended the same
day after a code review and a design review; "As built" at the end says
what changed. First consumer: crux-warden's organization endpoint
(`primary_branch`). The declaration form was decided by Patrick on
2026-12-21.

Examples use four models (the test cast in tests/helpers/picks.ts has the
same shape under the names `Company`, `Branch`, `Template` and
`Version`). `Organization` has many `Branch` rows, and `Branch` has
`organization = Association.belongsTo(Organization)`. `Template` has many
`Version` rows; `Version` has `template =
Association.belongsTo(Template)`, a nullable `savedAt`, a nullable `rank`,
a `createdAt`, and a scope `drafts` (`savedAt` is null).

## What it is

```ts
primaryBranch = Association.hasOne(Branch.order((b) => b.id), {
  inverse: (b) => b.organization,
});
draftVersion = Association.hasOne(
  Version.drafts().order((v) => v.createdAt, "desc"),
  { inverse: (v) => v.template },
);
```

`Association.hasOne` takes a model class or a **relation** on that class.
What the member does is decided by what the relation contains, not by
which of the two was written:

- **Conditions** (scope calls, `where`) say which of the parent's rows
  belong to the member.
- **An order** (`order`, one or more) makes the member the **first** of
  those rows. `id` ascending is added as the last order entry, so two rows
  that tie on every declared entry are still taken the same way every
  time. A parent with many rows is normal. This record calls such a
  member a **first-row member**.
- **No order** leaves an ordinary `hasOne` over those rows: a parent is
  expected to have at most one, two are the existing loud error wherever
  a singular path is read in `where` or `order`, and the member takes
  writes. `Association.hasOne(Version)` and
  `Association.hasOne(Version.relation(), ...)` behave the same.

## Rules

### What the target may contain

| In the target | Accepted | Where it is refused |
|---|---|---|
| scope calls (`Version.drafts()`) | yes | |
| `where(...)` written in place | yes | |
| `order(...)`, one or more, over the target's own columns | yes | |
| `order(...)` over an association value (`(v) => v.remarks.count()`) | no | first reflection, by name |
| `limit`, `offset` | no | first reflection, by name |
| `includes`, `annotate` | no | compile error, and first reflection |
| `.on(adapter)` | no | first reflection, by name |
| a terminal or a write (`Version.count()`, `Version.create(...)`) | no | first reflection, by name |
| a relation on another model than the inverse's holder | no | compile error (the inverse selector is typed by the relation's model) |
| a relation together with `through` | no | compile error, and at the declaration |
| a relation as the target of `hasMany`, `belongsTo` or `Association.via` | no | compile error, and at the declaration |

`limit` and `offset` are refused because an ordered target already means
"the first row": `limit(1)` adds nothing and any other value contradicts
it. `includes` and `annotate` are refused because what loads beneath a
member is the caller's choice, made in the include tree.

### What a first-row member offers

| Use | First-row member |
|---|---|
| `includes({ draftVersion: {} })`, with children | yes |
| `await template.draftVersion` (lazy load) | yes |
| `Preload.spec`, `Preload.fn`, `record.include`, `Model.include` | yes |
| `where((t) => t.draftVersion.body.eq("x"))`, `order`, `annotate`, `select`, `pluck` | yes: the first row's column |
| `where((t) => t.draftVersion.some())` / `.none()` | yes: whether any row belongs to the member |
| `some(filter)` / `none(filter)` / `every(filter)` | yes: whether the first row passes the filter |
| deeper paths: `t.draftVersion.remarks.count()`, `o.primaryBranch.rooms.count()`, `remark.version.template.draftVersion.body` | yes: they continue from the first row. A path that returns to the table it started from (`t.draftVersion.template.name`) is refused, like every such chain |
| a scope call on the member (`template.lowestRanked.drafts()`) | yes: the first row, if it is in the scope; otherwise `undefined` |
| a scoped include (`{ lowestRanked: Model.scoped(Version.scopes.drafts, {}) }`) | yes: the same reading |
| `hasOne.required(relation, ...)` | yes: no first row is decode drift, as for any required member |
| a polymorphic inverse (`{ inverse: (m) => m.subject }`) | yes: the owner's type condition sits beside the relation's conditions |
| declared by a trait's `.associations` step | yes |
| nested write slot (`Template.create({ draftVersion: {...} })`) | no: compile error, and refused by name |
| `template.draftVersion.create(...)` | no: compile error, and refused by name |
| `.query` (the native anchor) on the member | no: compile error (the member reads as `never`), and refused by name |

**Scopes on the member.** Two readings were possible: "the first row, if
it is in the scope" and "the first row among those in the scope". The
first is built, because it is what a scope call on an already loaded
member can only mean (one row is loaded; the scope either holds for it or
not), and the loaded and unloaded member must agree. The second reading
is a different member and is declared as one:
`Association.hasOne(Version.drafts().order(...), ...)`.

**Why no writes.** A write through a `hasOne` means "this row is the
member". For a first-row member that cannot be promised: a row created
through it is the member only if it also sorts first. Rows are written
through the `hasMany` over the same table, or on the target model.

**Why no `.query`.** The native anchor hands out builders with the
member's WHERE applied. For a first-row member the row is "the one with
the first row's id", which is a subquery on the table being written, and
MySQL refuses an `UPDATE` or `DELETE` whose WHERE reads its own table in
a subquery. Load the member and call `update` or `delete` on the record.

## How it runs

### Reflection: the relation is recorded, then built at each use

The relation sits in a field initializer of the `.associations` step. Two
things follow from that:

- the initializer runs while the declaring model is still collecting its
  members, so building the relation there would reflect other models (and
  the declaring one) before their members are known;
- `new Model()` would run the initializers again for every record.

Two rules answer both:

1. **A record does not run a step's field initializers.** Association
   members are read off the reflection instance only; a record's are
   handles installed by name. The step's wrapper constructor, when it is
   not reflecting, builds the layers beneath it directly
   (`Reflect.construct(lower, [], new.target)`) and returns that object as
   the instance. This holds for every association: no record allocates a
   descriptor.
2. **Under reflection, a model's relation-starting statics** (`relation`,
   `where`, `order`, `limit`, `offset`, `includes`, `annotate`, `narrow`
   and every scope) **return a recording** inside a step's initializers:
   the model and the calls made on it, in order (`Branch`, then
   `order((b) => b.id)`). `Association.hasOne` keeps the recording in the
   descriptor. Every other static there (`count`, `find`, `create`,
   `updateAll`, …) is refused by name: a declaration runs no statement.

The descriptor gains `first: boolean`, true when the recorded chain calls
`order`. Scope bodies are conditions only, so an order is always an
`order` call, and the flag is known at the declaration with nothing built
or imported.

When the member is used (an include, a lazy load, a `where` through it),
`Reflect_.relationTarget(owner, key, association)` replays the recording
into a relation, checks the rules above, and returns the conditions and,
for an ordered relation, the order as the member uses it:

- every entry states its NULL placement: an entry written without one
  gets `nulls: "last"`;
- `id` ascending is appended, unless some entry already is the bare `id`
  column (rows cannot tie beyond `id`, so nothing after it could matter).

It also runs once at the declaring model's first reflection, after the
model's members are collected, so a refused target is loud before any
query.

The replay happens at **each use**, and nothing is kept. A scope body or a
`where` in the target that reads changing state is evaluated when the
member is used, exactly as the same scope called on a relation is.
Example: a scope `upcoming` that compares with the current time, in
`nextSlot = Association.hasOne(Slot.upcoming().order((s) => s.at), ...)`,
compares with the time of each query.

The window in which statics record is one module-level flag
(`Reflect_.inStep`), set around the step class's `super()` call and
restored in a `finally`. Construction is synchronous, so no `await` can
run while it is set; an initializer that throws leaves it as it was; a
reflection nested in the window sets it aside and restores it.

A code-split target that has not been imported yet cannot be replayed.
Using the member synchronously then (`Template.where((t) =>
t.draftVersion.body.eq("x"))` before any query has loaded `Version`) is
refused by name: "the association's code-split target has not resolved
yet; await any query touching it once, then use the member". Includes and
lazy loads await the import themselves. Every code-split association
already has this rule for `where` paths.

### IR

All plain JSON.

```ts
// One ORDER BY entry, generic over its operand. A statement's order
// takes any statement operand; a `first` takes LocalOperand (a column of
// the table it reads, or a derivation over one), so it never nests a
// subquery.
type OrderEntry<O = StatementOperand> = { operand: O; direction: "asc" | "desc"; nulls?: "first" | "last" };

// Query.Scalar
readonly first?: { readonly order: readonly OrderEntry<LocalOperand>[] };
// Query.IncludeNode (kind "hasOne")
readonly first?: { readonly order: ...; readonly filter?: readonly Condition[] };
// Query.Select
readonly first?: { readonly per: string; readonly order: ...; readonly filter?: readonly Condition[] };
```

- **`Scalar.first`**: the scalar reads the first row under `order` among
  the rows that pass its conditions (`ORDER BY … LIMIT 1`). Many rows are
  not an error. No row is NULL, as before.
- **`IncludeNode.first`**: the node attaches, per parent, the first row
  under `order` among the rows that pass the node's conditions, and only
  if that row also passes `filter` (a scoped include).
- **`Select.first`**: of the rows that pass `conditions`, keep the first
  under `order` for each distinct value of the column `per`, then drop
  the kept rows that fail `filter`. Everything else in the statement
  applies to what is left, as it would to a table holding only those
  rows: `order`, `limit`, `offset`, `annotations`, `projection` (with
  `distinct`), and `count` counts them. Core emits it only from the
  include plan.

In a `first`, every order entry carries `nulls` and the list ends in
`id`. So the first row does not depend on a dialect's default NULL
placement, and the matcher needs no dialect setting.

Two capability flags gate them, each refused before any round trip when
absent:

- **`firstRowSubqueries`**: `Scalar.first`.
- **`firstRowPerGroup`**: `Select.first` and `IncludeNode.first`.

They are separate because they can be had apart: a database with ordered
subqueries and no window functions has the first only, and a plugin that
cures the second client-side (load every candidate row, keep the first
per group) would declare that flag alone. The kysely adapter declares
both on every dialect.

### The statements

**Preload**, one statement per member for all parents:

```sql
select * from (
  select *, row_number() over (
    partition by "organization_id" order by "id" asc nulls last
  ) as "$first"
  from "branches" where "organization_id" in ($1, $2, $3)
) as "branches" where "$first" = $4
```

A scoped include adds the scope after the first row is taken:
`… where "$first" = $2 and "saved_at" is null`. The adapter removes the
`$first` column from the rows.

**Lazy load**, an ordinary select:

```sql
select * from "versions"
where ("template_id" = $1 and "saved_at" is null)
order by "created_at" desc nulls last, "id" asc nulls last limit $2
```

**A scope call on the unloaded member** names the row by the first row's
id, then applies the scope:

```sql
select * from "versions" where (
  (select "id" as "value" from "versions" where "template_id" = $1
   order by "versions"."rank" asc nulls last, "versions"."id" asc nulls last limit $2)
  = "versions"."id" and "saved_at" is null) limit $3
```

**`where`, `order`, annotations**: `t.draftVersion.body` is a scalar with
`first`:

```sql
(select "body" as "value" from "versions"
 where ("template_id" = "templates"."id" and "saved_at" is null)
 order by "versions"."created_at" desc nulls last, "versions"."id" asc nulls last limit $1)
```

The order columns are qualified with the table: the subquery selects
under the alias `value`, and SQL resolves an unqualified `ORDER BY` name
to an output alias first.

Everything else is built from one scalar, **the first row's id** (the
scalar above selecting `id`):

- `t.draftVersion.some(filter)` is
  `EXISTS (SELECT * FROM versions WHERE <first row's id> = versions.id AND <filter>)`.
  `none` is its negation. `some()` with no filter is plain existence of a
  row and uses the existing emission.
- A deeper path continues from the first row: the level for the member is
  `EXISTS (… WHERE <first row's id> = versions.id)` in place of the
  foreign-key equality.

On MySQL, which has no `NULLS LAST`, each entry becomes two sort keys
(`(x is null) asc, x asc`).

### The matcher, and text

Every form has in-memory behaviour equal to the SQL:

- `Matcher` evaluates `Scalar.first`: it sorts the candidate rows by the
  order entries, comparing each by its operand's declared kind exactly as
  the comparison operators do, places NULLs as the entry says, and reads
  the first.
- The sort is exposed as `Matcher.Instance.sorted(rows, order, table)`,
  and the in-memory test adapter (the oracle the SQL plans are checked
  against) uses it for `IncludeNode.first` and `Select.first`.
- The `EXISTS` forms use only existing condition arms.

**Text is the exception, and the rule is to decline.** A database orders
text by its collation; the matcher orders it by code point. A first row
taken by a text column can therefore be another row in memory. So
`Matcher.supports` answers false for a `Scalar.first` whose order reads a
text column, or a column whose kind it does not know. Preload serving
asks `supports` before it evaluates a condition in memory and runs the
query on the database when the answer is false, which is its rule for
every form it cannot evaluate faithfully. An in-memory adapter that
evaluates such an order anyway owns its order (code point, the `C`
collation).

A scope call on a loaded member is not affected: it evaluates the scope's
conditions on the one loaded row and sorts nothing.

### Code splitting

The babel transform rewrites an association target that is a bare
imported identifier. It gains one rule: a `hasOne` target that is a
**call chain whose root is an imported model and the receiver of a method
call** (`Branch.order(...)`, `Version.drafts().order(...)`,
`Models.Branch.order(...)`).

```ts
// authored
Association.hasOne(Branch.order((b) => b.id), { inverse: (b) => b.organization })
// emitted
Association.hasOne(
  {
    target: () => import("./Branch.js").then((m) => m.default),
    relation: (_Branch) => _Branch.order((b) => b.id),
  },
  { inverse: (b) => b.organization },
)
```

The wrapper is a build artifact, not an authored form. The model's import
and the chain are emitted apart, the chain as a function of the model, so
the runtime builds the relation at each use, as for the unsplit form.
The runtime learns whether the chain calls `order` by running the chain
function once against a recorder that only notes method names, with no
import. Only the chain's root is replaced, by a generated parameter name,
so another imported binding used inside the chain stays a static import
and cannot be captured.

An imported function called directly (`Association.hasOne(audited(Profile),
...)`) is not a relation. The transform leaves it as written.
`hasOne.required` is split like `hasOne`, for a model class too.

## Types

- `Relation` gains two type parameters, carried in its phantom: `Cls`,
  the model class it was built from, and `O`, whether `order` was called.
  `Model.Relation` and the trait host view pass them.
- `hasOne` and `hasOne.required` gain an overload whose target matches
  the phantom (`Association.RelationTarget<T, I, O>`), so `T` is inferred
  as the class and the inverse selector is typed exactly as for a model
  class. `I` must be the empty tree, which is what makes `includes` and
  `annotate` in the target a compile error.
- `HasOne` gains a fourth parameter `First extends boolean` and the field
  `first: First`, taken from `O`. The record and payload types read it:
  no `create` on the handle, no create or update slot, and `query` typed
  `never` when it is `true`.

## As built

1. **First build** (commit `a683165`): the target was called a "query",
   the first row a "pick", one capability `rowPicks`. The relation was
   built in the field initializer, kept for the life of the process, and
   `Reflect_.of` was made re-entrant to allow it.
2. **Code review** (the same day) found, and commit `5fac52a` fixed:
   - a target that read an association of a model still being reflected
     failed with an unrelated error. Cure: record, then build at use;
     the re-entrant reflection is removed;
   - a scope in the target that read the clock was fixed at first
     reflection. Cure: nothing is kept;
   - records rebuilt the relation (63 µs per record for a model with five
     such members), and the first cure for that (an inert value for
     records) leaked into a trait's instance fields. Cure: a record does
     not run a step's initializers (0.04 µs to construct that model; a
     write's draft and hooks read no descriptor off the instance,
     tested);
   - a target ordered by a column named `value` sorted by the subquery's
     own alias. Cure: qualified order columns;
   - the transform wrapped an imported function called directly. Cure:
     the root must be the receiver of a method call.
3. **Design review** (the same day), applied in the next commit:
   - names: `relation` and `first` in place of the taken words `query`
     and `pick`, in the descriptor, the IR, the capabilities, the emitted
     wrapper and the messages;
   - behaviour by content: a relation with no order is an ordinary
     `hasOne`;
   - scope calls on the member and scoped includes are built
     (`first.filter`);
   - the member's `.query` is a compile error;
   - two capability flags;
   - explicit `nulls` in every `first` order entry, and the text rule;
     `Matcher.Extension.dialect` from the first build is removed;
   - `OrderEntry` is generic; `Select.first` is defined with `projection`
     and `count`.

Where it lives: `Association.hasOne`, `Association.relationOf`
(`src/model/Association.ts`); the recording (`src/model/RelationState.ts`,
`src/model/Define.ts`); `Reflect_.relationTarget`, `Reflect_.inStep`
(`src/model/Reflect.ts`); `buildScalar`, `stepLevels`, `existsRef` and the
include node (`src/model/Relation.ts`); the lazy load, the scope call and
the refusals (`src/model/Record.ts`, `src/model/Write.ts`); the IR
(`src/query/Query.ts`); the gates (`src/query/Execute.ts`); the matcher
(`src/query/Matcher.ts`); the plan (`src/plugins/lower-includes.ts`); the
SQL (`src/adapters/kysely.ts`); the transform (`src/babel.ts`).

Tests: `tests/runtime/has-one-relation-target.test.ts` (in memory, every
form and every refusal), `tests/types/has-one-relation-target.test-d.ts`,
"a hasOne whose target is a relation" in
`tests/integration/kysely.test.ts` (every form on Postgres through
PGlite, compared with the in-memory adapter, with the SQL pinned), "a
hasOne target written as a relation" in `tests/babel/transform.test.ts`,
and "rename propagation through a hasOne whose target is a relation" in
`tests/rename/rename.test.ts`.

Lint: `pnpm lint` reports one error on `.codex/hooks/icons.ts`, a tracked
file outside every tsconfig program. It fails the same way on the commit
this branch was cut from; another branch fixes the lint config.

## Not built

Each has an entry in [gaps.md](../gaps.md), section 2.

- **A first-row member through a path** (`hasOne(relation, { through })`).
  Refused at compile time and at the declaration. The lazy load and the
  `where` forms would fall out of the existing through emission. The
  preload does not: it needs the first target row per owner across the
  join table, and `Select.first.per` names a column of the selected
  table, which the target table does not have for an owner two tables
  away. The two ways to do it are a statement with a join (the IR has
  none), or loading every target row of every owner and sorting in
  memory, which the text rule above forbids for a text order. Building
  only the lazy and `where` forms would give a member that cannot be
  included, so none of it is built.
- **A relation as the target of `hasMany`** (an ordered or filtered
  `hasMany`). Refused at compile time and at the declaration. The
  filtered half is what a scope on the member already gives
  (`user.posts.published()`), and the ORM's recorded stance is that a
  filtered association must not pose as the whole one. The ordered half
  contradicts a recorded decision: "Preloads carry no ordering
  guarantee" (README), and the include node deliberately has no `order`
  field (`Query.IncludeNode`). It would be one `order` field on the node
  and an `ORDER BY` on the child statement. That decision is Patrick's.
- **The native `.query` anchor of a first-row member** (reason above).
  The type of a scope-call sub-handle (`template.draftVersion.ranked()`)
  still offers `query`; it is refused at run time.
- **A client-side plan for `Select.first`** for adapters without window
  functions. The flag gates.
- **Lateral-join or `DISTINCT ON` compilation** of the preload.
- **A correlated reference inside the target** (a target whose `where`
  compares with the parent's columns): the target is built on the target
  model alone.
- **`where`/`order` paths through a self-referential member** (a model
  taking the first row of its own table) are refused like every chain
  that names the outer table again. Loading and preloading work.

## Choices for Patrick

Each item can still be made the other way. It names what is built, the
alternative, one example of what differs for a person using the ORM, and
what switching costs.

1. **An ad hoc `where` in the target.**
   - Built: accepted. `Association.hasOne(Version.where({ savedAt: null
     }).order((v) => v.createdAt, "desc"), ...)` works.
   - Alternative: only scope calls. The same member must then be written
     `Version.drafts().order(...)`, with `drafts` declared as a scope on
     `Version`; the `where` form is refused at first reflection.
   - Reason for the built one: a scope call and a `where` become the same
     conditions, and the member is identified by its own name, so the
     scope name is not needed to find it later.
   - Switching: one check in `Reflect_.relationTarget`.
2. **How the preload is compiled.**
   - Built: a window function, the same SQL on Postgres, MySQL and
     SQLite. For 100 organizations with 50 branches each, the database
     numbers all 5,000 branches and returns 100.
   - Alternative: a lateral join (Postgres, MySQL) or `DISTINCT ON`
     (Postgres). With an index on `(organization_id, id)` a lateral join
     reads 100 branches.
   - Switching: inside the kysely adapter's `firstRows`; the IR and core
     do not change.
3. **When the target relation is built.**
   - Built: at each use of the member, from a recording. A scope in the
     target that compares with the current time uses the time of each
     query. Each use costs one replay (about 10 to 16 µs).
   - Alternative: build once at first reflection and keep it. No replay
     cost; a clock-reading scope is then fixed at process start.
   - Switching: memoize in `Reflect_.relationTarget`.
4. **Writes through an unordered relation that has conditions.**
   - Built: they work as for a model class. `template.savedVersion
     .create({ body: "x", ... })` inserts a version with `template_id`
     set and nothing else filled from the relation's conditions; if the
     values do not satisfy `savedAt is not null`, the new row is not the
     member.
   - Alternative: refuse writes for any relation target with conditions.
   - Switching: one more reading of the descriptor in the write types and
     in `Write.ts`; the descriptor would carry a second flag.

## IR questions for Patrick

IR that works and is tested, where I am not sure it is the best shape.

1. **`first.filter`: conditions that apply after the first row is taken.**
   - Built: an optional `filter` list inside `Select.first` and
     `IncludeNode.first`. `conditions` choose the candidates; `filter`
     keeps or drops the one row taken per group.
   - Alternative A: no IR. A scoped include of a first-row member runs
     two statements (the first rows, then `id in (…) and <scope>`).
   - Alternative B: a select whose source is another select (a general
     derived table), with `first` on the inner one.
   - Weakest point of the built one: a field inside a field, with its own
     order of evaluation that a reader of `Select` must learn.
2. **`Select.first` as a field of `Select`, not a statement kind of its
   own.**
   - Built: a field, with every combination defined (it behaves as a
     table of the first rows, so `projection`, `count`, `order`, `limit`
     and `annotations` apply to those rows) and tested on both
     executors.
   - Alternative: a separate request kind (`{ kind: "first", … }`), which
     every exhaustive consumer would then fail to compile until it
     handled it. A field needs the capability flag to stop an adapter
     that ignores it from returning every row.
3. **The default NULL placement in a `first`: `last`, in both
   directions.**
   - Built: an order entry written without `nulls` gets `"last"`.
     `Association.hasOne(Version.order((v) => v.rank, "desc"), ...)` takes
     the highest rank, never a row whose rank is NULL while another has
     one.
   - Alternative: Postgres' rule (NULL is the largest value: last
     ascending, first descending), so the member agrees with
     `Version.order((v) => v.rank, "desc").first()` run on Postgres, and
     takes a NULL-rank row first when descending.
   - Either way the placement is written into the IR, so every dialect
     and the matcher agree.
   - Cost of explicit placement: MySQL has no `NULLS LAST`, so each entry
     becomes two sort keys there, which can stop an index from serving
     the order.
4. **The capability names `firstRowSubqueries` and `firstRowPerGroup`.**
   The first follows `scalarSubqueries` and `correlatedSubqueries`. The
   second has no precedent to follow.
5. **`Matcher.supports` treats a column of unknown kind as text** in a
   `first` order, and so declines. The alternative is to decline only for
   a known text kind; an in-memory use with no `columns` hook would then
   be served by code-point order.

## Risks and notes

These need no decision.

- **`some(filter)` on a first-row member means "the first row passes the
  filter"**, not "some row passes it". The second is what the `hasMany`
  over the same table says.
- **A model's relation-starting statics record, and its other statics
  refuse, inside an `.associations` step's initializers under
  reflection.** The step is documented to hold associations only, and
  reflection refuses any other field there. Not verified against
  third-party code.
- **A record skips the step class's constructor.** A step class that
  declared a constructor of its own would lose it on records. Reflection
  refuses a non-association field in a step; a constructor in a step is
  not refused today.
- **The window is module-level state.** It is safe because construction
  is synchronous and the restore is in a `finally` (tested: a throwing
  initializer, a nested reflection). It would stop being safe if
  construction ever became asynchronous.
- **The target's chain is replayed by method name.**
- **Whether a relation is ordered is read from the name `order`.** A
  future relation method that sets an order under another name would
  need to be added in `Association.ts` (`callsOrder`) and in the type
  (`O`).
