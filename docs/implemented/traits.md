# Model traits: design (2026-10-25, amended 2026-10-27, decisions closed 2026-10-27) and build record (2026-10-28)

Status: IMPLEMENTED 2026-10-28 (plan `docs/superpowers/plans/2026-10-27-traits.md`,
nineteen tasks over three phases, 1589 tests). The design below is kept
as written and closed; what the build changed or settled is in "As
built" at the end. Supersedes the 2026-07-06 "concerns" design, which is
summarized before it with what changed and why.

Compiler constraint: the member-requirement rule (Requirements, "Members")
is complete only on `@pretty-good/typescript` 7.0.3-pg.1 or later, the
fork carrying the fix for TypeScript #39752 (the abstract flag lost on
intersection members). The repo's `typecheck` runs the fork; the registry
programs (`tests/registry/*`) still compile under upstream TypeScript,
where the one topology that degrades is two independent traits requiring
one member on one host, silently, to a runtime call of a missing method.

A trait is a reusable bundle of model behavior: scopes, associations,
generators, hooks, methods and statics, with what it needs from its host
declared as requirements. It is the counterpart of a Rails concern, named
for what it is rather than for Rails.

## Intent and use cases

The design was checked against a production Rails app (crux-warden,
2026-10-24): 101 scopes and 8 concerns. What the survey showed shaped
every decision below.

- About 20 scopes reach through an association, nearly all in one shape:
  join the parent and filter on its columns (`Booking.upcoming`,
  `Membership.recurring`). Scope bodies must see associations, on models
  and on traits alike. That is the `.associations` step.
- The conditions-only contract held. Four scopes fell outside it (an
  order, two preloads wearing a scope's name, one that is not a relation
  at all), and all four are better off as something else.
- One scope filters through a polymorphic belongsTo with a named arm
  (`ClassVoucher.available`); this is a join-feature residual, recorded
  separately, not part of traits.
- Of the concerns, three declare polymorphic has-sides, one generates a
  column in `before_create`, two use `after_commit`, two call host members
  they never declare (`organization`, `total_price_cents`). Traits need
  generators, hooks that compose with the host's, and a declared form of
  the member contract Rails leaves invisible.

The use cases a trait serves, and what each needs:

| use case | needs |
|---|---|
| soft delete, publishable, archivable | required columns, scopes, methods that call `this.update`, a stance on default filtering (below) |
| taggable, commentable, likeable | a polymorphic has-many, scopes over it, write methods |
| tenanted, ownable | a required foreign key column, a contributed belongsTo, a scope |
| sluggable, tokens, position | a required column, a generator, a parameter naming the source column |
| counter cache | chained hooks, parameters naming the parent and the counter |
| audit log, shared validation | chained hooks |
| tree structures | a required `Model.self` column |

Timestamps are not a use case: they are columns (`Column.createdAt`,
`Column.updatedAt`) and need no trait.

## One vocabulary

A trait is a model without a name or a table, and a model is a trait with
both. The two chains have the same steps in the same order:

```
columns (or requirements) . params . extends . associations . with . scope . generate . hooks . base()  { class body }
```

A step sees everything before it, so chain order is dependency order
everywhere, the rule `.scope` blocks already follow. The first four
steps are fixed: `.params` and `.extends` are trait-only (a model has no
caller to parameterize it and no host to require members of), `.extends`
precedes `.associations` so a required member is visible to the trait's
own scopes, and `.associations` precedes everything that can read an
association, a trait's parameter resolver and defaults included. After
it, `.with`, `.scope`, `.generate` and `.hooks` interleave freely, and
their chain order is their meaning (user ruling 2026-10-27): hooks and
generators run in chain order, a host `.hooks` block placed before
`.with(T)` runs before T's, a `.scope` after `.with(T)` can chain T's
scopes and one before it cannot, and where a later step may override an
earlier one, later is the one that wins. Nothing is ordered by kind
behind the author's back.

A trait has no name of its own: `Model.trait` takes none, and messages
use the class name, which reads mangled under minification. Accepted
2026-10-27: the name serves messages only, and `Model.define` takes one
because a model's name is identity.

```ts
export class SoftDelete extends Model.trait({ deletedAt: Column.Nullable(Column.Instant) })
  .scope({ active: (q) => q.where({ deletedAt: null }) })
  .hooks({ beforeDelete: (record, { tx }) => ... })
  .base() {
  isDeleted() { return this.deletedAt !== null; }
  restore() { return Model.record(this).update({ deletedAt: null }); }
  static restoreAll() { return this.deleted().updateAll({ deletedAt: null }); }
}

export class Taggable extends Model.trait()
  .associations((Base) => class extends Base {
    taggings = Association.hasMany(Tagging, { inverse: (t) => t.taggable });
  })
  .scope({ tagged: (q) => (name: string) => q.where((r) => r.taggings.some((t) => t.label.eq(name))) })
  .base() {}

export abstract class Purchasable extends Model.trait({ promoCodeId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => PromoCode))) })
  .extends<Purchasable.Abstract>()                 // what every host must implement
  .associations((Base) => class extends Base {
    promoCode = Association.belongsTo(PromoCode);
  })
  .base() {
  coveredByVoucher() { return this.totalPriceCents() === 0; }
}
export namespace Purchasable {
  export abstract class Abstract {
    abstract totalPriceCents(): number;
    abstract get organization(): Organization;
  }
}

interface SluggableParams extends Model.Trait.Params {
  source: Model.Trait.Defaulted<(draft: Model.Draft<Model.Trait.Instance<this["host"]>>) => string, Model.Trait.Needs<{ title: string }>>;
  maxLength?: number;
}
export class Sluggable extends Model.trait({ slug: Column.String })
  .params<SluggableParams>({ source: (host) => (d) => d.title })
  .generate({ slug: (draft, q, { source, maxLength }) => slugify(source(draft)).slice(0, maxLength ?? 80) })
  .base() {
  static slugFor(draft: Model.Draft<Sluggable>) { return slugify(super.params.source(draft)); }
}

class Photo extends Model.define("Photo", "photos", {
  id: Column.Int32,
  ...SoftDelete.columns,
  title: Column.String,
})
  .associations((Base) => class extends Base {
    album = Association.belongsTo(Album);
  })
  .with(SoftDelete)
  .with(Taggable)
  .with(Sluggable)                                   // `title` found by convention; `.with(Sluggable, () => ({ maxLength: 40 }))` to set a slot
  .scope({ fresh: (q) => q.active().where((p) => p.album.some((a) => a.public.eq(true))) })
  .base() {}
```

The class body stays, for methods and statics and because the class
declaration is what breaks the type cycles (probe record below). Hooks
and associations move out of it, for reasons given in their sections.

## `.associations`: the one home for associations

