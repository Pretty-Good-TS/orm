# Preloadable annotations: exploration record

Status: **EXPLORED 2026-07-10 — NOT DECIDED, NOT PLANNED.** This document
is deliberately standalone: nothing elsewhere links to it or depends on
it, so deciding against the feature costs nothing. It exists because the
exploration produced findings (a half-price cost estimate, and one
structural risk) that should not have to be re-derived when the question
comes back — most likely when projection.md's `annotate` work starts.

## What it would be

Named computed members on records, demanded through preload specs like
everything else — the spec-composable face of `annotate`:

```ts
const users = await User.includes([
  { paymentMethods: {} },
  Preload.annotate(User, {
    pmTotal: (u) => u.paymentMethods.cards().sum((pm) => pm.chargesCount),
    bio:     (u) => u.profile.bio,     // singular-path scalar
  }),
]).all();

users[0].pmTotal;   // number | null — a plain sync member
users[0].bio;       // string | null — no profile record was loaded
```

Unlike aggregate-verb demands, the value is a NAMED member on the record:
sync, enumerable (survives spread/serialization), and available at the
ROOT record, with no chain to re-spell at the access site.

## The motivating case (and its null alternative)

The main motivation on record: **reuse of a long demand definition.** An
aggregate demand's access site must re-spell the whole chain —
`user.paymentMethods.cards().sum((pm) => pm.chargesCount).value` at every
read — because the chain IS the serving identity. An annotation names the
definition once in the spec and every access site says `user.pmTotal`.

The null alternative already exists and must be weighed honestly: an
ordinary function names the access just as well —

```ts
const pmTotal = (u: Preload.Resolved<typeof spec>) =>
  u.paymentMethods.cards().sum((pm) => pm.chargesCount).value;
```

— and is composition-safe (no shared namespace), rename-safe, and free.
What the function form cannot do: put the value ON the record (spread /
`JSON.stringify` / handing a self-contained object across a boundary), and
it needs an import at each consumer. That delta — not "naming" per se —
is the honest residual value of the feature for the reuse case.

## The central risk: alias collisions under composition

This is the reason to hesitate, and it is structural, not cosmetic.
Every other element of the spec grammar merges by UNION with identity
derived from the definition itself: record branches OR by scope
name+args; aggregate demands accumulate keyed by (verb, column, chain) —
the "name" of an aggregate demand IS its definition, so two same-named
demands are the same demand. Annotations break that property: the alias
is CHOSEN, the definition varies independently — making annotations the
only spec element whose merge can **conflict** rather than union.

And composition is the system's whole idiom (`Preload.fn`, specs folded
by reference): two independently-authored serializers can both define
`total` with slightly different bodies, and the COMPOSER — who wrote
neither — is the one who discovers the conflict, at query time (bodies
are callbacks; they resolve against association targets at include time,
so spec-build cannot always compare them). The fix (rename one) means
editing a callee's spec AND all its access sites.

Mitigations examined:

- **Structural dedupe at resolve** — both entries resolve to `Query.Scalar`
  IR; structurally-equal scalars (stable serialization) collapse to one
  node. This makes diamond composition free AND absorbs
  same-definition-re-authored collisions; only genuinely different
  definitions conflict. Necessary, not sufficient.
- **Loud refusal on true conflicts**, naming both definitions. Correct but
  lands on the composer; the failure is discovered far from either author.
- **Type-level conflict detection** — MergeIncludes can compare the two
  entries' types (value type, picked-column phantom, expr type with
  literal args) and produce an error type at the COMPOSE site, at
  spec-build time. Catches most conflicts early (different columns,
  different literal scope args); cannot catch dynamic-arg or
  same-shape-different-runtime cases. Good, not airtight.
- **Namespacing/prefixing conventions** — social, not structural; rejected
  as a design answer.

Verdict on the risk: livable with structural-dedupe + type-level
detection + loud runtime refusal, but it permanently makes annotation
aliases a per-model namespace shared across every composed spec — a kind
of coupling nothing else in the preload system has. Any future decision
to build this must accept that explicitly.

## Cost findings (why it's half-price, if built)

Explored against the machinery as of 2026-07-10 (aggregate preloads
built; see aggregate-preloads.md — no dependency, just chronology):

- **Emission/adapters/batching: ~zero.** The `aggregate` IncludeNode
  already attaches scalar values to any level's rows INCLUDING the root
  (top-level nodes carry `parentTable` = the root table). Annotations are
  the same nodes under caller-chosen aliases.
- **Demand building: ~free.** The where-side `whereRefs` proxy already
  produces `ScalarRef`s for BOTH association aggregates and singular-path
  columns; an annotation body is "run the callback against
  `whereRefs(model)`, take the ref's `Query.Scalar`". Emission, shadow
  refusals, and null semantics are inherited.
