# Narrowed where-refs (plan)

Status: DESIGN, not implemented. Date: 2026-07-11. Split off the
projection review of the same day: projected rows were decided to narrow
by the chain's narrowing accumulator `N` at the RESULT seam (entry
types), and the ref-side question — narrowing the refs the picks
themselves see — was first parked as an exploration, then re-priced
against source the same day and promoted to a design: the cost that
looked decisive (per-state instantiation of the ref surface) does not
survive scrutiny, and the two real costs have named, bounded cures.

## What it is

Apply `N` to the where/order/pick ref surface — `WhereRefs` becomes
narrowing-aware — so a column already pinned by the chain types as its
narrowed literal, and a comparison that can never match is a type error:

```ts
// scope1 = kind eq 'a'
SomeModel.scope1().where((m) => m.kind.eq("b"));
//                                        ^^^ type error: m.kind is
// ColumnRef<"a"> here, and eq's argument narrows with it.
```

Today the chain is legal, correct, and vacuous — well-formed IR that
selects zero rows in every executor, with full matcher parity. Records
and projected rows narrow at the terminal (`Result<Inst, I, N>`;
projection entry types); refs stay wide mid-chain. This design moves the
narrowing upstream into the authoring surface. It is **type-only**: no
IR change, no runtime change, no matcher obligation — the runtime
already executes the vacuous form correctly and continues to.

What it buys: **dead-predicate detection** (a comparison outside the
narrowed domain is dead code — always-empty results, usually
refactoring residue: a scope's literal changed and a downstream `where`
didn't), **sharper completions** (`eq` offers `"a"`, not the column's
whole union), and **symmetry** with the result types that already
narrow.

The stance, owned: this is the first place the type surface refuses
*legal-but-useless* code rather than unrepresentable or unservable
code. The justification is the same one that put capabilities in types
([typed-capabilities.md](typed-capabilities.md)): the values carrying
these comparisons — extracted filters, scope exprs, `Preload.fn`
bodies — travel across function and module boundaries with their types,
where lint's chain-local analysis cannot follow. A lint heuristic
remains the recorded fallback if this design dies (see
[eslint-plugin.md](eslint-plugin.md) "Explicitly not lint").

Reach: `N` accumulates from `narrows`-tagged scope calls
(`Scope.NarrowsOf` — opt-in), criteria-form `where` (`CriteriaNarrow` —
automatic), and the explicit `narrow()` hatch; the builder-form `where`
deliberately never narrows (unchanged here). The feature fires exactly
where records already narrow — `Result`'s reach — on literal-shaped
columns.

## The design

Three pieces, in dependency order.

### 1. Covariant-domain acceptance for ref arguments (the prerequisite)

`ColumnRef` is deliberately invariant in `V` (the `refValue` phantom,
src/model/Relation.ts): operators are methods (bivariant), so without
the phantom `ColumnRef<string>` would flow into
`ColumnRef<"card" | "bank">` positions and a wrong-domain outer
reference would typecheck. `RefOf<V>` accordingly accepts exact-`V`
refs only (modulo nullability). Under per-chain narrowing that anchor
misfires: an outer ref narrowed to `"a"` would be refused where
`RefOf<string>` is expected — a semantically sound comparison.

Note the direction. NARROW ref into WIDE position is always safe (the
values are still strings); wide-into-narrow is the hole the anchor
exists to close and must stay refused. So the acceptance side — and
only the acceptance side — moves from invariant exact-`V` to a
**covariant-domain floor**: comparison args accept any ref whose value
domain is a SUBTYPE of the compared column's. Sketch (names
provisional; check each surface in its own context at build):

```ts
// ColumnRef gains a covariant domain phantom beside the invariance
// anchor (which stays, for every non-argument position):
readonly [refDomain]?: NonNullable<V>;

// RefOf<V> becomes the floor keyed on it — scalar refs stay excluded
// by the optional-never scalarSym key, and nullability keeps today's
// latitude (domains compare NonNullable-normalized; comparisons
// touching NULL data are SQL UNKNOWN, as documented on RefOf):
type RefOf<V> = {
  readonly [refDomain]?: NonNullable<V>;
  readonly [scalarSym]?: never;
  eq(value: never): WhereExpr; // presence floor, SomeColumnRef-style
};
```

`ColumnRef<"a">` then satisfies `RefOf<string>` (`"a"` ⊆ `string`) while
`ColumnRef<string>` still fails `RefOf<"card" | "bank">` — the refusal
the anchor was built for, now carried by the domain phantom instead of
blanket invariance. Obligations: rework every comparison signature
(`eq`/`neq`/`in`, `Comparable`, `like`, `ScalarRef`'s ref-accepting
arms) onto the floor, and re-audit the invariance anchor's other
consumers (order picks, `SomeColumnRef`, groupBy pick floors, the
served-aggregate `refName` overload floors) to confirm none of them
relied on argument-position invariance. On its own this piece is a pure
refactor — all refs are wide today, so nothing user-visible changes
until piece 2 lands.

