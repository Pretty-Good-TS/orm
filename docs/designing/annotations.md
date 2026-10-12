# Annotations: records with computed members (fork record)

Status: FORK RECORDED 2026-07-11 — deliberately deferred; no contender
is scheduled. Revisit note added 2026-10-11 (derived values): the
"no Select arm" decision no longer holds for own-column derivations; see
the note before Naming. Split out of [projection.md](../implemented/projection.md) during its
2026-07-11 review: an annotation EXTENDS the record world — each record
gains a named computed member — where projection LEAVES it, so the two
were never one concept; they shared a doc only because both fill
[aggregation.md](../partially-implemented/aggregation.md)'s output
gaps. This doc owns aggregation.md's grain 2 ("per record" aggregates)
and the `annotate` verb projection.md originally carried. The
spec-composable face was explored in
[annotation-preloads.md](../exploration/annotation-preloads.md)
(2026-07-10: the half-price cost finding and the alias-collision risk);
this doc consumes those findings and does not restate them.

Examples reuse the generic cast: `SomeModel` with `things =
hasMany(Thing)`, `parent = belongsTo(Parent)` where
`Parent.owner = belongsTo(Owner)` (`owners.name`).

## What it would be

Records plus named, sync, enumerable computed members — grain 2, in
whichever authoring face wins:

```ts
// Verb face (projection.md's original shape):
const recs = await SomeModel.annotate((m) => ({
  n: m.things.count(),
  ownerName: m.parent.owner.name,     // singular-path scalar
})).all();
// ((SomeModel record) & { readonly n: number;
//                         readonly ownerName: string | null })[]

// Spec face (the exploration's shape):
Preload.annotate(SomeModel, { n: (m) => m.things.count() })
```

## Why a fork and not a plan

When projection.md was drafted (2026-07-08), `annotate` was the only
route to "record plus computed value." The machinery that shipped in
the following two days changed the landscape:

- **[Aggregate preloads](../implemented/aggregate-preloads.md)** (BUILT
  2026-07-10) serve per-record association aggregates as verb demands —
  `record.things.count().value` is sync, typed, spec-composable, and
  works at the root. The headline use case is covered.
- **The [exploration](../exploration/annotation-preloads.md)** priced
  the spec face at roughly half the aggregate-preloads build on that
  machinery, and surfaced the structural risk: chosen aliases are the
  only spec element whose composition can CONFLICT rather than union.
- **[json.md](../implemented/json.md) grain 3** rules that verb-served aggregates do
  NOT serialize (no key to appear under) — creating the one residual
  need nothing else fills: computed values in `toJSON` output.

So annotations are no longer load-bearing; they are an ergonomics-and-
serialization layer whose value depends on neighbors (writes, real
serializer code, enumeration-driven tooling) that don't exist yet. The
exploration's verdict — decide when the neighbors exist — holds. What
is new here: the pieces that DON'T depend on the outcome are decided,
below, so no contender reopens them.

## Decided 2026-07-11 (hold under every contender)

- **Execution: aggregate include nodes; `Select.computed` will NOT
  exist.** Whatever face wins, an annotation lowers to the built
  `aggregate` IncludeNode (a `Query.Scalar` correlated to the parent
  table) via the root-slot generalization the exploration sized — no
  new IR field, no new adapter obligation, no new gate walker, and the
  planned lower-scalar-aggregates plugin cures these nodes on limited
  adapters with zero extra wiring. The batched side-query plan executes
  them today; [include-execution.md](include-execution.md) records why
  the inline `SELECT *, (…) AS alias` emission stays reachable later as
  a pure adapter strategy (rung 2) — which is also what closes the
  two-query snapshot skew that annotation members' column-grade
  credibility wants.
- **Aliases never touch SQL.** The aggregate node's indexed alias
  discipline (`$agg:<key>:<n>` — synthesized, because Postgres silently
  truncates identifiers at 63 bytes) is inherited whole; the caller's
  chosen name is a TS property only. The surface's remaining obligation
  is type-level: refuse an alias that collides with a column (or
  another annotation) as a record member — width subtyping alone won't
  catch it.