A scope body's `q` is typed over what the chain holds at that step. With
associations in the class body, which comes after `.base()`, no scope
could see one, and the dominant non-trivial scope in a real app is
exactly one that does. The runtime has no such limit (the where builder's
refs come from reflection, associations included); the gap was type-only.

The step is a class expression, not an object literal, and it extends the
base: an inverse selector in an object literal is evaluated with the
literal's type, inside the model's own base expression, which is the
cycle the class boundary breaks (inverse-associations.md), and an own-side
picker reads `() => this.userId`, so `this` needs the columns.

Associations are declared here and nowhere else. Reflection refuses an
association field in the class body, naming the step; the step's type
refuses a member that is not an association, naming the body. One home
per member kind, and every association precedes every scope.

**The refs types filter keys by name, never by `Inst[K]`.** Probes D2,
D4 and D5 showed that a heritage scope filtering through an association
cycles today, and D3 showed the topology is not the cause: `WhereRefs`
filters keys with an `as` clause that evaluates `Inst[K]` for every
member of the instance it maps over, and over the parent that forces the
parent's has-many field type, whose inverse inference needs the child's
instance while the child is being computed. Filtering over the child's
own instance is harmless (D5). The rule that fixes it (probed 2026-10-27,
variants V1 and V3 clean against the V0 control that cycles): the chain
carries two key sets as a phantom, the column names from `define` and
the association names from `.associations` by name subtraction, and
every refs type keeps its homomorphic mapping over the instance but
tests the key's name against those sets in its `as` clause. Values stay
`Inst[K]`, lazy. The reach is every `as`-filtered type a heritage body
can apply to a parent, which is not only the where surface: `WhereRefs`
and `ExistsRef`'s inner refs (a run with the real `ExistsRef` cycled),
`ColumnValues` and `Criteria`, the write family in `Payload.ts`
(`Values`, `Changes`, `Draft`, the nested slots: 18 sites through the
two aliases `ColumnKey` and `AssocKey`), `Includes`, the narrowing map,
the scoped-branch map and `Serialize`. `RecordType` has no `as` clause
and needs nothing (D1). One slice, all of it (user ruling 2026-10-27):
slicing would leave a cliff on exactly the trait use case this exists
for, a counter-cache hook in the child's chain writing to the parent
through `RecordType<Parent>.update`, whose payload filters over the
parent; and the cost is three alias definitions plus four hand edits.
Two build notes: a class expression inherits the base's statics, so the
phantom must be set fresh per step rather than intersected, or the
inherited copy meets the new one and the key set collapses to `never`;
and the probes carried the key sets on the class while the payload
aliases take the instance, so the phantom rides the instance (the
`HookTypes` precedent) and that transfer is the build's first pin. One
inherent limit stays: a child's heritage scope reaching the parent's
has-many back to the child (`b.bookable.some((x) => x.bookings.some(...))`)
cycles under every variant, since the parent's member type needs the
child's instance; the error is TS2506 at the class, and the cure is a
scope on the parent.

## Application: layering by copy

`.with(T)` does six things: checks the requirements, creates T's
parameter cell for this host on the layer it is about to build
(unresolved; see Parameters for when it resolves and with what),
merges T's scopes and generators into the accumulators, applies T's
`.associations` factory as a layer, queues T's hook blocks, and builds
one fresh layer class per host whose prototype receives the trait
body's methods, accessors and statics by property descriptor (so a
getter stays a getter, run with
`this` as the host record; nothing is unwrapped). Each layer extends the previous
one, so the host's prototype chain is the define base, trait layers in
`.with` order, then the host class. `.with` takes exactly one trait; a
trait with parameters or overrides gets its own line, which is how a host
reads anyway.

Why copy and not inheritance: a class declaration has one parent, so a
trait class cannot sit above two different hosts' bases. True
inheritance forces the factory form `(Base) => class extends Base`, and
probe A showed that form dies on the topology this feature exists for (a
join model that enumerates its hosts). The class form survives it (probe
C). The factory form's one real advantage, abstract members refused at
the host's declaration (probe B), is therefore unreachable.

Copying has four rules, each loud or a one-liner:

- Instance fields work, at a cost paid only by traits that declare them.
  Records are constructed (`new cls()` in `materialize`), so a model's
  field initializers run per record and a trait's must too; the trait's
  constructor never runs for a host record under copying, so the host
  layer's constructor runs `Reflect.construct(Trait, [], new.target)` and
  copies the own properties onto the record. With `new.target` the host,
  `super.params` inside an initializer resolves (`limit =
  super.params.maxLength ?? 80`). Fields are detected once, at first
  reflection, by instantiating the trait with the layer as `new.target`
  after the parameter cells are forced (an initializer may read
  `super.params`, so detection cannot run before the class exists).
  Arrow-function fields are refused there: they cannot use `super` and
  would shadow a method's override semantics.
- `#private` members fail their brand check on host records. Use plain
  `private`, which is type-only.
- `super` inside a trait body reaches the trait's own base, which holds
  the traits it composed with its own `.with` and nothing a host applied
  earlier. That is the right rule: a trait that depends on another
  declares it. The same fact is what makes `super.params` work
  (Parameters, below).
- A setter copies like a getter but can only write a plain property on
  the object: records are immutable and columns readonly, so nothing a
  setter does persists. The override gate refuses an accessor and a
  method of one name as a kind mismatch.

A trait applied twice, directly or through another trait, is applied
once (identity). `Symbol.hasInstance` on a trait asks the record's model
whether it applied the trait, so `record instanceof SoftDelete` holds on
host records and `{} instanceof SoftDelete` does not; the type narrows the
true branch through the predicate and leaves the false branch unnarrowed
(both compilers, probed 2026-10-27). The same table serves
`Model.traits(cls)` for tooling. Both decided 2026-10-27.

## Requirements

Three kinds, all declared in the trait.

**Columns.** The first argument of `Model.trait`. Required, never
contributed: the host's columns block stays the complete account of its
table. Checked at `.with` by the value-type rule
(renamable-references.md): kind brand plus decoded value, ownership
stamps stripped (`Column.Untagged`), a column naming `Model.self` read as
the host's id tag. The rationale for exactness stands: trait scope
criteria write trait-space values into host columns, trait methods read
host values at trait types, only equality satisfies both. The runtime
check is name presence, naming trait, column and host. `...T.columns`
spreads the requirement into `define` and satisfies it with no
duplication, the `Column.PolymorphicRef.columns` precedent; a hand-listed
key stays valid when the host wants `meta` or `dbType` on the column, and
drifts loudly (a renamed host key is a `.with` error, never a silent
miss).

**Parameters.** What a host supplies to a trait at `.with`. The structure
is a type; the runtime stores values and validates nothing, since both
sides are application code. One mechanism carries columns, values,
functions, classes and anything else TypeScript can type; there is no
column slot concept and no schema.

