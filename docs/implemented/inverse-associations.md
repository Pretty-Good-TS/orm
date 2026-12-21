# Inverse associations: findings and design record

Status: **Option B (class-hybrid models) adopted** — 2026-07-04.
Amended 2026-10-22: inverses moved to the HAS side (see the addendum at the
end); invariant 5 is mirrored, not dropped.
This file records why, what else was tried, and the invariants the implementation
must preserve. Everything below was either verified against primary sources
(two adversarially-verified research runs, 206 agents total, citations inline)
or reproduced locally with `tsc` / the TS language-service API on TS 6.0.3.

## The problem

Models want to declare inverse associations that are **encoded in the type**
(usable by later query/preload machinery), with the library's two pillars intact:

- **Definition ergonomics** — fluent, per-module, fully inferred (no codegen,
  no hand-written per-model types).
- **Usage ergonomics** — association names get **autocomplete and rename
  propagation** everywhere they appear (definition, inverse reference,
  `include()` sites).

The original attempt — `belongsTo({ user: () => User }, { inverse: () => User.customerProfiles })`
— produced TS7022/TS7023/TS2303 circular-inference errors.

## Constraint 1 — the checker: structural inspection inside a const initializer is eager

Plain thunks (`() => User`) survive module cycles because function return types
resolve lazily. But **anything that structurally inspects a sibling model's type
inside a const initializer forces that model's inferred type to resolve
mid-inference**, and TypeScript cannot re-enter an in-flight inference:

| Attempt (repro) | Error | Why |
|---|---|---|
| Property-access inverse `() => User.customerProfiles` | TS2615/TS7022 | typing the expression resolves User's full type, which embeds `() => CustomerProfile` — the const being inferred |
| Keys-only selector `(u) => u.customerProfiles` over a phantom map (`min2`–`min7`) | TS7022 at depth ≥ 2 | instantiating the selector's contextual parameter type forces the sibling const; one hop resolves, selector→selector chains (Booking→CustomerProfile→User) re-enter |
| `extends Model.Any` constraint on thunk returns (`min10`) | TS2310/TS2741 | the constraint check resolves the target's members |
| Class with selectors in the heritage expression (`min9`) | TS2506 | heritage expressions are eagerly checked |
| Interface-extends knot-tying (`min10`/`min11`) | TS2310 | interface base resolution walks into sibling bases |
| `keyof`-constrained inverse string (`InvKey extends keyof …`) | TS7022 | the constraint is a structural inspection — same forcing |

