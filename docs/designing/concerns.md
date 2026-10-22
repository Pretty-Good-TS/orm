# Model concerns: design (2026-07-06)

Status: DESIGN — probed, not implemented. Rails' `ActiveSupport::Concern`
counterpart: a reusable bundle of scopes, associations, and methods that
mixes into models, with the columns it depends on declared as REQUIREMENTS.
This records the proposed API, the empirical probe results it stands on, the
invariants it must preserve, and the acceptance gates for an implementation.

## The shape

A concern is authored as a **chain**, exactly like a model minus
name/table/`base()`, and applied with one `.with(...)` step. Its column
block is a **requirement, not a contribution**: the host model must list
those columns explicitly in its own `Model.define(...)` — the model's
columns block stays the complete, visible truth of its table (nothing a
schema reader, migration generator, or reviewer must chase into concern
files), and `.with` CHECKS the requirement instead of merging it:

```ts
// concerns/SoftDelete.ts
export const SoftDelete = Model.concern("SoftDelete", {
  deletedAt: Column.Nullable(Column.Instant),   // required of every host
})
  .scope({
    active: (q) => q.where({ deletedAt: null }),
    deletedSince: (q) => (since: Temporal.Instant) => q.where((r) => r.deletedAt.gte(since)),
  })
  .members((Base) => class extends Base {
    isDeleted() {
      return this.deletedAt !== null;   // Base is typed with the REQUIRED columns
    }
  });

// concerns/Taggable.ts — association-bearing concern (the Rails classic);
// no column requirements at all
export const Taggable = Model.concern("Taggable").members((Base) =>
  class extends Base {
    taggings = Association.hasMany(Tagging, { inverse: (t) => t.taggable });
  },
);

// a model
class Photo extends Model.define("Photo", "photos", {
  id: Column.Int32,
  url: Column.String,
  deletedAt: Column.Nullable(Column.Instant),   // ← listed explicitly: SoftDelete's requirement
})
  .with(SoftDelete, Taggable)
  .scope({
    fresh: (q) => q.active().where(...),   // host scopes can chain concern scopes
  })
  .base() {}
```

Omitting `deletedAt` (or declaring it with a different type) rejects the
`.with(SoftDelete)` argument with an explanatory object type — "the model
must list the concern's required columns explicitly: { deletedAt: … }" —
the same error idiom as the model ↔ DB seam check. A host that wants to
spell the type exactly once can reuse the schema value
(`deletedAt: SoftDelete.requires.deletedAt`); the KEY is still written in
the model, which is the point.

One authored value, one application site, everything inferred. What each
part does:

| concern part | relationship to the host | surfaces as |
|---|---|---|
| required columns | CHECKED against the host's own columns block (exact decoded types) | nothing new — the host's declarations are the members/criteria/`Model.cols`/seam-check source |
| scopes | merged into the chain's `Scopes` accumulator | statics (`Photo.active()`), refs (`Photo.scopes.active`), handle/relation chaining, scoped preloads, narrows |
| members (associations + methods) | a class-expression mixin `base()` applies | record members: handles, includes, demands, `record.include` |

## Why this shape (probe results, 2026-07-06)

Scratchpad probes `concern-probe-{1,2,3,4,5}.ts` (session scratchpad), all
compiled against real src with repo flags:

1. **Association members in a concern survive the cyclic topology.** The
   dangerous cycle is: concern declares `hasMany(Tagging, { as: ... })` →
   `Tagging.taggable = belongsTo([Photo, Post])` enumerates the hosts → the
   hosts apply the concern. Const-based association encodings died on
   exactly this class of cycle (docs/implemented/inverse-associations.md). Probed
   CLEAN in both application shapes, because the members live in a **class
   expression** — classes keep member names bind-time and member types
   lazy, even as expressions, even reached through a const concern value
   and a computed heritage type. Handles, scope calls on them, includes,
   `Preload.Resolved` demands, and `Model.is` narrowing all typed
   correctly in the probe.
2. **The chain-half scope merge types cleanly.** `Define<N, T, Columns,
   Scopes & CS>` — concern scopes become statics and chain with host
   scopes, scope ARGS and `narrows` contracts survive
   (`Scope.Params`/`NarrowsOf` extract from the def's signature, not from
   `q`'s type).
3. **The requirement check works as an argument gate** (probe 4): an
   exact-match comparison of `Column.Props` decode types (missing /
   mismatched split, mirroring `Naming.ColumnsMatch`) rejects
   `.with(SoftDelete)` on a host that omits `deletedAt` OR declares it
   non-nullable, each with its explanatory object type; a host listing the
   column exactly compiles with concern scopes, refs, and criteria flowing
   against the HOST's declarations. Exactness (mutual assignability, not
   one-way) is deliberate: concern scope criteria write concern-space
   values into host columns (needs concern ≤ host) while concern methods
   read host values at concern types (needs host ≤ concern) — only
   equality satisfies both.
