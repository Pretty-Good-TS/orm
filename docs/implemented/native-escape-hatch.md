# Native escape hatch: raw SQL & forwarded adapter predicates (plan)

Status: FULLY RESOLVED 2026-07-10 — everything here is built or declined by
decision. Rung 3 BUILT 2026-07-07 (see "What was built" below; moved to
`Condition.native` 2026-07-10); rung 2's core-IR form DECLINED; rung 1
(custom conditions) BUILT 2026-07-10, same day its authoring design settled
(see "Custom conditions" below); the type-level opacity brand and the
`matcher: { enabled }` setting BUILT together 2026-07-10 (see "Opacity
brand + matcher setting" below). Date: 2026-07-06. Resolves the "raw SQL escape hatch" tension
flagged in [gaps.md](../gaps.md) §4, and records the serving/opacity
semantics worked out alongside the semi-join plan and the matcher `enabled`
setting (the setting has its own section below; the final section sequences
all three, which share infrastructure).

## What was built (2026-07-07)

Rung 3 only — `Condition.native`, the forwarded-predicate passthrough
(built as `Model.native`; moved to the `Condition` namespace 2026-07-10,
see the next section) — with three deviations from the sketch below, all
deliberate:

- **No `Model.sql`, ever as a core IR kind (decision, not deferral): raw SQL
  is the ADAPTER's concept.** The kysely adapter passes its `sql` template
  tag as the callback's second parameter (`Condition.native("posts", (_eb, sql)
  => sql<SqlBool>`…`)`), so raw SQL exists exactly when the registered
  adapter provides it, dialect questions never reach core, and the IR keeps
  a single non-JSON exception instead of two escape kinds. An adapter
  without SQL simply types no such parameter. (Custom conditions — rung 1,
  the graduation path — were designed and BUILT 2026-07-10; next section.)
- **The table is a named argument, not inferred**: `Condition.native("posts",
  fn)`. (Built as `T extends Adapter.NativeTables<Orm.DefaultAdapter>`; since
  2026-12-23 `T extends string`, because listing the schema's tables inside a
  scope is circular when the schema is derived from the models. A name that
  is not the relation's table is refused at `where`, and the builder of an
  unknown table knows no columns.) The callback is typed
  `Adapter.NativeOf<Orm.DefaultAdapter, T>` (the `native` member of the
  adapter's `queryTypes`, since 2026-12-23 an interface applied to the table — kysely: `(eb: ExpressionBuilder<DB, T>, sql:
  Sql) => Expression<SqlBool>`). The sketch's `q.where(Condition.native(fn))`
  cannot type the callback: the natural home for a native predicate is a
  scope body, and a scope body cannot reference its own model class (the
  define chain precedes the class — the standing TS7022 line). The declared
  table is checked against the relation's table at `where` (a
  `NativeWhereExpr<T>` overload; the covariant phantom degrades to loose in
  generic contexts like composed filters do), and re-checked at RUNTIME by a
  walker over freshly added conditions — combinators erase the phantom, and
  subquery/exists conditions switch the scope to their own table (a native
  inside `some(...)` names the TARGET's table).
- **IR**: `{ native: fn, table }` (the one documented non-JSON exception).
  **Capability**: `nativeConditions`, a hard GATE in
  `Lower.assertCapabilities` (statement conditions + include nodes, every
  execution path, before any round trip) — kysely declares it; FakeAdapter
  doesn't. The matcher refuses evaluation with a message distinct from the
  register-an-evaluator family (no evaluator CAN be registered) and
  `supports()` reports false, so derived preload serving degrades to lazy
  and exact-match serving is untouched — the access-path matrix below holds
  at runtime as written.

**Type-level opacity brand: built 2026-07-10** (initially shipped without
it — the deliberate "serving degrade unchanged" stance, under which a
derived chain over an opaque scope typed as served but returned a lazy
promise at runtime). Landed together with the `matcher: { enabled }`
setting as planned — one exact-vs-derived split, parameterized twice; see
"Opacity brand + matcher setting" below for what was built and the
deviations.

Tests: refusal surfaces in tests/runtime/native.test.ts; execution,
composition (`filter`, `.query` anchor, `Model.or`), and the serving matrix
in tests/integration/kysely.test.ts; type pins in
tests/types/native.test-d.ts and tests/registry/unregistered.

## Custom conditions: authoring design settled (2026-07-10) — BUILT same day

Two amendments; everything below this section predates them. Built as
designed later the same day (tests: tests/runtime/custom-conditions.test.ts,
"custom conditions on real SQL" in tests/integration/kysely.test.ts, type
pins in tests/types/custom-conditions.test-d.ts plus a registry-free pin in
tests/registry/unregistered), with one discovered addition — see
`CustomWhereExpr` at the end of this section.

**The public home is a `Condition` namespace** (src/model/Condition.ts,
`import { Condition }` — the Column/Association/Preload pattern: used
directly, never forwarded through Model). `Model.native` moved to
`Condition.native` and `Model.NativeWhereExpr` became `Condition.Native<T>`
(rule: `Condition.x(...)` constructs a `Condition.X`). The namespace exists
so both escape doors share one noun — and rung 1's term of art is **custom
condition**; the earlier "named custom condition kind" is retired ("kind"
carried no meaning and read as covering built-ins).

**Rung 1's authoring design** (supersedes the "registration surface ...
design open" note and the `Matcher.Extension` evaluator channel below).
The organizing decision: split a custom condition into its
dialect-INDEPENDENT half — wire name, args type, in-memory semantics —
declared once and distributable as an adapter-free package, and its
dialect-BOUND half — the compiler — shipped as the package's adapter
subpath and mounted on the adapter. Nothing else registers anywhere:

```ts
// declare — the portable core (adapter-free; imports only the ORM)
export const withinRadius = Condition.custom("geo.withinRadius")<{
  lat: number; lng: number; km: number;
}>({
  matches: (row, { lat, lng, km }) =>
    haversine(row.lat, row.lng, lat, lng) <= km,
});
// → Condition.Custom<Args>, the typed constructor — a full citizen:
Store.where(withinRadius({ lat: 37.7, lng: -122.4, km: 5 }));

