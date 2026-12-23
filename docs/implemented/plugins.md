# Adapter plugins: the statement-middleware seam

Status: BUILT 2026-07-09 (same day as the design). The general extension
seam for adapters, and the resolution of the `subqueryConditions`
plan-picking asymmetry recorded in
[correlated-subqueries.md](correlated-subqueries.md). Implementation
record: implementation-plan.md "Adapter plugins" (2026-07-09).

## First principles: mounting is the declaration

Two observations forced the shape:

1. **Client-side plans are adapter responsibility, not core behavior.**
   Core lowering (the pre-2026-07-09 `Lower`) made every bundle carry a
   plan most adapters never use, and made `subqueryConditions` the one
   capability that PICKED a plan while every other flag GATED. The
   asymmetry was documented apologetically from birth.
2. **A general "plugin interface" must not become internals-as-API.** A
   bag of named hooks into materialization/decode/serving would freeze
   every internal seam it touches. There is exactly one boundary that is
   already public, stable, and semantically complete: the statement — the
   IR is a wire protocol.

So the seam is **statement middleware on the adapter**:

```ts
class SimpleRestAdapter extends Adapter.Base<never> {
  constructor(options?: Adapter.Base.Options<never>) {
    super(options, [lowerUncorrelatedSubqueries()]); // the DEFAULT set
  }
}

// consumers compose at construction — outermost, wrapping the defaults:
new SimpleRestAdapter({ plugins: [tracing()] });
```

(As designed 2026-07-09 the stack was a bare `readonly plugins` member;
construction-time composition — defaults + the consumer's `plugins`
option — arrived 2026-07-11, section below.)

`Adapter.Plugin = { name, capabilities?, conditions?, derivations?, definitions?, execute? }`.
`execute(request, next, context)` receives a reified `Adapter.Request`
(select / count / group / insert / update / delete, results typed per
kind; `insert` and `update` carry `returning`, and their result is rows
when it is set and a count otherwise, keyed on the request, so an author
writes one method per kind), may
transform the request, short-circuit (return without calling `next`),
observe, or retry. `next(request)` is an `Orm.EffectPromise`: a
promise-style plugin awaits it, an Effect-style plugin yields it.
`context` carries `adapter`, `run` (full-stack re-entry, the same dual
value) and `signal` (the statement's interruption signal). The return is
an `Adapter.Outcome`: a promise, or an Effect failing with the adapter's
failure type. Plugins wrap **outermost-first**; core drives every portable
statement through the stack (`Execute`), so a plugin cannot be applied to
`select` but forgotten on `update`. `context.run` re-enters the FULL
stack — a plugin's inner round trips are first-class requests that outer
plugins observe. A transforming plugin carries the standing parity
obligation: identical IR selects the same rows through it as everywhere
else.

Classification (effect.md "Errors"): a rejection from a promise-style
plugin goes through the adapter's `classifyError` into the typed failure
channel; an Effect-style plugin fails with the typed error directly. IR a
plugin cannot run is refused by throwing `Adapter.Refusal`, which stays a
defect (never classified), as a gate refusal does.

## Capabilities are gates only

The organizing principle after this change:

- **A capability names IR with NO client-side plan** (`exists` — truth
  varies per outer row; `native` — a function for one adapter's builder;
  `scalar` — value varies per outer row). Absent, core refuses up front
  with an error naming the flag. Nothing else is a flag.
- **Anything with a client-side plan is a plugin**, and mounting it IS
  the declaration — there is no boolean to keep in sync. Hence
  `subqueryConditions` is DELETED, not relocated: an adapter compiles
  subqueries inline, or mounts `lowerUncorrelatedSubqueries()`, or throws.
- **Plugins may contribute capabilities** (`Adapter.effectiveCapabilities`
  = adapter ∪ contributions, additive only — a plugin can claim what it
  implements, never mask what the adapter has). This is how a
  capability's CURE ships when one is eventually built: the
  hydrate-and-filter correlated fallback, if ever needed, mounts on the
  limited adapter, contributes `correlatedSubqueries`, and intercepts
  exists-carrying statements (correlated-subqueries.md keeps its sizing
  and caveats).
- The **Adapter IR contract** replaces the safety the plan-picking flag
  provided: execute every condition kind you receive or THROW — never
  skip one. Required regardless: the IR grows, and silently dropping an
  unrecognized condition mis-selects rows.

## What belongs in a plugin (the admission test, 2026-08-01)

The section above says what a capability is. This says when a concern
should leave core at all. Recorded because the question gets asked again
every time the extension point looks tempting, and because the test
disqualifies more than it admits.

1. **A translation or a cure, not a semantic core.** Path emission is a
   translation; `translate-driver-dates` is one by name. Temporal
   comparison and column naming are semantics, and they stay in core.
2. **Absence must be inert or loud, never silent.** Three states, in
   descending order of safety. Inert is the strongest, and `lower-scopes`
   is the worked case: it contributes no capability and says why it can,
   "an annexed group executes identically everywhere; arms are wire-only"
   (lower-scopes.ts:231), so the equivalent row filter is always on the IR
   and dropping the plugin changes no result. Loud is the acceptable
   fallback: a missing derivation binding is refused by name, and a
   missing lowering plugin leaves a capability undeclared, which core
   refuses up front. Silent disqualifies outright.
3. **A second implementation is plausible — another adapter, not another
   dialect.** json path extraction varies across Postgres, MySQL, and
   SQLite, but that variation lives inside one kysely binding and is
   internal to it. The extension point exists because an HTTP or
   non-kysely adapter would bind the same derivation differently.

Clause 2 does the real work. It admits the derived-value bindings
([derived-values.md](derived-values.md)) and it is what keeps
outbound value encoding in core (the builders encode at the door) rather
than in a plugin mirroring `translate-driver-dates` in reverse. The three
failure modes that decide
that one are worked through in
[custom-columns.md](custom-columns.md).

## Raw vs. effective: the native-anchor rule

Capabilities now have two consumers with different reach, and they must
not be conflated:

- **Statement execution** goes through the stack → gates consult
  *effective* capabilities.
- **Native surfaces** (`query`, `filter`) execute later, in the app's
  hands, outside statement dispatch → **no plugin ever sees them**. The
  through anchor's pre-applied `id IN (<join table>)` subquery therefore
  reaches `adapter.query` INLINE, and the old `subqueryConditions` check
  there folded into `query`'s own contract: exposing the native anchor
  means accepting the full condition IR; an adapter whose native surface
  can't compile a subquery must not expose one. (Pinned in
  through.test.ts: a mounted lower-uncorrelated-subqueries plugin does not intercept the
  anchor.)

