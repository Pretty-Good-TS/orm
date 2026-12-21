# Forwarded scopes

Status: **BUILT 2026-07-12** — the full sequencing: the conditions-only
contract (the first-application probe + the `FilterRelation` body type),
the `Query.scope` annex and group emission at both call sites, and all
three plugins (`@pretty-good/orm/plugins/flatten-scopes`,
`@pretty-good/orm/plugins/forward-scopes`, `@pretty-good/orm/plugins/lower-scopes`),
with the two-edge round trip simulated over a JSON wire hop in tests
(the HTTP adapter itself remains unbuilt — gaps.md §7). Implementation
record: implementation-plan.md "Forwarded scopes". Deviations and
sharpenings against the design:

- **The registration-time probe for non-curried bodies was NOT built** —
  the check runs at FIRST APPLICATION uniformly. At `.scope()` no model
  class exists to probe against (classes are born at `.base()`, and
  association members only at the SUBCLASS's field initializers), so a
  registration probe would either reflect a half-built class or
  spuriously refuse bodies that touch associations. First application
  is the earliest sound moment — and the diff runs on EVERY application
  anyway, because it is the same read the chain wrapper needs for the
  group's contents.
- **Identity-before-diff in the probe**: the rebuilt-relation check
  (same model + append-only conditions prefix) runs BEFORE the
  moved-state checks — a rebuilt relation trips many diffs at once
  (fresh order array, dropped adapter), and "not a filter over your
  argument" is the diagnosis that names the actual mistake.
- **`forwardScopes` descends KEPT groups with context**: a group whose
  args fail serialization stays lowered but its members still walk — an
  inner call still swaps — and a native met under it refuses with the
  offending arg named (the matrix row), while a native under no kept
  group refuses with "wrap it in a scope". Serializability means
  JSON-round-trip FIDELITY: `undefined` anywhere in an arg counts as
  unsendable (JSON drops object entries and nulls array elements — the
  mangling the stable serializer exists to sidestep).
- **Arms got explicit execute-or-throw errors** in both reference
  executors (kysely's compile, the matcher's evaluate), naming the
  lower-scopes plugin — the generic unknown-shape throw was accurate
  but mute about the cure; `Matcher.supports` reports arms unsupported
  through the unknown-kind fall-through.
- **`Query` became a VALUE export of the package index** (the `Adapter`
  precedent): consumers read `condition[Query.scope]` cast-free.
- **`lowerScopes` keys its registry off the `modelName` static**, never
  eager reflection: mounting happens at adapter construction — often
  module scope, where reflecting inside a circular import would hit a
  target class's TDZ.
- The existing-pin sweep took the JSON-normalize remedy
  (`tests/helpers/ir.ts` — the wire view, annex shed), asserting the
  grouped shape; the flatten-scopes suite pins the flat restoration
  separately, per position.

Design history: drafted 2026-07-11 (out of the projection build's
wire-shaped questions), REVISED the same day, twice: the POLARITY FLIP
(the lowered form is the default emission everywhere; the by-name form
is produced on request at the forwarding edge — a plugin, not the IR's
resting state) and the TAG DELETION (no authoring surface at all —
every scope call carries its identity as inert provenance, and the
model layer never learns forwarding exists).

The feature: **a scope traveling by NAME + ARGS instead of by its
unwrapped conditions**, so a statement POSTed to a backend is resolved
against the BACKEND's definitions. The statement-position twin of what
`IncludeNode.scope` has carried since scoped preloads. Fills the scope
half of the gaps.md §7 "HTTP adapter" entry, and quietly dissolves the
IR's one deliberate non-JSON exception for the wire: a scope whose body
uses `Condition.native` becomes remotely executable, because the
function never travels — the name does.

*(Decided WITH this design, 2026-07-11, and recorded below because it
stands on its own even if forwarding never builds: scope bodies are
CONDITIONS-ONLY — a body that sets order/limit/offset/includes is
refused, forwarded or not. See "Decided here".)*

Examples reuse the generic cast: `SomeModel` (table `some_models`,
columns `kind`/`value`) with `scope1` standing for any scope (read it
as `kind = 'a'`), `things = hasMany(Thing)`.

## First principles: the name is already the identity

Three observations; the first two are already load-bearing, the third
is what the conditions-only decision buys:

1. **Scopes are the library's semantic identity unit.** Preload serving
   never compares condition trees — it compares scope NAMES + literal
   ARGS (`Scope.ScopeExpr`, DNF subset matching, `setKey`). Args are
   JSON by standing constraint (the stable serializer's contract).
   `IncludeNode` has carried the by-name form since scoped preloads.
   This design extends that identity to CONDITION position; it invents
   no new notion of what a scope "is".
2. **Resolution is execution.** Unwrapping a scope body into conditions
   is running app code — and WHOSE code runs decides whose semantics
   win. Today the client's defs always win (bodies apply at chain
   time). For a client→backend wire, that is exactly backwards: the
   backend's defs are the authoritative ones (they can change without
   redeploying clients, and they may contain things the client cannot
   even represent — a native predicate, a custom condition whose
   `matches` never shipped to the frontend).
