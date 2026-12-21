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
| `Column.foreignKey("User.id")` | another model | thunk of the class, or `Model.self` |
| `Column.Literal("User", "PaymentMethod")` as a polymorphic discriminator | other models | the `Column.PolymorphicRef.columns` spread with a class thunk |
| `foreignKey: "user_id"` on `belongsTo` / `hasMany` / `hasOne` | a column | a picker over the holder's refs |
| polymorphic `layout`, `typeColumn`, `foreignKey`, `column` options | columns | pickers and preset columns; `layout` is gone |
| `at("meta", "points")` on a json ref, `stored.at(...)` in `Column.sortKey` | a json path | a picker over a keys-only proxy |

Everything else on the authoring surface is already a picker or a class
(`inverse`, `via`, preload and aggregate picks, `contains`/`has`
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
  imports; the new sites are `Column.foreignKey(<thunk>)` and
  `Column.PolymorphicRef.columns(<names>, <thunk>)` (a longer member chain,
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
  `hasMany(Note, { inverse: (n) => n.subject })` (spelled `as` at the time) and a static method on a target
  mentions the referencing class. A class naming ITSELF in its own base
  expression is TS2506 under any spelling, thunk or not. Hence `Model.self`.

## `Model.self`

One token for "the model being defined", usable wherever a class thunk may
name another model but the class is its own target:

```ts
class Note extends Model.define("Note", "notes", {
  id: Column.Int32,
  parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))),
  ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Model.self, User]),
  body: Column.String,
})
  .associations((Base) => class extends Base {
    parent = Association.belongsTo(Note, { foreignKey: (n) => n.parentId });
    subject = Association.belongsTo.polymorphic([Note, User]);
  })
  .base() {}
```

- Type level: `Column.foreignKey(Model.self)` brands with a reserved sentinel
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
  same way. There are no `Column.foreignKey.self` / `Column.PolymorphicRef.self`
  sugar forms.

## `Column.foreignKey`

`Column.foreignKey(() => User)` brands with `` `${(typeof User)["modelName"]}.id` ``
(at the type level; at runtime a tag is the `orm/tags` annotation, since
effect 4 stable keeps a brand on the schema object and not in the AST);
`Column.foreignKey(Model.self)` as above. The string form is removed (a brand
string that is not a model's id tag is `Schema.brand` directly). The auto
id tag from `define` is unchanged. `Column.info(column).tags` keeps
reporting resolved names: a static thunk resolves at read, a settled split
import resolves, an unsettled one is omitted (and `verifyAssociationTags`
skips it, as it skips an unresolved target today). A column naming
`Model.self` that no model owns yet (read outside `Model.define`, single
or list form) is refused by name at the read, since nothing names the
model (2026-10-24; the first cut omitted the tag silently). `define` owns
every column before it reads tags, and reflection reads owned columns
only, so the refusal reaches a bare column fixture and nothing else.

**The value-type rule** (2026-10-24): a foreign key holds its target's id,
so the column's value type must equal each target's id type, for every
target, read as the column's constructor: the kind brand plus the decoded
value (the two `Int64` modes share a kind and differ in value, `Int16`
and `Int32` share a value and differ in kind; both disagree). Null is set
aside, since `Nullable` wraps outside the tag. `userId:
Column.String.pipe(Column.foreignKey(() => User))` against a numeric
`User` id is refused, so is `Column.Int32.pipe(Column.foreignKey(() =>
[Owner, Widget]))` when `Widget`'s id is a string, and
`Column.Int64.bigint` against an `Int64.number` id. The refusal names the
target whose id disagrees and both constructors, with the cure, and
stands where the column schema would be (`Orm.TypeError`, the project's
refusal shape), so it reads at the declaration: `Column.foreignKey`'s
single and list overloads and the columns spread's id column
(`Column.ForeignKeyChecked`) compare the class targets, reading
`InstanceType<Target>["id"]`; `define` compares a column naming
`Model.self` (alone or in a list) with the `id` column
(`Define.SelfIdAgrees`, on the `columns` parameter), since a column
cannot read its own model's id during its own definition. The probe
before the build (2026-10-24) showed the read adds no cycle: a pair
whose foreign keys point at each other from both base expressions, and
a class thunk naming its own model, already cycle today on `modelName`
alone (TS2506; `Model.self` exists for the second), while the common
shape (the key in one base expression, the other side a class-body
member) is clean with the comparison. The runtime compares the same
thing at the places the type cannot see, a code-split target or a cast:
`Column.constructorOf` (the kind, `Int64` by its mode) of the foreign-key
column against the target's id column, at a belongsTo's first reflection
beside the tag check (`verifyAssociationTags`; a split belongsTo target
skips both, as before) and at a polymorphic member's resolution for
every target once split targets settle (`checkPolymorphicColumns`, on
the awaited and the `ref` reader's peek path). A code-split belongsTo
target skipped at first reflection is re-checked on every later
reflection until it settles (2026-10-24), so the first load or write
after the import lands refuses; a write that supplies a polymorphic
member's reference columns, by slot or as plain columns, awaits the
member's target checks in its encode step before any value passes
through them. The type's comparison is the stricter of the two: it reads
the decoded value as well as the constructor, so a literal, a codec or a
refinement on one side is refused at the declaration (the message names
the value disagreement) and passes the runtime's constructor comparison.
A codec over an `Int64` mode keeps the mode, so both halves read the
same constructor. A single self form stacked
over a list naming `Model.self` (`Int32.pipe(foreignKey(() => [A,
Model.self]), foreignKey(Model.self))`, the shape single-table inheritance
will want) is supported (user ruling 2026-10-24): `Column.OwnSelf`
rewrites the sentinel beneath a stacked self brand too, and the brand
splitting behind `Column.Untagged` rebuilds a value's brand constituents
off effect's brand map itself (under key `k` the map holds the whole key
set of the constituent that contributed it), so a key a list shares with
a stacked brand no longer breaks the split. The one shape still outside
it is a value stacked with every member of its own list, which rebuilds
no list constituent and keeps a residual brand after untagging.

**The list form** (2026-10-23, docs/superpowers/plans/2026-10-23-foreign-key-list.md):
`Column.foreignKey(() => [User, Team])` is a column storing the id of ONE
of several models, the polymorphic id column. It is one brand whose key
is the union of the targets' tags (`Schema.brand<Int32["Rebuild"],
"User.id" | "Team.id">`), so `TagOf` reads both and the value may be
either identity, where stacking two single forms means "both" (a shared
primary key). `Model.self` may be listed; `define` replaces its key with
the model's own tag in the type and stamps the owner's name on the column
(`orm/owner`) so the lazy resolution can substitute it at runtime. The
thunk is stored and read on the first read of `tags`, exactly like the
single form, so a class declared below the model or a split import is
never reached at define time; a target listed twice, or an empty list,
is refused by name at that read. `Column.Untagged` strips the union-keyed
brand (effect's `Brand.Unbranded` cannot: it builds a brand per key), so
`Values` reads the plain value.

## `foreignKey` is a picker on the belongsTo door

Amended 2026-10-22: the key has one home, the belongsTo. The has side's
picker (`hasMany(Charge, { foreignKey: (c) => c.paymentMethodId })`) and
its `<ownerModel>_id` default are gone; a has side names the belongsTo or
polymorphic member on the child as its required `inverse` and routes by
that member's key ([inverse-associations.md](inverse-associations.md),
the 2026-10-22 addendum).

```ts
paymentMethod = Association.belongsTo(PaymentMethod, { foreignKey: () => this.paymentMethodId });
charges = Association.hasMany(Charge, { inverse: (c) => c.paymentMethod });
```

- The picker reads the own model through `this` (see "As built"). It is
  typed so a non-column, an untagged column, or a column tagged with
  another model fails to compile, and the fk-tag check applies to the
  picked column at reflection.
- The default is `<member>Id`, which must be a DECLARED column of the
  holder; an undeclared default is refused at reflection by name, with the
  picker as the cure.
- The picker resolves to the property and snake-cases through `Reflect`,
  the same path refs take, so nothing downstream of the IR changes.

## Polymorphic associations get their own door

`Association.belongsTo.polymorphic(targets, options?)`. The array overload
of `belongsTo` is removed, so a class list in the plain door is a compile
error pointing at `.polymorphic`. The has side names the polymorphic
member as its `inverse` (`hasMany(Note, { inverse: (n) => n.subject })`;
spelled `as` until 2026-10-22).

Options are the two layout shapes; there is no `layout` key:

```ts
subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
// convention: binds `subjectType` + `subjectId`, or `subjectRef`, among the DECLARED columns

subject = Association.belongsTo.polymorphic([User, PaymentMethod], { type: (n) => n.ownerKind, id: (n) => n.ownerId });
subject = Association.belongsTo.polymorphic([User, PaymentMethod], { ref: (n) => n.ownerRef });
```

- `{ type, id }`: `type` must be a `Column.PolymorphicRef.discriminator`
  (the spread's type column, or the preset declared by hand) whose
  targets equal the member's; `id` an id-kinded column tagged with every
  target (the list form). Both are checked at the type level on the
  pickers and at runtime (the type column at reflection, the id column's
  tags at resolution), refused by name with the cure (amended
  2026-10-23: polymorphic columns are always the presets).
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
// single-column layouts: constructors taking the targets thunk (amended
// 2026-10-23), piped like every other column
subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [User, PaymentMethod]))   // text, "User:7"
subjectRef: Column.PolymorphicRef.delimited.delimiter("|")(() => [User, PaymentMethod])     // Chainable modifier for the delimiter
subjectRef: Column.Nullable(Column.PolymorphicRef.json(() => [User, PaymentMethod]))        // json, {"type":"User","id":7}

// columns layout: a spread emitting a discriminator and an id column under the keys you name
...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [User, PaymentMethod])
...Column.PolymorphicRef.columns.nullable({ subjectType: "type", subjectId: "id" }, () => [User, PaymentMethod])
...Column.PolymorphicRef.columns.id(Column.Int64.number)({ subjectType: "type", subjectId: "id" }, () => [User, PaymentMethod])
...Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)({ subjectType: "type", subjectId: "id" }, () => [User, PaymentMethod])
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
  column, never a modifier here (one way per thing). Since 2026-10-23 the
  single-column presets take the targets thunk the spread takes
  (`delimited(() => [User, Team])`, `delimited.delimiter("|")(() =>
  [...])`, `json(() => [...])`), stored as `orm/polymorphicTargets` like
  the discriminator's and checked against the member's targets when the
  member resolves them; a missing thunk is refused by name at the call,
  and the babel transform splits the classes inside it.
- `columns` is a `Chainable` with `nullable` (form 1) and `id(constructor)`
  (form 3; constructors on the surface, never kind strings; default
  `Column.Int32`). Modifiers change the output type, so the chainable gets
  a hand-written type (the typescript-conventions skill's edge case 1): a
  homomorphic mapped type over the names object (`{ subjectType: "type",
  subjectId: "id" }`, exactly one key per role, refused by name at the
  type level and at the call otherwise; amended 2026-10-23, the name
  string form is gone), so the keys are property keys the editor renames
  into the pickers, the payload keys and the criteria. The emitted type
  column is a text-kinded discriminator preset whose value type is the
  literal union of the targets' names (with `Model.self` rewritten by
  `define`), carrying the `orm/discriminator` phantom brand that
  `include.keepColumns` reads to drop the column's narrowing
  (immutable-records.md); the emitted id column is the picked
  constructor tagged with every target through the list form of
  `Column.foreignKey` (amended 2026-10-23, see below); `nullable` wraps
  both.
- A pair declared by hand is the same two presets
  (`Column.PolymorphicRef.discriminator(() => [...])` plus a list-form
  foreign key), bound by convention or pickers; the spread is sugar over
  the same two declarations. A plain `Column.Literal` type column is
  refused by name at reflection, an id column missing a target's tag at
  resolution (a stacked extra tag is fine), and the pickers refuse both
  at the type level.
- Target thunks accept classes and `Model.self` only; no string form.

**The polymorphic id column is the list form of `Column.foreignKey`**
(amended 2026-10-23 by docs/superpowers/plans/2026-10-23-foreign-key-list.md,
reversing the same day's `Schema.Union` form: a runtime union needed one
member per target when the schema was built, which read the targets
thunk at define time and started every split import at module
evaluation, defeating code splitting). The spread's id column is
`base.pipe(Column.foreignKey(targets))`, one brand whose key is every
target's tag, the thunk read lazily; a hand-written column spells it the
same way, with `Model.self` in the list for a self target. The union
fold in `Column.info`, `IdUnion`, the member-wise self rewrite and the
distributive brand readers that existed for the union are gone. A tagged
value fits a tagged column when every identity it MAY be is one the
column carries (`Relation.TagsAgree`), reading the value's tags in two
shapes: the keys of a union-keyed brand (`Column.ListedTags`, the value
is one of them, every one must be among the column's) and the keys the
value carries as brands of their own (`Column.StackedTags`, a shared
primary key is every one of them, one among the column's passes).
`user.id` fits the list column, `note.subjectId` (a `User.id` or a
`Team.id`) does not fit `User.find` or a `User.id` column; `find` checks
this too (`Relation.ValidId`). The key-name stamp covers every tagged
column, the `id` included since 2026-10-23 (`orm/prop:id`, so a
belongsTo picking `() => this.id` has a named key), `orm/discriminator`
and `orm/polymorphicRef`, so every column a polymorphic picker can name
carries its name (`Column.NameOf`), which the payload types read
(`Payload.ReferenceKeyColumns`, `RoutedMembers`) before the convention
names; `PolymorphicBelongsTo<Ts, Key, TypeKey>` carries the picked type
column's value type beside the id's. The unloaded polymorphic handle
offers the stored reference without a load: `note.subject.ref` is
`{ type: "User"; id: User["id"] } | { type: "Team"; id: Team["id"] } |
undefined` (`Association.Reference<T>`), read off the row once per record
and member, each arm's id that target's id in every layout (2026-10-24;
the 2026-10-23 amendment typed the pair layout's arms as the owner's id
column, which the value-type rule above now makes equal to every
target's id, so `Association.ReferenceId` is gone): decoded through the
owner's id column under the pair layout and restored through the
matched target's id kind under the single-column ones, the stored
type resolved through the same declared-targets checks the load runs
(`Reflect_.peekPolymorphicTargets`, refused by name while a split target
is pending; a null reference reads `undefined` without them), a
malformed ref or an undeclared type the same `DecodeFailed` the load
raises; a loaded member is the record union and has no `ref`.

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
6. `Column.foreignKey`'s string form is removed; `Schema.brand` is the escape for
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
  uses `Column.foreignKey("…")`, string `foreignKey`, `belongsTo([...])`, layout
  options, or string `at`; the isolated registry programs; the PGlite
  integration suite.
- Docs: `docs/implemented/inverse-associations.md`, `json.md` (grain 2
  `at`), `custom-columns.md` (sort keys), `gaps.md` (the `Column.name`
  entry's phantom-channel note, the polymorphic entries), the association
  and code-splitting sections wherever they live (grep `belongsTo([`,
  `typeColumn`, `Column.foreignKey(`, `at("`).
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
naming a polymorphic inverse is refused when the member does not target the owner
(checked when every target is known without an import,
`Association.peekPolymorphicTargets`); and the transform pins that a
block-bodied `Column.foreignKey` thunk is left unsplit and that a namespace ORM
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
  this: `materialize` constructs outside reflection. The has side was the
  keys-echo projection the spec describes (`Association.ColumnNames`, the
  same discipline as `InverseNames`) until 2026-10-22, when the has-side
  picker went with the has-side default; `ColumnNames` stays as the upsert
  pickers' projection.
- **Defaults must be declared.** `belongsTo`'s `<member>Id` (and, until
  2026-10-22, the has side's `<owner>_id`) must be a declared column of
  the holder, else refused at reflection naming the holder and the picker
  as the cure. Four test fixtures that relied on undeclared defaults now
  declare the column.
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
- **`Owned` replaces `IdTagged`** in Define.ts: the id brand (and, since
  2026-10-23, the id's name stamp), the `orm/self` tag rewrite (through
  `Nullable`, which infers its member with `S extends Schema.NullOr<infer
  I>`; since 2026-10-23 `Column.OwnSelf` replaces the sentinel key inside
  the brand, alone or in a list, walking brands piped on top and the
  generate wrapper), and the discriminator's `"orm/self"` literal rewrite
  to the model's name. `Column.own` is the runtime half: the sentinel's
  tag, and the owner's name stamped for a tag list (`orm/owner`).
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
  delimiter: text })`), or `columns.nullable.id(X)` loses `nullable`.
  `delimited`'s surface is a hand-written type (`DelimitedPreset`) since
  2026-10-23, when the presets gained the targets thunk. The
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
  assert: the convention bindings. The `<member>Type`/`<member>Id` and
  `<member>Id` conventions are bound by name, so renaming a member does
  not reach them; a stale binding is refused by name at reflection, and
  the pickers are the rename-safe form. The spread's keys are property
  keys since 2026-10-23 and the rig pins them into the pickers and the
  payload keys.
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
  (`chainOf`), so `Association.belongsTo.polymorphic([A, B])`, `Column.foreignKey(()
  => A)`, `Column.foreignKey(() => [A, B])` (the array-body path),
  `Column.PolymorphicRef.columns[.nullable][.id(X)](names, () =>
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
tags; `Column.foreignKey("…")` throws at the call; index steps `| undefined`;
interfaces for the open-index nodes; the implicit json column deleted.
Deferred minors from the review: `Association.IdColumn` admits any
number/bigint/string column; a half `{ type }` pair and a non-function
`sortKey` pick raise a raw TypeError; `tags: undefined` is a present key
for an unsettled split tag; a hand-written `Column.Literal` discriminator
bound by convention is not checked against the targets; `hasForeignKey`
memoizes its sole-unverified-inverse guess; the transform's unsplit thunk
shapes are undocumented.

## Amendment 2026-12-21: model names containing the delimiter

The delimited layout stores `<model name><delimiter><id>` and
`Polymorphic.read` splits on the FIRST delimiter, which is right for ids
that contain it but wrong for a model name that does: a target named with
a Rails class name, `Booking::BookableTemplate`, under ":" was read back as
type `Booking`. crux-warden names its models with Rails class names
because Rails stores them in its type columns (its TypeScript backend
design, "ORM changes").

- **Refused by name.** `Reflect_` `checkDelimitedNames` throws when a
  target's `modelName` contains the delimiter the binding uses (the
  column's own, else `Orm.config.polymorphic.delimiter`, else ":"). The
  message names the owner model, the member, the target model, the
  delimiter and the column, and gives both cures: a delimiter the name
  does not contain, or the columns or json layout.
- **When.** At first reflection (`verifyAssociationTags`) when the targets
  are known without an import, and again in `checkPolymorphicColumns` at
  resolution, which is the first point a code-split target's name is
  known and which reads the delimiter at that time.
- **The other layouts are unchanged**: the columns layout stores the name
  whole in the type column and the json layout in the `type` field, so
  both accept any model name.
- **Per use too.** The delimiter is read per use, so `polymorphicRef`
  runs the check again whenever the delimiter differs from the ones
  already checked for that member (a default configured after first
  reflection), memoized per member and delimiter. A delimiter set later
  can therefore never let a name through that it would split. The one
  leftover: the first reflection checks against the default as it reads
  then, so a model reflected before `Orm.configure` changes the default
  can be refused once at that reflection (the refusal is not cached;
  the next use checks the current delimiter).
- **The test is "the delimiter first appears where it was appended"**:
  `(name + delimiter).indexOf(delimiter) === name.length`, not
  `name.includes(delimiter)`, so a name ending in the start of a
  self-overlapping delimiter (`Foo:` under `::` stores `Foo:::7`, read as
  `Foo`) is refused too. An empty delimiter is refused with its own
  message. (Both from the review of 2026-12-21.)
- Tests: "model names containing the delimited layout's delimiter" in
  `tests/runtime/polymorphic-layouts.test.ts` (refused at reflection, the
  configured default, a default changed after first reflection, a
  self-overlapping delimiter, an empty delimiter, a split target refused
  at resolution, an accepted "|" delimiter, the json layout accepting the
  name), and
  `tests/integration/polymorphic-model-names.test.ts`, the two-column
  layout end to end against PGlite and the FakeAdapter (includes and lazy
  loads both ways, `some`, per-record counts, a discriminator filter, a
  write through the member and through `handle.create`).