## Construction-time composition & the conditions facet (2026-07-11)

Two revisions, one principle: **the plugin is the single extension
primitive**, and the constructor's `plugins` option is its single mount
point.

- **An implementation's plugins are just the DEFAULT set.** `Adapter.Base`
  takes them as the second `super` argument; the consumer's `plugins`
  option (array form) mounts OUTERMOST, wrapping them — observability an
  app adds sees everything (original statements and, via `context.run`
  re-entry, every inner round trip), while the cures an adapter ships
  with stay closest to it. The array form is APPEND-ONLY: defaults are
  part of the adapter's contract (a REST adapter without its lowering
  plugin is broken, not configured). Surgery takes the option's FUNCTION
  form — `plugins: (defaults) => [...]` receives the default set and
  returns the ENTIRE stack (drop, reorder, wrap) — deliberately explicit
  about taking over that contract; binding collection and capability
  contributions follow whatever it returns.
- **Custom-condition bindings are a plugin facet** (`Plugin.conditions`),
  the second declarative facet after `capabilities`: mounting the plugin
  IS the mount; `Adapter.Base` collects bindings from the composed stack
  at construction with the same validation as before (cross-plugin
  wire-name collisions are refused naming BOTH plugins; identical bindings
  dedupe, plugin-spanning too). The former `conditions: { custom: [...] }`
  constructor entry is DELETED — a distributable condition package's
  adapter subpath now exports a plugin
  (`{ name: "geo", conditions: [binding, ...] }`), and an app's mount list
  reads uniformly: middleware, cures, capability claims, and bindings all
  arrive through one entry.
- **`Plugin<P = any>`**: the type is generic over the adapter's
  native-predicate form only for the `conditions` entry. The `any` default
  keeps plain middleware (`Adapter.Plugin`, e.g.
  `lowerUncorrelatedSubqueries()`) mountable on any adapter, while a
  binding compiled for one adapter's builder is refused where a
  constructor typed to a different `P` meets it (both sides concrete →
  structural mismatch). Type safety for bindings themselves lives at the
  binder (`YourAdapter.Condition.custom`), as before.
