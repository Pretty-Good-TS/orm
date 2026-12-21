# A `hasOne` whose target is a query

Status: IMPLEMENTED, designed and built 2026-12-21; the "As built" section
at the end is the record. First consumer: crux-warden's organization
endpoint (`primary_branch`). The declaration form was decided by Patrick
on 2026-12-21 and is not open. The type probe that preceded this record
(`docs/designing/has-one-relation-target.patch`) was folded into the build
and deleted.

Examples use four models (the test cast in tests/helpers/picks.ts has
the same shape under the names `Company`, `Branch`, `Template` and
`Version`). `Organization` has many `Branch` rows, and
`Branch` has `organization = Association.belongsTo(Organization)`.
`Template` has many `Version` rows, `Version` has
`template = Association.belongsTo(Template)`, a nullable `savedAt`, a
`createdAt`, and a scope `drafts` (`savedAt` is null).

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

A `hasOne` is the first row of its target for this parent.

- **The target is a model class** (`Association.hasOne(Profile, ...)`):
  nothing changes. The order is unspecified, as documented today, and a
  parent with two rows is a loud error wherever a singular path is read
  in `where` or `order`.
- **The target is a query**: the member is the first row of that query
  among the rows that belong to the parent. The query's conditions say
  which rows are candidates. The query's `order` calls say which candidate
  is first. `id` ascending is appended as the last order entry, so two
  candidates that tie on every declared entry are still picked the same
  way every time. A parent with many candidate rows is normal, not an
  error.

This record calls the second kind a **query-target member**, and the row
it reads the **picked row**.

A query target with no `order` call (`Association.hasOne(Version.drafts(),
...)`) is still a query-target member: it picks the draft with the lowest
`id`.

## Rules

### What the target may contain

| In the target | Accepted | Where it is refused |
|---|---|---|
| scope calls (`Version.drafts()`) | yes | |
| `order(...)`, one or more, over the target's own columns | yes | |
| `where(...)` written in place | yes | |
| `order(...)` over an association value (`(v) => v.comments.count()`) | no | first reflection, by name |
| `limit`, `offset` | no | first reflection, by name |
| `includes`, `annotate` | no | compile error, and first reflection |
| `.on(adapter)` | no | first reflection, by name |
| a query on another model than the inverse's holder | no | compile error (the inverse selector is typed by the query's model) |
| a query target together with `through` | no | compile error, and at the declaration |

**An ad hoc `where` is accepted.** The proposal was to refuse it and allow
only scope calls. Reasons for accepting it:

1. At runtime a scope call and a `where` both become conditions on the
   relation. Nothing downstream (SQL, the matcher, the include plan) tells
   them apart, so refusing `where` would be a rule with no mechanism behind
   it.
2. The reason scopes are required elsewhere does not apply. A scoped
   preload needs a scope name because the name is how a loaded subset is
   identified later (`profile.bookings.upcoming()`). A query-target
   member is identified by its own member name; its conditions are part
   of its definition and are never looked up by name.
3. A scope can already carry anything a `where` can (including an opaque
   native predicate), so refusing `where` protects nothing.
4. The relation type does not record that `where` was called, so the
   refusal could only be a runtime one.

`limit` and `offset` are refused because the member already means "the
first row": `limit(1)` adds nothing and any other value contradicts it.
The relation type does not record them, so the refusal is at first
reflection. `includes` and `annotate` are refused because what a member
loads beneath itself is the caller's choice, made in the include tree
(`includes({ draftVersion: { template: {} } })`); the relation type does
record them, so this one is a compile error.

### What the member offers

