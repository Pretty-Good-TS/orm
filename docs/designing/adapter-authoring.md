# Adapter authoring: lowering the floor (plan)

Status: DESIGN, not implemented. Date: 2026-07-11. **Not build-ready:
another exploration pass is wanted before any lever is built** — the
audit and levers below are a first mapping of the space, not a settled
plan; treat the sequencing section as candidate order, not commitment.
Companion to
[include-execution.md](include-execution.md) "Shared primitives" — that
doc owns the include executor (the single biggest lever); this one owns
everything else that makes a third-party adapter small and safe to
write. Grew out of a line audit of the reference adapter
(src/adapters/kysely.ts, 758 lines at audit time): only about a third
is genuinely kysely's own business — the rest is house semantics,
opt-in surface, or IR-structural logic living in the one place that
shouldn't own it.

## The audit

| chunk | ~lines | verdict |
|---|---|---|
| `attachIncludes` + `select` (the include walk: id dedup, distinct-fk batching, polymorphic ref parsing, `via` join values, grouping) | 160 | SHARED — the include executor |
| native-anchor machinery (`queryTypes` phantom, `query`, `filter`/`filterAs`, their types) | 180 | OPT-IN — only adapters exposing a native surface pay it |
| `compile` + `withConditions` + `compileScalar` | 130 | dialect's own; the walk skeleton is shareable |
| `group`/`count`/`update`/`delete`/`transaction` | 140 | dialect's own, plus IR fine print (see the kit) |
| `qualify` + `aliasOuterRefs` | 67 | SHARED — pure IR→IR, zero kysely imports |
| `encodeValue`/`isJsonObject` | 20 | SHARED — house parity semantics |

## First principles

- **The reference is maximal, not minimal.** The flagship implements
  every optional surface, which distorts perceived cost — the FLOOR is
  what a new author pays, and today the floor includes the subtlest
  parity logic in the codebase.
- **House semantics have one home.** Anything with a matcher-parity
  twin — value encoding, include attachment, condition-tree rewrites —
  is core's to define, not an adapter's to re-derive. An adapter should
  own exactly what varies by dialect.
- **IR growth must break loudly in one place.** Private copies of
  structural walkers are silent-arm hazards: `qualify` and
  `aliasOuterRefs` both had to learn the `scalar` arm when scalars
  shipped; the next IR arm falls through every private copy without a
  sound. Shared walkers with the `satisfies`-exhaustiveness discipline
  (the `OPERATORS` map's move) turn that into a compile error in one
  file.

## The levers

1. **The include executor** — designed in
   [include-execution.md](include-execution.md); recorded here only as
   the largest single transfer (~160 lines), with one addition: the
   executor must cover the `polymorphicBelongsTo` and `via` node kinds
   explicitly. Their side queries are already plain flat selects, but
   the attachment logic around them — `Polymorphic.read`/`key`
   semantic-collision grouping, delimited-ref id restoration, per-target
   id lookups — is exactly the parity logic a third-party author gets
   subtly wrong. Writing it once is a correctness move, not just a
   convenience.
2. **Promote `qualify` and `aliasOuterRefs` to core.** Pure
   IR-to-IR transforms (67 lines, no kysely import) that any adapter
   with a composition surface needs verbatim. Core exports them beside
   the IR with exhaustive arm handling; adapters delete their copies.
3. **Single-source `encodeValue`.** Temporal→ISO text and plain
   object→jsonb text are house PARITY semantics — the matcher's
   mirror image — not a dialect choice. One core home, every adapter
   binds identically. Interlock: [json.md](../implemented/json.md) grain 1 already
   plans to edit `encodeValue` (the top-level-array fiat); landing that
   fix in the shared home fixes every adapter at once instead of one.
4. **A condition-fold skeleton.** `compile`'s recursion
   (or/and/not/exists/scalar/custom/native/leaf) is IR-structural;
   only the leaves are dialect. A shared fold taking leaf emitters
   gives a new adapter the walk, the arm exhaustiveness, and
   execute-or-throw on unknown arms for free. Honest sizing: medium
   value for kysely-shaped adapters (the expression builder already
   composes), high for raw-SQL strings or a vendor query DSL.
5. **The minimal adapter, named and scaffolded.** Flat
   `select`/`count`/`update`/`delete` emission, a `capabilities`
   literal, an include-executor call — and NOTHING else: no native
   anchor (sheds ~180 lines and the `nativeConditions` flag), cures
   mounted as plugins rather than implemented
   (`lower-uncorrelated-subqueries` today; the planned
   `hydrate-and-filter` / `lower-scalar-aggregates`,
   [plugins.md](../implemented/plugins.md) "Planned plugins"). With
   levers 1–4 landed this is a few hundred lines of leaf emission.
   Whether it ships as documentation or a scaffold is an open
   question; what matters is that the floor has a NAME, so authors
   stop calibrating against the flagship.
6. **The conformance kit — the "without sacrifices" guarantee.** The
   IR's fine print lives in comments today: the subquery
   `IS NOT NULL` contract, `in []` → false, the bounded-count
   subquery rule, `group`'s zero-key exactly-one-row contract, NULL
   comparison semantics, jsonb equality. A third-party author will
   miss some of it. Export the isomorphism harness with FakeAdapter as
   the oracle — seed the fixture matrix, run both, diff — so
   contract-lore becomes red/green. Requires promoting FakeAdapter out
   of tests/helpers into a shippable subpath, which has independent
   value (consumers' own tests want it).
7. **The forwarding pair.** The most common real "custom adapter" want
   is a database behind an API. The IR is JSON by design and
   `Adapter.Request` already reifies statements — ship a client
   adapter (serialize, POST, decode; remote capabilities mirrored) and
   a server handler that wraps ANY real adapter, and most authors
   never write an adapter at all. Standing guidance beside it: plain
   SQL should be a kysely DIALECT, not a new adapter —
   `KyselyAdapter<DB>` already covers everything kysely's dialect
   system does.

## What stays the adapter's

Dialect emission leaves: the operator map, subquery/exists/scalar
shapes, `group`/`having` re-emission, the bounded-count emission.
Transactions. The native anchor and its typing — if the adapter
chooses to offer one, that sophistication is the feature, not
overhead.

## Explicitly not building

- **A mega base class with override hooks** — internals-as-API, the
  shape plugins.md already rejected. Every lever above is an exported
  function the adapter CALLS (the `matcher.scalar` / `decodeAggregate`
  precedent), never a hook core calls into.
- **A second SQL base beside kysely** — dialect breadth is kysely's
  job; duplicating it would fork the reference semantics.
- **Auto-derived capabilities** — the adapter declares its own literal;
  [typed-capabilities.md](typed-capabilities.md) depends on that field
  being the adapter's OWN execution claim, never inferred or widened.

## Sequencing & triggers

Candidate order only — the exploration pass above comes first, and may
reshape or drop levers.

- Levers 2–3 are pure extractions — behavior-neutral, pinned by
  existing tests, worth taking whenever the files are open.
- Lever 6's FakeAdapter promotion is its own small move with
  independent value; the harness export rides it.
- Levers 1, 4, 5 ride the include executor's trigger
  (include-execution.md): the floor should drop before adapter #3
  exists — the reference plan should be written once before it is
  written twice.
- Lever 7 rides a real HTTP consumer materializing.

Open questions: where the promoted walkers and `encodeValue` live
(`Query` namespace vs an `Adapter` helper module — names provisional,
audit the surfaces in context at build); whether the conformance kit
ships its own fixture cast or takes the consumer's models (the
isolated-program lessons suggest its own); scaffold vs documentation
for the minimal adapter.
