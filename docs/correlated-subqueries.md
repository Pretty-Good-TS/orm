# Correlated subqueries: design note & sizing (pre-decision record)

Date: 2026-07-06. Status: **not building yet** — this records the design,
cost map, and the stance to take when demand arrives, so it doesn't get
re-derived (or re-litigated from scratch) later.

## Context: what exists today

`Query.Subquery` (shipped 2026-07-06) is deliberately **uncorrelated**: a
single-column `IN` operand with no outer-table references. That one property
buys three invariants:

1. **Universal executability** — any adapter can run any query: the
   `subqueryConditions` capability only picks between inline SQL and the
   client-side lowering (`Lower.ts` splices literal id-lists via extra round
   trips). Both plans select identical rows.
2. **Alias safety** — `filterAs`/`qualify` never rewrite inside a subquery,
   because nothing inside references the outer scope.
3. **Context-free matching** — the matcher extension evaluates a subquery
   once (`(sub) => values`), no outer row needed.

Correlated subqueries break all three. That is the whole cost story.

## When they're actually needed

The trigger is precise: **the inner predicate references the outer ROW
beyond the association's join key.** Concretely:

```ts
// 1. child-column vs parent-column — the real trigger, no rewrite exists
User.where((u) => u.paymentMethods.some((pm) => pm.kind.eq(u.preferredKind)));
User.where((u) => u.paymentMethods.some((pm) => pm.createdAt.gt(u.lastLoginAt)));
// 2. per-parent aggregate vs parent column
//    (SELECT count(*) …) > u.quota
// 3. greatest-per-group: "pm whose NEWEST charge failed"
```

## What does NOT need them (route these elsewhere)

- **`every(X)`** ≡ `none(not X)` — expressible today, uncorrelated.
- **Aggregates vs CONSTANTS** ("more than 3 payment methods") — uncorrelated
  `id IN (SELECT fk FROM c GROUP BY fk HAVING count(*) > 3)`; needs only
  `groupBy`/`having` on the existing `Subquery` when aggregation (gaps §4)
  lands. Mind the **count bug** (Kim 1982) if ever rewriting to joins:
  zero-child parents vanish from inner-join forms.
- **Hot-path correlated facts** — denormalize (counter caches / maintained
  columns: `chargesCount` exists for exactly this; rides the writes work,
  gaps §1). Turns the correlated query into a plain column filter on every
  backend.
- Engines with joins but no correlated subqueries — the ADAPTER can
  decorrelate mechanically (EXISTS → JOIN+DISTINCT semi-join; NOT EXISTS →
  LEFT JOIN … IS NULL anti-join; aggregates → grouped derived table). Not
  the library's problem.

## Design sketch (if/when built)

- **IR**: new condition kind `{ exists: { model, table, join, conditions } }`
  where inner conditions may be `{ column, op, outerColumn }` (plain JSON —
  a distinct key, like `subquery`, never a special-shaped value). Cap outer
  references at ONE level (the immediate parent scope); error beyond.
  Additive: sits alongside `subquery`, never replaces it.
- **Capability**: `correlatedSubqueries`, separate flag. This is why
  `subqueryConditions` was named narrowly: capabilities freeze their
  contract at adapter-compile time; a broad `subquery: true` would silently
  over-claim for adapters built before the correlated form existed.
- **Builder**: operators accept refs (`eq(value: V | ColumnRef<V>)`), and
  every `whereRefs` proxy gains a **scope identity token** so `pm.kind.eq(
  u.kind)` (outer ref → `outerColumn`) and `pm.kind.eq(pm.status)`
  (same scope → column-vs-column) compile differently, and third-scope refs
  error. Outer refs arrive by closure — no signature changes. Bonus that
  falls out nearly free: same-scope column-vs-column comparisons, an
  independently useful operator-breadth gap.
- **Kysely**: `eb.exists(...)` with the join predicate qualified by the
  OUTER table — and `qualify`/`filterAs` must learn to descend into exists
  subqueries rewriting ONLY `outerColumn` references to the bound alias
  (the exact rewriting the uncorrelated shape was chosen to avoid). The
  alias soundness suite gains a correlated section.
- **Matcher**: evaluation context becomes a row STACK; extension contract
  becomes `exists: (sub, outerRow) => boolean | undefined` (breaking change
  to `Extension`). 3VL extends naturally — EXISTS has cleaner null
  semantics than IN (no NOT-IN footgun), which also means new parity pins.
- **Includes/serving**: an exists inside an include node's conditions
  correlates the CHILD to ITS children — self-contained in the batched
  child query, fine on capable adapters. Serving degrade via
  `matcher.supports` already exists and extends.

## The fallback decision: DON'T build one

Uncorrelated lowering works because a subquery reduces to a LITERAL, valid
in any condition position, statement otherwise unchanged. Correlated truth
varies per outer row, so the only client-side plan is hydrate-and-filter:
strip every top-level conjunct containing an exists (removal must only
WIDEN — under `not`/`or` the whole branch goes; pushdown can degrade to a
scan), run the weakened statement, batch-fetch children by FK, matcher-
evaluate the stripped conjuncts per row. Sound for `all()`, but:

- `limit`/`offset` break (post-filter after LIMIT is wrong → iterative
  over-fetch or refusal);
- `count()` becomes fetch-and-count;
- `updateAll`/`deleteAll` become two-phase select-then-write — a RACE
  WINDOW that doesn't exist today.

Stance: **`correlatedSubqueries` is a hard requirement** — incapable
adapters error loudly, the first capability that gates rather than picks a
plan. Kysely supports it natively; an HTTP adapter supports it by
forwarding; genuinely limited backends use the denormalization rung. This
cuts the build to ~1.5–2× the exists feature (from ~3×+ with fallback) and
keeps `count`/pagination/write semantics asterisk-free.

## Sizing summary (units: the shipped exists feature = 1×)

| Piece | Cost | Notes |
|---|---|---|
| IR + scope-identity builder + ref-accepting operators | ~0.5× | one new concept (scope tokens) |
| Kysely compile + qualify/filterAs descent | ~0.5× | fiddliest correctness work |
| Matcher row-stack + extension change | ~0.3× | breaking Extension change |
| Client-side fallback | ~1.5× + permanent caveats | **cut it** |
| Tests/docs/parity pins | ~0.4× | alias, 3VL, rename, fixture |

## Trigger

Build when users genuinely need parent-column comparisons in `some`/`none`
builders (case 1) and denormalization doesn't fit. Do not build for
`every`, counts, or "completeness" — those have uncorrelated homes above.