The trait declares the parameters as an interface over the host, and
binds it with the `.params` chain step, whose one argument is the
defaults:

```ts
interface PublishableParams extends Model.Trait.Params {
  visible: Model.Trait.Defaulted<Scope.Ref<...>, Model.Trait.Needs<{}, { scopes: { published: Scope.Ref<...> } }>>;
  source: Model.Trait.Defaulted<(draft: Model.Draft<Model.Trait.Instance<this["host"]>>) => string, Model.Trait.Needs<{ title: string }>>;
  maxLength?: number;
}
export class Publishable extends Model.trait({ state: Column.Literal("draft", "published") })
  .params<PublishableParams>({
    visible: (host) => host.scopes.published,
    source: (host) => (d) => d.title,
  })
  .base() {}

class Post extends Model.define("Post", "posts", { ... })
  .associations(...)
  .with(Publishable, (host) => ({ source: (d) => d.headline, visible: host.scopes.drafts }))
  .base() {}
```

- `Model.Trait.Params` carries one phantom slot, `host`: the model class
  as the chain holds it at `.with`, a constructor whose instance is the
  record so far (columns, the host's associations, earlier traits'
  members) and whose statics are the chain's statics so far, which at
  `.with` means the scope refs and nothing else (host statics are not
  reachable from the host's own heritage and are not a requirement kind,
  ruled 2026-10-27; `scopes` is enough for now, ruled the same day). It
  is the same notion `Model.Trait.With<T>` names for a trait's statics.
  A slot type reads the instance through
  `Model.Trait.Instance<this["host"]>` and the statics through
  `this["host"]["scopes"]`. (Revised 2026-10-27 from a two-sided
  `{ record, model }` descriptor, which was a wrapper around half a
  class: the `model` side only ever held scope refs. Probed: the slot is
  declared `unknown` on `Params` so `P & { host: H }` instantiates it
  to `H` exactly; `Instance` is a conditional over the construct
  signature, since `InstanceType` refuses an unconstrained slot.)
  The interface IS the shape, members at top level; it has to be an interface because the
  compiler allows a `this` type only in a class or interface member and
  only at the member's top level or as a type argument, never inside a
  nested type literal (TS2526; probed, every inline form refused), and a
  class type parameter cannot appear in a base expression (TS2562). A
  sentinel type substituted later breaks on alias application
  (`Model.Draft<Sentinel>` evaluates eagerly). So the one named type per
  trait is this interface.
- `Model.Trait.Defaulted<T, Needs>` marks a slot that has a default and
  what the default needs from the host, as a class type:
  `Model.Trait.Needs<Inst, Statics = {}>` is `(abstract new () => Inst)
  & Statics`, so an instance need is `Needs<{ title: string }>` and a
  static need is `Needs<{}, { scopes: { published: ... } }>`, both read
  as plain objects. Whether a host meets a bound is construct-signature
  assignability (`H extends Needs<...>`), which reads instance and
  statics at once (probed 2026-10-27, both directions on both sides).
  `.params` takes exactly one function per defaulted slot, typed over
  the slot's bound merged with the trait's own host (so `source` may
  read `title` and the trait's columns, nothing else), and a slot
  without a bound takes no default. The merge is at the instance level,
  `Model.Trait.Merge<A, B>` = `Needs<Instance<A> & Instance<B>,
  Statics<A> & Statics<B>>`: intersecting two constructor types is an
  overload set and a conditional reads only its last signature, so a
  naive `Bound & TraitHost` would lose the bound's columns (probed
  2026-10-27, the one finding of the revision). This is a convention
  written as code over a declared bound, nothing sniffed.
- At `.with(T, resolver)`, what is required is computed per host and per
  slot: a defaulted slot whose bound the host meets is optional, one
  whose bound it fails is required, declared-optional slots stay
  optional. The resolver argument is itself optional exactly when
  nothing is required, so `.with(Sluggable)` on a host with `title`
  needs no argument and the same call on a host without it is refused
  with `source` named. The resolver is a function of the host class
  (`(host) => ({ source: (d) => d.headline, visible: host.scopes.drafts })`),
  contextually typed, so a column the host lacks is refused at the
  property and nothing is resolved by name. Column references rename
  because they are property accesses in typed functions. The runtime
  resolves lazily (revised 2026-10-27): `.with` creates a memoized cell
  per `(layer, trait)`, and the first reader forces it, running the
  defaults then the resolver over the REAL model class, resolver
  winning. Nothing needs the values before the class exists: scope
  bodies run at query time, generators and hook blocks at write time,
  `super.params` when a trait method runs, a trait field initializer
  when a record is constructed, and a host static initializer while the
  class is being evaluated, by which point the class binding is live.
  The readers that force the cell are `Host.params(T)`, `super.params`,
  the chain bodies through the runner, and `Reflect_.of`, which forces
  every trait's cell before field detection. Forcing runs only the
  defaults and the resolver, never reflection, so a host static
  initializer (`static slugLimit = this.params(Sluggable).maxLength ??
  80`) is safe at module scope; whether the resolver reflects is its own
  business (`host.scopes.drafts` and `host.where(...)` are lazy and do
  not). The type at `.with` is the chain's base class,
  `ModelClass<Name, Table, Columns, Scopes, Members>`, a supertype of the
  real class: the value has more than the type promises, never less. A
  resolver that throws does so at first use, like every other
  reflection-time check.
- Reading them. Chain bodies receive the parameters as an argument,
  since the chain calls them: scope bodies as the second parameter of
  the outer function (`(q, { prefix }) => ...`), generate and hook bodies
  third, after the subject and the context. Trait bodies read
  `super.params`, a getter on the trait's base, on its prototype for
  methods and field initializers and on the base class itself for
  statics: a copied method keeps its home object, so `super` resolves
  through the trait's own base on any host while `this` stays the host
  class or record, and the getter forces and reads the cell for
  `(this.constructor, trait)` by walking the prototype chain to the
  layer. No argument, because the home object fixes the trait: there is
  exactly one answer. Outside the trait, where there is no declaration
  site, `Photo.params(Sluggable)` is a function on the model statics
  (`params<T>(trait: T): Trait.At<ParamsOf<T>, typeof this>`, polymorphic
  `this`), because a host has one bag per trait and the trait has no
  name to index by; a class reference is the declared, renamable way to
  say which. The arity differs, not the idea. `params` joins the
  reserved names on both sides: a trait body member, a host scope or a
  host static of that name is refused.
- Inside the trait the type is the interface instantiated at the trait's
  own host, which every host's values are assignable to; a static or a
  resolver sees it at the real host.