| Use | Query-target member |
|---|---|
| `includes({ draftVersion: {} })`, with children | yes |
| `await template.draftVersion` (lazy load) | yes |
| `Preload.spec`, `Preload.fn`, `record.include`, `Model.include` | yes |
| `where((t) => t.draftVersion.body.eq("x"))` | yes: the picked row's column |
| `order((t) => t.draftVersion.createdAt)` | yes |
| `annotate((t) => ({ body: t.draftVersion.body }))`, `select`, `pluck` | yes |
| `where((t) => t.draftVersion.some())` / `.none()` | yes: whether a picked row exists |
| `some(filter)` / `none(filter)` / `every(filter)` | yes: whether the picked row passes the filter |
| deeper paths: `t.draftVersion.remarks.count()`, `o.primaryBranch.rooms.count()`, `remark.version.template.draftVersion.body` | yes: they continue from the picked row. A path that returns to the table it started from (`t.draftVersion.template.name`) is refused, like every such chain |
| `hasOne.required(query, ...)` | yes: no picked row is decode drift, as for any required member |
| nested write slot (`Template.create({ draftVersion: {...} })`) | no: compile error, and refused by name |
| `template.draftVersion.create(...)` | no: compile error, and refused by name |
| scope call on the member (`template.draftVersion.drafts()`) | no: refused by name when called; the type still offers it (residual) |
| scoped include (`Model.scoped(Version.scopes.x, {})`) | no: refused by name when the query runs; the type still accepts it (residual) |
| `.query` (the native anchor) on the member | no: refused by name when read; the type still offers it |
| through (`Association.via`) with a query target | no: compile error, and refused at the declaration (residual) |

**Why no writes.** A write through a `hasOne` means "this row is the
member". For a query-target member that cannot be promised: a row created
through the member becomes the picked row only if it also sorts first and
passes the conditions, and the update-slot's "replace the member" has no
meaning when many rows are candidates. Rows are written through the
`hasMany` over the same table, or on the target model.

**Why no `.query`.** The native anchor hands out builders with the
member's WHERE applied. An `update` or `delete` built on it would run on
every candidate row, not on the picked one.

## How it runs

### Reflection

`Association.hasOne` accepts a class or a query. The descriptor gains one
field, `query: boolean`. It is known at the declaration, before any
import settles.

**The query is not built where it is written.** It sits in a field
initializer of the `.associations` step, and two things follow from
that:

- the initializer runs while the declaring model is still collecting its
  members, so building the query there would reflect other models (and
  the declaring one) before their members are known;
- `new Model()` would run the initializers again for every record.

Two rules answer both:

1. **A record does not run a step's field initializers.** Association
   members are read off the reflection instance only; a record's are
   handles installed by name. So the step's wrapper constructor, when it
   is not reflecting, builds the layers beneath it directly
   (`Reflect.construct(lower, [], new.target)`) and returns that object
   as the instance. This holds for every association, not only this
   kind: no record allocates a descriptor.
2. **Under reflection, a model's relation-starting statics** (`relation`,
   `where`, `order`, `limit`, `offset`, `includes`, `annotate`, `narrow`
   and every scope) **return a recording** inside a step's initializers:
   the model and the calls made on it, in order (`Branch`, then
   `order((b) => b.id)`). `Association.hasOne` keeps the recording in the
   descriptor. Every other static there (`count`, `find`, `create`,
   `updateAll`, …) is refused by name: a declaration runs no statement.
3. When the member is used (an include, a lazy load, a `where` through
   it), `Reflect_.pick(owner, key, association)` replays the recording
   into a relation, checks the rules above, and returns the member's
   conditions and its order with the `id` entry appended. `id` is not
   appended when a declared entry is already the bare `id` column.
4. `pick` also runs once at the declaring model's first reflection, after
   the model's members are collected, so a refused target is loud before
   any query.

The replay happens at **each use**, and nothing is kept. A scope body or a
`where` in the target that reads changing state is therefore evaluated
when the member is used, exactly as the same scope called on a relation
is. Example: a scope `upcoming` that compares with the current time, in
`nextSlot = Association.hasOne(Slot.upcoming().order((s) => s.at), ...)`,
compares with the time of each query, not with the time the model was
first reflected.

The window is one module-level flag (`Reflect_.inStep`), set around the
step class's `super()` call in `Define.ts` and restored in a `finally`.
Construction is synchronous, so no `await` can run while it is set; an
initializer that throws leaves it as it was; a reflection nested in the
window sets it aside and restores it. The window exists under reflection
only, and a trait's instance fields are built for records only, so the
two never meet.

