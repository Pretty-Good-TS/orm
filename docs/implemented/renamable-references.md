# Renamable references: no model, column, or path named by string

Status: BUILT 2026-10-13 (plan:
`docs/superpowers/plans/2026-10-13-renamable-references.md`); the "As
built" section at the end is the record. Agreed 2026-10-13 in discussion.
Breaking changes are fine (nothing is released).

## The principle

Every authoring surface that refers to another model, to a column, or to
a path inside a json value is a typed reference the editor can rename and
intellisense can complete. Strings remain only where they name something
that is not a model-side thing: a model naming itself (`Model.define("User",
"users", ...)`), database space by design (`Condition.native`'s table, the
`.query` anchor, `Column.dbType`), and wire identities (derivation and
custom condition names, scope names on the wire).

The audit (2026-10-13) found exactly these string references to fix:

| Surface today | Names | Fix |
|---|---|---|
| `Column.tag("User.id")` | another model | thunk of the class, or `Model.self` |
| `Column.Literal("User", "PaymentMethod")` as a polymorphic discriminator | other models | the `Column.PolymorphicRef.columns` spread with a class thunk |
| `foreignKey: "user_id"` on `belongsTo` / `hasMany` / `hasOne` | a column | a picker over the holder's refs |
| polymorphic `layout`, `typeColumn`, `foreignKey`, `column` options | columns | pickers and preset columns; `layout` is gone |
| `at("meta", "points")` on a json ref, `stored.at(...)` in `Column.sortKey` | a json path | a picker over a keys-only proxy |

Everything else on the authoring surface is already a picker or a class
(`inverse`, `as`, `via`, preload and aggregate picks, `contains`/`has`
needles).

## Code splitting is the constraint that shapes every fix

There is no model registry. Associations reference target classes directly
in source, and the babel transform (`src/babel.ts`) rewrites each
`Association.hasMany(Booking)`-style site into a thunked dynamic import,
dropping the static import when nothing else uses it. Resolution is per
association (`Association.resolveTarget` / `syncTarget` / `peekTarget`),
never by name. The two name-keyed maps that exist are backend plugin
options (`lowerScopes({ models })`, `translateDriverDates({ models })`)
over an explicit class list; nothing on the client resolves a string to a
class.

Consequences:

- A class reference inside the columns object of `Model.define` must be a
  THUNK (`() => User`, `() => [User, PaymentMethod]`) so the runtime read
  happens after module load (the TDZ), and the transform must rewrite these
  two new sites exactly as it rewrites association targets, so the static
  import can still be dropped. The transform matches member calls on ORM
  imports; the new sites are `Column.tag(<thunk>)` and
  `Column.PolymorphicRef.columns(<name>, <thunk>)` (a longer member chain,
  same rewrite: each class identifier in the thunk's returned array or
  expression becomes `import("./X.js").then((m) => m.default)`; `Model.self`
  is not a class import and is left alone). Add a code-split integration
  test for each new site beside the existing transform tests.
- After the transform the targets are dynamic imports, so their names are
  not available at define time. The polymorphic discriminator column is
  therefore a text-kinded preset whose RECORD TYPE is the literal union of
  the targets' `modelName` literals (types are erased, no import), and the
  stored value is checked against the targets' names when the association
  resolves them (where `Polymorphic.read` already matches the type against
  the target list). It is not validated at decode. Likewise a thunked tag
  resolves lazily: `verifyAssociationTags` in `Reflect` reads tags through
  `peekTarget` and skips an unresolved split target, so a tag whose thunk
  has not settled is skipped there, never guessed.
- Probed 2026-10-13 with an isolated tsc program (deleted after): a thunk
  of OTHER model classes inside the base expression compiles and yields the
  literal union, even when both targets point back through
  `hasMany(Note, { as: (n) => n.subject })` and a static method on a target
  mentions the referencing class. A class naming ITSELF in its own base
  expression is TS2506 under any spelling, thunk or not. Hence `Model.self`.

## `Model.self`

One token for "the model being defined", usable wherever a class thunk may
name another model but the class is its own target:

```ts
class Note extends Model.define("Note", "notes", {
  id: Column.Int32,
  parentId: Column.Nullable(Column.Int32.pipe(Column.tag(Model.self))),
  ...Column.PolymorphicRef.columns("subject", () => [Model.self, User]),
  body: Column.String,
}).base() {
  parent = Association.belongsTo(Note, { foreignKey: (n) => n.parentId });
  subject = Association.belongsTo.polymorphic([Note, User]);
}
```

- Type level: `Column.tag(Model.self)` brands with a reserved sentinel
  (`orm/self`, kept out of `TagOf` like every `orm/` brand) and `define`'s
  mapped type rewrites it to `` `${Name}.id` ``, the same pass that brands
  the `id` column today (`IdTagged`; rename it to something that says it
  owns both rewrites, e.g. `Owned<Name, Columns>`). Inside the spread's
  discriminator union the sentinel is rewritten to `Name` by the same
  mapped type.
- Runtime: `define` rewrites the sentinel tag annotation to `` `${name}.id` ``
  in the pass that writes the id tag. In the polymorphic thunk the token is
  a value the association substitutes with its owner class when it resolves
  targets.
- It lives on `Model` because it names a model; both sites spell it the
  same way. There are no `Column.tag.self` / `Column.PolymorphicRef.self`
  sugar forms.

## `Column.tag`