- Two rules from July hold. A narrows contract cannot depend on a
  parameter value (the implication check discharges against literals
  only), so a scope whose narrowing depends on a value takes it as a
  scope argument. A trait is applied once per host, so two settings of
  one trait is a scope argument, not a parameter. Scope identity is
  unaffected: a parameter is a definition-time value, stable per model,
  with the standing isomorphism obligation that both runtimes apply the
  trait with the same values.
- The July factory form (`Trending(1000)`) is gone with the class form:
  a class declaration takes no argument, and a factory returning a class
  expression is the const-held form probe A killed.

**Members.** A trait may require methods or accessors of its host (the
Purchasable pattern: `totalPriceCents()`, `organization`), and the form
is native `abstract`. The trait declares them once, in an abstract class
under its own namespace (`Purchasable.Abstract`, merged after the class
since a namespace cannot precede the class it merges with, TS2434), and
binds them with the type-only chain step `.extends<Purchasable.Abstract>()`.
Type-only for two reasons: a value cannot be referenced inside its own
class's base expression (TS2506, probed in every form), and the runtime
has no use for the class, since abstract members emit nothing. The trait
is declared `abstract`, which the compiler insists on and which reads
right: a trait with requirements is not a thing on its own. Its body
calls the members typed.

The trait's base carries the requirement as a single declaration, and
the abstract flag survives an intersection whose other constituents do
not declare the member (the assertion that it does not was wrong, and
was never probed). So a host omitting a member is refused at its own
declaration (TS2654, every missing member named), implementing it needs
no `override` keyword (an implementation is not an override), and a
wrong signature is TS2416. Because the step makes the required keys
type-visible, `.with` tells a requirement from a member: a requirement
meeting a member on an earlier or later layer is a satisfaction check
(the implementation assignable to the requirement, compared as function
types, in that direction whatever the application order), never a
collision, so no `.override` and no ordering rule. Two independent traits
requiring one member of one host is refused at the host's declaration as
well, on the forked compiler named at the top of this document; upstream
drops the flag when two constituents declare the member and compiles
silently, the one case the constraint exists for. A trait composing
another through its own `.with` sees the composed requirements through
its base and may satisfy them in its body, compiler-checked; if it does
not, its hosts still owe them.

Rename is not linked across the base in either direction (the language
service follows base members only through a base type with a class
symbol, and an intersection has none): renaming the abstract declaration
reaches the trait's sites, renaming the host's implementation reaches the
host's, and either drift is TS2654 at the host's declaration, the regime
required column keys and parameter bounds already have. There is no
runtime twin, and the reason is not an omission: the requirement is
enforced earlier than any runtime check could be, and nothing reaches
runtime with a missing member short of a directive or a cast.

## Scopes and generators

Scopes merge into the accumulator as the July design said: statics,
refs, handle chaining, scoped preloads, narrows, forwarding by name,
nothing new in the IR. A trait's scopes see the trait's own
associations, since `.associations` precedes `.scope` in its chain, and
a host scope after `.with` sees the trait's scopes and associations. A
scope name colliding with an earlier layer's is refused where the later
one is declared: at `.with` for a trait's scope meeting the host's or an
earlier trait's, resolvable by `.override` (Collisions); at `.scope` for a
host scope meeting a trait's, resolvable by the host marking its own
definition `Model.scope(body, { override: true })`, the option bag
`narrows` and `meta` already live in (user ruling 2026-10-27: refused
with an escape hatch). A host override replaces the definition for every
caller, the trait's own code included, as a method override does.
Reserved scope names apply. Probed 2026-10-27: both refusals are one
mapped type each.

Generators merge into the chain's block list and run in chain order, a
block seeing the draft as earlier blocks left it; a trait's `.generate`
block runs where its `.with` sits. A second generator for a column an
earlier block already generates is refused rather than silently never
running (user ruling 2026-10-27), at the step that declares it: a trait's
block meeting an earlier layer's at `.with`, resolvable by `.override`
(generators join the picker beside scopes, methods and statics); a host
entry meeting a trait's at `.generate`, resolvable by
`Model.generate(fn, { override: true })`, the option bag `onUpdate` lives
in. Two traits generating one column therefore meet the same rule as two
traits declaring one method: refused at the second `.with`, the host
decides with `.override`, later wins. An override drops the earlier
generator entirely; the overriding side takes responsibility for the
column. A trait's generator may fill only its required columns.

The two host-side hatches and the compiler's `override` keyword are one
idea spelled per surface: the host authored the member, so the host
marks it; `.override` is for two traits the host did not author meeting
at its chain.

## Hooks: a chain step, on models and traits

```ts
.hooks({
  beforeCreate: (draft, { tx }) => draft.patch({ slug: ... }),
  validate: (draft, { previous, changes }) => ...,
  afterUpdate: (record, { previous, changes, tx }) => ...,
  afterCommit: (record, { previous, changes }) => ...,
})
```

Hooks are blocks, repeatable, on models and traits alike (user ruling
2026-10-27: the same step, one vocabulary), each typed on its own over
the chain's columns and associations, with the draft or record as the
first argument, the context object second, and the trait's parameters
third. The runner walks the blocks in chain order, exactly as written:
a trait's block runs where its `.with` sits, a host block before a
`.with` runs before that trait's, one after runs after (user ruling
2026-10-27). Each before-hook sees the draft as earlier blocks left it,
patches merging in order, which is how `.generate` composes. E and R
union across blocks onto the terminal. `validate` runs every block and
concatenates `ValidationFailed` issues, so a caller sees every problem
at once; every other hook kind stops at the first failure.

`afterCommit` joins the seven as the eighth hook (user ruling
2026-10-27): it runs after the write's transaction has committed, with
the record and the update pair, outside any transaction, so a failure
in it cannot roll anything back and is reported as the terminal's
failure after the fact. It exists because a trait cannot otherwise
express "after the transaction" (the surveyed concerns enqueue a sync
job there), and composition around the terminal is not available to a
trait. It is a writes change; writes.md §6 is amended on build.

This reopens writes.md §6, which made hooks body methods and declined a
`.hooks` step as unneeded. It was unneeded while nothing else contributed
hooks. Traits do, and the compiler leaves no member-based route that
chains: hook discovery is one prototype lookup per name, so a host hook
silently shadows a trait's; keeping trait hooks as members of the merged
instance constrains the host's hook to the trait's signature (TS2416);
and no type operator can strip a member from a class instance type
without turning every other method into a property (TS2425 on the host's
next `override`). Probed 2026-10-25. The block typing was probed
2026-10-27: the three-argument form types, E unions across a trait's
queued block and the host's blocks, a misspelled hook name is an
excess-property error, a patch keeps its literal; the E extractor needs
the tuple guard against `never` the generator types already use. The
step also removes two costs the writes design accepted: a misspelled
hook name is a type error instead of a silently inert method, and the
hook names leave the reserved column names. What it gives up: a hook's
`this` seeing the host's class-body methods; a hook that wants a body
helper calls a static or a plain function. The `hook-this-is-draft` lint
rule is withdrawn with it: the draft is an argument, there is no `this`
to retype.