4. **One inference failure teaches the authoring shape.** Declaring columns
   and scopes in a single object literal broke `Model.scope`'s
   narrows-implication check (the body's implied narrowing computed before
   the sibling `columns` property fixed `q`'s type — "the body implies
   {}"). Sequenced inference fixes it, and the codebase already has the
   sequencing idiom: the define chain. Hence `Model.concern(name,
   requires).scope(...)` rather than one big literal — same reason
   `.scope()` is a chain step on models.

## Semantics

- **Required columns are checked, never merged.** Type level: the
  `.with(...)` argument position compares the host's `Column.Props` against
  the concern's requirement, EXACT decoded types both ways (see probe 4's
  rationale), with missing/mismatched explanatory error objects. Runtime:
  `.with` throws if a required column NAME is absent from the definition's
  columns ("concern SoftDelete requires column `deletedAt`; list it in
  Photo's Model.define columns") — schema-deep comparison stays a
  type-level concern. The two column blocks are separate declarations of
  the same name by design; there is no hidden linkage.
- **Scope merge is additive; collisions throw at definition time.** A
  concern scope whose name collides with the host's, or with an earlier
  concern's, throws with both owners named. No silent override in either
  direction (Rails allows shadowing; our loudness rule wins). Reserved
  scope names apply to concern scopes unchanged. Member-name collisions in
  `.members` classes follow JS class semantics (a later field shadows an
  earlier one) — the implementation should detect and throw for
  association members at reflection time, where it already walks the
  instance.
- **Ordering**: `.with` merges scopes into the accumulator, so a `.scope`
  AFTER `.with` sees the concern's scopes on `q` (host scopes can chain
  concern scopes); concern scopes never see host scopes (they are authored
  host-agnostically, against the required columns only). `.with` is
  repeatable and order among concerns is the merge order (first collision
  wins the error message, nothing else depends on it).
- **Scope identity**: concern scopes are ordinary scopes — serialized by
  name + args, served by the subset rule, enumerable via `Model.scopes`,
  reference-able via `Photo.scopes.active`. Nothing new in the IR.
- **`this` typing**: the `.members` factory's `Base` parameter is typed
  `new () => Column.Props<CC>` — concern methods see the REQUIRED columns,
  and nothing else (a concern cannot assume unrequired host members; see
  boundaries). The requirement check is what makes this honest: every
  host that passes `.with` really does construct instances satisfying
  `Base`'s type.
- **Runtime**: `.with` validates requirements, merges scope defs, and
  queues member factories; `.base()` builds the host base class as today,
  then applies the queued factories
  (`factories.reduce((cls, f) => f(cls), Base)`) and the model class
  extends the result. Field initializers across the chain all run at the
  (single, lazy) reflection instantiation, so `Reflect_.of` collects
  concern associations with zero changes; statics/`defMeta`/`query`
  getter/`hasInstance` inherit through the constructor chain.

## What concern associations can and cannot be

- **The natural citizens are `as`-routed associations** — `hasMany/hasOne
  (X, { inverse: (x) => x.member })` against a polymorphic belongsTo on the
  target, the exact Rails pattern (`belongs_to :taggable, polymorphic:
  true`). The target enumerates its host classes in ONE place (its targets
  array), which the type system needs anyway.
- Plain FK associations work only with an explicit `foreignKey` (the
  convention derives from the owner's model name, which varies per host) —
  legal but usually wrong; the docs should steer to `as`.
- `inverse:` selectors cannot point at hosts (a concern doesn't know its
  hosts), and a `through` path whose entry door is the polymorphic member
  is NOT currently expressible — doors are plain belongsTo. A Taggable
  concern therefore bundles `taggings` but not `tags`-through-taggings
  today. **Polymorphic entry doors** are the missing feature; when/if
  through paths learn them, concerns pick that up for free. (Flagged, not
  designed here.)
- Statics: a `.members` class can declare statics and they inherit
  structurally, but they cannot see the host's typed statics (no
  polymorphic `this` bridge) — v1 documents them as "supported,
  host-blind". Concern scopes cover most class-side needs.

## Boundaries (deliberate)

- **Columns are the ONLY requirement surface in v1.** Rails concerns
  routinely call host methods the host must define — a contract invisible
  until runtime. Here the contract is explicit but deliberately limited to
  columns (checkable at `.with` time, since the chain holds them; methods
  and associations don't exist until the class body, after `.with` has
  run). Extending requirements to members would need a check at a later
  seam; possible, not designed.
- **No default scopes** (SoftDelete does not auto-filter): pre-existing
  stance (docs/gaps.md "covered differently").
