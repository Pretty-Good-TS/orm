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
class SimpleRestAdapter implements Adapter {
  readonly plugins = [lowerUncorrelatedSubqueries()];   // from "@repo/orm/lower-uncorrelated-subqueries"
}
```

`Adapter.Plugin = { name, capabilities?, execute? }`. `execute(request,
next, context)` receives a reified `Adapter.Request` (select / count /
group / update / delete, results typed per kind), may transform the
request, short-circuit (return without calling `next`), observe, or
retry. Plugins wrap **outermost-first**; core drives every portable
statement through the stack (`Lower`), so a plugin cannot be applied to
`select` but forgotten on `update`. `context.run` re-enters the FULL
stack — a plugin's inner round trips are first-class requests that outer
plugins observe. A transforming plugin carries the standing parity
obligation: identical IR selects the same rows through it as everywhere
else. Gate refusals are rejections, like every execution failure.

## Capabilities are gates only

The organizing principle after this change:

- **A capability names IR with NO client-side plan** (`exists` — truth
  varies per outer row; `native` — a function for one adapter's builder;
  the planned scalar). Absent, core refuses up front with an error naming
  the flag. Nothing else is a flag.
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

## The lower-uncorrelated-subqueries plugin (worked v1)

`@repo/orm/lower-uncorrelated-subqueries`, its own subpath export and build entry — in no
bundle that doesn't mount it. Behavior relocated from core verbatim
(both plans select identical rows; the isomorphism tests moved with it):

- Walkers descend or/and/not and INTO exists nodes (a nested
  uncorrelated subquery lowers in place; the exists itself passes
  through — it gates instead). They will grow a scalar-arm branch when
  [scalar.md](scalar.md) ships.
- The inner select goes through `context.run` un-pre-lowered: stack
  re-entry lowers nested subqueries recursively, innermost-first by
  construction, and outer plugins (tracing) see each round trip.
- Known-empty short-circuit: a lowered top-level `in []` skips the round
  trip and returns the statement's empty value (`[]` / 0) — NEVER for
  `group`, whose zero-key contract requires the adapter's single
  empty-input row.

## Explicitly not building

- **Hooks into materialization, decode, preload serving, scope
  resolution** — internals-as-API; every refactor becomes breaking. A
  concrete consumer may earn a specific seam later; the general
  mechanism stays statements-only.
- **App-level plugin config** (`Orm.configure({ plugins })`) — plugins
  are adapter composition, and the adapter instance is where they mount;
  an app wraps or subclasses an adapter it wants to instrument. Revisit
  only if instrumenting third-party adapters becomes a real want.
- **Duplicate-hook arbitration** — plugins compose; order is the
  mounting adapter's to choose and outermost-first is the whole
  semantic. No registries, no priorities.

## DX note, accepted

An incapable adapter without the plugin now fails at execution with its
own error (FakeAdapter-minus-tables-hook: "No in-memory evaluator for
subquery/exists conditions") instead of core's curated message naming a
capability. Loud either way; the trade bought deleting a flag every
adapter had to know about and a plan every bundle had to carry.