## Collisions

Each member kind has one place where both sides are visible, and one
rule there. Silent shadowing is the failure this section exists to
prevent.

| kind | where both sides are visible | rule |
|---|---|---|
| columns | never collide | required, not contributed |
| associations | the chain accumulator | refused at `.with`; never override |
| scopes and generators, trait vs trait | `.with` | refused, resolvable by `.override` |
| scopes and generators, host vs trait | `.scope`, `.generate` | refused, resolvable by `{ override: true }` on the host's own entry |
| a required member meeting a member | `.with`, by the `.extends` keys | not a collision: a satisfaction check in the right direction, any order |
| methods and getters, host vs trait | the host's class declaration | `override` required (`noImplicitOverride`), `super` available |
| methods, getters, statics, trait vs trait | `.with` | refused, resolvable by `.override` |
| statics, host vs trait | reflection | refused, both named; the compiler cannot see a mapped static side |
| instance fields in a trait body | `.with` | supported, constructed per record (copy rules); arrow-function fields refused |
| hooks | nowhere | they chain |

**Host versus trait** is the compiler's own rule. With
`noImplicitOverride` on, a host method named like a trait method fails
to compile without `override`, and `override m() { ...; return
super.m(); }` is checked against the trait's signature. That makes the
template-method pattern (a trait default the host replaces) both possible
and visible. Probed against an expression-built base: fires for instance
methods, not for statics. Enabling the flag costs 38 sites in the repo
today, all hooks overriding the base's optional declarations, which the
`.hooks` step removes. Decided on, 2026-10-27.

**Trait versus trait.** `.with(B)` computes the collision set against the
earlier layers. With none, it returns the chain. With collisions, it
returns a pending value whose only member is `.override`, and whose hover
names the collisions:

```ts
.with(SoftDelete)
.with(Archivable)                                  // pending: Archivable.isActive collides with SoftDelete.isActive
  .override((a) => [a.isActive, a.scopes.active])  // the chain again
```

The picker is typed over the colliding members, scopes, statics and
generators only, so it lists what must be decided and nothing else;
leaving one out is an error, and "listed but overrides nothing" is
unrepresentable. Probed 2026-10-27 end to end: no collision returns the
chain, a collision returns the pending value with the collisions named
on it, `.scope` on it is refused, listing every collision returns the
chain with callers resolving to the winner, leaving one out is refused,
and the strict gate refuses a narrower parameter at the picked member. Writing
`.scope` after a colliding `.with` fails because the pending value has no
`.scope`, and the hover shows the cure: the project's refusal shape, a
type where the chain would be. The later `.with` wins; a host that wants
the earlier trait's member to win reorders the two calls, so the picker
never needs a direction (user ruling 2026-10-27: chain order is the
order, as for hooks).

The merged instance type is an ordered intersection, the winner first,
with nothing removed: `InstanceType<B> & InstanceType<A>`. On a doubly
declared member the intersection property is an overload set in
constituent order, so callers resolve to the winner's signature; method
semantics survive, so a host can still `override` the member with method
syntax and reach the winner through `super`. Soundness comes from a gate,
not the shape: each listed member of B must be a valid override of A's,
compared as function types (strict variance), not as methods (bivariant,
which would admit a narrower parameter). Given the gate, every call A
accepts B accepts, so B's overload always matches first and A's is
unreachable. Probed 2026-10-25; the one edge is a trait method with
several overloads, where the conditional reads the last signature.

**A trait that knows the other** declares `.with(A)` itself and writes
`override m()` in its body, compiler-checked, `super` available. This is
the preferred route whenever it applies; `.override` is for two traits
that do not know each other meeting at a host.

**The host wants neither:** pick one to win, then `override m()` in the
body combining `super.m()` with the loser reached as
`Loser.prototype.m.call(this)`, plain JavaScript that typechecks because
trait methods accept host records (probe C).

## Statics

Statics copy with the layer. Inside a trait static, `this` is the trait
class in the type and the host class at runtime, so `this.where(...)` or
`this.all()` is a real query typed at the trait's own view (the trait's
columns and members), which is enough for a static that returns values.
A static that hands records or a relation to the caller, a finder or a
canned query with order and limit (which scopes cannot express), needs
the caller's class to type its result and is written with the generic
`this` every built-in static uses:

```ts
static findBySlug<T extends Model.Trait.With<Sluggable>>(this: T, slug: string) { return this.where({ slug }).first(); }
```

A static that writes stays at the trait's view: a payload over a
deferred `InstanceType<T>` is unassignable, so `restoreAll` above takes
no generic (probed 2026-10-27; both candidate spellings of
`Model.Trait.With`, the model statics minus the invariant `scopes` refs
or only the query entry points, accept a host class, and a generic
static returns the host's record with the trait's members on it).
Calling a trait static on the trait class itself (`Sluggable.where()`)
has no host and is refused at runtime. Reserved static names apply as to
scopes, `params` among them.

## Composition

A trait's chain has `.with` too. `Publishable` with `.with(SoftDelete)`
carries SoftDelete's requirements, scopes, associations, generators,
hooks and members; a host applying Publishable applies SoftDelete once,
and applying both is the same once. Cheap, since it is the same
accumulator, and the route by which a trait may `override` another's
member with the compiler's own check.

## Default filtering and soft delete

No default scopes, the standing stance. A soft-delete trait is its
scopes, `softDelete()` and `restore()`; `delete` stays a hard delete. A
trait overriding `delete` to mean update is refused on principle: a verb
that does something other than it says. The declared alternative to a
default scope, a required scope group whose terminals are unavailable
until one of the group is chosen, is recorded standalone in
[required-scope-groups.md](../exploration/required-scope-groups.md).

## Invariants to preserve (acceptance gates)

1. Rename propagation via the language-service harness, trait in its own
   fixture file: trait scope and host scope calls, `Model.scopes` refs,
   preload-spec refs; trait association and host include literals and the
   `inverse` selector on the join model; parameter pickers at `.with`;
   `.override` pickers. Required-column keys and conventional parameter
   names are the documented exception: independent declarations, drift is
   a compile error at `.with`, pinned from both sides.
2. Cycle pins as type tests: the host-enumerating join model with two
   hosts (probe C); a model's own belongsTo in `.associations` with a
   parent pointing back, and a scope filtering through it (probes D1, D2
   passing after the refs refactor).
3. Narrows: a `Model.scope(..., { narrows })` trait scope narrows on the
   host.