- **Decode: the entry codecs as built** (`decodeAggregate` — count
  fixed-integer, sum/avg fixed-numeric, min/max through the column's
  own codec), plus the one known wrinkle: a singular-path column
  decodes through the TERMINAL model's column codec, and the IR carries
  only the model NAME — resolution walks the association steps to
  recover the class (the exploration's finding).
- **Typing: an intersection member, never a column** — no rename
  obligation, not settable, no dirty-state interaction (unchanged from
  aggregation.md). Annotated records serve preloads exactly as their
  un-annotated selves do: the member is outside the column set, so
  subset-identity is untouched.
- **Gating and parity are inherited**: `nodeHasScalar` already gates
  the node on `scalarSubqueries`; matcher evaluation is the shared
  scalar fold; a serving matcher without table access degrades to a
  lazy query, like every scalar position.

## The contenders

1. **Relation verb only** (`SomeModel.annotate(pick)`) — ad-hoc,
   per-query. No spec composition means the alias-collision risk
   VANISHES (one author, one object literal; TS refuses duplicate
   keys) — but also no reuse: the definition re-spells at each query.
2. **`Preload.annotate` as the primitive, the verb as sugar** — the
   exploration's framing ("one mechanism, designed once"). Buys spec
   reuse and root-capable composition; accepts the collision risk with
   its three mitigations (structural dedupe at resolve, type-level
   conflict detection at compose, loud runtime refusal naming both
   definitions).
3. **The whole-record pick entry** — projection.md's former open
   question, moved here:
   `select((m) => ({ rec: m, n: m.things.count() }))` subsumes
   annotations from the VALUE side. A different animal on inspection:
   the result is a projected row CONTAINING a record, not an extended
   record — spreads and serialization see `{ rec, n }`, not a record
   with a member — and whether handles and preload serving survive
   inside a projection row is its own question. Recorded as a contender
   because it needs no record-world type dimension at all.
4. **Don't build** — aggregate-preload verbs plus ordinary named
   functions (the exploration's null alternative) cover everything
   except the residuals below.

## The residuals (what only annotations deliver)

- **Serialization** — the strongest concrete want: json.md's `toJSON`
  serializes members, never verb demands; an annotation is the only
  shape that embeds a computed value in a payload.
- **Enumerability** for reflection and data-driven tooling
  (`Model.columns`/`Model.scopes` precedent — verb-served values are
  invisible to iteration).
- **The denormalization path**: an annotation can become a REAL column
  (counter cache) without touching any access site.
- **Singular-path columns on records** without loading the associated
  record — saves bytes, not queries.
- **Order-by-X-and-show-X** in one definition (scalar ordering exists;
  the sorted-by value is invisible on results without re-demanding it).

## The risks (exploration's, summarized)

Alias collisions under composition (contender 2 only); the writes
footgun (enumerable members ride `create({ ...record })` spreads —
needs explicit refusal when writes land); stale-value trust at
column-grade credibility (mitigated at every level by
include-execution's rung 2); record-shape non-uniformity (forecloses a
future identity map; `Model.is` narrowing drops members); per-spec type
instantiation cost.

## Triggers (decide when one fires)

- **A derived group key under `groupBy(...).all()` that the matcher
  cannot evaluate** (an opaque derivation), or any other want for a
  database-computed own-column value beside a record: see the revisit
  note below. Derived values made the Select arm both necessary and
  cheap.

- **json.md grain 3 ships (it did, 2026-10-12) and real payloads want
  computed values embedded** — grain 3's own revisit note (the AR `methods:` analogue)
  and this fork are the same conversation.
- **Serializer or UI code in anger**: long access chains or root-level
  computed values being hand-assembled, or an enumeration-driven
  table/admin component that can't discover verb demands.
- **Writes/counter-cache work** — the denormalization pro depends on
  that neighbor existing.
- **A wire-thin client adapter** where trimming records to path scalars
  matters on the wire.

The exploration's remaining trigger — "starting projection.md's
`annotate` work" — is retired: projection ships the value world without
annotations, by decision (2026-07-11).

## Revisit note 2026-10-11: derived values give annotations a second job

[derived-values.md](../implemented/derived-values.md) (built in two slices, 2026-10-10
and 2026-10-11) changed one premise above. Every value position in the IR
is now a uniform operand (`Query.StatementOperand`: a column or scalar
leaf under zero or more derivations), and a derivation over an OWN
column (`twice(r.amount, { by: 2 })`, `r.data.at("weight")`) is a first
class value the database computes. That creates a need the 2026-07-11
decision did not foresee.

**The need.** The buckets form, `groupBy(key).all()`, loads records
through the ordinary select and partitions them client-side by the
key's value. For a column key the value is the record's own property.
For a derived key there is no property: the value exists only if
something computes it. Slice 2 computes it client-side, evaluating the
key operand over each loaded record's wire row through the matcher
(`Lower.operandOver` over `Reflect.rowOf(record)`), the path derived
preload serving already takes. That works for every derivation that
carries an evaluator and refuses, by name, an OPAQUE one (a definition
with no `evaluate`, say a plugin's `ts_rank`), because nothing in
process can compute it. The database could, if the select asked it to.

**Why the decided execution does not cover it.** "Annotations lower to
aggregate include nodes, `Select.computed` will not exist" assumed every
annotation is a correlated `Query.Scalar` over an ASSOCIATION. A
derivation over an own column is not: expressing it as a scalar would
need a self-correlated singular subquery (`SELECT f(c2.amount) FROM
charges c2 WHERE c2.id = charges.id`), which the IR cannot spell (it
carries no aliases, and the builder refuses a correlated reference to a
table that reappears inside the chain for exactly that reason). So the
only honest home for "this value, computed by the database, beside the
record" is a Select-level arm.

**What that arm would be.** `Select.annotations: { entries: readonly
StatementOperand[] }`, each entry coming back under a positional alias
(`$a:<index>`, the `$p:<index>` and `$g:<index>` rule), stripped from
the row before the record decodes and decoded through the entry's
operand (the output column on a derived node's annex, a column's own
codec, an aggregate's declared kind). Adapters: kysely adds the
expressions to the select list; FakeAdapter evaluates them through the
matcher, which it is. Core: the record decode sets the aliases aside;
`Lower`'s gate walkers include the entries (a scalar leaf gates on
`scalarSubqueries` like every scalar position); the six rewriting
plugins pass the entries through or map their scalar leaves, as they do
projection entries; `translate-driver-dates` learns the alias the way it
learned `$g:<index>`. An aggregate scalar is a `StatementOperand`, so
the arm subsumes the aggregate-include-node form for root-level
annotations rather than competing with it; nested (per-include)
annotations keep riding include nodes, where the parent's row is the
scope.

**What it changes above.** The buckets form moves onto this arm when it
exists and the opaque restriction lifts; the "Aliases never touch SQL"
decision holds (`$a:<index>` is synthesized); the typing decision holds
(an intersection member); the "Execution: aggregate include nodes" line
becomes "aggregate include nodes for nested annotations, the Select arm
at the root". Nothing else is reopened. This is now the strongest
trigger below: derived values make the arm cheaper (every consumer
already folds an operand) and the first user is core itself.

## Naming (open, decide at build)

`annotate` vs `with`/`compute` — moved from projection.md's open list.
"Annotation" stays the concept word regardless (the exploration
established it; Django's term for exactly this semantic). The `select`
allocation is unaffected: projection keeps `select` — the meaning SQL,
Kysely, and Prisma users expect — which is what pushed this feature to
a distinct name in the first place.
