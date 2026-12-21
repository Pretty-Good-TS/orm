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
| deeper paths: `t.draftVersion.template.name`, `o.primaryBranch.rooms.count()` | yes: they continue from the picked row |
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

`Association.hasOne` accepts three target forms at runtime: a class, a
relation, and the one form the babel transform emits for a relation (see
"Code splitting"). The descriptor gains one field, `query: boolean`, true
for the second and third forms. It is known at the declaration, before
any import settles.

The relation itself is read when the target is known (at once for a
relation written in place, after the import for a split one):
`Reflect_.pick(owner, key, association)` checks the rules above
and returns the member's conditions and its order with the `id` entry
appended. It is memoized per descriptor and also runs at first reflection
when the target is already known, so a refused target is loud before any
query. `id` is not appended a second time when the last declared entry is
already the bare `id` column.

Evaluating `Branch.order((b) => b.id)` inside `Organization`'s field
initializer reflects `Branch` while `Organization` is itself being
reflected. `Reflect_.of` is made re-entrant for that: a model whose
reflection is in progress answers with its metadata as built so far
(columns and names complete, associations still being collected), and
the has-side checks against a target in that state are deferred to the
next read, as they already are for a split target.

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
 ORDER BY "created_at" desc, "id" asc LIMIT 1)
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
imported identifier today. It gains one rule: a target that is a **call
chain whose root is an imported model** (`Branch.order(...)`,
`Version.drafts().order(...)`).

```ts
// authored
Association.hasOne(Branch.order((b) => b.id), { inverse: (b) => b.organization })
// emitted
Association.hasOne(
  { query: () => import("./Branch.js").then((_m) => _m.default.order((b) => b.id)) },
  { inverse: (b) => b.organization },
)
```

The wrapper object is what lets the runtime know the member is a
query-target member before the import settles. It is a build artifact,
not an authored form. The chain is moved as written, so another imported
binding used inside it (a second model in a `where` callback) stays a
static import of the declaring file. The continuation's parameter is a
generated name (`_m`), so it cannot capture a binding the chain reads.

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

1. **Building the target once, not once per record.** A record is built
   with `new Model()`, which runs the field initializers again, so
   `Branch.order((b) => b.id)` ran for every loaded `Organization`:
   measured at 10 to 16 µs per query-target member per record (63 µs per
   record for a model with five). Only the reflection instance's
   descriptors are ever read. So while an `.associations` step's
   initializers run for a record, a model's query statics answer with an
   inert value and build nothing (`Reflect_.discarding`, set around the
   step's `super()` in `Define.ts`; `discardedRelation` in
   `RelationState.ts`). After the change the same model costs 0.7 µs per
   record. A relation built in the class body, in a trait's fields, or
   anywhere outside a step's initializers is unaffected.
2. **`Reflect_.of` is re-entrant**, as designed: a model being reflected
   answers with its metadata so far, and a has-side check against a
   target in that state waits for the routing's first use. Two models
   that pick from each other reflect once each.
3. **The probe's type parameter was shadowed.** The probe named the new
   `Relation` parameter `C`; the criteria overload of `where` already has
   a type parameter `C`, so a relation built through `where({...})`
   carried the criteria type in place of the class. It is `Cls` now, and
   `Model.Relation` and the trait host view pass it.
4. **`hasOne.required` is split by the transform now**, for a bare class
   too. Before this build the transform only looked at `hasOne(...)`,
   so a `hasOne.required(Target)` kept its static import.
5. **A hand-written thunk that resolves to a relation** is refused when
   it resolves, by name. The transform's `{ query }` wrapper is the only
   deferred form.
6. **`Matcher.Extension.dialect`** and **`Matcher.Instance.sorted`** are
   new public surface, as designed. The in-memory test adapter passes its
   dialect and uses `sorted` for both picks.
7. **Lint.** `pnpm lint` reports one error on `.codex/hooks/icons.ts`,
   a tracked file outside every tsconfig program. It fails the same way
   on the commit this branch was cut from and is not part of this change;
   every file this change touches lints clean.

Where it lives: `Association.hasOne` and `Association.queryOf`
(`src/model/Association.ts`); `Reflect_.pick`, `Reflect_.reflecting`
(`src/model/Reflect.ts`); `buildScalar`, `stepLevels`, `existsRef` and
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

Each item names what was taken, the alternative, and what switching
costs.

1. **An ad hoc `where` in the target is accepted.** Alternative: accept
   only scope calls. Switching means one more check in `Reflect_.pick`
   (a condition with no scope provenance is refused); it would be a
   runtime refusal, since the type cannot see it.
2. **A query target with no `order` call is a pick by `id`.**
   Alternative: treat it as a plain `hasOne` with conditions, where two
   candidate rows are an error in `where`/`order`. Switching is a branch
   in `Reflect_.pick` and in the three emission sites; such a member
   would also get its write slot back.
3. **The preload is a window function** (`row_number()` in a derived
   table), the same SQL on all three dialects. Alternatives: Postgres
   `DISTINCT ON`, or a lateral join that reads one row per parent
   through an index. Switching is inside the kysely adapter's handling of
   `Select.pick`; the IR and core do not change. The window form reads
   every candidate row of the requested parents; a lateral form would be
   faster when parents have very many candidates.
4. **One capability flag, `rowPicks`, covers the scalar form and the
   select form.** Alternative: two flags. Switching is mechanical, but
   after a release it changes what adapters have declared.
5. **Scope calls on the member and scoped includes are refused, not
   given one of the two readings.** Alternative: build "the picked row,
   if it is in the scope". Cost: post-pick conditions in `Select.pick`
   and in the lazy load, and their matcher parity.
6. **The member's own `.query` anchor is refused.** Alternative: hand out
   builders filtered to the picked row (`id = <picked id>`). Cost: a
   scalar inside the anchor's conditions, which the anchor's contract
   allows.
7. **A model's query statics build nothing while a record's association
   step is being constructed** ("As built", item 1). Alternative: leave
   the statics alone and pay 10 to 16 µs per query-target member per
   loaded record. Switching back is deleting the two `discarding` checks
   in `Define.ts`. The risk taken: code in an `.associations` step that
   builds a relation for another purpose than a hasOne target would get
   the inert value on records; the step is documented to hold
   associations only, and reflection refuses any other field there.
8. **`some(filter)` on the member means "the picked row passes the
   filter".** Alternative: "some candidate row passes it", which is what
   the `hasMany` over the same table already says. No switch is
   proposed; it is listed because the two differ and the first is what a
   column read through the member (`t.draftVersion.body`) already
   means.