### 2. `N`-aware refs, dual builder overloads

`WhereRefs<Inst>` (per-model constant today) gains the narrowing
parameter: each own-column member's `V` is the `N`-narrowed type —
the same `N`-application `Result` already performs, per member. Every
surface handing refs to a callback threads the chain's `N` into it.

Extracted wide filters (`WhereBuild<Inst>` — filters passed as
variables are a house idiom) would stop matching a narrowed callback
parameter under contravariance. The escape is a **dual builder-form
overload**: narrowed refs FIRST (inline callbacks get contextual
narrowing and the dead-literal error), wide refs SECOND (extracted
values keep working, losing only the narrowed diagnostics they never
had). This does not trip the opacity constraint — `BuildOpaqueN`'s rule
is that opacity must never ride overload CHOICE, and both overloads
carry the identical conditional-on-return, so whichever matches,
opacity computes the same (`where` already carries four overloads; the
builder FORM stays conditional-on-R). The overload pair repeats on
every pick/filter surface: `where`/`some`/`none`/`every`/`order`
callbacks, aggregate picks, and projection's picks when built.

### 3. Per-op scope: `eq`/`in` only

Narrowed comparison args invert for `neq` — the tautologous form
(`neq("b")` after narrowing to `"a"`) would become unwritable while the
vacuous form (`neq("a")`) stayed the only writable one. Ordering ops
don't interact (narrowing is literal-equality-shaped; ranges aren't
representable in `N`). So only `eq` and `in` arguments narrow; every
other op keeps the column's declared type. `in` narrows per-element
(`readonly V[]` with the narrowed `V`).

## Constraints and obligations

- **Pins before trust.** The checker-cost story is favorable on paper —
  members resolve lazily (the depth-capped path recursion is only
  walked where code chains), `Relation`/`Result` are already per-state
  instantiations, distinct `N` states are bounded by the chains a
  program writes, and assignability verdicts cache per type pair. But
  the recursion-limiter episode (nested encodings
  assumed-true-and-cached, caught only by the width-poisoning pin) sets
  the discipline: land the width-poisoning pins and the
  handle-assignability fixtures WITH piece 2, and treat a limiter trip
  as a design falsifier, not a tuning problem.
- **Any-degradation fixtures per surface.** `(m: any) =>` bodies must
  keep degrading benignly (wide/`any` types, never spurious errors),
  on both overloads of every surface the pair lands on.
- **The wide overload must stay reachable.** A fixture per surface pins
  that an extracted `WhereBuild<Inst>` value still applies on a
  narrowed chain (falls through to the wide overload) — the idiom this
  design must not break.
- **Runtime untouched, pinned.** The vacuous form remains executable
  (casts escape types); matcher/SQL parity fixtures for it already
  exist and must not be "fixed."

## Explicitly not building

- **`neq`/ordering-op narrowing** — the inversion above; `eq`/`in` are
  the whole surface.
- **Builder-form `where` narrowing `N`** — unchanged; it never narrows
  (the criteria form and tagged scopes are the narrowing doors).
- **The lint rule** — deferred as the fallback, recorded in
  [eslint-plugin.md](eslint-plugin.md); building both would split
  ownership of one diagnostic.
- **Builder-token branding of refs** — `RefOf` stays unbranded per
  builder; outer-ref DEPTH remains lint's
  (`outer-ref-one-level`). This design narrows value domains, not
  capture scopes.

## Sequencing and interactions

1. **Covariant-domain acceptance** (piece 1) — standalone, invisible,
   fully testable via existing correlated-comparison fixtures.
2. **`N`-aware `WhereRefs` + dual overloads + `eq`/`in` narrowing**
   (pieces 2–3), with the pins landing in the same change.
3. **Projection convergence** — nothing here blocks
   [projection.md](../implemented/projection.md), which ships result-seam narrowing
   regardless; when THIS design lands, projection's entry types get
   narrowing directly from the picked ref's `V`, and the entry-level
   `N`-application becomes redundant there (records keep `Result`'s —
   record property types don't come from refs).

Open questions: whether the narrowed completions justify narrowing
`in`'s elements or only `eq` (start with both; `in` costs nothing
extra); whether the dual overload's resolution order interacts with the
criteria overload on `where` (probe at build); and whether piece 1's
floor can replace `RefOf`'s union form everywhere or only in
argument positions (audit at build — the union is documented as the
nullability-latitude carrier).