// bind — the package's adapter subpath (e.g. geo-conditions/kysely).
// CURRIED (revised at build, same day): args in, one of the adapter's
// NATIVE PREDICATES out — a custom condition is a named, portable layer
// over rung 3's anonymous form. The subpath exports a PLUGIN carrying the
// bindings (revised 2026-07-11 — bindings became a plugin facet):
export const geo = {
  name: "geo-conditions",
  conditions: [
    KyselyAdapter.Condition.custom(withinRadius, ({ lat, lng, km }) => (eb, sql) =>
      sql`earth_distance(ll_to_earth(${lat}, ${lng}), ll_to_earth(lat, lng))
          < ${km * 1000}`),
  ],
};

// mount — the consumer's one line, through the one extension entry
new KyselyAdapter<AppDatabase>(db, { plugins: [geo] });
```

- **IR**: `{ custom: "geo.withinRadius", args }` — plain JSON, so the
  portability invariant holds and `"custom" in c` is the structural
  discriminant like every other arm. In-process the constructed value ALSO
  carries a symbol-keyed reference to its definition (invisible to
  `JSON.stringify`), so the matcher needs no registration step at all:
  `supports()` and evaluation follow the reference to `matches`. Define
  it, use it — derived serving works.
- **`columns` names the args that hold a column name** (2026-10-11):
  `Condition.custom(name)<Args>({ matches, columns: ["column"] })` tells
  adapters which args are database column names of the condition's own
  table, so `filter`/`filterAs` qualify them under a join or an alias like
  a bare column leaf; every other arg stays opaque. It serves third-party
  conditions: core's json predicates, its first users, became boolean
  derivations on 2026-12-22 (json.md, grain 2), and the built-in table
  they registered in (`CustomCondition.builtins`) is gone.
- **`matches` lives at the declaration**, not in a config channel, because
  in-memory semantics are dialect-independent (only compilation is
  per-adapter) — and this makes opacity STATIC: a definition without
  `matches` returns opaque-branded expressions. The "types can't probe"
  asymmetry recorded in the opacity section below dissolves for custom
  conditions; the brand work that remains is `Condition.native` plus the
  global setting. Evaluator semantics match `OpEvaluator`: `boolean |
  undefined`, where `undefined` is SQL UNKNOWN.
- **Compiler lookup is identity-first** (the symbol reference), wire-name
  fallback only for conditions rehydrated over HTTP — where mounting on
  the far side is the deliberate trust gate (the injection-policy stance
  in "Adapter obligations" below stands).
- **Wire names are package-prefixed by convention** (`"geo.withinRadius"`).
  Two DIFFERENT definitions meeting under one name at a mount or
  rehydration point are refused loudly; re-mounting the same object
  dedupes silently. Collisions exist only at the wire — in-process
  identity is the object.
- **`Orm.configure({ matcher: { conditions: { custom: { name: fn } } } })`**
  remains as the OVERRIDE channel for definitions you don't own, not a
  registration requirement.
- **The naming rule that shaped every surface**: "custom" is an adjective
  and appears bare only where context supplies the noun —
  `Condition.custom`, and the `{ custom: ... }` arm inside a Condition.
  Everywhere else it nests under the noun
  (`KyselyAdapter.Condition.custom`; a plugin's binding list is plainly
  `conditions:` — since 2026-07-11 the noun needs no adjective at all
  there), by namespace nesting, never camelCase compounds
  (`customCondition` was considered and rejected). The nesting also makes
  the connective string greppable: `Condition.custom` appears at
  declaration and binding sites alike.

**Built with one addition the design hadn't named — `CustomWhereExpr`**
(model/Relation.ts): the constructor returns a BRANDED WhereExpr, and
`where` gained an overload for exactly that brand. A plain-WhereExpr
overload was rejected twice over: it would swallow the wrong-table check on
`NativeWhereExpr` (every native extends WhereExpr, so a mismatched table
would silently match the looser overload), and it would type-admit bare
combinator values (`Model.or(...)`) that the RUNTIME would misread as
criteria objects — those stay builder-function-only. Runtime dispatch at
`where` keys on the definition symbol, beside `nativeBrand`. Two more
build-time notes: `matches` receives the row in DB SPACE (snake_case
columns, decoded values — the same rows the matcher's operators read), and
the impostor case (a condition whose definition misses identity while
another definition holds its wire name at the adapter) is refused at
COMPILE, completing the mount-time collision check across the mount
boundary.

**Adapter side revised same day — `Adapter.Base<P>`** (the per-adapter
namespace lasted hours): every adapter hand-rolling its own
`X.Condition.{Custom,custom}`, options entry, maps, and refusal logic was
the wrong distribution of labor. The common half now lives in core as a
base class the adapter EXTENDS: `Adapter.Base<P>` carries the mounting
constructor option (originally `conditions:`; since 2026-07-11 bindings
ride the `plugins` option as a plugin facet —
[plugins.md](plugins.md) "Construction-time composition"), mount-time
validation, and
`customPredicate()` resolution (errors prefixed with the concrete class
name), and declares the required execution members abstract — so a
concrete adapter writes `extends Adapter.Base<ItsPredicate>` with no
`implements` clause, while the `Adapter` INTERFACE survives unchanged as
the structural consumer contract (test doubles and the prototype-
delegating transaction guard still satisfy it by shape; an adapter locked
into a vendor base class implements it directly and takes the machinery
compositionally). `P` — the one adapter-specific type — is the adapter's
native-predicate form, which is why the binding compile is CURRIED:
`compile(args)` yields exactly what a `Condition.native` callback is, and
kysely executes it through the same call (`this.customPredicate(c)(eb,
sql)`; for kysely `P = NativePredicate<any, any>`, the existing type).
The typed binder is the one piece that cannot be inherited (statics can't
see class type parameters), so it's a one-line static instantiation:
`static readonly Condition = Adapter.Conditions.binder<P>()` — preserving
the settled public surface `AdapterX.Condition.custom(def, fn)` with full
inline inference, packages included (no Registry involved; the
Registry-typed common binder was considered and REJECTED for exactly that
loss).

The opacity brand + `matcher: { enabled }` setting followed the same day —
next section.

## Opacity brand + matcher setting: BUILT 2026-07-10

Both halves in one piece of work, as sequenced: the exact-vs-derived split
implemented ONCE and parameterized twice (per-scope via the brand, globally
via the setting). The design below ("Opacity: the shared machinery", "The
matcher setting") was built as written; deviations and discoveries:

- **The mark rides `N`, not a new Relation parameter.** `where`'s opaque
  overloads intersect `Scope.OpaqueN` (a required-key phantom) into the
  narrowing accumulator — the one channel every relation-returning method
  already threads — so no return type in Relation.ts changed shape.
  `Scope.OpaqueOf<D>` reads it back off a scope body exactly like
  `BodyNarrow`, but is never gated on tagging (soundness cannot be
  opt-in); relation scope calls intersect `Scope.OpaqueNOf<Scopes[K]>` so
  composition marks the composing body transitively. `Ref`/`Call` carry an
  `O` parameter beside `n`, DNF entries and handle chains inherit it as an
  `opaque` field — the channel `narrows` rides, as designed.
- **Conditionals, never overload choice, wherever a BUILDER's return
  decides opacity.** The first cut used an opaque-build `where` overload —
  and the documented scope-body pattern `(s: any) => s.items.some()`
  matched it (`any` satisfies any overload), spuriously marking every
  such scope. The build form is now ONE generic signature whose result is
  conditional on `R` (`BuildOpaqueN<R>`): a genuine opaque return marks;
  an `any` return distributes the conditional to a union whose key set
  drops the mark — degrade to TRANSPARENT, the runtime probe stays the
  source of truth. The same shape covers `some`/`none`/`every` (both the
  nested-builder and the scope-expression filter forms) and
  `Model.or`/`and`/`not` over values (`CombinedWhere<Cs>`, tuple-walked).
- **`ChainServed` split**: exact arm = `Scope.ExactServed` (the branch's
  DNF is a SINGLE and-set set-equal to the chain — an OR-loaded branch has
  no exact arm; its rows are the union); derived arm = subset rule gated
  by `DerivedOk` (every chain entry transparent AND the setting on). For
  all-transparent scopes under the default setting this is provably
  today's behavior (exact ∨ subset ≡ subset), which is why the existing
  suite doubled as the regression pin. The aggregate FOLD arm rides the
  same gate — runtime folds go through `resolveServed`.
- **The serves phantom grew a second contravariant channel** `X =
  ExactSpace<DNF>`: one computation plays both roles — the demand's
  "must be served exactly" (single and-set containing an opaque entry, or
  every single and-set when the setting is off) and the source's "can
  serve exactly" (any single and-set load); full-set and OR-loaded
  branches contribute `never`. **The encoding is deliberately FLAT** —
  `{ branch: BranchObject<S>; size: S["length"] }`, where width subtyping
  plus the invariant size literal computes set equality. The first
  encoding (the sketch's "invariant-position trick", the branch object
  nested inside a function type) silently FAILED: inside an already-deep
  record comparison it tripped TS's recursion limiter, which assumes true
  and caches — the exact silent-unsoundness failure mode this doc warned
  about, caught because the width-poisoning type test refused to fail.
  Discovered 2026-07-11 (adding the order-free demand pin): the alias must
  be parameterized by the FOLDED forms (`ExactBranch<BranchObject<S>,
  S["length"]>`), never the raw and-set tuple — TS compares two
  instantiations of one alias by inferred variance on the type ARGUMENTS,
  so a tuple parameter made set equality order-SENSITIVE (`and(weird,
  cards)` refused a `Model.And<[cards, weird]>` demand positionally, before
  the order-free intersection was ever expanded; runtime `setEqual` and the
  chain-level `ExactServed` were always order-free). Spurious-refusal
  direction, so it degraded sound — but it contradicted the set semantics
  the runtime pins promise.
- **Custom conditions**: `Condition.Custom<Args, Opaque extends boolean =
  false>`; the declaring function is OVERLOADED on the presence of
  `matches` (a conditional over an inferred definition type cannot work —
  the documented call supplies `Args` explicitly, which turns off
  inference for the rest).
- **The setting**: `Orm.Settings` / `Orm.MatcherServingEnabled` read the
  Registry `settings` channel with a `true` default; the `configure`
  field is typed as the registered literal (the coherence check as
  designed — the main suite's runtime tests bypass it with a cast and say
  so); core's internal read widens to plain boolean. The runtime guard
  sits in `resolveServed` after the exact-identity return, before the
  derived path.
- **Accepted unclosed routes** (types read transparent, runtime still
  degrades correctly — all in the sound-until-served direction and loose
  by the same precedent as the native table phantom): an opaque scope
  call nested inside a COMBINATOR expression used as an exists filter
  (structural erasure); an opaque build inside a PATH-AGGREGATE filter
  (`refs.assoc.count(filter)` — threading `ScalarRef` was judged not
  worth its surface); and the pre-existing adapter-DEPENDENT case
  (subquery conditions on a matcher without the `tables` hook), which no
  static brand can see.

Tests: the access-path matrix as type pins plus brand propagation in
tests/types/opacity.test-d.ts; runtime flag behavior in
tests/runtime/matcher-enabled.test.ts; the flipped-loadedness program in
tests/registry/settings (the third Registry fixture); poisoning-order
fixtures re-run, typecheck time unchanged.

The problem: every comparison ORM has a way to say something the query
language can't. Ours can't bolt one on naively — two invariants stand in
the way:

1. **The IR is plain JSON** (HTTP adapter portability).
2. **Matcher ↔ SQL parity**: identical IR selects identical rows in memory
   and in the database.

Raw SQL breaks parity by construction (nothing can evaluate an arbitrary
fragment in memory), and a forwarded adapter callback breaks JSON by
construction (it's a function). The design below doesn't pretend
otherwise; it **restates both invariants** so they stay checkable:

> Every condition is either matcher-evaluable or explicitly **opaque**,
> and opaque conditions never reach the matcher — derived serving degrades
> to a database query instead.
>
> Every condition is either JSON-portable or explicitly **non-portable**,
> and a non-portable condition is refused loudly by any adapter that
> cannot host it in-process.

## The ladder: three ways in

Ordered by preference; the API should make the healthier forms the
easier ones.

### 1. Custom conditions (portable, full citizen)

(Original sketch — the settled authoring design is the "Custom conditions"
section above: `Condition.custom` declaration with `matches`, the IR
discriminant is `custom` not `kind`, and the evaluator no longer rides
`Matcher.Extension`.)

```ts
// IR — plain JSON, HTTP-portable:
{ kind: "withinRadius", args: { lat, lng, km } }
```

- Declared once; each adapter registers a **compiler** for the kind
  (kysely: an `(eb, args) => Expression<SqlBool>` factory; HTTP: forwards
  the JSON and lets the far side compile).
- Optionally registers a **matcher evaluator** (the existing
  `Matcher.Extension` mechanism, `Orm.configure({ matcher })` /
  `adapter.matcher`) — with one, the kind is *not opaque at all*: derived
  preload serving, subset filtering, everything works.
- This is the shape gaps.md §4 anticipated ("custom Condition kinds plus
  adapter-side extensions"). Anonymous escape hatches below are for
  one-offs; anything used twice should graduate to a named kind.

### 2. Raw SQL fragments (JSON-portable, dialect-bound, opaque)

```ts
// authoring — tagged template, values become bound params:
byFts: (q) => (needle: string) =>
  q.where(Model.sql`search_vector @@ plainto_tsquery(${needle})`)