- **One decode wrinkle:** entry codecs need the terminal model CLASS
  (min/max and path columns decode through the column's own codec), but
  the ref carries only IR (model NAME). Annotation resolution must walk
  the association steps itself to recover the class — small new plumbing.
- **The real cost is one type dimension:** RecordType gains an
  intersection of `{ [alias]: V }` members derived from the spec (value
  types ride the `ScalarRef<T>` the callback returned), alias-vs-column
  collision refusal, and a MergeIncludes arm for alias maps. NO Loaded, NO
  thenables, NO serving rules, NO overload synthesis — members are sync
  and either exist or are a type error; subsumption is plain width
  subtyping. Simpler than the aggregate-verb type machinery.
- **The root-slot answer** (the include tree is association-keyed; the
  root record has no key): generalize the ROOT argument of
  `includes(...)` to the demand-value grammar the association positions
  already speak — a children tree is one root demand,
  `Preload.annotate(...)` another, an array merges them
  (`NormalizeValue` machinery as-is). Root annotations sit under an
  internal symbol key in the merged tree, merge-produced, never authored
  (the `recordsKey` pattern).

Estimate: roughly HALF the aggregate-preloads build, scoped to
scalar-bodied annotations (association aggregates + singular-path
columns). Arbitrary computed SQL expressions are a later tier belonging
to projection.md (`Select.computed`, per-entry codecs, native surfaces).

## Why it was deferred

- The marginal value over shipped machinery is thin TODAY: aggregate
  verbs are already sync (`.value`), already root-capable for the root's
  associations, already spec-composable. The residuals are naming/
  serialization ergonomics and path scalars (which save bytes, not
  queries).
- Zero usage evidence — aggregate preloads were hours old and unconsumed
  at exploration time; this would layer a convenience on a convenience.
- It front-runs projection.md's `annotate`, whose design should own the
  "records with extra typed members" type dimension; built together, the
  include-value form is the primitive and the relation verb is sugar —
  one mechanism, designed once.
- Two ways to read a count (`pmTotal` vs `.cards().sum(...).value`) is a
  vocabulary tax against the one-way-to-say-it grain; acceptable only if
  the naming/serialization value proves out in real code.

**Triggers that would reopen the question:** real serializer code where
long access chains or root-level computed values keep getting
hand-assembled; starting projection.md's annotate work (then build both
faces at once); an HTTP/client adapter where trimming records to path
scalars matters on the wire.

## Further pros and cons (second pass)

Pros:

- **A migration path to denormalization.** An annotation can later become
  a REAL column (counter cache — gaps §1) without touching any access
  site: the name abstracts over computed-vs-stored. With verbs, moving
  `count()` to a maintained column rewrites every read
  (`.paymentMethods.count().value` → `.chargesCount`). This is the
  strongest argument not in the first pass — it connects directly to the
  "hot paths denormalize" rung in correlated-subqueries.md.
- **Enumerability for data-driven tooling.** The project already invests
  in enumeration (`Model.scopes`/`Model.columns`, and the declared `meta`
  bag a UI keys its own visibility flags off).
  Verb-served values are invisible to reflection; a generic table/admin
  component iterating a record's entries can render annotations but can
  never discover a chain demand. If enumeration-driven UIs matter,
  members are the only participating shape.
- **"Order by X and show X" in one definition.** Scalar ordering exists,
  but the sorted-by value is invisible on results without re-demanding
  it; an annotation is both sort key and displayed value.
- **Perf nudge toward inline projection.** Annotate work would motivate
  adapters to project root-level scalars in the MAIN select
  (`SELECT *, (scalar) AS alias`) — zero extra round trips at the root.
  (Legal for existing aggregate nodes today as a pure execution
  strategy; annotate is what would force the seam.)
- **Typed familiarity for AR migrants** — `select("…, (subquery) AS x")`
  + `record.x` is a common ActiveRecord pattern; this is its typed,
  rename-safe version.

Cons:

- **The writes footgun class.** Annotations are enumerable OWN members;
  once writes land (gaps §1), `create({ ...record })` and other
  spread-into-write patterns will carry annotation keys toward
  INSERT/UPDATE. Dirty tracking keyed by columnNames filters them, but
  spread paths need explicit runtime refusal. Verb-served values cannot
  leak this way — they are not on the record.
- **Elevated trust in stale values.** Store and annotations are equally
  snapshots, but a MEMBER reads like a column, and columns refresh
  naturally on refetch — `user.pmTotal` will be trusted with
  column-grade credibility and silently lie after a mutation.
- **Serialization over-exposure** — the mirror of the serialization pro:
  values demanded for internal logic ride along in every
  spread/stringify. The function form makes exposure explicit; members
  make it ambient.
- **Record-shape non-uniformity.** Same-model records from different
  queries carry different member sets. Fine under width subtyping, but
  it quietly forecloses a future identity map (one row → one instance,
  plausible under the Effect rework — instances can't be shared across
  queries demanding different annotations), and `Model.is`/`instanceof`
  narrowing yields the base type, dropping annotations behind
  polymorphic narrowing.
- **Type-instantiation cost.** Every distinct spec mints a distinct
  record type with a mapped alias intersection; large apps composing
  many specs compound checker work beyond what the aggregate machinery
  already pays.

Net effect on the verdict: reinforcing, not reversing — the two
strongest new pros (denormalization path, enumerability) both depend on
FUTURE neighbors (writes/counter caches, data-driven UIs), which is one
more reason to decide when those neighbors exist rather than now.
