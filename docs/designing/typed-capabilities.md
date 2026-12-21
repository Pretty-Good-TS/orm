# Typed capabilities (plan)

Status: DESIGN, not implemented. Date: 2026-07-10. Companion to the
runtime capability gates ([implemented/plugins.md](../implemented/plugins.md)
"Capabilities are gates only") and the division-of-labor twin of the
[eslint plugin](eslint-plugin.md): types own capability surfacing because
capability-dependent IR is *call-shaped* at the type level and types
travel with extracted builder values; lint owns the closure-shape and
placement traps types were probed and cannot hold.

## Problem

The capability gates (`correlatedSubqueries`, `scalarSubqueries`,
`nativeConditions`) refuse up front at EXECUTION — loud, before any round
trip, but after authoring: the builder happily offers correlated ref args
and association aggregates that the app's adapter will never execute.
Two distinct needs:

1. **Truth** — the registered adapter genuinely lacks a capability; the
   surface that emits that IR should say so in the editor, not at run.
2. **Policy** — the app wants a capability OFF on a capable adapter
   (performance: association aggregates on a hot path, correlated exists
   on an unindexed table). This is an app fact, not an adapter fact.

## Why the type surface can hold this

Each flag corresponds to specific, nameable type positions — verified,
not assumed:

- `correlatedSubqueries` — correlation has exactly ONE authoring channel:
  a `ColumnRef` passed as a comparison argument (the `RefOf<V>` arm,
  src/model/Relation.ts). There is no same-builder column-vs-column IR
  form ([gaps.md](../gaps.md) §4), so a ref arg IS an enclosing-scope
  reference, always.
- `scalarSubqueries` — the aggregate family on plural refs
  (`count`/`sum`/`avg`/`min`/`max`), singular-path scalar refs, scalar
  order picks (`SomeScalarRef`), the aggregate-preload demand chain
  ([implemented/aggregate-preloads.md](../implemented/aggregate-preloads.md)),
  and — since [projection.md](../implemented/projection.md) built
  (2026-07-11) — its `select`/`pluck` scalar entries — every door is a
  member or argument position.
- `nativeConditions` — `Condition.native` is ALREADY Registry-projected
  (`Adapter.NativeOf`/`NoSurface` explanatory types, src/query/Adapter.ts);
  this design extends the established pattern rather than inventing one.

And the decisive advantage over lint: this codebase leans into extracted,
composable builder values (scope exprs, `Preload.fn`, filters passed as
variables, package-distributed `Condition.custom`). Types travel with
those values across function and module boundaries; lint scope analysis
stops at the first one.

## The encoding: truth ∧ policy, both through the Registry

### Truth: read the registered adapter's own capability literals

`KyselyAdapter` already declares literal flags (`readonly capabilities =
{...} as const`, src/adapters/kysely.ts) — the truth channel is readable
today with no adapter-side work. `Orm` gains a per-flag reader in the
`MatcherServingEnabled` shape (src/Orm.ts):

```ts
// sketch — names provisional, check each surface in context at build
type CapabilityEnabled<F extends keyof Capabilities> =
  StackCapabilities<Orm.DefaultAdapter> extends { readonly [K in F]: true }
    ? true
    : /* flag absent from a LITERAL capabilities type */ false;
```

Defaults are deliberately permissive: **unregistered programs and
non-literal capability types read as ENABLED.** The portable builder
surface is meaningful without a registration (FakeAdapter, tests, IR
built for a remote executor) — unlike `Condition.native`, which is
meaningless unregistered and rightly errors. The runtime gate backstops
every permissive default; types only ever tighten toward it.