- **Parameterized concerns** are just factories returning a concern chain —
  the concern is a first-class value, so no machinery is needed and none is
  designed. Probe 5 pins the boundaries of "just a function":
  - **Value arguments in scope-definition closures: trivially fine**
    (`Trending(1000)` — thresholds, flags, config), including mixed with
    per-call scope args. Scope identity is name + CALL args; a definition
    closure is stable per model, so serving/serialization are unaffected —
    with the standing isomorphism obligation that both runtimes instantiate
    the concern with the same arguments (same as all definition code).
  - **Arguments feeding a `narrows` contract do NOT survive a generic
    factory** — probed: the narrows-implication check is a conditional
    type that stays DEFERRED while the factory's type parameter is
    abstract, even with `const` type params; it only discharges against
    concrete literals. Pattern: export per-literal concern constants
    (`const ProOnly = ...` / `const FreeOnly = ...`, or an overloaded
    factory returning them), or omit `narrows` (querying still works;
    only the type-level narrowing contract is lost).
  - **An association target as a factory parameter typechecks** in a
    `.members` class (generic `<T extends Class>`), but the babel
    transform cannot rewrite a parameter reference — that association
    opts out of automatic code splitting (runtime unaffected).
  - **One instantiation per concern per model.** Two instantiations of the
    same factory (`with(Trending(10), Trending(1000))`) collide on scope
    NAMES and throw — parameterized member names are off the table by the
    rename/typing pillar (names must be static identifiers). When a model
    needs the same behavior at two settings, make the setting a scope
    ARG, not a definition closure.
  - Column-SELECTOR parameterization (pick a host column, rename-safely)
    remains out of scope v1: requirements pin column NAMES, which is what
    makes `.with` checkable — a "which column" parameter reopens that and
    would be stringly at the instantiation site. Possible later via
    mapped-key requirements over a literal key param, at that cost.
- **Write hooks** (touch timestamps, soft-delete intercepting deletes)
  shipped with [writes.md](../implemented/writes.md) §6 (2026-10-22) as
  ordinary instance methods discovered by reserved name (`validate`,
  `beforeCreate`, `beforeUpdate`, `beforeDelete`, `afterCreate`,
  `afterUpdate`, `afterDelete`), so a concern contributes them through
  its `.members` class expression like any body member; the `.hooks`
  chain step this document reserved is not needed and is not built.
  Timestamps are columns (`Column.createdAt`/`Column.updatedAt`), which a
  concern contributes as columns.

## Invariants to preserve (acceptance gates)

1. **Rename propagation, proven via the language-service harness** with the
   concern in its OWN fixture file: concern scope ↔ host scope calls +
   `Model.scopes` refs + preload-spec refs; concern association ↔ host
   include literals + `as` selector on the target; HOST column ↔ criteria
   keys / refs / `Model.cols` as today. (These are the ergonomics this
   feature exists for; a string-keyed shortcut anywhere kills them.)
   Columns are the documented exception BY DESIGN: the concern's
   requirement key and the host's column key are independent declarations,
   so renaming one does not rename the other — instead the `.with` check
   fails loudly, listing the now-missing column. Same regime as
   hand-written type-literal preload demands (not in the rename group, but
   drift is a compile error, never silent). Pin BOTH halves: the rename
   test asserts the concern requirement is NOT reached (so a future
   machinery change that silently links or unlinks anything is noticed),
   and a type test pins the post-rename `.with` error.
2. **TS7022 pins**: probe topologies 1 and 2 become type tests
   (association-bearing concern, two hosts, polymorphic back-reference).
3. **Narrows**: a `Model.scope(..., { narrows })` concern scope narrows on
   the host; the implication check fires against the required columns.
4. **Requirement gating**: missing column and mismatched type each reject
   `.with` with their explanatory error type (probe 4's two negatives);
   the runtime name-presence throw names concern, column, and host.
5. **Runtime parity**: reflection collects concern associations; concern
   scope statics/refs/serving/preloads/`record.include` behave identically
   to host-declared ones (run a representative slice of the existing scope/
   preload suites against a concern-declared member); kysely + PGlite
   integration for a concern association.
6. **Babel transform**: association targets inside `.members` class
   expressions rewrite to dynamic-import thunks (the visitor is
   call-expression-based, so this should already hold — pin it).
7. **Collision + reserved-name errors** for scopes, both host-vs-concern
   and concern-vs-concern.
8. **Registry surfaces**: concern-declared handles carry native anchors and
   seam-checked filters like any member (main-program registration), and
   the unregistered program sees the usual error types.

## Alternatives considered

- **Merged (inherited) columns** — `.with` adding the concern's columns to
  the host's — was the first draft and types fine (probe 3), but it makes
  the model's columns block an incomplete account of the table: a schema
  reader, migration generator, or reviewer would have to chase concern
  files to know what columns exist, and two concerns could collide
  invisibly. Requirements keep the columns block authoritative; the cost
  is one explicit line per required column and the column-rename linkage
  (see gate 1), both judged worth it.
- **Zero-API baseline** (works today, probe-verified): spread columns into
  `define`, spread scopes into `.scope`, wrap `base()` in a hand-written
  mixin. Rejected as the *recommended* path: two application sites, scope
  defs don't typecheck against host relations when spread (`Relation` is
  not variance-compatible; `.with` admits them soundly because the
  requirement check guarantees the columns those defs assume), and no
  collision checking. It remains the escape hatch and the mental model.
- **Concern as one object literal** (`Model.concern({ columns, scopes,
  members })`): broke narrows inference (probe 3); chain wins.
- **Mixin-around-base as the public form** (`class Photo extends
  Taggable(define(...).base())`): sound (probe 1) but reads inside-out for
  multiple concerns and splits application across two syntactic positions;
  `.with` subsumes it.