4. Requirement gating: missing column, mismatched constructor, missing
   parameter where the convention is not met, each with its explanatory
   type and a runtime throw naming trait, member and host; a missing or
   mis-typed required member refused at the host's declaration (TS2654,
   TS2416), a requirement satisfied by another trait in either order with
   no `.override`, and two traits requiring one member refused at the
   declaration under the forked compiler.
5. Hook chaining: order, patch accumulation, validate aggregation, E and R
   union, on a model with two traits and its own blocks.
6. Collisions: every row of the table, both the refusal and its
   resolution; the override gate's strict comparison; the ordered
   intersection resolving callers to the winner.
7. Runtime parity: reflection collects trait associations across layers;
   trait scope statics, refs, serving, preloads, `record.include` behave
   as host-declared ones; kysely and PGlite integration for a trait
   association.
8. Babel: association targets inside `.associations` class expressions
   rewrite to thunks, on models and traits.
9. Registry surfaces: trait-declared handles carry native anchors and
   seam-checked filters like any member.
10. Copy rules: a trait instance field initialized per record and
    reading `super.params`, an arrow-function field refused,
    `instanceof` through `Symbol.hasInstance`, `Model.traits(cls)`.

## Probe record (2026-10-25)

Throwaway files under `sandbox/probes`, compiled against the real `src`
with the repo flags by both `tsc` and `tsgo` (which agreed on every
result), deleted after.

| probe | shape | result |
|---|---|---|
| A | factory trait `(Base) => class extends Base`, join model lists `[Photo, Post]`, both hosts apply it in their heritage | cycle: TS2506 on all three classes, TS7022 on the association, TS2615 on the inverse selector |
| B | abstract member inside a factory's class expression | enforced at the host's declaration; a host that omits it is refused |
| C | class-form trait, `.with` simulated as an instance-type intersection, same cycle as A | clean: includes load, handles work, host override signature-checked, trait methods callable on host records, same whether the trait is a bare class or extends a model-like base |
| D1 | a model's own belongsTo in the heritage, scopes on columns only, parent has a hasMany back with an inverse selector | clean |
| D2 | D1 plus a heritage scope filtering through the association with the real `where` | cycle: TS2506 on the child, TS7022 on the parent's hasMany |
| D3 | D2 with a hand-rolled refs type with no key remap | clean |
| D4 | D2 with a toy `where` over the real `WhereRefs` | cycle |
| D5 | D4 with the body touching only the child's own columns | clean |
| override 1 | `noImplicitOverride` against an expression-built base | fires for instance methods (TS4114), `override` with `super` works, does not fire for statics |
| override 2 | trait hooks as members of the merged instance | host hook constrained to the trait's signature (TS2416) |
| override 3 | `Omit`, `Pick`, homomorphic and conditional mapped types over a class instance | every one turns methods into properties; host `override m()` then fails (TS2425); an intersection with `never` removes nothing |
| intersection | ordered intersection `B & A`, host overriding a doubly declared member, the strict override gate | callers resolve to the winner, reversing the order leaks the loser, method syntax and `super` work, the function-typed gate refuses a narrower parameter and an incompatible return, the bivariant form would have admitted the narrower parameter |
| params 1 (2026-10-26) | parameter shape as a generic function type over the host, instantiated by `infer` | fails: `infer` instantiates the type parameter with `unknown` |
| params 2 | the interface-with-`this` slot pattern (effect's TypeLambda), shape under a member, `Apply` by indexed access on `P & { host: H }` | clean: instantiated per host, contextually typed resolver, refusals at the property and the object, in-trait use at the trait's own host |
| params 3 | a default resolver as a generic arrow over `H extends Needs` | fails: nested generic contextual typing; typed over the bound itself instead, which is sound |
| params 4 | per-slot `Defaulted<T, Needs>`, defaults typed per slot over the bound, required set per host, resolver optional when nothing required | clean |
| params 5 | inline forms: `this` inside a nested type literal in any member kind (field, `declare`, symbol key, getter, method, alias-wrapped); a class type parameter in the base expression | every one refused (TS2526; TS2562) |
| params 6 | the interface as the shape itself, top-level members, homomorphic view (`as` clause keeps modifiers), consumed by a scope body and by `.with` | clean |
| params 7 | the host descriptor `{ record, model }` with bounds on either side, a default reading a scope ref, a slot constrained so `this["host"]["record"]` indexes | clean (an unconstrained slot refuses the index, TS2536); superseded by params 8 |
| params 9 (2026-10-27) | lazy resolution: the cell forced by a host static initializer with the class binding live, `super.params` in a trait field initializer under `Reflect.construct(Trait, [], Layer)` after the force | runtime-only reasoning on the probe of the same day (copy runtime); the type-level point to pin at build is the unannotated `static x = this.params(T).k` inferring without a cycle |
| params 8 (2026-10-27) | `host` as the class itself: `unknown` slot on `Params`, `Instance<this["host"]>` through the construct signature, `Needs<Inst, Statics>` bounds checked by `H extends Needs`, required set per host, resolver reading `host.scopes` | clean under both compilers; a default merging bound and trait host must merge at the instance level (`Merge`), since `Instance<A & B>` reads the last construct signature only |
| abstract 1 (2026-10-26) | an abstract member through a construct signature over an intersection, `abstract new` and plain `new` | refused at the extending class (TS2515); both constituents declaring the member drop the flag |
| abstract 2 | the trait shape with an abstract method and getter in the trait BODY, two hosts | missing refused at the host's declaration (TS2654), implementation needs no `override`, body calls typed; but the keys are not type-visible, so a requirer meeting a provider reads as a collision, the override gate runs backwards when the provider is earlier (unsound, probed), and two requirers compile silently |
| abstract 3 | rename through the language service, two files | not linked across the base in either direction; loud drift (TS2654) |
| abstract 4 | the requirement declared once in a separate abstract class bound by a chain step, keys recorded on a phantom | keys type-visible (`describe` not among them), enforcement through two hops (TS2654), a providing trait in either order with no override, composition owing or satisfying, the satisfaction gate refusing a narrow requirement over a wide provision by name |
| abstract 5 | `Purchasable.Abstract` from inside `Purchasable`'s heritage: namespace before the class (TS2434), a value reference (TS2506), a thunk (TS2506), a type argument with the namespace after the class | only the type argument compiles; `.extends<Purchasable.Abstract>()` is the form; the runtime never needs the value |
| abstract 6 (2026-10-27) | the two-requirers case under `@pretty-good/typescript` 7.0.3-pg.1 and under upstream 6.0.3, bare and through the trait shape | fork refuses at the host's declaration (TS2515); upstream compiles silently; every other abstract probe identical on both |

Probes of 2026-10-27 (`tsc` 6.0.3, `tsgo` 7.0-dev and the fork agreed
on every result):

| probe | shape | result |
|---|---|---|
| refs V0 | key filter evaluating `Inst[K]` over the parent, from the child's heritage (today's shape) | cycle |
| refs V1 | mapped over chain-carried key sets, values indexed into the instance | clean |
| refs V3 | homomorphic over the instance, `as` clause testing the name against the key sets | clean |
| refs, real `ExistsRef` | V-style outer refs, the inner refs the real `ExistsRef` | cycle: the reach includes it |
| refs, back-reference | V3, the child's heritage reaching the parent's has-many back to the child | cycle: inherent |
| pending override | `.with` returning chain or pending by the collision set; picker over collisions; gate per key | every expectation held (Collisions) |
| statics | `Model.Trait.With` in two spellings; non-generic write static; generic read static | host assignable to both; generic returns the host's record; a generic write payload is unassignable |
| hooks blocks | subject, context, params; E across trait and host blocks; excess key; patch literal | clean, with the tuple guard on the E extractor |
| generate and scope refusals | a host entry for an already-generated column; a host scope named like a trait's | both refusable by one mapped type |
| `instanceof` | a `Symbol.hasInstance` predicate on the trait | true branch narrows, false branch does not |
| copy runtime (Node) | descriptor copy of methods, accessors, statics; `Reflect.construct(Trait, [], new.target)` fields; `super` in a copied method; `#private`; `hasInstance`; params on the layer, detection after the store | every rule in Application holds; params must live on the layer |
| compiler switch | the fork over the whole repo against `tsgo` and `tsc` | identical to `tsgo`; one known expectation differs from `tsc` 6.0.3 |