**Plugin contributions become type-visible the same way they are
runtime-visible**: `StackCapabilities<A>` is the type twin of
`Adapter.effectiveCapabilities` — the adapter's own `capabilities` plus
the contributions of literal-typed plugin factories, folded from the
`plugins` member when it is tuple-typed. A curing plugin
(`lower-scalar-aggregates`, [implemented/plugins.md](../implemented/plugins.md)
"Planned plugins" — BUILT 2026-07-11 with the projection build, so this
design's first concrete fold case now exists) returns
`Plugin & { capabilities: { scalarSubqueries:
true } }`; an adapter that mounts it in its class definition gets the
widened stack type for free. When `plugins` is a plain `Plugin[]`,
nothing folds — the adapter's own flags stand. An adapter must NEVER
widen its own `capabilities` literal to account for a mounted plugin:
that field is runtime-read as the adapter's OWN execution ability, and
claiming a flag it can't execute sends statements past the gate to die
inside the adapter.

(2026-07-11 note: mounting moved to CONSTRUCTION — `Adapter.Base`
composes the stack from the consumer's `plugins` option plus the
implementation's default set, so on Base-derived adapters the `plugins`
member is plain-typed and nothing folds from it. When this design lands,
the fold source is the construction site: a constructor generic over the
options' plugins tuple, capturing it into the INSTANCE type — the
registered adapter type is the instantiated one, so the widened stack
type still arrives without annotation. Default-set contributions can fold
from the subclass's `super` argument the same way.)

### Policy: the Registry `settings` channel, mirroring `matcher.enabled`

The second consumer of the settings channel (after
`settings.matcher.enabled`):

```ts
declare module "@pretty-good/orm" {
  interface Registry {
    adapter: SomeAdapter;
    settings: { capabilities: { scalarSubqueries: false } };
  }
}
```

Effective type-level state = truth ∧ policy. The runtime half follows
the `matcher.enabled` precedent exactly (src/Orm.ts — "the one place the
promise is made"): `Orm.Configuration` gains a `capabilities` field TYPED
as the registered literal, so a runtime configuration contradicting the
registration fails to compile at the configure call; the runtime read is
widened. `Lower.assertCapabilities` consults the configured mask
SUBTRACTIVELY: a policy `false` refuses the statement even on a capable
adapter, so types and runtime agree in both directions. Note the
deliberate asymmetry with plugin contributions: contributions are
ADDITIVE only (a plugin claims what it implements, never masks the
adapter); policy is subtractive only (an app masks what it doesn't want,
never claims what the adapter lacks). Different consumers, opposite
monotonicity, no conflict.

## Where the conditionals land

The mechanism everywhere is the house pattern (`NoSurface`/`NativeOf`):
swap the type to a single-key explanatory object naming the capability
and the consequence — never silently remove a member (discoverability,
and the error text IS the documentation). Prefer parameter-position
explanatory types (immediate, at the exact expression) over
return-position (deferred to the `where` call). Audit at build time, but
the known doors:

- `correlatedSubqueries` — the `RefOf<V>` arm of every comparison method
  (`Comparable`, `eq`/`neq`/`like`, src/model/Relation.ts) degrades to
  the explanatory type; value args untouched.
- `scalarSubqueries` — the aggregate members on plural refs, singular-path
  scalar refs, `SomeScalarRef` acceptance in order picks, the
  scalar-vs-outer-column ref arm on `ScalarRef`,
  `Preload.aggregate`'s demand chain, and projection's pick surfaces
  when built.
- `nativeConditions` — already typed via the `queryTypes` `native` entry;
  add a consistency consult of the flag so an adapter declaring the
  entry without the capability (a contract bug) surfaces in types.

## Constraints and wrinkles, recorded

- **Flat conditionals only.** These sit on the hottest builder types. The
  opacity work tripped TS's recursion limiter with a nested
  invariant-function encoding (assumed-true-and-cached — caught only by
  the width-poisoning pin); capability conditionals must stay flat reads
  of a program-constant, and the build must pin them with negative
  assertions the same way.
- **The any-degradation lesson applies.** `BuildOpaqueN` showed that
  conditionals over generic returns degrade under `(s: any) =>` bodies.
  Capability conditionals avoid the trap by keying on program-constant
  Registry state, never on per-call-site inference — keep it that way.
- **Single-Registry approximation.** Builders are adapter-agnostic (the
  IR is a wire protocol); one program expresses one capability set. This
  approximation is already committed for `Model.query`/`Condition.native`/
  `queryTypes`; this design doesn't deepen it.
- **Effect-first survives.** The planned rework moves the adapter VALUE
  into `R` but the Registry keeps carrying the TYPE
  ([effect.md](../implemented/effect.md)) — the readers here are unaffected.
- **Negative space needs a fourth isolated program**:
  `tests/registry/capabilities` (limited-adapter registration + policy
  mask, error-type assertions), excluded from the root tsconfig like
  `unregistered`/`fixture`/`settings` — capability registrations merge
  program-wide, so they cannot share the main program.
- **The runtime gate stays authoritative.** Types are the advisory layer;
  casts escape them. Nothing in `Lower.assertCapabilities` weakens.

## Explicitly not building

- **Per-statement-kind flags** (`correlatedSubqueries` for select but not
  count) — per-kind policy is plugin territory
  ([implemented/plugins.md](../implemented/plugins.md) "Planned plugins");
  splitting the flags multiplies the gate surface without enabling
  anything a plugin can't already decide.
- **A lint rule for capability usage** — considered and rejected in favor
  of this design; see [eslint-plugin.md](eslint-plugin.md) "Explicitly
  not lint" for the reasoning kept on that side.