This is a **closed Design Limitation**: only declaration constructs (type
aliases, interfaces, classes) exist at bind time; inferred const shapes resolve
in the check phase via caching recursive descent that cannot pause/re-enter
([microsoft/TypeScript#45213](https://github.com/microsoft/TypeScript/issues/45213),
Ryan Cavanaugh: a fix "would require rewriting very large portions of the entire
checker"). Eagerness extends beyond the initializer: flow analysis forces callee
types of earlier calls in the flow graph (assertion-signature detection,
[#50200](https://github.com/microsoft/TypeScript/issues/50200)), so builder-chain
calls can cycle even with unused results.

Ecosystem confirmations: Drizzle requires the type-erased
`references((): AnyPgColumn => user.id)` annotation for self/mutual FK thunks
([docs](https://orm.drizzle.team/docs/indexes-constraints),
[drizzle-orm#2476](https://github.com/drizzle-team/drizzle-orm/issues/2476) —
maintainer: "that is a TS level"), and moved all relations into a single
`defineRelations(schema, (r) => …)` registry in Relations v2 precisely so no
const is ever referenced during its own inference
([discussion #2316](https://github.com/drizzle-team/drizzle-orm/discussions/2316),
[relations docs](https://orm.drizzle.team/docs/relations)). ArkType scopes and
Convex Ents (string edge names in one `defineEntSchema`) are the same
registry/fixpoint idea.

## Constraint 2 — the language service: rename only survives specific shapes

Rename-through-types is **deliberately implemented per-construct machinery**,
not a free consequence of types flowing correctly. Verified rules:

- **Works**: identifier occurrences (object-literal keys, property accesses)
  whose contextual type reaches the origin property through **homomorphic**
  mapped types (`{[K in keyof X]: …}`, no `as` clause). Implemented via a
  dedicated `mappedTypeOrigin` symbol link in TS 2.2
  ([#12450](https://github.com/microsoft/TypeScript/issues/12450),
  [PR #13658](https://github.com/microsoft/TypeScript/pull/13658)); the
  generic-inference form (`f1({foo: 1}, {foo: 2})` with a homomorphic second
  param — exactly the `hasMany({...})` shape) links bidirectionally
  ([#45549](https://github.com/microsoft/TypeScript/issues/45549), re-verified
  on TS 6.0.3).
- **Silently breaks**: non-homomorphic maps (`{[K in keyof A | keyof B]: …}` —
  reproduced locally: "cannot rename"); `as` key-remapping lost navigation until
  [PR #51650](https://github.com/microsoft/TypeScript/pull/51650) (TS 5.x) and
  only **filtering** remaps are fixed; `Record<keyof T, …>` aliasing broke the
  link historically ([#20272](https://github.com/microsoft/TypeScript/issues/20272)).
- **Never works**: string-literal keys, in every encoding — `keyof`-constrained
  parameters, `Pick<T,'key'>`, discriminants
  ([#37767](https://github.com/microsoft/TypeScript/issues/37767),
  [#41489](https://github.com/microsoft/TypeScript/issues/41489),
  [#15370](https://github.com/microsoft/TypeScript/issues/15370) — closed
  working-as-intended/not-planned). Autocomplete yes, rename no.
- **Argument positions**: a parameter typed as a bare inferred type parameter
  `I` carries no property origin — rename into object-literal arguments needs
  the concrete type intersected in: `includes: I & Includes<M>` (reproduced
  locally: dropping the intersection silently kills include-site rename).

Consequence: **inverse references must be property accesses or object-literal
keys flowing through homomorphic mapped types — never strings.** Combined with
Constraint 1, inline inverse references on *const*-based models are off the
table entirely (selectors cycle, strings don't rename).

## The design frontier (all points verified locally)

| Design | Cycles | Inline | Rename | Autocomplete | Verdict |
|---|---|---|---|---|---|
| Property-access inverse (original) | ✗ TS2615 | ✓ | — | — | dead |
| Inline selectors on consts (`min2`) | ✗ TS7022 depth ≥ 2 | ✓ | — | — | dead |
| String literal + lazy `checkInverses` (`min13`, previously shipped) | ✓ | ✓ | ✗ (loud staleness only) | ✗ | superseded |
| Registry file, homomorphic selectors (`min15`) | ✓ by construction | ✗ | ✓ both directions | ✓ | viable runner-up |
| **Class hybrid (`min16`–`min18`) — adopted** | ✓ any topology | ✓ | ✓ decl ↔ selector ↔ include | ✓ | **Option B** |

## Why classes work where consts cannot

A class is the one construct whose **member list exists at bind time while each
member's type resolves lazily and independently**. The inverse selector's
parameter is a keys-only projection:

```ts
// Keys resolve at bind time (homomorphic → rename-linked); each VALUE is a
// conditional over that one member's type, evaluated only on access — so a
// wrong-kind pick errors right at the definition.
type InverseNames<O, Kind extends AssocKind> = {
  [P in keyof O]: O[P] extends { kind: Kind }
    ? InverseTag<P>
    : { invalidInverse: P; expectedKind: Kind };
};
belongsTo(User, { inverse: (u) => u.customerProfiles })
```

Inverses are declarable on **one side only**, so that the selector always
lands on a member with no selector of its own and resolving the accessed
member's type terminates in one hop; kind-correct cycles are then
impossible by construction. The side was the belongsTo until 2026-10-22
(the selector landed on a bare `hasMany(Target)` initializer); it is the
HAS side since (the selector lands on a bare `belongsTo(Target)` or a
polymorphic member, whose only option is a picker reading `this`), for the
reasons in the addendum. The disambiguation case (two belongsTo pointing at
the same model) is handled by each has side naming its own belongsTo. The
only TS7022 left is doubly-wrong code (two has-side inverses pointing at
each other's has-side members); a single wrong-kind pick gets the clean
`invalidInverse` error.

`keyof InstanceType<T>` needs only the member list, so even **mutual** inverse
selectors compile — with zero explicit annotations (stronger than TypeORM,
which relies on annotated properties; its `Relation<T>` wrapper is emit-level
only, not a checker mechanism — [TypeORM FAQ](https://typeorm.io/docs/help/faq/)).
TypeORM and MikroORM are shipping prior art for selector-function inverses as
the refactoring-friendly encoding (TypeORM docs: chosen "to make our
refactoring easier"; MikroORM: `book => book.author` alongside `'author'`).

The fluent chain survives in the **heritage clause** — columns and scopes have
no cross-model references, so the eagerly-checked heritage expression is safe.
The placement is forced in both directions, not just this one:

- **Scopes cannot move to the class body.** They surface as statics
  (`User.admins()`, `User.scopes.admins`), and a class's statics come from the
  base `.base()` builds — before the class exists; neither JS nor TS can grow
  per-member statics out of a derived class's own fields. Their bodies are
  also typed against the model's OWN relation, whose type includes the
  scopes: the chain stratifies that fixpoint (each `.scope()` link sees the
  columns plus previously-declared scopes, so later scopes may chain earlier
  ones; `.base()` closes the loop), while a flat class body is one mutually
  visible stratum — each scope's inferred type would depend on itself, the
  same re-entrant inference documented above, aimed at the containing class.
- **Associations cannot move to the chain as a literal.** Heritage
  expressions are eagerly checked (`min9`, TS2506), so a sibling-model
  reference there forces the sibling's type mid-definition and cycles;
  lazy member types are the one place cross-model references resolve.
  (Superseded 2026-10-28 by the `.associations` chain step, a class
  expression over the chain's base: the members keep their lazy types,
  and the chain position lets scopes see them. The refs types filter
  keys by name so a scope through a parent that points back does not
  cycle; see `docs/implemented/traits.md`, "`.associations`".)

```ts
class User extends Model.define("User", "users", { id: Column.Int32, email: Column.String })
  .associations((Base) => class extends Base {
    customerProfiles = Association.hasMany(CustomerProfile, { inverse: (c) => c.user }); // names the belongsTo on the child
  })
  .scope({ scope1: (q) => q })
  .base() {
  static test() { return this; }   // real static `this`
  test3() { return this; }         // real instance `this`
}
```

Verified end-to-end (tsc + `findRenameLocations` driven programmatically):
mutual + chained selectors clean; rename co-updates declaration ↔ inline
selector ↔ `include()` literals; statics inherit through the heritage
(`User.find(1)` typed via polymorphic `this` parameters, `User.scope1()`,
`User.table: "users"`); columns type on instances; inverse keys resolve at the
type level (`InverseOf<User, "customerProfiles"> = "user"`); real `this` in
methods replaces the `This<>`/`ThisType`/`ResolveModelThis` machinery.

## Invariants to preserve (rename dies silently otherwise)

1. Every mapped type in the association plumbing stays **homomorphic**
   (`[K in keyof X]`); `as` remaps only for *filtering*, and only on TS ≥ 5.
2. `include()`-style APIs keep the **concrete contextual intersection**:
   `includes: I & Includes<M>`, never bare `I`.
3. Inverse references stay **property accesses** (selectors); never reintroduce
   string keys for anything that should rename.
4. The selector projection's **keys stay unfiltered** (`[P in keyof O]`, no
   `as`) — an `as`-filtered key set would demand ALL member types eagerly and
   reintroduce TS7022. Kind enforcement lives in the **values** as
   per-property conditionals (`InverseNames`), evaluated only for the member
   actually accessed.
5. Inverses are declarable on the **has side only** (mirrored 2026-10-22;
   the belongsTo side only before). Adding an inverse option back to
   `belongsTo` re-enables mutual selector pairs, which are the one
   kind-correct topology that cycles (TS7022). The belongsTo's only option
   is a picker reading `this`, never a selector over another model.

## Known trade-offs and risks

- Scopes are now calls (`User.scope1().first()`), not property accesses —
  statics can only see the derived class through `this` parameters on methods.
- Custom static methods aren't chainable after scopes (`relation.test()` was
  possible in the old ResolveModelThis design; statics now live on the class).
- Selector autocomplete offers all members (columns/methods too, since the
  projection's key set can't filter without forcing types); picking a
  non-association errors immediately at the definition via the
  `invalidInverse` conditional, so no separate `checkInverses` pass exists.
- TS 7's native-port language service may change rename linking — several
  relevant issues were bulk-closed pending that migration. Regression check:
  `scratchpad/rename-lab/lab.mjs` (session artifact; drives
  `findRenameLocations` from the CLI).

## Artifacts

- Research reports (cited, adversarially verified): session tasks
  `w07vmpzk8.output` (circularity mechanics + prior art),
  `wrpd5kzg1.output` (rename mechanics + prior art).
- Repro ladder: session scratchpad `min`–`min18` — each isolates one failing
  or passing mechanism; `min15` (registry) and `min18` (class hybrid) are the
  two fully-validated endpoints.

## Addendum (2026-07-05) — direct target references

The authored target is now the class itself: `Association.hasMany(Booking)`, not
`Association.hasMany(() => Booking)`. Everything in this record still holds — the
thunks it discusses deferred VALUE evaluation, and class field initializers
already defer that to (lazy) instantiation, so the wrapper had become
redundant on the authored surface. TS permits same-file forward references in
field initializers, and mutual direct references introduce no new circular
TYPE inference (both forms reference `typeof Booking` identically). The one
remaining thunk is the babel transform's emitted build artifact
(`() => import(...).then((m) => m.default)`) — never hand-written. The one topology
direct references cannot survive — module-scope reflection inside a circular
import (the target binding is still in its TDZ) — gets an explanatory error
from `Reflect_.of` instead of a typed escape hatch; the fix is to move the
reflection out of module scope.

## Addendum (2026-07-06) — door selectors on through paths

Through associations declare an explicit path of hops, each hop naming its
two "doors" with a key-echo selector alongside `inverse` and `as`:
`Association.via(Membership, (m) => [m.user, m.organization])` (an earlier
same-day design inferred hops from the join model's belongsTo declarations
via a single `source` selector; inference was removed in favor of
always-explicit doors — a second belongsTo to the same class can then never
silently reroute an association). The selector obeys the same termination
discipline this record establishes: `Association.DoorNames<J>` is
homomorphic over the HOP model's instance keys (bind-time key resolution,
per-member lazy value conditionals — rename linking intact, pinned in
tests/rename for both doors), and each picked member is a **belongsTo**,
whose descriptor type resolves in one hop (its only option is a picker reading `this`, never a selector). The value conditional
checks kind and extracts the door's target class into a `Door<C>` phantom;
target-correctness moves OUT of the selector into `Association.ValidPath`
at the `hasMany`/`hasOne` call (chain adjacency + last-exit-reaches-target,
a recursive tuple fold), verified not to re-enter in-flight inference in
the mutual topology (owner ↔ hop ↔ target all referencing each other; see
tests/helpers/models.ts User/Membership/Organization/Feature). Conversely,
InverseNames' kind check keeps rejecting through members as inverse picks —
an inverse must name the member whose foreign key routes rows, and a
through member has none of its own.

## Addendum (2026-10-13), foreign keys and polymorphic pickers

Every remaining string on the association surface became a typed
reference ([renamable-references.md](renamable-references.md)). The has
side's `foreignKey` was a picker over the TARGET's keys-echo projection
(`Association.ColumnNames`, the same bind-time key resolution and
per-member value conditional as `InverseNames`); it was deleted on
2026-10-22 with the has-side inverse (the key has one home, see the
addendum). The own side (belongsTo, and the polymorphic
`{ type, id }` / `{ ref }` pickers) reads `this`: `foreignKey: () =>
this.userId`. No parameter can be typed as the class being defined from
inside its own field initializer, and a `this`-typed static would resolve
the derived class mid-definition (the cycle this record documents), but
`this` in a field initializer is the derived instance, resolves lazily,
renames, and autocompletes; the check reads the picked value's kind brand
and identity tag. Reflection runs the captured arrow against a throwaway
instance whose column properties echo their names. `Association.belongsTo.polymorphic`
is the polymorphic door; the array overload and the string `foreignKey`
are gone.

## Addendum (2026-10-22), inverses on the has side

The side flipped. A has side (`hasMany`, `hasOne`, `hasOne.required`,
never a through form) now NAMES the belongsTo or polymorphic belongsTo on
the child that points back, and the option is required:

```ts
class Writer extends Model.define("Writer", "writers", { ... })
  .associations((Base) => class extends Base {
    docs = Association.hasMany(Doc, { inverse: (d) => d.author });
    notes = Association.hasMany(Note, { inverse: (n) => n.subject }); // a polymorphic member
  })
  .base() {}
class Doc extends Model.define("Doc", "docs", {
  authorId: Column.Int32.pipe(Column.foreignKey(() => Writer)),
  ...
})
  .associations((Base) => class extends Base {
    author = Association.belongsTo(Writer); // binds to authorId by name, or to a picked column
  })
  .base() {}
```

Why, from first principles: the key has one home, the belongsTo, which
binds to its `<member>Id` column by name (same file, local) or to a picked
column (`foreignKey: () => this.col`). Everything the has side used to
bind by itself was either name binding across files (not rename-safe, a
stale name caught non-locally) or inference from column tags ("the unique
column tagged with the owner", which broke an existing declaration when a
second foreign key was ADDED beside it); an explicit `inverse` on the has
side is one identifier the editor renames, and resolution is one lookup,
never a scan. The has side's `as` option (it was this selector under
another name), its `foreignKey` picker, and the `<ownerModel>_id` default
are gone; `belongsTo` takes no `inverse`.

The cycle argument is mirrored, not weakened: the selector lands on a
member whose initializer is a bare target reference or a picker over
`this`, so it terminates in one hop. Probed 2026-10-22 against the real
`define` in every topology (the mutual pair, two has sides to one model,
hasOne with a picked key, a self reference, a code-split target on both
sides, a polymorphic member) with no TS7022; a wrong-kind pick errors at
the definition with `invalidInverse`. The descriptor carries the named
member (`HasMany<T, Inv>`, `HasOne<T, Inv, Required>`), the write types
read the injected keys off it (`Payload.InjectedKeys<Child, A>`, the
named member's convention or stamped picked key, or the polymorphic pair),
and reflection (`Reflect_.inverseMember`) refuses by name a missing
member, a member of another kind, a belongsTo targeting another class, or
a polymorphic member not listing the owner, at the owner's first
reflection. A picked key's NAME reaches the type through the key-name
stamp (`Column.Named`, applied by `define` to every tagged column, read by
`Column.NameOf`); a picked key must therefore carry its target's tag
(`Association.OwnForeignKey` refuses an untagged pick, naming the cure).
The rename rig pins both directions (`tests/rename`).