Two residuals to pin in the build rather than trust a probe: one run of
probe C showed a single assignability error at a trait-method call site
that a cleaner construction did not reproduce; and the override gate's
reading of multi-overload methods.

## Open calls

None. The last one, whether the host's statics beyond scope refs should
be reachable by convention, was closed 2026-10-27 (user ruling: scopes
only for now). A static can only be checked at the late sites the
member story escaped, and every example had a spelling that exists today
(a value parameter, a scope ref, or a function the host passes). The
same day the host descriptor was replaced by the host class itself
(Parameters).

Closed 2026-10-27 (user rulings): the polymorphic ref narrowing
(`r.source.is(Membership)`) recorded in joins.md's refused inputs;
`.hooks` on models too; hooks and
generators in chain order; `afterCommit`; `noImplicitOverride` on; the
generator and host-scope refusals with their hatches; the refs refactor
in one slice; `Model.traits` and `instanceof`; the class name as the
trait's name; later `.with` wins; the compiler switch (verified: the
fork's error set over the whole repo is identical to `tsgo` 7.0-dev's,
and differs from `tsc` 6.0.3 only by the `writes.test-d.ts` expectation
the 7.0 line positions differently; the fork agrees with `tsc` 6.0.3 on
every probe in the record).

## What changed from the 2026-07-06 design, and why

- **Concern to trait**, a class declaration instead of a const holding a
  chain, applied by copy instead of by the factory mixin: the factory form
  cycles on the host-enumerating join model (probe A), and the class form
  reads as a model.
- **`.associations` on models too**, the one home: scopes on real models
  filter through associations, and nothing about traits made that
  possible except the chain position.
- **Hooks as a chain step**, on models too, with `afterCommit`: body
  hooks shadow silently and the compiler leaves no member route that
  chains.
- **Three requirement kinds** instead of columns only: parameters, a
  typed structure resolved by a function of the host at `.with` with
  per-slot defaults over declared bounds, and required members as native
  `abstract` declared once under the trait's namespace and bound by
  `.extends` (the Rails invisible contract, declared and refused at the
  host's own declaration). Value parameters, which July handled by
  factories, ride the same mechanism.
- **Collisions by rule per kind** instead of "JS semantics": the
  compiler's `override` for host versus trait, `.override` with the
  ordered intersection and the strict gate for trait versus trait.
- **Composition, the column spread, `Model.traits`**: cheap and correct,
  built now.
- **The `Base` typing** of trait methods was far too thin (columns only):
  a trait body's `this` is the same instance surface `.base()` produces,
  so `Model.record(this)`, `this.update` and the draft retyping work.
- **The exact-type check** must follow the value-type rule: `define` now
  stamps the host's columns, so raw exactness never matched an id, a
  foreign key or a self reference.
- The timestamps paragraph contradicted the doc (a trait never
  contributes a column); removed.
- Every July probe was stale (pre `Owned`, `Named`, the list-form foreign
  key, required inverses, the hook phantom); replaced by the record above.
- Kept: requirements checked never merged, scope merge and collision
  refusal, scope identity unchanged in the IR, parameterized traits as
  values, no default scopes, the rename regime for required keys.

## As built (2026-10-28)

Everything above was built as designed unless named here. The ledger of
every ruling is `.superpowers/sdd/2026-10-27-traits/progress.md` while
it exists; the build's shape is in `docs/implementation-plan.md` (Phases
A, B, C).