- Bindings on a plugin mounted on a NON-compiling adapter are inert by
  construction (there is nothing to compile to — FakeAdapter evaluates
  custom conditions through their definitions' `matches` instead); the
  facet is consumed by `Adapter.Base`'s mount walk.
- **Derivation bindings are the third declarative facet**
  (`Plugin.derivations`, 2026-10-10): the same mount walk, the same
  wire-name collision refusal naming both plugins, the same identity-first
  resolution with a by-name fallback for nodes rehydrated from JSON. The
  type is `Plugin<P = any, E = P>`, where `E` is the adapter's expression
  form (kysely: `NativeExpression`), and the binder is
  `YourAdapter.Derivation.define(definition, (args, kind) => (of) => expr)`
  (since derived-values slice 2 the compile receives the node's output
  kind beside the args, for an output applied at the use). Client-side
  plugins evaluate a derived operand over a fetched row through one seam,
  `Lower.operandOver(adapter, operand, row, table)`, after
  `Lower.assertEvaluable` has refused an opaque derivation by name before
  any round trip.
  Core's own derivations ride the same facet: the kysely adapter mounts
  `coreDerivations(dialect)` (`orm.derivations`: `among`) and
  `coreJson(dialect)` (`orm.json`: Postgres bindings for `at`,
  `contains`, `has`) as its default set, so the function form of
  `plugins` can drop them and then owns the refusal. See
  docs/implemented/derived-values.md, "As built, slice 1", and json.md,
  "As built, slice 2".
- **`Plugin.definitions` (2026-12-22) lists derivation definitions with
  no SQL**, for an adapter that compiles nothing itself: an in-memory one,
  or an HTTP one that serves preloads from loaded records. The matcher
  finds mounted definitions by wire name, whether they came from this
  facet or from a binding. `arrays()` from
  `@pretty-good/orm/plugins/arrays` is the first user; on Postgres the
  kysely adapter mounts `postgresArrays()` (`orm.arrays`) in its default
  set, with the SQL and the `arrayColumns` capability. `time()` from
  `@pretty-good/orm/plugins/time` and `postgresTime()` (`orm.time`,
  capability `timeDerivations`) are the same pair for `Time.startOf`
  (2026-12-23). An adapter class
  declares what its default plugins contribute to the types under
  `Adapter.contributes`, and an app that mounts such a plugin itself
  registers `& Adapter.Contributes<{ ... }>`. See
  [array-columns.md](../partially-implemented/array-columns.md).

### Mounting lists compose by flattening (2026-07-11, later)

The Vite `PluginOption` shape, adopted verbatim minus what doesn't map
(below): a `plugins` MOUNTING list accepts, per entry, a plugin, a
nested readonly list, or `false`/`null`/`undefined`
(`Adapter.PluginEntry`). Nested lists are PRESETS — one factory
returning a whole stack slice composes as one entry, its plugins
mounting adjacently in its own order — and falsy entries are
conditionals (`options.debug && tracing()`). Flattening is depth-first
and order-preserving (`Adapter.flattenPlugins`), applied at the
mounting boundary: both `Adapter.Base` channels (the option, the
defaults `super` argument) and FakeAdapter's structural option. The
RESOLVED `Adapter.plugins` member stays a flat `readonly Plugin[]` —
statement dispatch, the capability fold, and the binding mount walk
never see nesting — and the function form still receives FLAT defaults,
so surgery code indexes and filters plainly. Array-form append-only
semantics are unchanged.

The rest of Vite's composition vocabulary, surveyed and DECLINED:

- **Promise entries** (Vite awaits async plugins at config resolution) —
  adapter construction is synchronous, and an async mounting surface
  would infect every construction site; a plugin needing async setup
  does it lazily on first `execute` (the code-split-targets precedent:
  settle on first use).
- **`apply: 'serve' | 'build' | (config, env) => boolean`** — the two
  things it forks on both already have homes: mount-site conditionals
  are the falsy entry, per-request conditionality lives inside
  `execute` (`request.kind`). There is no mode axis; the adapter
  instance IS the mode.
- **`enforce: 'pre' | 'post'` / Rollup hook `order`** — framework-sorted
  priority buckets are exactly the duplicate-hook arbitration this doc
  already refuses ("Explicitly not building"). The standing mount-order
  contracts (the scalar cure OUTERMOST of lower-projection) stay
  documentation; if misordering ever becomes a real bug source, the
  house-flavored tool is a mount-time VALIDATION — a plugin declaring a
  constraint and `Adapter.Base` REFUSING a bad stack, loudly — never
  silent reordering.
- **`api` (inter-plugin communication)** — falls out structurally: a
  plugin already reaches its siblings through `context.adapter.plugins`
  (by name), no machinery needed.
- **`config`/`configResolved`** — the declarative facets
  (`capabilities`, `conditions`) are this, already built.
- **Per-environment plugin instances** (Vite 6 environments;
  `worker.plugins` as a factory) — per-adapter mounting is the
  analogue, already the model. One recorded caveat from Vite's lesson
  (fresh instances per parallel pipeline): kysely's `transaction`
  constructs the tx adapter from the SAME options object, so plugin
  instances are shared across outer and tx adapters — fine while
  plugins are stateless (all of ours are); a stateful plugin would need
  the options function form to mint fresh instances, or per-request
  state keyed off the request.

## The lower-uncorrelated-subqueries plugin (worked v1)

`@pretty-good/orm/plugins/lower-uncorrelated-subqueries`, its own subpath export and build entry — in no
bundle that doesn't mount it. Behavior relocated from core verbatim
(both plans select identical rows; the isomorphism tests moved with it):

- Walkers descend or/and/not and INTO exists nodes (a nested
  uncorrelated subquery lowers in place; the exists itself passes
  through — it gates instead). They grew the scalar-arm branch with
  [scalar.md](scalar.md), and the projection descent with
  [projection.md](projection.md) — a subquery nested in a scalar
  projection entry's filter lowers in place too.
- The inner select goes through `context.run` un-pre-lowered: stack
  re-entry lowers nested subqueries recursively, innermost-first by
  construction, and outer plugins (tracing) see each round trip.
- Known-empty short-circuit: a lowered top-level `in []` skips the round
  trip and returns the statement's empty value (`[]` / 0) — NEVER for
  `group`, whose zero-key contract requires the adapter's single
  empty-input row.

## Planned plugins (sized 2026-07-10; scalar cure BUILT 2026-07-11)

The cures for the two per-outer-row gates, recorded so the fallback is
NOT built monolithically when a limited backend materializes — the two
flags have different best plans. A shared constraint first: capability
contributions are BOOLEAN and gates are per-flag, so contributing a flag
opens the gate for EVERY shape it covers — a partial cure must intercept
the shapes it cannot execute and THROW its own loud error (the Adapter IR
contract: execute or throw, never skip), or they reach an adapter that
gated them away for a reason. Per-statement-kind policy (e.g. refuse
`updateAll` rather than accept a race) is likewise plugin configuration,
not an interface split: `Adapter.Request` already reifies the kind.
Inserts run through the onion like every statement (2026-10-22,
[writes.md](writes.md) §10): every shipped plugin dispatches on
`request.kind` and passes the kinds it does not handle through, which
the build pins, and `Query.Insert.onConflict` rides the statement for a
plugin to see (the `conflictTargets` dialect capability gates the
target at the type level).
Surfacing these gates at COMPILE time — including how a curing plugin's
contribution becomes type-visible (literal-typed factories folded from a
tuple-typed `plugins` member) — is its own design:
[typed-capabilities.md](../designing/typed-capabilities.md).

*(Update 2026-07-12: the forwarded-scopes trio shipped —
[forwarded-scopes.md](forwarded-scopes.md) — and
`@pretty-good/orm/plugins/forward-scopes` is the second live example of the
partial-cure rule: it contributes `nativeConditions`, CURES natives
inside annexed scope groups by swapping the group for its by-name arm
(the function never travels), and intercept-and-throws what it cannot
cure — a bare native outside any scope, or a native-carrying group
whose args fail serialization.)*

*(Update 2026-07-11: lower-scalar-aggregates no longer waits for a
limited backend — it ships WITH the projection build as the
composition demonstration ([projection.md](projection.md)
"Capabilities and the two plugins": v1 scope, the capability-stripped
fixture adapter, and the mount-order contract — the cure mounts
OUTERMOST of the projection plugin and owns `distinct` itself). The
hydrate-and-filter fallback remains unscheduled.)*

*(Update 2026-07-11, later: BUILT, same day — BOTH projection plugins
shipped: `@pretty-good/orm/plugins/lower-projection` (the column-only cure: strip the
field, SELECT \*, map by index, dedupe raw tuples for `distinct`; scalar
entries backstop-throw — the partial-cure rule below, live) and
`@pretty-good/orm/plugins/lower-scalar-aggregates` (the bullet's v1, the first real
capability-CONTRIBUTING plugin — it declares `scalarSubqueries`). Two
refusal shapes landed beyond the sizing: a scalar under NOT — the
spliced in-list is two-valued, and NOT of UNKNOWN ≠ NOT of FALSE; under
and/or the two select identically, so those splice — and a scalar
nested inside a subquery/exists filter (correlated to that filter's own
scope). The distinct hoist also hoists limit/offset (SQL bounds AFTER
distinct). Record: [projection.md](projection.md)'s status header.)*

*(Update 2026-10-13: `@pretty-good/orm/plugins/lower-composite-comparisons` shipped
with custom-columns slice 2 ([custom-columns.md](custom-columns.md) "As
built, slice 2"): the cure for the `compositeComparisons` gate, a
row-value comparison rewritten as its or-tree, equivalent under
three-valued logic and pinned row by row against the native arm on the
same null table. It contributes the capability; the kysely adapter
declares it natively on all three dialects, so the plugin serves
hand-written adapters. The same slice added `Query.Condition.operands`
and `withOperands`, the one way a walker reaches a condition's operands:
every plugin walker here reads them now, so a new arm with operands never
needs a plugin patch.)*

*(Update 2026-10-14: the annotation arm
([annotations.md](annotations.md), `Select.annotations` and the same list
on plain include nodes, `$a:<index>` aliases) reached every plugin here.
The four synchronous rewriting plugins call one walk,
`Query.Annotations.mapScalarConditions`; lower-uncorrelated-subqueries has
its async twin; lower-projection strips the field at every level,
evaluates column-rooted entries client-side and refuses scalar entries by
name; lower-scalar-aggregates decorrelates ROOT scalar entries through one
group round trip per entry and refuses nested ones with its include-node
refusal (v1); translate-driver-dates converts the aliases by the entry's
kind at every level. An adapter that returns rows without the aliases is
also caught on the decode side (`Relation.annotationValue`).)*

*(Update 2026-10-17: `@pretty-good/orm/plugins/lower-includes` shipped, the
reference include plan as statement middleware
([include-execution.md](include-execution.md) "The reference plan as a
plugin"). It passes the admission test on all three clauses: a cure (an
include node is IR an adapter may not be able to execute; the plan
lowers it into flat selects), loud in absence (an adapter that neither
nests nor mounts it throws `Adapter.Refusal`; `includes` is NOT a
capability flag, since the IR has a client-side plan), and plausibly
implemented twice (a forwarding adapter ships the tree; an adapter with
a better dialect plan nests itself). Child statements re-enter through
`context.run`, so they are first-class requests: traced, interruptible
with the root, observed by outer plugins, and cured by the other
lowering plugins. Mounted outside `lower-scalar-aggregates` it turns
that plugin's include-node refusal into a cure with no new code; inside
an outer `lower-projection` the level's aggregate statement is refused
by name (partial-cure rule). The kysely adapter carries it in its
default set and deleted its private walk; FakeAdapter keeps its own
in-memory walk and never mounts it, so the parity suite checks the plan
against an independent reference.)*

*(Update 2026-10-18, three contract clauses stated after the
lower-includes build. **Authoring:** `Adapter.middleware(fn)` builds a
plugin's `execute` from the one function over the `Request` union
(`(request, next, context) => Outcome`), with `next` the generic
`Adapter.Next` so `next(request)` is typed by the kind the body narrowed
to; the generic signature's kind-preservation promise is cast once in
core, never in a plugin, and the nine shipped plugins use it. **Lanes:**
a promise rejection from a plugin is raw and goes to the adapter's
`classifyError` (a Refusal dies; a rejection that is a failure the stack
itself emitted, an inner statement's rethrown by a promise-style plugin,
passes through as itself, recognized by identity); an Effect is adopted
as authored meaning. A plugin
with a failure it can name raises it on the Effect lane, the
lower-includes precedent (`DecodeFailed` for a stored polymorphic ref it
cannot read). **Row ownership:** rows handed back through the
stack belong to the plugin that holds them; lower-projection annotates
in place, lower-includes attaches in place, and an adapter hands out
fresh objects (driver rows are; an in-memory adapter that returns
references into its own store, as FakeAdapter's flat path once did, gets
its store mutated).)*

- **lower-scalar-aggregates** — the DECORRELATION plan for
  `Query.Scalar`, and the reason the scalar cure is a separate plugin
  from the correlated fallback: unlike general `exists`, a scalar's
  routing predicate is an equality on the association key BY
  CONSTRUCTION (Query.Scalar's contract), so the common aggregate shape
  has a plan with none of hydrate-and-filter's caveats. One `group`
  round trip on the target table keyed by the routing FK (the inner
  `some()`-style filters are ordinary conditions), evaluate the
  comparison per group client-side, splice the qualifying outer ids as a
  literal `in` list — the outer statement then executes NATIVELY, count
  and updateAll/deleteAll included (no fetch-and-count, no two-phase
  write race). Contributes `scalarSubqueries`; requires the adapter to
  have `group`. Edges it must own: absent groups (an outer row with no
  target rows gets no group row — synthesize SQL's empty-set value,
  `count` 0 / others NULL, before comparing); comparisons touching a
  NULL scalar are UNKNOWN (never in the spliced list); the
  scalar-vs-OUTER-COLUMN arm has no per-group constant to compare
  against — refuse loudly (or defer to the hydrate fallback when both
  are mounted); multi-hop chains (an `exists` per level inside
  conditions) need nested grouping or refusal; ORDER-position scalars
  have no in-list form — per-outer-id values can sort client-side with
  the hydrate plan's limit/offset caveat, or refuse.
  PROJECTION-position scalars (built 2026-07-11 with projection.md)
  get the composed plan: intercept the statement OUTERMOST, rewrite to
  a column-only projection plus the id, delegate inward via
  `context.run` (native projection or the projection plugin handles
  the residue), merge per-outer-id values from the group round trip,
  and HOIST `distinct` — dedupe FULL tuples after the merge; a
  distinct delegate would collapse rows differing only in scalar
  values. v1 covers exactly that plus the eq-routed condition plan;
  every other shape intercept-and-throws its own named error (the
  partial-cure rule above).
- **hydrate-and-filter correlated fallback** — the general cure for
  `exists` (and for the scalar shapes decorrelation refuses), fully
  sized in [correlated-subqueries.md](correlated-subqueries.md)
  "Compatibility layer: NOT built" (~1.5× the exists feature, permanent
  limit/offset, fetch-and-count, and two-phase-write caveats).
  Contributes `correlatedSubqueries`. Note the fetch-and-count caveat
  is a property of the PLAN, not the backend: a native count only
  counts what native filters can select, and the correlated predicate
  is exactly what the backend cannot filter — no count-capability
  split recovers it; only decorrelation does, where it applies.

## Explicitly not building

- **Hooks into materialization, decode, preload serving, scope
  resolution** — internals-as-API; every refactor becomes breaking. A
  concrete consumer may earn a specific seam later; the general
  mechanism stays statements-only.
- **App-level plugin config** (`Orm.configure({ plugins })`) — plugins
  are adapter composition, and the adapter instance is where they mount:
  since 2026-07-11 an app mounts its own at construction (the `plugins`
  option). A GLOBAL channel that instruments every adapter regardless of
  construction site remains unbuilt; revisit only if instrumenting
  adapters the app doesn't construct becomes a real want.
- **Duplicate-hook arbitration** — plugins compose; order is the
  mounting adapter's to choose and outermost-first is the whole
  semantic. No registries, no priorities. (Vite/Rollup's
  `enforce`/`order` buckets are this feature — declined again in the
  2026-07-11 flattening survey, with the mount-time-refusal alternative
  recorded there.)

## DX note, accepted

An incapable adapter without the plugin now fails at execution with its
own error (FakeAdapter-minus-tables-hook: "No in-memory evaluator for
subquery/exists conditions") instead of core's curated message naming a
capability. Loud either way; the trade bought deleting a flag every
adapter had to know about and a plan every bundle had to carry.