A code-split target that has not been imported yet cannot be replayed.
Using the member synchronously then (`Template.where((t) =>
t.draftVersion.body.eq("x"))` before any query has loaded `Version`) is
refused by name: "the association's code-split target has not resolved
yet; await any query touching it once, then use the member". Includes
and lazy loads await the import themselves. This is the rule every
code-split association already has for `where` paths.

A **polymorphic inverse** works as for any has side: under the
two-column layout the owner's type condition sits beside the target's
conditions, so each owner picks among its own rows (tested with two
owner models that share an id). A **trait** may declare such a member in
its own `.associations` step; each host gets the member (tested with a
trait whose member rides a polymorphic inverse).

### IR

Three additions, all plain JSON.

```ts
/** One entry of a pick's order: a column of the picked table, or a
 * derivation over one. Never a scalar. */
type PickOrder = { operand: LocalOperand; direction: "asc" | "desc"; nulls?: "first" | "last" };

// Query.Scalar
readonly pick?: { readonly order: readonly PickOrder[] };
// Query.IncludeNode (kind "hasOne")
readonly pick?: { readonly order: readonly PickOrder[] };
// Query.Select
readonly pick?: { readonly per: string; readonly order: readonly PickOrder[] };
```

- **`Scalar.pick`**: the scalar reads the first row under `order` among
  the rows that pass its conditions (`ORDER BY … LIMIT 1`). Many rows are
  not an error. No row is NULL, as before.
- **`IncludeNode.pick`**: the node attaches, per parent, the first row
  under `order` among the rows that pass the node's conditions.
- **`Select.pick`**: of the rows that pass `conditions`, keep the first
  under `order` for each distinct value of the column `per`. `order`,
  `limit` and `offset` of the select apply after that. Core only emits it
  from the include plan.

A new capability flag gates all three: **`rowPicks`**. A stack without it
is refused before any round trip, by name, like `scalarSubqueries`. It is
its own flag because widening `scalarSubqueries` would silently change
what an already deployed forwarding adapter claims. The kysely adapter
declares it on every dialect.

### The preload statement

`lower-includes` sends one statement per include node, as today. For a
query-target member the statement carries `pick` with `per` set to the
node's foreign key column. The kysely adapter compiles it with a window
function:

```sql
SELECT * FROM (
  SELECT *, row_number() OVER (
    PARTITION BY "organization_id" ORDER BY "id" asc
  ) AS "$pick"
  FROM "branches"
  WHERE "organization_id" IN ($1, $2, $3)
) AS "branches"
WHERE "$pick" = 1
```

The adapter removes the `$pick` column from the rows before returning
them. Children of the member load beneath the picked rows as for any
node.

### Lazy load

`await template.draftVersion` is one ordinary select, with no new IR:

```sql
SELECT * FROM "versions"
WHERE "template_id" = $1 AND "saved_at" IS NULL
ORDER BY "created_at" desc, "id" asc
LIMIT 1
```

### `where`, `order`, annotations

`t.draftVersion.body` is a scalar with `pick`:

```sql
(SELECT "body" FROM "versions"
 WHERE "template_id" = "templates"."id" AND "saved_at" IS NULL
 ORDER BY "versions"."created_at" desc, "versions"."id" asc LIMIT 1)
```

Everything else is built from one scalar, **the picked row's id** (the
scalar above selecting `id`):

- `t.draftVersion.some(filter)` is
  `EXISTS (SELECT * FROM versions WHERE <picked id> = versions.id AND <filter>)`.
  `none` is its negation. `some()` with no filter is plain existence of a
  candidate row and uses the existing emission.
- A deeper path continues from the picked row: the level for the
  query-target member is `EXISTS (… WHERE <picked id> = versions.id)` in
  place of the foreign-key equality.

So a filter through the member needs `rowPicks`, `scalarSubqueries` and,
when it has a filter or continues deeper, `correlatedSubqueries`.

### The matcher

Every new form has in-memory behaviour equal to the SQL:

- `Matcher` evaluates `Scalar.pick`: it sorts the candidate rows by the
  order entries, comparing each by its operand's declared kind exactly as
  the comparison operators do, and reads the first. NULL placement
  follows the entry's `nulls`, else the dialect's default
  (`Adapter.nullsFirst`); the matcher learns the dialect from a new
  `dialect` field on `Matcher.Extension` (default Postgres, as its other
  defaults are).
- The sort is exposed as `Matcher.Instance.sorted(rows, order, table)`,
  and the in-memory test adapter (the oracle the SQL plans are checked
  against) uses it for `IncludeNode.pick` and `Select.pick`.
- The `EXISTS` forms use only existing condition arms.

A column whose order in the database depends on a collation (text) sorts
by code point in the matcher, as every existing in-memory ordering does.

### Code splitting

The babel transform rewrites an association target that is a bare
imported identifier today. It gains one rule: a `hasOne` target that is a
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
    query: (_Branch) => _Branch.order((b) => b.id),
  },
  { inverse: (b) => b.organization },
)
```

The wrapper object is what lets the runtime know the member is a
query-target member before the import settles. It is a build artifact,
not an authored form. The model's import and the chain are emitted apart,
the chain as a function of the model, so the runtime builds the query at
each use, as it does for the unsplit form. Only the chain's root is
replaced, by a generated parameter name, so another imported binding used
inside the chain (a second model in a `where` callback) stays a static
import of the declaring file and cannot be captured.

An imported function called directly (`Association.hasOne(audited(Profile),
...)`) is not a query. The transform leaves it as written.

## Types

From the probe, reviewed:

- `Relation` gains a sixth type parameter `C`, the model class, carried
  in the `relTypes` phantom as `cls`. Every entry point on the class
  (`Define.ts`) supplies `This`; every chain method passes it on.
  `Model.Relation` (src/Model.ts) passes it too, typed from the model
  class it already takes.
- `hasOne` and `hasOne.required` gain an overload whose target matches
  the phantom (`{ [relTypes]?: { cls: T; i: I } }`), so `T` is inferred as
  the class and the inverse selector is typed exactly as for a bare
  class. `I` must be the empty tree, which is what makes `includes` and
  `annotate` in the target a compile error.
- `HasOne` gains a fourth parameter `Q extends boolean` and the field
  `query: Q`. The record and payload types read it: no `create` on the
  handle and no create or update slot when it is `true`.

## As built

Built 2026-12-21, in one pass after this record. What differs from the
design above, and what the design did not say:

1. **The target is recorded, not built, where it is written**
   ("Reflection" above). The first build did it differently and an
   independent review of the diff (2026-12-21) found three defects in
   that, all fixed by this design:
   - The query was built in the initializer, so it reflected other
     models mid-reflection. `Reflect_.of` was made re-entrant to allow
     it, answering with half-collected metadata. A target that read an
     association of a model in that state (`Comment.where((c) =>
     c.author.active.eq(true))` declared on `Comment`) failed with an
     unrelated error. The re-entrancy is removed: nothing reflects during
     construction now.
   - The built query was kept for the life of the process, so a scope
     reading the clock was fixed at first reflection.
   - Records rebuilt the query (10 to 16 µs per member per record, 63 µs
     per record for a model with five). The first cure answered with an
     inert value for records; its window also covered the instance
     fields of a trait applied beneath the step, and it covered every
     static, so `Other.count()` there returned a value that awaits to
     nothing. A second review proposed not running the step's
     initializers for a record at all, which is what is built: probed,
     it constructs that five-member model in 0.04 µs (0.67 µs with the
     inert value), write drafts and hooks read no descriptor off the
     instance (tested), and end-to-end loads are unchanged within
     measurement noise.
2. **The scalar's `ORDER BY` is qualified with its table**
   (`order by "versions"."created_at" desc, "versions"."id" asc`). The
   subquery selects under the alias `value`, and SQL resolves an
   unqualified `ORDER BY` name to an output alias first, so a target
   ordered by a column named `value` sorted by the selected expression.
   Found by the same review.
3. **The probe's type parameter was shadowed.** The probe named the new
   `Relation` parameter `C`; the criteria overload of `where` already has
   a type parameter `C`, so a relation built through `where({...})`
   carried the criteria type in place of the class. It is `Cls` now, and
   `Model.Relation` and the trait host view pass it.
4. **`hasOne.required` is split by the transform now**, for a bare class
   too. Before this build the transform only looked at `hasOne(...)`,
   so a `hasOne.required(Target)` kept its static import.
5. **A hand-written thunk that resolves to a relation** is refused when
   it resolves, by name. The transform's `{ target, query }` wrapper is
   the only deferred form. The transform rewrites a chain only when its
   root is the receiver of a method call; the first build also wrapped
   `audited(Profile)`, an imported function called directly, which then
   failed at runtime (review finding).
6. **`Matcher.Extension.dialect`** and **`Matcher.Instance.sorted`** are
   new public surface, as designed. The in-memory test adapter passes its
   dialect and uses `sorted` for both picks.
7. **Lint.** `pnpm lint` reports one error on `.codex/hooks/icons.ts`,
   a tracked file outside every tsconfig program. It fails the same way
   on the commit this branch was cut from and is not part of this change;
   every file this change touches lints clean.

Where it lives: `Association.hasOne` and `Association.queryOf`
(`src/model/Association.ts`); the recording and the inert value
(`src/model/RelationState.ts`, `src/model/Define.ts`); `Reflect_.pick`,
`Reflect_.inStep` (`src/model/Reflect.ts`); `buildScalar`, `stepLevels`, `existsRef` and
the include node (`src/model/Relation.ts`); the lazy load and the
refusals (`src/model/Record.ts`, `src/model/Write.ts`); the IR
(`src/query/Query.ts`); the gate (`src/query/Execute.ts`); the matcher
(`src/query/Matcher.ts`); the plan (`src/plugins/lower-includes.ts`); the
SQL (`src/adapters/kysely.ts`); the transform (`src/babel.ts`).

Tests: `tests/runtime/has-one-query-target.test.ts` (in-memory, every
form and every refusal), `tests/types/has-one-query-target.test-d.ts`,
"a hasOne whose target is a query" in `tests/integration/kysely.test.ts`
(every form on Postgres through PGlite, compared with the in-memory
adapter, with the SQL pinned), "a hasOne target written as a query" in
`tests/babel/transform.test.ts`, and "rename propagation through a
hasOne whose target is a query" in `tests/rename/rename.test.ts` (two
model files that import each other).

## Residuals

- **Through with a query target** (`hasOne(query, { through })`). A
  through preload loads join rows with the path nested inside; "first
  target row per owner" is a different statement shape, and the lazy and
  filter forms would need the pick over a semi-join. Not built.
- **Scope calls on the member and scoped includes of it.** Two readings
  exist ("the picked row, if it is in the scope" and "the first row among
  those in the scope") and they select different rows. Not built;
  refused by name. The first reading is the one the loaded handle would
  give, and building it needs conditions that apply after the pick in
  `Select.pick`. The types do not refuse these two yet, nor the member's
  `.query`: the handle and include types would have to read the
  descriptor's `query` field in three more places.
- **A correlated reference inside the target** (a target whose `where`
  compares with the parent's columns) cannot be written: the target is
  built on the target model alone.
- **Self-referential members** (a model picking from its own table) load
  and preload, but a `where`/`order` path through one is refused like
  every chain that names the outer table again.
- **A client-side plan for `Select.pick`** (load every candidate row and
  pick in memory) for adapters without window functions. Not built; the
  flag gates.
- **Lateral-join or `DISTINCT ON` compilation** of the preload. See
  "Choices for Patrick".

## Choices for Patrick

Each item is a choice that can still be made the other way. It names
what was built, the alternative, one example of what differs for a
person using the ORM, and what switching costs.

1. **An ad hoc `where` in the target.**
   - Built: accepted. `Association.hasOne(Version.where({ savedAt: null
     }).order((v) => v.createdAt, "desc"), ...)` works.
   - Alternative: only scope calls. The same member must then be written
     `Version.drafts().order(...)`, with `drafts` declared as a scope on
     `Version`; the `where` form is refused at first reflection (the type
     cannot see it).
   - Switching: one check in `Reflect_.pick`.
2. **A query target with no `order` call.**
   - Built: it picks by `id`. `firstDraft = Association.hasOne(
     Version.drafts(), ...)` on a template with three drafts is the draft
     with the lowest `id`, and takes no writes.
   - Alternative: treat it as a plain `hasOne` with a condition. The same
     template then makes `Template.where((t) => t.firstDraft.body.eq("x"))`
     fail with the "returned 3 rows" error, and the member keeps its
     write slot.
   - Switching: a branch in `Reflect_.pick` and in the three emission
     sites.
3. **How the preload is compiled.**
   - Built: a window function, the same SQL on Postgres, MySQL and
     SQLite. For 100 organizations with 50 branches each, the database
     numbers all 5,000 branches and returns 100.
   - Alternative: a lateral join (Postgres, MySQL) or `DISTINCT ON`
     (Postgres). With an index on `(organization_id, id)` a lateral join
     reads 100 branches.
   - Switching: inside the kysely adapter's handling of `Select.pick`;
     the IR and core do not change.
4. **One capability flag or two.**
   - Built: one flag, `rowPicks`, for both the ordered subquery
     (`where`/`order` through the member) and the window function (the
     preload).
   - Alternative: two flags. An adapter author whose database has
     ordered subqueries but no window functions (MySQL 5.7) could then
     declare the first only: `where((o) => o.primaryBranch.city.eq("x"))`
     would run there and `includes({ primaryBranch: {} })` would be
     refused by name. With one flag such an adapter declares nothing and
     both are refused.
   - Switching: mechanical now; after a release it changes what adapters
     have declared.
5. **A scope call on the member, and a scoped include of it.**
   - Built: both refused by name. `template.draftVersion.ranked()` throws.
   - Alternative: build "the picked row, if it is in the scope":
     `template.draftVersion.ranked()` is the newest draft when it is
     ranked, else `undefined`.
   - Switching: conditions that apply after the pick, in `Select.pick`
     and in the lazy load, with their matcher behaviour.
6. **The member's native `.query` anchor.**
   - Built: refused by name.
   - Alternative: hand out builders filtered to the picked row, so
     `organization.primaryBranch.query.update.set({ city: "x" })` updates
     that one branch.
   - Switching: one condition (`id = <picked row's id>`) in the anchor.