**The `.associations` step.** Body associations are refused at
reflection (the layered base is compared against the class body), not
by a type: a type-level "associations only" filter cycled on every
mutual topology. The step is repeatable; a step class declaring anything
but associations, a redeclaration across steps, and a body member
shadowing a step member are refused (the compiler's TS2416 first).

**Refs by name.** Every refs, criteria, payload and include type filters
keys by NAME against the key-set phantom `Record_.Keys` the chain stamps
on instances (`KeysOf`, `IsColumnKey`, `IsAssociationKey`); an instance
type without the phantom is refused where the type is built
(`Record_.Refuse`, `RefuseValue`: the mapped type's own `as` clause and
value become the error, never a top-level conditional and never an
intersected member). Kind and target tests of association members moved
to value positions. `Scope.DefInst` reads a scope body's return type.

**Two inherent cycles, pinned.** (1) A child's heritage reaching the
parent's has-many back to the child (TS2506/TS7022), and `Parent.create`
from a child's chain body. (2) From a PARENT's chain body, an eager read
of the child class or of the parent's own has-many: hooks cure it with an
annotated return type or a promise hook with a statement body (writes.md
§6); a trait scope over the trait's own has-many has no cure inside the
chain, so a canned query of that shape is a static with an annotated
return (`Taggable.tagged(label): Model.Relation<Taggable, {}>`).

**Hooks.** `Payload.HookBlock`, `Payload.hookNames` (the one list),
`Model.HookBlock<T>` for a block typed by hand (it contributes nothing
to E and R); the hooks tuple phantom `Record_.Hooks` rides the instance;
`validate` aggregates `ValidationFailed` issues and stops at the first
other failure. `afterCommit`: `Orm.queueAfterCommit(tx, run)` (named
`Orm.afterCommit` until 2026-11-14, when the public form of writes.md §6
took the name) enqueues on the
opener's queue, every entry runs with the opener's adapter provided,
failures combine; inside a driver transaction the ORM did not open
(`Adapter.Transaction.joined`) a write with afterCommit is refused
BEFORE its first statement. A body method named like a hook is a plain
method, as designed ("the hook names leave the reserved column names");
a pre-chain model keeping a body `validate()` silently stops validating,
a migration hazard worth a lint rule (eslint-plugin.md).
`noImplicitOverride` is on.

**Parameters.** `Model.Draft.Columns<T>` is the draft shape a slot's
function takes; `.extends<T.Abstract>()` takes the instance type;
`Needs` adds its bound's keys to the key sets. `record.params` answers
on a one-trait host and REFUSES on a host applying several (the getter
is the outermost layer's); the readers are `Host.params(T)` and
`super.params` in the trait's body. Cells resolve lazily, forced by the
first reader, over the real class.

**Application.** `T.columns` is the requirement as DECLARED (the trait's
own generate marks stripped, `Declared`), and a host's generator marks
intersect with the trait's. `Abstract` is a reserved static name (the
requirement namespace). A trait method that writes uses
`Model.record<T>(this).update(...)`. Members, statics and `params` merge
through their own slots (`Traits`, `Statics`), never as association
names.

**Collisions.** `pending.collisions` is the array of colliding names.
The host-over-trait scope hatch also covers host-over-host redeclaration
(the refusal says "already declared, by an earlier .scope block or an
applied trait"). A composed trait's member named like a host column is
refused like the trait's own, naming the owner. The trait's scope
statics are not its own statics (`OwnStatics` excludes them): the host
rebuilds every scope static from its own `Scopes`.

*Amended 2026-12-21.* A generator piped on a required column
(`Model.trait({ code: Column.String.pipe(Column.generate(make)) })`) is
the column's, not the trait's: it is in `Declared`, so `...T.columns`
carries it into the host, which then generates the column itself. The
collision check counted every generated column of the trait, so such a
trait collided with itself once the host spread its columns (`.with`
returned the pending value naming `code`). A `.generate` step now marks
its columns `orm/generateBlock` (`Column.IsGenerateBlock`), and `.with`
carries the mark with a trait's block generators onto the host;
`.with`'s collision check and the composed-trait exclusion read that
mark to find the trait's own generators. A first cut read "generated in
the trait's columns and not in `Declared`", which missed a `.generate`
entry on a column that also pipes a generator (found by the review). A
host `.generate` entry on a column that already has a piped generator is
still refused at compile time (the ruling above). Open, recorded for the
user: the runtime does not refuse it, and with `{ override: true }` the
entry never runs, because the column's generator fills the column first.
Known leftover, type only: a host that declares the
column itself, without the generator, is still typed as generating it,
because the host instance is intersected with the trait's instance, whose
column carries the brand; nothing fills it at runtime.

**Statics and `Model.Trait.With<I>`.** Over the trait's INSTANCE type,
as `.extends<T>` is. The design's candidate (the model statics minus
`scopes`) accepts a host but types no body: a by-name refs type over a
deferred `InstanceType<This>` has no known keys. Built instead:
`Trait.HostQueries<I>`, the query entry points with arguments at the
trait's view and results at the host's record (relation, where as
builder and criteria, limit, offset, find, findBy, first, last, all),
intersected with the rest of the statics typed over no columns. Not on
the view: `order` and the aggregates (a refs callback other than the
where builder is unrelatable to the host's own signature either way),
`ValidTags` and criteria narrowing on the view's criteria doors (a
generic criteria parameter makes the host unassignable). A generic
static needing `order` is a non-generic static at the trait's view, or
a scope on the host.

*Amended 2026-12-21 (the first consumer).* The view types its
table-shaped statics at the `string` table (`Model.query`, and the
`query`, `filter` and `filterAs` of every relation it returns). Once an
adapter was registered, `Adapter.QueryEntry` typed `string` like a
literal table missing from the schema, as an explanatory error type, and
no host whose table the adapter types has a surface assignable to it:
every call of a generic static failed with TS2684. The suite missed it
because its hosts sat on tables absent from the registered
`TestDatabase`, whose error type does match. `Model.Trait.With` now
types its table as `Adapter.UnknownTable` (`string & {}`, which every
table name is assignable to and the compiler keeps distinct from
`string`), and `QueryEntry` gives `unknown` there: every table's surface
is assignable to it and nothing can be read from it. A model whose table
is typed `string` keeps the explanatory error; the trait's own view and the default table of `Relation`, `FilterRelation` and `Model.Relation` use the marker too (a first cut typed every
`string` table `unknown`; corrected the same day). Inside a generic
static, `this.query` and
`this.relation().query` are `unknown`: a typed native query belongs on
the host, which knows its table. Pinned in
`tests/types/traits.test-d.ts` (a host on `users`) and in the
registry programs (`Findable` on `Account`, `tests/registry/traits.ts`).

**Composition.** A trait applied twice, directly and through a composing
trait, is applied once at both levels (`AppliedTraits` tuple on the
chain, by identity of the class type, never structurally; `applied` set
at runtime); the composed traits' own scopes, statics and generators are
not the composer's collisions; a composed trait's scopes and generators
run over the composed trait's OWN cell; a composer's `.with(C,
resolver)` is kept and applied by the host unless the host resolves `C`
itself, in either order. `super.member()` and `super.static()` inside a
composing trait reach the composed trait's through the trait base's own
prototype chain (`composedBase`). `Composed` is a tuple of class types,
instances read through `Trait.Instances`.

**Rename gate (invariant 1).** Found and fixed: `Trait.Resolver` and
`Trait.Picker` mapped over computed key unions (now `keyof` with `as`
filters), and a host's hook `draft.patch({...})` literal stopped linking
to the host's columns once a trait was applied: the trait instance
carries its own hook phantom and the intersection's `patch` is an
overload set, so `BodyInstance` puts the host's phantom first and
`patch` refuses keys outside the patch shape by name (`NoExcessPatch`).

**Code splitting (invariant 10).** A split target inside a trait's
`.associations` resolves at reflection; a stale inverse is refused on
the first load; a stale foreign-key tag behind a split target is refused
on the first REFLECTION after its import lands (reflection starts no
import, by design), so the load that lands the import passes.

**Registry (invariant 9).** A trait association's handle carries the
native anchor (`.query`) typed by the target's table; a trait scope's
relation carries `.query` and the seam-checked `.filter`; the
unregistered program sees the usual error types on both.

**Default filtering.** Nothing built, as designed.

**Deferred minors** (final review): `layerOf` reports any TypeError from
a user's `.associations` factory as "must return a class extending its
argument", masking the real error; `Symbol.hasInstance` on a trait base
rebuilds the applied-trait set per `instanceof` check.