3. **The lowered form is COMPLETE.** With bodies conditions-only, a
   scope's resolved conditions are its whole meaning — so the lowered
   form is a valid, self-sufficient wire form, and by-name travel can
   be a REQUEST made at the edge that wants it rather than the IR's
   resting state. That inversion is what keeps every executor, walker,
   and gate in the library untouched (the "Rejected alternative"
   subsection records the design that didn't).

The consequence: every scope call emits its resolved conditions as an
ordinary `and` group carrying the call's identity as an INERT,
symbol-keyed annex. Locally nothing changes, observably or in any
executor's code. A forwarding edge that wants by-name travel swaps
annexed groups for name arms before the wire; the receiving edge
resolves arms against its own definitions. Authority moves exactly
where — and only where — an edge asked for it.

## Decided here: scope bodies are conditions-only (2026-07-11)

Scope bodies are relation transformers today (`(q) => q.order(...)` is
legal), but the capability is a phantom — the library already reduces
scope ≡ filter everywhere except direct chain application:

- Scope.ts names the primitive itself: "the ORM's named-FILTER
  primitive."
- Preload serving identity is names + args over CONDITIONS, and
  `scopeCallConditions` deliberately drops order/limit ("not preload
  concepts").
- `IncludeNode` carries no order/limit by design; exists and aggregate
  filters resolve scope expressions to conditions only; `narrows`
  contracts are conditions-shaped.

So a scope like `(q) => q.order(...).limit(10)` already means
different things by position, SILENTLY: the limit applies in
`SomeModel.scope1().all()` and evaporates in
`includes({ things: Thing.scopes.scope1 })` and
`some(Thing.scopes.scope1)` — the divergence class this codebase
refuses everywhere else. Rather than legislating around it per surface
(a forwarding validation here, a serving carve-out there), the
decision: **a scope body may move conditions and nothing else** — not
order, not limit/offset, not includes, not the adapter. Enforcement is
two layers, the runtime authoritative (the subsection closing this
section).

The displaced use cases all have better homes, already built:

- **"Recent ten" (order + limit)** is a canned QUERY, not a set — a
  static method (the fixtures' `findByEmail` pattern), which composes
  as a function and never pretends to be a commuting filter.
- **Ordered associations** — rejected by design already (gaps.md
  "Covered differently"; include nodes deliberately carry no order —
  consumers sort in memory).
- **Preload bundles** (includes-in-scope) — `Preload.fn` /
  `Preload.spec` exist precisely to name include demands, with real
  serving identity; a scope smuggling includes would bypass all of it.

The theory agrees with the practice: filters commute —
`scope1().scope2()` names the same set in any order, which is what
makes scope composition coherent at all — while order and limit don't.
AR grew `reorder`/`rewhere`/`unscope` largely to undo what scopes did
upstream; not needing those verbs (gaps.md §2 lists them as absent) is
a better position than adding them. And the restriction is free today:
nothing in this repo's fixtures, sandbox, or tests defines a scope
that isn't a pure `q.where(...)`.

For THIS design the payoff is completeness (first principle 3): the
lowered group IS the scope's whole meaning, which is what lets the
by-name form be optional at the edge instead of mandatory in the IR.

### Enforcement: the probe, and the filter-shaped body type

- **Runtime — the source of truth: the first-application probe.**
  Apply the def, diff the relation's state; anything but conditions
  moved → loud refusal naming the contract. The conditions diff itself
  must be APPEND-ONLY — the input's conditions stay a prefix of the
  output's: a body that returned an unrelated or rebuilt relation
  (`(q) => OtherModel.where(...)`) is not a filter over `q`, and a
  prefix mismatch is the same refusal. A curried body cannot be
  probed before its args exist, so the check runs at first
  application; non-curried bodies can fail earlier, at `.scope()`
  registration. This is the same diff the chain wrapper reads the
  scope's condition GROUP from — one mechanism, two consumers.
- **Type-level — advisory, and worth shipping: scope bodies receive a
  filter-shaped builder, not the full `Relation`.** The refused states
  become unwritable at authoring time. Requirements the type must
  honor:
  - **Keeps**: `where`'s FULL overload set (native and custom arms
    included — scope bodies are the documented home of
    `Condition.native`), `narrow`, and the earlier-block scope methods
    (the scope-block rule is unchanged).
  - **Drops everything that isn't filtering** — order/limit/offset/
    includes, but also the terminals (`all`/`find`/`count`/`select`/
    `pluck`/...), the writes, and the native anchors
    (`query`/`filter`/`filterAs`): a body calling `deleteAll()` is
    exactly as much not-a-filter as one calling `order()`. `Def`'s
    loose `object` return tightens alongside — today `(q) => q.all()`
    typechecks (a Promise is an object) and only dies downstream.
  - **A parallel recursive interface, never a `Pick` of `Relation`**:
    the earlier-block scope methods must RETURN the filter shape too,
    or `q.scope1().order(...)` reintroduces order one call deep. The
    GroupedRelation/ProjectedRelation precedent — leaving `Relation`
    means a purpose-built interface over exactly what it consumes:
    `Inst` + `Scopes` (composition), `N` (narrowing and opacity
    accumulation), `T` (the native `where` overload's table check);
    no `I` — bodies cannot include. `Define.scope`'s constraint
    instantiates it so unannotated bodies pick it up contextually.
    (Name pending the usual in-context check; `FilterRelation` follows
    the `*Relation` family.)
  - **The `relTypes` phantom rides it, in BOTH directions** —
    `Scope.DefInst` reads the PARAMETER's phantom (it types the
    `narrows` contract's keys at `Model.scope`), and
    `BodyNarrow`/`OpaqueOf` read the RETURN's (narrowing and opacity
    inference). Drop the phantom on either side and tagging breaks
    silently; pin both.
  - **Advisory by design**: the runtime is unchanged — the same full
    relation object flows into the body; the type is a mask, and
    `(q: any) =>` bodies (a documented pattern) satisfy anything.
    Hence the probe stays authoritative; the type's job is
    authoring-time unrepresentability and self-documentation, never
    enforcement.

## The surface: none

There is no authoring surface. Scopes are defined exactly as today;
whether they travel by name is decided where it is enforceable — the
adapter edges — and the model layer never learns forwarding exists.

The tag this design first carried (`forward: true`) was considered and
DELETED. Its three duties each found a better home:

- *Shape validation* — subsumed by the conditions-only decision: every
  scope is forwardable-shaped by construction.
- *Opting into different machinery* — moot: the annex is inert, and an
  annexed group executes identically everywhere.
- *Authority declaration* — mis-homed: authority is a property of a
  DEPLOYMENT EDGE, not a definition. The same model code runs in the
  backend (never forwards) and the frontend (forwards everything); a
  def-level boolean cannot express per-edge policy, and it was never a
  trust boundary (the wire is untrusted — the backend's own mount is
  the gate). If a per-scope "keep client resolution" want ever
  materializes, it is `forwardScopes` configuration.

And every call is annexed — not just some tagged subset — because the
annex costs one wrapper object and buys uniformity: tracing sees
`scope1(...)` instead of anonymous condition trees, there is no
two-shapes split in the IR, and a ZERO-CONDITION scope (`(q) => q`, or
one whose conditions are client-side no-ops) still carries its call —
so it still forwards, and the backend's def may resolve it to real
conditions. Flat emission would erase that call entirely.

## IR: the group and its annex

Every scope call emits its resolved conditions as an ordinary `and`
group whose annex is the call's identity — `Query.scope`, declared in
Query.ts itself (the IR module owns its values' in-process keys — its
first runtime export, and the typed arm below needs no import):

```ts
// Query.ts
/** The scope call a condition group came from — on every group a scope
 * call emits, symbol-keyed (JSON.stringify sheds it cleanly; the
 * in-process-annex discipline of CustomCondition.ref and nativeBrand).
 * Inert provenance locally; the forwarding edge swaps annexed groups
 * for by-name arms (forwarded-scopes.md). */
export const scope = Symbol("orm.condition.scope");

// ...and the `and` arm, annexed:
| {
    readonly and: readonly Condition[];
    /** Present on groups a scope call built, absent after a wire hop
     * or a rebuild. TYPED here so consumers read it cast-free;
     * optional because provenance is never load-bearing — the
     * enumerable group is the scope's complete meaning. */
    readonly [scope]?: {
      readonly name: string;
      readonly args: readonly unknown[];
      readonly model: string;
    };
  }
```

The by-name form — what `forwardScopes` swaps a group FOR — is a
wire-only condition kind with exactly one producer and one consumer:

```ts
| {
    /** A scope call by name — resolved by the receiving side against
     * ITS definitions (`lowerScopes`). Produced only at a forwarding
     * edge; plain JSON; no annex. `model` names the class whose scope
     * this is — self-contained like `native`'s `table`, because arms
     * nest inside exists/subquery conditions where the statement's
     * model is no longer the context. */
    readonly scope: {
      readonly name: string;
      readonly args: readonly unknown[];
    };
    readonly model: string;
  }
```

Decisions:

- **The polarity deliberately INVERTS the custom-conditions precedent.**
  `Condition.custom` puts the NAME on the wire and annexes the
  resolution machinery (the definition) — it must: its resolution is a
  dialect predicate that cannot be enumerable. A scope's resolution is
  PORTABLE CONDITIONS, so the executable half can be the enumerable
  half — and making it so is what keeps every executor, walker, gate,
  and the matcher untouched. The wire-only arm still follows the
  custom shape (`{ scope, model }` beside `{ custom, args }`).
- **One CALL per group.** Composition nests naturally: an outer scope's
  group contains the groups of scopes its body called. The swap runs
  outermost-first and discards a swapped group's contents wholesale —
  correct, because the receiving side re-resolves the outer name
  through its own defs, inner calls included.
- **The annex is TYPED on the `and` arm** (the cast-free decision,
  carried over from the rejected twin design): the payload's type is
  closed — three JSON fields — so typing it costs nothing, and the
  optional marker says exactly what absence means (a wire hop or a
  rebuild shed the provenance; the group still executes).

Naming: `Query.scope` — Query is already the module FOR the IR, so an
IR value's in-process key belongs to it directly; and bare `scope` IS
the IR's standing word for a scope's by-name identity —
`IncludeNode.scope` (a ScopeExpr) and the wire arm's own enumerable
field carry it already, and a dual representation's two halves sharing
one name is the point (the `CustomCondition.ref` terseness precedent:
the namespace supplies the rest). `condition[Query.scope]` reads "the
condition's scope" — which is exactly what it is. Rejected:
`scopeCall` (briefly held — precise about the payload, but the odd one
out: nothing else in the IR says "call"); `Scope.resolved` (the wrong
layer — model/ imports query/, never the reverse); `scopeResolution`
(the dead twin design's name — the payload is the call, not the
resolution); and a dedicated `Annex` module consolidating this key
with `CustomCondition.ref`/`nativeBrand` — TRIED 2026-07-11 and
REVERTED the same day: Query being the IR module makes a sibling
key-inventory module a fragmentation, not an organization, and the two
existing keys were already well-homed (each named by its own machinery
module).

### Rejected alternative: the arm-default twin (recorded)

The first draft inverted this: arms `{ scope, model }` by default,
with the client's resolution riding a symbol-keyed TWIN, and every
executor splicing it. Three flaws killed it, worst first: the gates
face a dilemma the twin cannot resolve — walkers that descend twins
FALSE-REFUSE the flagship case (a native-bodied scope on a forwarding
adapter gates on `nativeConditions` for a native that was never going
to travel), while walkers that skip twins go blind for local adapters;
every executor and conditions walker in the library needed a new
branch (the matcher, kysely, `aliasOuterRefs`, three gates, the
lowering plugins — each a silent-mis-selection hazard if missed); and
rehydrated statements were dead weight without a resolver. The flip
dissolves all three: natives sit in enumerable groups (gates just
work), executors run groups as the ordinary IR they are, and a
rehydrated group self-heals — it is plain conditions.

## Execution: inert locally, plugins at the edges

**Locally, nothing changes** — this list is the design's core claim,
and the build's test obligation: kysely compiles the group as any
`and`; the matcher evaluates it (derived preload serving untouched, no
`supports` change); `Lower`'s gates see natives/exists/scalars inside
groups natively; `aliasOuterRefs` follows outer refs into them;
the lowering plugins descend them; the native anchors
(`query`/`filter`/`filterAs`) compile them inline. No walker
obligation. No executor branches. The annex is read by NOBODY in the
library's execution path.

**`forwardScopes()` — the requesting edge.** A forwarding adapter that
wants by-name travel ships it in its DEFAULT plugin set (defaults are
the adapter's contract — the REST-adapter precedent). It walks the
FULL statement surface, outermost-first, swapping each annexed group
for its arm: conditions on every request kind (select/count/group/
update/delete), include nodes (conditions, children, and aggregate
nodes' scalars), exists/subquery/scalar chains, and — the projection
build's walker lesson (`orderConditions`/`projectionConditions` in
Lower) — ORDER-entry and PROJECTION-entry scalars, whose target-side
filters carry groups too. Because
gates run before the stack, it must own the native story, per the
partial-cure rule (plugins.md): it CONTRIBUTES `nativeConditions`,
cures natives inside annexed groups by swapping them away (the name
travels; the function never does), and intercept-and-throws what it
cannot cure — a bare `Condition.native` outside any scope ("wrap it in
a scope"), or a native-carrying group whose args fail the stable
serializer (unswappable AND unsendable — loud, naming the arg).
Non-serializable args WITHOUT a native are not an error: the group
stays lowered — its complete, correct meaning — and simply doesn't get
backend authority. Mount-order note: the annex survives object SPREADS
but not from-scratch rebuilds, so `forwardScopes` sits outermost;
condition-rewriting cures don't belong on a forwarder anyway (the
backend mounts them).

**`lowerScopes({ models })` — the resolving edge.** The backend mounts
it on its executing adapter; the models list is the name→class
registry (the first anywhere — the IR deliberately carries only names,
and this is the one place classes re-enter). It walks the same full
statement surface as the swap side, replaces each arm with the named
def's conditions resolved against the BACKEND's models
(`scopeCallConditions` — the machinery preload serving already uses),
and refuses loudly on an unknown model or scope name. An arm reaching
an executor without it dies on the adapter's own execute-or-throw —
the DX trade [plugins.md](../implemented/plugins.md) already accepted,
and here it only means a misconfigured backend (arms exist nowhere
else).

One decision here is load-bearing: **`lowerScopes` finishes by
RE-ENTERING the stack (`context.run` on the resolved statement) and
returning that result, rather than calling `next`.** Gates run before
the plugin chain, so they gated the ARMED statement — which hides
nothing itself — while resolution can INTRODUCE exactly the IR the
gates exist to refuse: a backend def with a native body, a correlated
exists, an association scalar. Through `next`, that IR would reach the
adapter ungated (its own error at best — the refusals-before-round-
trips discipline lost). Re-entry runs the gates AGAIN, over the
RESOLVED statement, against the backend stack's effective
capabilities. It terminates: the re-entered statement carries no arms,
so this plugin passes straight through; and outer plugins observing
the resolved statement as a first-class request is `context.run`'s
documented semantic, not double-counting. This is the inverse of the
other lowering plugins' control flow — they transform-and-`next`
because they only ever REMOVE IR the adapter can't run; this is the
one plugin whose transform can introduce gated IR.

The plugin in outline (an ordinary `Adapter.Plugin` factory — and the
FIRST plugin with a model-layer import, `scopeChainConditions`, which
is exactly why the registry is ITS option and nothing else ever
resolves arms):

```ts
export const lowerScopes = (options: {
  /** Structural, the kysely query(model) precedent. */
  readonly models: readonly { readonly modelName: string }[];
}): Adapter.Plugin => {
  const models = new Map(options.models.map((cls) => [cls.modelName, cls]));
  return {
    name: "lower-scopes",
    // no `capabilities` contribution: arms have no gate flag by design
    execute: Adapter.middleware((request, next, context) => {
      if (!requestHasArm(request)) return next(request);
      return context.run(resolveRequest(models, request)); // re-entry
    }),
  };
};

// resolveRequest: the full-surface walk (above); its arm leaf —
if ("scope" in condition) {
  const cls = models.get(condition.model);
  if (!cls) throw new Error(/* naming the models option */);
  // The backend's OWN emission: scopeCallConditions wraps the call in
  // its annexed group, so an arm resolves to exactly the group a local
  // call would have produced (provenance intact for backend tracing;
  // flattenScopes composes downstream). Unknown scope names refuse
  // inside ("Unknown scope X on model Y").
  const conditions = scopeChainConditions(cls, [condition.scope]);
  return conditions.length === 1 ? conditions[0]! : { and: conditions };
}
```

```ts
// The whole story, modulo HTTP plumbing:
// client edge — the forwarding adapter's own default set:
//   super(options, [forwardScopes()])
// server edge:
const adapter = new KyselyAdapter(db, {
  plugins: [lowerScopes({ models: [SomeModel, Thing] })],
});
```

**The forgot-the-plugin failure mode is SILENT by design** — and
bounded. A statement leaving an edge without `forwardScopes` goes out
lowered: correct rows, client semantics, no error. That is today's
exact behavior, so nothing regresses; the app that wants authority
loud turns on the backend's whitelist mode (refuse raw condition
trees), which converts the silence into a boundary refusal. The
alternative — loud-by-default — was the rejected twin design, and its
price was every executor in the library.

**`flattenScopes()` — the convenience opt-out.** Not an edge: a
normalization for any consumer that wants the pre-grouping shape back
— hand-written adapters that pattern-match conditions,
logging/snapshot pipelines, test suites pinning flat IR
(`plugins: [flattenScopes()]`). It walks every condition position,
strips `Query.scope` annexes, and unwraps single-member `and` groups
— annexed or not: `{ and: [c] } ≡ c` is a position-independent
identity (sound inside `or`/`not`/exists alike), so no context
tracking. The statement then reads exactly as if scopes had been
inlined at chain time. Two small side payoffs: single-condition scope
groups stop adding parens to compiled SQL, and a known-empty `in []`
inside a single-member group resurfaces at top level where
`lower-uncorrelated-subqueries`' fast path can see it again (mount
flatten-scopes OUTSIDE the lowering plugin). Deliberately exactly the
identity and nothing context-dependent: multi-member groups stay
grouped (splicing them into a parent is only sound in conjunctive
positions, and the group around a multi-condition scope is informative
anyway), and empty groups — a zero-condition scope's carrier — stay
(`{ and: [] }` is TRUE, removable only conjunctively). Trivially
parity-preserving. Mounting it WITH `forwardScopes` on one adapter is
contradictory (flat vs by-name); whichever sits outermost consumes the
groups first.

Naming: `flattenScopes` — for a parity-preserving normalization the
SHAPE is the meaning (the plugin does nothing else), and "flatten"
names the observable effect: the groups scope calls emit fold back
into flat conditions. Considered: `stripScopes` — defensible under the
type-stripping reading (strip the scope ANNOTATIONS, semantics
untouched), but it names the invisible half (the annex) while the
observable half is the unwrapping, and the cold reading — "drops the
scope's filtering?" — costs more than the word buys; `inlineScopes`
(an earlier draft) — "inline" is already overloaded here (inline
subquery compilation, "inline IR" anchor contracts) and doesn't say
which side of the by-name/lowered divide it lands on.

## Worked example

```ts
const rows = await SomeModel.scope1().byValue(5).where((m) => m.value.gt(0)).all();
```

Local statement (and what `JSON.stringify` shows — the annexes,
marked ⊕ here, are symbol-keyed and invisible to it):

```jsonc
{ "conditions": [
    { "and": [{ "column": "kind", "op": "eq", "value": "a" }] },      // ⊕ scope1()
    { "and": [{ "column": "value", "op": "eq", "value": 5 }] },       // ⊕ byValue(5)
    { "column": "value", "op": "gt", "value": 0 }
  ] }
```

Every executor today runs this unchanged. After `forwardScopes` at a
forwarding edge, the same statement leaves as:

```json
{ "conditions": [
    { "scope": { "name": "scope1", "args": [] }, "model": "SomeModel" },
    { "scope": { "name": "byValue", "args": [5] }, "model": "SomeModel" },
    { "column": "value", "op": "gt", "value": 0 }
  ] }
```

Bare `where` clauses stay inline in both views: they are the caller's
own predicate, and there is no name to defer to. A consumer that
prefers the first view WITHOUT the groups mounts `flattenScopes()` —
the single-member groups above unwrap and the statement reads exactly
as today's flat conditions.

## Positions, and why they all fall out

All four places a scope becomes conditions flow through two call
sites, so grouping is not a per-position feature:

1. **Chain calls** — the scope-method wrapper in `create()`: apply the
   def as today, diff the state (the conditions delta is the group's
   contents; the conditions-only contract guarantees nothing else
   moved), append the annexed group instead of the raw span.
2. **Include scopes, exists filters, aggregate filters** — all resolve
   through `scopeCallConditions`/`dnfCondition`, which wrap each
   call's read-off conditions the same way. Include nodes keep their
   `scope` field untouched (it is the SERVING identity, a different
   consumer); their `conditions` simply carry groups where they
   carried scope-derived conditions.

One cosmetic cost, recorded honestly: every scope-derived IR pin in
the existing test suite gains an `and` level (the scopes, preloads,
through, correlated, and scalar suites all assert
`lastSelect().conditions`). Mechanical churn, with two remedies: a
JSON-normalize helper in the pins (which also sheds the annex), or
mounting `flattenScopes()` on the pinning suite's FakeAdapter — the
flat shape restored at the statement seam. And one missed
micro-optimization: `lower-uncorrelated-subqueries`' known-empty fast
path checks TOP-LEVEL `in []` and won't see one inside a group —
correctness unaffected, and flatten-scopes restores it for
single-member groups.

## Serving, opacity, and the coherence caveat

- **Derived preload serving is untouched machinery-wise**: the matcher
  evaluates groups as ordinary conditions — the client's own
  resolution, exactly what it evaluates today. A native-bodied scope
  degrades derived serving to a lazy query precisely as it does now;
  the type-level opacity brand is unchanged.
- **The caveat this design accepts**: when client and backend defs
  DIVERGE — which is the feature, not a bug — rows loaded through a
  forwarding edge reflect the backend's semantics, while local
  executors and derived serving reflect the client's. Definition
  coherence is the app's contract, the same class of obligation as
  matcher parity; the exact-identity serving arm (names + args) is
  coherent by construction either way. Recorded, not solved: a
  divergence-detection handshake is versioning machinery this library
  should not grow.

## Why this is not `Condition.custom`

The kinship is deliberate (a dual representation on one condition
value; identity where possible, wire name where not), but the
substrates differ — and the polarity inverts (see IR decisions):

| | `Condition.custom` | forwarded scope |
|---|---|---|
| defined by | app/package, standalone | the model's scope block |
| resolves via | adapter BINDINGS (args → native predicate) | model DEFS (args → condition tree) |
| enumerable half | the NAME (resolution can't be — it's a dialect predicate) | the RESOLUTION (portable conditions) |
| identity | wire name, invented for it | the scope name preload serving already keys on |

A forwarded scope subsumes the "portable named filter" use of custom
conditions without re-authoring anything: the scopes already exist,
typed, narrowing-tagged, chainable.

## The API-surface payoff (recorded for the HTTP adapter design)

Arms give a backend a WHITELIST wire contract: accept statements whose
conditions are scope arms (+ whatever criteria subset it chooses) and
refuse raw condition trees wholesale. Scope names + validated args are
an auditable API; arbitrary condition trees from an untrusted client
are not. Arg validation at that boundary (the wire's args are
untrusted; scope params were only ever client-typed) belongs to the
HTTP adapter design, not here — but the arm is what makes that design
possible, and the whitelist mode is also what makes the
forgot-the-plugin silence loud for apps that care.

## Refusal matrix

| input | refusal |
|---|---|
| ANY scope whose body moves anything but conditions (order/limit/offset/includes/adapter) | at first application — registration time for non-curried bodies (the conditions-only decision, forwarding or not) |
| bare `Condition.native` at a `forwardScopes` edge, outside any scope | loud — "wrap it in a scope" (the partial-cure rule: the plugin contributed `nativeConditions`) |
| native-carrying group whose args fail the stable serializer, at `forwardScopes` | loud, naming the arg — unswappable and unsendable |
| non-serializable args, no native, at `forwardScopes` | NOT an error — the group stays lowered (complete meaning, client semantics; whitelist backends make it loud) |
| arm at `lowerScopes` with no matching model/scope | loud, naming the models option |
| arm reaching an executor without `lowerScopes` | the adapter's own execute-or-throw (arms are wire-only — this is a misconfigured backend) |

## Explicitly not building

- **A def-level forwarding tag** — deleted above: authority is edge
  policy, the tag was never a trust boundary, and conditions-only made
  every scope forwardable-shaped. Per-scope opt-out, if ever wanted,
  is `forwardScopes` config.
- **Statement-transformer forwarding** — a by-name statement REWRITER
  (a scope setting order/limit remotely) is a different and worse
  protocol, and with the conditions-only decision such scopes don't
  exist to forward. Canned queries (filter + order + limit) are static
  methods.
- **RPC-ification** — a forwarded scope is a FILTER by name, not a
  procedure call; anything that wants a return value is an endpoint.
- **Def versioning / divergence detection** — coherence is the app's
  contract (above).
- **A client-side models registry** — only `lowerScopes` (the
  resolving edge) ever needs name→class; the builder always has the
  class in hand.

## Sequencing

1. **The conditions-only contract** (stands alone — worth shipping
   before, or without, the rest): the first-application probe
   (registration-time for non-curried bodies); the filter-shaped body
   type to its requirements above (parallel interface, both phantom
   pins, the `Def` return tightening); and deleting the "deliberately
   ignored" order/limit carve-out in `scopeCallConditions` — with the
   contract there is nothing left to ignore. Type pins ride step 1's
   tests: a `narrows`-tagged and an opacity-carrying scope through the
   new body type (both phantom directions), and `(q: any) =>` bodies
   still compiling.
2. **Group + annex emission**: the `Query.scope` symbol (Query.ts's
   first runtime export) and the typed `and`-arm field; the
   chain-wrapper diff and the `scopeCallConditions`/`dnfCondition`
   grouping; the test-pin sweep (the JSON-normalize helper, every
   scope-derived conditions pin).
   The convenience opt-out ships alongside, the same day the shape
   changes: `flattenScopes` (`@pretty-good/orm/plugins/flatten-scopes`, subpath + build
   entry) — annex strip + single-member unwrap.
3. **`forwardScopes` plugin** (`@pretty-good/orm/plugins/forward-scopes`, subpath +
   build entry): the outermost-first swap across all condition
   positions; the `nativeConditions` contribution + partial-cure
   refusals; the args-serializability skip.
4. **`lowerScopes` plugin** (`@pretty-good/orm/plugins/lower-scopes`, subpath + build
   entry): the models registry, name resolution via
   `scopeCallConditions`, refusals, `context.run` observability.
5. **Tests**: the conditions-only refusal (order/limit/offset/includes
   bodies, curried and not; the append-only prefix — a body returning
   an unrelated relation); grouped-vs-flat isomorphism (every suite
   relation selecting identical rows through kysely AND FakeAdapter
   with groups in place); zero executor diffs pinned (the gates see a
   native/exists/scalar inside a group; `filterAs` rewrites outer refs
   inside one; derived serving through a group); the empty group —
   `{ and: [] }`, a zero-condition scope's carrier — is TRUE through
   every executor (kysely compiles `eb.and([])` to `1 = 1`, probed
   2026-07-12; the matcher's vacuous `every`; pin both so a kysely
   upgrade can't regress it silently); the two-edge round trip (swap →
   wire hop → resolve — the JSON-round-trip plugin precedent from
   projection.test.ts's alias-discipline pin — including a DIVERGENT
   backend def pinning that the backend wins); native-bodied scope end
   to end over the simulated wire; gate RE-ENTRY at `lowerScopes` (a
   backend def introducing a gated kind on an incapable backend
   adapter refuses BEFORE the round trip); the `forwardScopes` refusal
   matrix; zero-condition scope forwarding; position coverage (chain,
   include, exists filter, aggregate filter, and ORDER- and
   PROJECTION-entry scalars through both edges); annex-survives-spread
   / dropped-by-rebuild pins; flatten-scopes parity (grouped vs
   flattened select identical rows; single-member unwrap in every
   position, `or`/`not`/exists included and annexed-or-not;
   multi-member and empty groups untouched; the known-empty fast-path
   restoration).

Open questions: whether the backend-refuses-raw-trees whitelist mode
is a `lowerScopes` option or the HTTP adapter's own layer; whether a
scope's args deserve a declared schema at the definition (validation
the resolving side could run) — both deferred with the HTTP adapter
design; per-scope swap exclusion at `forwardScopes` (none until a real
want shows up).