7. **When the target query is built.**
   - Built: at each use of the member, from a recording. A scope in the
     target that compares with the current time uses the time of each
     query. Each use costs one replay (about 10 to 16 µs).
   - Alternative: build once at first reflection and keep it. No replay
     cost; a clock-reading scope is then fixed at process start, and the
     docs must say a target may not read changing state.
   - Switching: memoize in `Reflect_.pick` (a `WeakMap` per descriptor).

## Risks and notes

These need no decision.

- **`some(filter)` on the member means "the picked row passes the
  filter"**, not "some candidate row passes it". The second is what the
  `hasMany` over the same table says. It follows from what a column read
  through the member (`t.draftVersion.body`) means.
- **A model's relation-starting statics record, and its other statics
  refuse, inside an `.associations` step's initializers under
  reflection.** Code there that builds a relation for another purpose
  than a hasOne target gets a recording. The step is documented to hold
  associations only, and reflection refuses any other field there, so no
  supported code is affected. Not verified against third-party code.
- **A record skips the step class's constructor.** A step class that
  declared a constructor of its own, or a field that is not an
  association, would lose it on records. Reflection already refuses a
  non-association field in a step; a constructor in a step is not
  refused today.
- **The window is module-level state.** It is safe because construction
  is synchronous and the restore is in a `finally` (tested: a throwing
  initializer, a nested reflection). It would stop being safe if
  construction ever became asynchronous.
- **The target's chain is replayed by method name.** A relation method
  added later that is not chainable (a terminal such as `first`) in a
  target is refused by `Reflect_.pick`'s rules or fails when replayed, at
  first reflection.