`Column.tag(() => User)` brands with `` `${(typeof User)["modelName"]}.id` ``
(at the type level; at runtime a tag is the `orm/tags` annotation, since
effect 4 stable keeps a brand on the schema object and not in the AST);
`Column.tag(Model.self)` as above. The string form is removed (a brand
string that is not a model's id tag is `Schema.brand` directly). The auto
id tag from `define` is unchanged. `Column.info(column).tags` keeps
reporting resolved names: a static thunk resolves at read, a settled split
import resolves, an unsettled one is omitted (and `verifyAssociationTags`
skips it, as it skips an unresolved target today).

## `foreignKey` is a picker on the three plain doors

```ts
paymentMethod = Association.belongsTo(PaymentMethod, { foreignKey: (c) => c.paymentMethodId });
charges = Association.hasMany(Charge, { foreignKey: (c) => c.paymentMethodId });
detail = Association.hasOne(Detail, { foreignKey: (d) => d.jobId });
```

- The picker runs over the refs of the model that HOLDS the key: the own
  model for `belongsTo`, the target for `hasMany`/`hasOne`. It is typed so
  a non-column or a column of the wrong model fails to compile, and the
  existing fk-tag check applies to the picked column.
- Defaults are unchanged in shape (`<member>Id` for belongsTo; the inverse
  belongsTo's key, else `<ownerModel>_id`, for hasMany/hasOne) but the
  default must now be a DECLARED column of the holder; an undeclared
  default is refused at reflection by name, with the picker as the cure.
- The picker resolves to the property and snake-cases through `Reflect`,
  the same path refs take, so nothing downstream of the IR changes.

## Polymorphic associations get their own door

`Association.belongsTo.polymorphic(targets, options?)`. The array overload
of `belongsTo` is removed, so a class list in the plain door is a compile
error pointing at `.polymorphic`. `hasMany(Note, { as: (n) => n.subject })`
is unchanged.

Options are the two layout shapes; there is no `layout` key:

```ts
subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
// convention: binds `subjectType` + `subjectId`, or `subjectRef`, among the DECLARED columns

subject = Association.belongsTo.polymorphic([User, PaymentMethod], { type: (n) => n.ownerKind, id: (n) => n.ownerId });
subject = Association.belongsTo.polymorphic([User, PaymentMethod], { ref: (n) => n.ownerRef });
```

- `{ type, id }`: `type` must be a discriminator column (the spread's, or a
  hand-written `Column.Literal` whose union equals the targets' names,
  checked at the type level); `id` an id-kinded column.
- `{ ref }`: a column carrying the `orm/polymorphicRef` brand; its kind
  (text or json) says delimited or json.
- Convention lookup: `<member>Type` + `<member>Id`, or `<member>Ref`, by
  property name among the declared columns. Neither declared: refuse at
  reflection by name. BOTH declared: refuse by name, the pickers are the
  cure (ruling: refuse rather than prefer one).
- `Orm.configure({ polymorphic: { layout } })` is removed (the column
  declares the layout); `{ delimiter }` stays as the preset's default.

## `Column.PolymorphicRef`: the presets and the spread

Namespace name ruling: `PolymorphicRef`, matching the IR's
`Query.PolymorphicRef`.

```ts
// single-column layouts: plain constructors, piped like every other column
subjectRef: Column.Nullable(Column.PolymorphicRef.delimited())            // text, "User:7"
subjectRef: Column.PolymorphicRef.delimited.delimiter("|")()              // Chainable modifier for the delimiter
subjectRef: Column.Nullable(Column.PolymorphicRef.json())                 // json, {"type":"User","id":7}

// columns layout: a spread emitting `${name}Type` and `${name}Id`
...Column.PolymorphicRef.columns("subject", () => [User, PaymentMethod])
...Column.PolymorphicRef.columns.nullable("subject", () => [User, PaymentMethod])
...Column.PolymorphicRef.columns.id(Column.Int64.number)("subject", () => [User, PaymentMethod])
...Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)("subject", () => [User, PaymentMethod])
```

- The single-column presets carry a reserved brand `orm/polymorphicRef`
  (excluded from `TagOf` like every `orm/` brand). Their ref surface offers
  `isNull` / `isNotNull` and nothing else: no `eq`, `like`, comparison,
  `order`, grouping, or `at`; the association member is the one way to read
  or filter. The value is visible on the record as an opaque branded value
  (ruling: a declared column stays on its record; hiding it would be the
  first column that does not). `toJSON` emits the wire form as for any
  column.
- `delimited` is a `Chainable` (`src/utils/Chainable.mts`) with one form-3
  modifier, `delimiter(text)`; the global configured delimiter is the
  factory's default. Nullability is `Column.Nullable(...)` like every
  column, never a modifier here (one way per thing).
- `columns` is a `Chainable` with `nullable` (form 1) and `id(constructor)`
  (form 3; constructors on the surface, never kind strings; default
  `Column.Int32`). Modifiers change the output type, so the chainable gets
  a hand-written type (the typescript-conventions skill's edge case 1): a
  mapped type over `` `${Name}Type` `` and `` `${Name}Id` `` with the
  nullable and id parameters. The emitted type column is a text-kinded
  discriminator preset whose value type is the literal union of the
  targets' names (with `Model.self` rewritten by `define`), carrying the
  `orm/discriminator` phantom brand that `include.keepColumns` reads to
  drop the column's narrowing (immutable-records.md); the emitted id
  column is the picked constructor; `nullable` wraps both.
- Hand-written columns keep working for the columns layout (a
  `Column.Literal` discriminator plus an id column, bound by convention or
  pickers); the spread is sugar over the same two declarations.
- Target thunks accept classes and `Model.self` only; no string form.

## Json paths: a picker over a keys-only proxy

The string `at` is removed on both surfaces. A picker lambda receives a
keys-only proxy typed by the `JsonShape` walk; the operators live on what
`at(picker)` returns, so keys and operators never share an object and a
field named `gt`, `eq`, `has`, or `at` is just a field.

```ts
// before
Column.sortKey((stored) => [stored.at("major"), stored.at("minor"), stored.at("patch")])
Column.sortKey((stored) => stored.at("meta", "points"))
Column.sortKey((stored) => stored.at("scores", -1))
Doc.where((d) => d.data.at("weight").gt(2))
Doc.where((d) => d.data.at("meta", "points").lt(10))
Doc.order((d) => d.data.at("tags", 0))
Job.where((j) => j.detail.data.at("weight").gt(2))

// after
Column.sortKey((f) => [f.major, f.minor, f.patch])
Column.sortKey((f) => f.meta.points)
Column.sortKey((f) => f.scores[-1])
Doc.where((d) => d.data.at((f) => f.weight).gt(2))
Doc.where((d) => d.data.at((f) => f.meta.points).lt(10))
Doc.order((d) => d.data.at((f) => f.tags[0]))
Job.where((j) => j.detail.data.at((f) => f.weight).gt(2))
```

- A struct node exposes exactly its keys; an array node a numeric index
  (negatives included, the runtime already counts from the end); a freeform
  schema (`Schema.Json`) an open string index that reads as text, as today.
  No node on the proxy has an operator.
- The picker returns a path token; `at(picker)` turns a LEAF token into
  the ref with the leaf's operators by kind, exactly the ref the string
  form returned. A subtree token is a type error at `at` (no ref with
  operators exists for it) and a runtime refusal by name. The sort-key pick
  returns tokens directly (one or a tuple), so it needs no `at`.
- The IR is unchanged: the token records the steps and emits the same
  `orm.json.at` node with `{ path }` through the same `jsonFieldAt`
  validation; `Column.sortKey` stores the same `{ path, output }` entries.
- `contains` and `has` already take typed needles and are unchanged.

## Rulings made in discussion (the user accepted each)

1. Namespace `Column.PolymorphicRef`.
2. Both polymorphic layouts declared by convention on one model: refuse by
   name; pickers are the cure.
3. The single-column ref value stays visible on the record, opaque.
4. Discriminator validation happens at association resolution, not at
   decode (code splitting makes the names unavailable at define time).
5. Target thunks take classes and `Model.self` only; no string targets.
6. `Column.tag`'s string form is removed; `Schema.brand` is the escape for
   a non-id brand.
7. `Model.self` is one token on `Model`, no per-site sugar.
8. Nullability on the single-column presets is `Column.Nullable`, on the
   spread it is the `.nullable` modifier (a spread cannot be piped).

## What the build must cover

- `src/model/Column.ts`: `tag` (thunk / self), `PolymorphicRef` namespace
  (presets, `columns` chainable with its hand-written type, the
  discriminator preset), the `orm/polymorphicRef` and `orm/self` brands
  excluded from `TagOf`, `Info.tags` lazy resolution.
- `src/Model.ts` / `src/model/Define.ts`: `Model.self`, the mapped-type
  rename and its two rewrites, the runtime sentinel rewrite.
- `src/model/Association.ts`: `belongsTo.polymorphic`, removal of the
  array overload and the layout options, the `foreignKey` picker type on
  the three plain doors, `Model.self` substitution in target resolution.
- `src/model/Reflect.ts`: convention binding for polymorphic members (and
  the two refusals), declared-column requirement for the plain defaults,
  picker resolution, tag verification through lazy tags.
- `src/model/Relation.ts` and `src/model/JsonShape.ts`: the keys-only
  proxy and its type, `at(picker)` on json refs (own column and through a
  singular path), the sort-key pick in `Column.sortKey`, the
  `orm/polymorphicRef` ref surface (isNull only) and its exclusion from
  order / group / compare / at.
- `src/babel.ts`: the two new split sites, with transform tests.
- `src/Orm.ts`: drop the polymorphic `layout` default, keep `delimiter`.
- Fixtures (`tests/helpers/models.ts`), every test and type test that
  uses `Column.tag("…")`, string `foreignKey`, `belongsTo([...])`, layout
  options, or string `at`; the isolated registry programs; the PGlite
  integration suite.
- Docs: `docs/implemented/inverse-associations.md`, `json.md` (grain 2
  `at`), `custom-columns.md` (sort keys), `gaps.md` (the `Column.name`
  entry's phantom-channel note, the polymorphic entries), the association
  and code-splitting sections wherever they live (grep `belongsTo([`,
  `typeColumn`, `Column.tag(`, `at("`).
- Memory: record the build in the user's memory directory per its
  conventions (`custom-columns-derived-values.md` or a new
  `renamable-references.md` entry plus the `MEMORY.md` index line).


Rename escape hatches, recorded 2026-10-14 (the test file
`tests/rename/rename.test.ts` carries the same list in its closing comment
block). One position cannot be linked from inside this package: a type
literal in a demand or narrowing position (`Preload.Resolved<typeof M,
{ books: {} }>`, `narrow<{ genre: "fiction" }>()`). TypeScript never
renames type-literal keys; a stale key fails the constraint. The renamable
idioms are `Preload.fn`, a spec constant under `satisfies
Model.Includes<M>` referenced by `typeof`, and narrowing through criteria
or a scope's `narrows`. A lint rule for this is recorded in
[eslint-plugin.md](../designing/eslint-plugin.md)
(`no-type-literal-demands`) for when that plugin exists.

Two positions that were unlinked that morning link now and are pinned:
`groups.get({ k })` on an object-keyed group map since record-tuple 3.1.1
types its key parameters `Key & E[0]`, and a record's json value and its
`toJSON` form since effect 4 stable (4.0.4, upgraded the same day) maps
`Schema.Struct`'s `Type` and `Encoded` over `keyof F`. Neither needed a
change here beyond the version bumps.

## As built (2026-10-13)

Review minors, resolved 2026-10-14 (all seven that the build's review
deferred): the `id` picker is gated to the id kinds (`Association.IdKind`:
the integer kinds and text); `belongsTo.polymorphic` refuses `{ type }`
without `{ id }` by name at the door; `Column.sortKey` refuses a
non-function pick at its outer call; `Model.columns` omits the `tags` key
when no tag has resolved; a hand-written `Column.Literal` discriminator
bound by convention is checked against the targets at resolution with the
same refusal as the spread's thunk; `hasForeignKey` no longer memoizes
the guess it makes while an inverse's split target is pending, so a
target that settles elsewhere is caught on the next read; a has side
through `as` is refused when the member does not target the owner
(checked when every target is known without an import,
`Association.peekPolymorphicTargets`); and the transform pins that a
block-bodied `Column.tag` thunk is left unsplit and that a namespace ORM
import is matched for the association sites.


Everything in "What the build must cover" landed; 989 tests, typecheck
clean, the PGlite suite drives the delimited, json, and columns layouts
and the json paths through real SQL. Deviations from the text above, each
with its reason, then the probes and the rulings.

- **The own-side picker reads `this`.** `belongsTo(T, { foreignKey: () =>
  this.userId })` and the polymorphic `{ type: () => this.subjectType, id:
  () => this.subjectId }` / `{ ref: () => this.subjectRef }`, not the
  `(c) => c.userId` spelling above. Inside a class field initializer no
  parameter can be typed as the class being defined (the initializer has
  no contextual type carrying it, and a `this`-typed static would resolve
  the derived class mid-definition, the TS7022 cycle of
  inverse-associations.md), but `this` is typed as the derived instance,
  renames, and autocompletes. The type-level check reads the picked VALUE:
  it must carry a kind brand (a column, not an association or a method),
  and when tagged, the target's id tag (`Association.OwnForeignKey`). At
  runtime, reflection builds one throwaway instance with `Reflect_.echoing()`
  on, and `Base`'s constructor (Define.ts) gives it column properties that
  echo their names, so the captured arrow reads a key. Records never see
  this: `materialize` constructs outside reflection. The has side is the
  keys-echo projection the spec describes (`Association.ColumnNames`, the
  same discipline as `InverseNames`).
- **Defaults must be declared.** `belongsTo`'s `<member>Id` and the has
  side's `<owner>_id` must be declared columns of the holder, else refused
  at reflection naming the holder and the picker as the cure. Four test
  fixtures that relied on undeclared defaults now declare the column.
- **Lazy tags.** `Column.info(column).tags` is a getter: the thunk is
  called on the first read (reflection time, after module load), a
  promise result (the babel split import) is awaited in the background
  and omitted until settled, a ReferenceError (a define-time read of a
  class still in its TDZ) is retried on the next read. A thunk yielding
  anything but a model class, or an import that fails, is refused by name
  on the read that learns it (review finding). `verifyAssociationTags`
  runs once, at first reflection, so a split tag that settles later to a
  wrong model is reported by `Column.info` but not re-verified: the same
  precedent as an unsettled association target. Brand tags report before
  thunk tags.
- **`Owned` replaces `IdTagged`** in Define.ts: the id brand, the
  `orm/self` tag rewrite (through `Nullable`, which infers its member with
  `S extends Schema.NullOr<infer I>`; the sentinel stays on the type,
  excluded from `TagOf` like every `orm/` brand), and the discriminator's
  `"orm/self"` literal rewrite to the model's name. `Column.ownSelf` is the
  runtime half.
- **Polymorphic binding happens at reflection.** `bindPolymorphic` (Reflect)
  binds a member to its declared columns by property name, by pickers or
  by convention, refusing "both", "neither", and a plain column in the
  `<member>Ref` slot by name; `verifyAssociationTags` runs it, so a
  mis-declaration is loud before any query (review finding; the first cut
  bound at first use). The delimiter is NOT part of the binding: `polymorphicRef`
  reads the column's own, else `Orm.config.polymorphic.delimiter`, else
  ":" when the ref is used, so a model reflected before `Orm.configure`
  still sees the configured delimiter. The discriminator-versus-targets
  check lives in `Reflect_.polymorphicTargets` (both the lazy and the
  include paths), at resolution, because a split target's name is unknown
  at define time; `Model.self` in the column's thunk stands for the owner
  there (`Association.resolveDeclaredTargets`). The implicit json-layout
  column and its global-layout memo are gone from Reflect: the json
  preset is a declared json column, which the matcher parses as before.
- **The presets.** `Column.PolymorphicRef.delimited` and `.columns` are
  `src/utils/Chainable.mts` chainables (the first value import of a utils
  module from core; `pnpm build` bundles it). Form-3 modifiers must spread
  the options they receive (`(options) => (text) => ({ ...options,
  delimiter: text })`), or `columns.nullable.id(X)` loses `nullable`. The
  json preset's record type is `{ type: string; id: number | string }`
  under the `orm/json` and `orm/polymorphicRef` brands, the delimited
  preset's is `string` under `orm/text` and the brand: visible, no
  operators. The ref over either (own column or singular-path scalar)
  carries no column symbol, so every pick floor refuses it with its own
  message, and the two comparison-value classifiers refuse it by name;
  `Criteria` and `ColumnValues` drop the key, `DeclaredColumns` (the
  schema seam) and `WhereRefs` keep it.
- **The json path proxy** (`src/model/JsonPath.ts`). Index steps (array,
  record, freeform) read as `Node | undefined` under
  `noUncheckedIndexedAccess`, as any index read does; `at` and
  `Column.sortKey` accept the undefined union so a one-step pick compiles
  bare (`(f) => f.tags[0]`), and a chain past an index takes `!`
  (`(f) => f.meta.flags[2]!.on`). The freeform and record nodes are
  interfaces with one string index signature (an intersection with a
  mapped index signature lost the numeric step in the probe). The
  spec's `Job.where((j) => j.detail.data.at(...))` example named a surface
  that did not exist when the build landed (the scalar json arm offered no
  `at`); it was built the next day (2026-10-14): a json column reached
  through a singular association path offers the same `at(picker)` door,
  the derivation pushed inside the path's scalar select the way a sort
  key's paths travel, so the leaf compares, orders, and serves as a
  composite component, on both executors (PGlite parity pinned, the SQL
  being a correlated scalar select with the `#>>` read and the leaf's
  cast inside it). The plain derivation door
  `Json.at.output(C)(ref, { path })` keeps its string path; it is the
  untyped escape json.md records.
- **Rename propagation is pinned, and the struct arm had to be
  homomorphic.** The language-service rename rig (`tests/rename`) drives
  `findRenameLocations` over fixtures; the first cut of the proxy typed a
  struct node as a mapped type over `JsonShape.Keys<N>` (an `Extract` over
  `keyof Fields`), which intellisense accepted but which broke the
  homomorphism TypeScript needs to carry a rename from the schema's field
  to the picker's property access: renaming `weight` in
  `Schema.Struct({ weight })` did not reach `f.weight`. The struct arm now
  maps over the schema's own fields object (`JsonShape.Fields<N>`,
  `{ [K in keyof Fields]: Node<Fields[K]> }`), the same invariant
  inverse-associations.md records for its selectors, and the rig pins a
  schema field through `at` and `Column.sortKey`, nested too, plus the
  foreign-key column through both picker spellings and the model class
  through its tag and target thunks. What the rig deliberately does not
  assert: the convention bindings. The spread's name string and the
  `<member>Type`/`<member>Id` and `<member>Id` conventions are bound by
  name, so renaming a member does not reach them; a stale binding is
  refused by name at reflection, and the pickers are the rename-safe
  form.
- **The rig was made exhaustive (2026-10-14).** `tests/rename` now pins
  every authoring surface that refers to a renamable declaration, grouped
  by declaration kind and in both directions: columns through `order`,
  `pluck`, `min`/`max`/`sum`/`avg`, aggregate and `having` picks, filtered
  counts, `Condition.composite`, derivation inputs, `findBy`, `updateAll`,
  scope `narrows`, group keys, projection picks, singular-path scalars,
  narrowed record reads and `toJSON` keys; custom column classes as
  values; the `ref` picker and the `hasOne` picker; associations through
  aggregate demands, served verbs, `Preload.Resolved` and `Preload.fn`
  reads, deep include keys and `Model.scoped` children; scopes inside
  demands and on loaded branches, plus scope args; alias keys read back
  from group rows and projected rows; derivation and custom-condition
  args. Three surfaces did not link and were type defects, each fixed by
  giving the literal the homomorphic projection as its contextual type,
  the way `where` already did: `updateAll`'s `changes` (both doors) now
  carries `Partial<ColumnValues<Inst>>` beside `C`; `Model.scope`'s
  `options` carries `OptionsFor<D>`; and `Model.scoped`'s children are
  typed by the branch target, which the call learns from the include
  site's contextual type through a type-only `Scope.ScopedTarget` phantom
  on the record arm (`TI`, inferred from the return type, never the
  arguments; `NoInfer<C>` keeps an omitted children from taking the whole
  arm). That last one also closes a silent gap: an unknown key under
  `Model.scoped(expr, { ... })` used to pass the include site, since the
  merged value is no longer a fresh literal there; it is now refused at
  the call. A standalone `Model.scoped` with no contextual target keeps
  open children, checked at the include site as before. What stays
  unlinked, and why, is the comment block at the end of the test file:
  the convention names and wire names by design; type-literal demands,
  record-tuple's `Map.get` key, and effect's `Schema.Struct` Type and
  Encoded (both map over `Exclude<keyof F, ...>`) as links outside this
  package.
- **The babel transform** matches callee chains from an ORM-imported root
  (`chainOf`), so `Association.belongsTo.polymorphic([A, B])`, `Column.tag(()
  => A)`, `Column.PolymorphicRef.columns[.nullable][.id(X)](name, () =>
  [Model.self, A])` (matched by its two-argument arity, so the inner
  `id(X)` call is not) and `.discriminator(() => [A])` all split; inside a
  thunk the reference becomes the dynamic import and the thunk stays. A
  block-bodied or parameterized thunk is left unsplit (it works, unsplit).

**Probes** (three isolated tsc programs under `tests/zz-probe`, deleted):
`this.<column>` in a field-initializer arrow is typed as the derived class
and `TagOf` reads its tag; `S extends Schema.NullOr<infer I>` infers the
member; the `orm/self` brand is detectable through `NullOr` via
`NonNullable`; a thunk of other classes inside the base expression yields
the `modelName` union (as the discussion's probe found); the keys-only
proxy typed by `JsonShape` infers the node through `Token<N> | undefined`
and refuses a string key on an array and a key on a codec leaf.

**Rulings** (the ledger has each with its cost): own-side pickers are
`() => this.column`; the delimiter is read per use; tag thunks resolve on
first read and start a split import then; discriminator validation at
resolution; the json preset's visible struct type; brand tags before thunk
tags; `Column.tag("…")` throws at the call; index steps `| undefined`;
interfaces for the open-index nodes; the implicit json column deleted.
Deferred minors from the review: `Association.IdColumn` admits any
number/bigint/string column; a half `{ type }` pair and a non-function
`sortKey` pick raise a raw TypeError; `tags: undefined` is a present key
for an unsettled split tag; a hand-written `Column.Literal` discriminator
bound by convention is not checked against the targets; `hasForeignKey`
memoizes its sole-unverified-inverse guess; the transform's unsplit thunk
shapes are undocumented.