// IR — still JSON:
{ sql: "search_vector @@ plainto_tsquery(?)", params: [needle] }
```

- Serializable, so it *travels* over HTTP — but it's dialect-bound and
  semantically opaque. Portable between adapters sharing the dialect;
  meaningless to the matcher and to non-SQL adapters (FakeAdapter throws
  its existing "register an evaluator"-style error at evaluation time).
- Always **opaque** (brand below). Never silently approximated.
- Placeholder style / interpolation rules are an implementation detail of
  the tagged template; the IR carries positional params.

### 3. Forwarded native predicates (in-process only, opaque, non-portable)

```ts
// authoring — the adapter's own expression builder, typed through the
// Registry (same phantom channel as `.query`/`.filter`):
heavy: (q) =>
  q.where(Condition.native((eb) => eb("charges_count", ">", eb.ref("failed_count"))))

// IR — carries a FUNCTION; explicitly non-portable:
{ native: (eb) => ... }
```

- The mirror image of `relation.filter`: `.filter` exports model
  predicates INTO hand-written native queries; `native()` imports native
  predicates INTO model queries. The callback parameter is typed via the
  registered adapter's `queryTypes` entry for the model's table — the
  same projection that types `TableFilter`, so autocomplete works and an
  unregistered program gets the explanatory error type.
- **Seam line**: the callback lives in DB space (snake-case columns,
  kysely's checking), like the `.query` anchors — deliberately on the
  UNCHECKED side of the model↔schema seam. The checked surfaces remain
  the ones whose conditions travel from model space.
- **Non-portable**: `JSON.stringify` of a query containing it must not
  happen — a serializing adapter (HTTP) throws a descriptive error before
  sending. In-process adapters (kysely) compile it by calling it.
- Always **opaque**.

## Opacity: the shared machinery

One mechanism serves all three (kinds 2 and 3 always; kind 1 only when no
evaluator is registered). Both halves must move together or loadedness
types lie.

### Runtime

- `Matcher.supports(condition): boolean` — a probe alongside
  `evaluate/evaluateAll`, true iff every reachable op/kind has a
  registered evaluator. Direct evaluation of an unsupported condition
  keeps today's loud error.
- `resolveServed`'s **derived** path probes first and returns
  `not-served` instead of throwing — the access quietly becomes a lazy
  database query. Property access on a handle must never crash over
  evaluability.
- The **exact-match** path is untouched and needs no probe: it serves by
  scope identity (`Scope.setEqual` on name + literal args), never by
  evaluation. This is the existing invariant ("even a scope with
  in-memory-unevaluable conditions serves its own exact path") doing
  exactly the job it was built for: the database already filtered the
  branch; identity proves the demand is the same set.

Access-path matrix for a scope `weird` containing an opaque condition:

| loaded branch | access | served? |
|---|---|---|
| `{ pms: {} }` (full set) | `u.pms` | yes (no matcher) |
| `{ pms: {} }` | `u.pms.weird()` | **no → lazy query** (was: throw) |
| `{ pms: PM.weird() }` | `u.pms.weird()` | yes (identity, no matcher) |
| `{ pms: PM.weird() }` | `u.pms` | no → lazy (existing rule) |
| `{ pms: PM.weird() }` | `u.pms.weird().cards()` | **no → lazy query** |

### Type level

The types currently assume every chain is evaluable (`ChainServed<"all",
Chain>` is unconditionally true) — sound today because the where-builder
only emits the closed op set. Opaque conditions need a brand that flows:

- `Condition.native` (and, statically, `matches`-less custom conditions —
  see the settled design above; `Model.sql` was declined) returns a
  `WhereExpr` variant carrying an `opaque` phantom flag.
- A scope whose body uses one carries the flag in its `exprBrand`
  metadata; DNF entries inherit it (same channel `narrows` rides).
- `ChainServed` and `Scope.Served` split by path, mirroring the runtime:
  - **exact** match: opaqueness irrelevant (identity serving);
  - **derived** match: requires every entry of the requested chain
    non-opaque (the runtime matcher-filters by the chain's FULL
    conditions, so one opaque entry poisons the whole derived path).
- The record-level `ServesSpace` phantom needs opaque branch entries to
  poison width-subtyping (only an identical branch object may satisfy the
  demand). Encoding TBD — likely the invariant-position trick over whole
  branch objects rather than per-key args. **Recursion budget caution**:
  any change to the serves-phantom encoding must re-run the
  poisoning-order fixtures and watch typecheck time (a comparison that
  trips TS's limiter is assumed true and cached — the silent-unsoundness
  failure mode).

Asymmetry worth recording: the runtime needs no per-DNF opaque flags
(`supports()` probes the actual conditions); only the types need the
brand, because types can't probe.

### Scope identity survives

Opaque bodies don't disturb preload-serving identity: `chainKey` /
`exprEqual` compare scope NAME + LITERAL ARGS, never bodies. Raw/native
expressions live in scope bodies; scope args remain plain values gated by
the existing `LiteralArgs` machinery. Nothing new to build — but it's the
reason exact-match serving of opaque scopes is sound, so pin it in tests.

## Adapter obligations

- **KyselyAdapter**: `compile` gains a `custom` case — identity-first
  lookup of the mounted binding (wire-name fallback for rehydrated
  conditions); an unmounted custom condition keeps the loud unknown error.
  (`native` shipped 2026-07-07; a separate `sql` case was declined with
  `Model.sql`.) Registration surface settled 2026-07-10:
  `KyselyAdapter.Condition.custom(def, fn)` bindings, mounted at
  construction (since 2026-07-11 through the `plugins` option, as a
  plugin's `conditions` facet).
- **FakeAdapter / matcher-backed adapters**: custom conditions work iff
  the definition carries `matches` (tests should pin derived serving
  restored by it, and degrade-to-lazy without it). `native` throws
  descriptively at evaluation.
- **HTTP adapter (future)**: custom conditions travel as JSON; `native`
  is refused at serialization with an error naming the scope to fix.
  Mounting on the far side is the trust gate — the server-side executor
  accepts only custom conditions whose definitions it has (arbitrary
  client SQL never travels: that rung was declined; note this in the
  HTTP adapter's plan when it exists).

## The matcher setting: `matcher: { enabled: boolean }`

A global switch over the matcher's one IMPLICIT use — derived preload
serving — for teams that want "never serve a subset the database didn't
literally return" (auditability, or matcher-semantics distrust). Disabled,
only exact-match and full-set-bare accesses serve; every derived chain
goes back to the database. Two config channels, because loadedness is
encoded in both layers:

- **Runtime**: `Orm.configure({ matcher: { enabled: false } })` — the
  flag joins the EXISTING `matcher` config object, which already carries
  `ops` evaluator extensions (resolution layers unchanged: defaults ←
  adapter.matcher ← app config). Default `true`, today's behavior. One
  guard in `resolveServed` before the derived matcher-filter path — the
  exact-match and bare paths never used the matcher and stay untouched.
  Explicit/internal uses are NOT governed by the flag: FakeAdapter builds
  its own Matcher instance for query evaluation, and registered `ops`
  still resolve — `enabled` gates core's implicit serving use only.
- **Type**: the Registry grows a `settings` channel — the second use of
  the declaration-merge pattern after the adapter, and the natural home
  for any future type-affecting setting:

  ```ts
  declare module "@pretty-good/orm" {
    interface Registry { settings: { matcher: { enabled: false } } }
  }
  ```

  Looked up with a default (`Registry extends { settings: infer S } ?
  ... : true`). The gate points are the same two the opaque brand uses —
  `ChainServed` and `Scope.Served`/`ServesSpace` — which is why the
  exact-vs-derived split gets implemented ONCE and parameterized twice:
  the opaque brand disables derived serving per-scope; the setting
  disables it globally.

**Coherence** (the trap): the two channels are declared in different
places and can disagree. Types-lazier-than-runtime is sound (you await
something that was actually sync); runtime-lazier-than-types crashes
(type says loaded array, runtime hands back a lazy proxy). The tie is the
adapter registration's own trick — check the promise where it is made:
`Orm.configure`'s `matcher.enabled` field is TYPED as the
Registry-declared literal, so a runtime value contradicting the
registered type is a compile error at the single configure site.

**Decisions taken** (flag on implementation if revisited):

- Exact-match serving stays ON when disabled — it serves by scope
  identity, never by evaluation, so it carries zero divergence risk; the
  flag disables *derived* serving only. (A stricter "only plain full-set
  includes serve" stance would be a separate future setting, not an
  overload of this boolean.)
- Global-only granularity. Per-model/per-branch settings would multiply
  the phantom machinery for little gain; declined.

**Testing wrinkle**: a Registry augmentation is global to a TS program,
so exact-mode TYPE behavior needs a second isolated tsc fixture program
(the tests/registry pattern: own tsconfig with `exclude: []`, an app.ts
asserting flipped loadedness — derived chains typed as promises, exact
accesses still synchronous). Runtime tests live in the main suite (config
is per-test swappable).

## Deliberately not doing

- No raw SQL in ORDER BY / projections / includes — conditions only.
  (Order/projection escape hatches belong to the gaps.md §4 projection
  work — built 2026-07-11: [projection.md](projection.md) — not here.)
- No auto-parsing of fragments to recover evaluability. Opaque means
  opaque.
- No implicit client-side fallback that *evaluates* something else — the
  EF-Core-3 lesson (they removed silent client evaluation): degrade means
  "run the real query in the database", never "approximate in memory".

## Shared infrastructure & sequencing

Four work items touch the same seams; build order mattered (items 1–2
BUILT, and rung 3 shipped ahead of rung 1 — the reverse of the plan below,
which is preserved as written):

1. **`Matcher.supports` + degrade-to-lazy** — BUILT (small, from the
   semi-join plan): prerequisite for everything above and for the subquery
   condition kind. Shipped alone safely — pure infrastructure.
2. **Semi-join / exists condition kind** — BUILT (separate plan, discussed
   2026-07-06): `{ column, op: "in", subquery: { model, table, select,
   conditions } }` — uncorrelated by design (composes with `filterAs`
   aliasing untouched; Postgres plans it as a hashed semi-join).
   Delivers association-exists filters (`u.paymentMethods.some(...)`,
   `.none()`) with routing reused from handles (hasForeignKey/polymorphicRouting/
   through hops). First core-emitted condition needing `supports()`.
3. **This escape hatch**: `Condition.native` BUILT 2026-07-07; `Model.sql`
   DECLINED; custom conditions designed and BUILT 2026-07-10 (section
   above).
4. **`matcher: { enabled }` setting** — BUILT 2026-07-10 together with the
   opacity brand, as this item prescribed: the same exact-vs-derived
   split, implemented once, parameterized twice (per-scope via the opaque
   brand, globally via the setting). See "Opacity brand + matcher
   setting" above.

Testing obligations — the custom-conditions build (2026-07-10) covered its
share: derived serving restored by `matches` and degrade-to-lazy without it
(runtime suite); wire-name collision refusal at mount AND at compile
(integration suite); FakeAdapter rejection errors (HTTP's await that
adapter); type pins for the new authoring surfaces. The brand work
(2026-07-10, same day) closed the rest: the parity matrix as TYPE tests
and static-opacity pins (tests/types/opacity.test-d.ts), the flipped
setting as its own tsc program (tests/registry/settings), and the
poisoning-order fixture re-run after the serves-phantom change — which
CAUGHT the first exact-channel encoding assuming-true under the recursion
limiter (the build section above).
