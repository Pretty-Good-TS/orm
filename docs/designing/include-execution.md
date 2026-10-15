# Include execution: collapsing preload round trips (plan)

Status: DESIGN, not implemented. Date: 2026-07-11. No build trigger yet —
recorded so the headroom is not re-derived (the
[annotation-preloads](../exploration/annotation-preloads.md) discipline,
though this doc IS linked from the ladder's consumers). Split off the
same-day [projection.md](../implemented/projection.md) review: `annotate`'s execution
options came down to "reuse the batched aggregate-node emission" vs
"inline in the main select", and the choice is only safe to make cheaply
because the inline emission stays reachable later with zero design
change. This doc records why that is true, what the strategies are, what
each one costs, and the order they'd be worth building. It deliberately
does NOT decide `annotate`'s shape — that stays
[annotations.md](../implemented/annotations.md)'s (split out of projection.md later
the same day).

Examples reuse the generic cast: `SomeModel` (table `some_models`) with
`things = hasMany(Thing)` (table `things`, fk `some_model_id`),
`parent = belongsTo(Parent)`, and `targets = hasMany(Target)` through
`Link`.

## First principles: the IR demands, the adapter plans

- **An include node's contract is a result, not a plan.** It promises
  "these child rows / this value, attached to these parent rows" —
  statement COUNT is not part of the contract, and never was. The
  standing parity obligation (identical IR selects identical rows and
  values — the isomorphism suite) is the whole spec; how many round
  trips an adapter spends meeting it is its own business. This is the
  server-side mirror of [plugins.md](../implemented/plugins.md)'s
  organizing principle — client-side plans are adapter responsibility;
  so are server-side ones.
- **Nodes never interact, so strategy is per-node.** The IR has no joins
  and no aliases; every include node routes to its parent independently
  ([joins.md](../partially-implemented/joins.md)). There is no shared
  join tree for two nodes to conflict in, so an adapter may batch one
  node, inline another, and JSON-aggregate a third IN THE SAME
  statement plan. Per-node mixing is what makes every rung below
  adoptable incrementally.
- **No strategy ever surfaces.** ActiveRecord's `preload` /
  `eager_load` / `includes`-that-picks trio is the mechanism leaking
  into the API — the exact leak joins.md's stance exists to prevent.
  Strategy lives inside the adapter; the relation surface never grows a
  hint verb.

## The baseline (what runs today)

Per include level: one batched query per RECORD node
(`SELECT * FROM things WHERE some_model_id IN (<parent ids>)`;
belongs-to batches by DISTINCT fk), and one side query per AGGREGATE
node (`SELECT id, (scalar) AS $agg:… FROM some_models WHERE id IN (…)`,
values merged onto parent rows). Round trips grow with nodes × levels.
This is AR's `preload` strategy — the default and usually best one —
with full parity, and nothing below deprecates it: the batched plan
remains the reference semantics and stays legal everywhere.

## The ladder

Rungs in cost order; each is a pure execution change inside one
adapter, invisible above the statement seam.

### Rung 1: merge same-level aggregate side queries

Today each aggregate node gets its own side query. Same-level nodes
share the parent table and id list by construction, so they merge into
one: `SELECT id, (s1) AS a1, (s2) AS a2 FROM some_models WHERE id IN
(…)`. Trivial, no edges, worth taking whenever the code is open anyway.

### Rung 2: inline scalars into the level's fetch query

Fold each aggregate node into the statement that fetches its level's
rows:

```sql
SELECT *, (SELECT count(*) FROM things
           WHERE things.some_model_id = some_models.id
             AND kind = 'card') AS "$agg:things:0"
FROM some_models WHERE …
```

Applies at EVERY level, not just the root — each level's fetch query
can carry that level's scalars. Why it is semantics-preserving:

- `compileScalar` output is position-independent: its outer refs name
  the parent table, the IR's no-aliases/no-joins invariants mean the
  fetch query's `FROM` is that table verbatim, and the shadow refusal
  guarantees the parent table never appears inside the scalar's own
  chain — no capture is possible.
- The row set is identical by construction: the batched side query
  computes for the fetched ids; the inline form computes for the
  emitted rows of the same statement.
- Rows already carry `node.alias` keys after the batched plan's merge
  step; inline delivers them one step earlier. Record decode reads
  declared columns and never sees alias keys, in both plans.
- Snapshot consistency IMPROVES: rows and their computed values come
  from one statement instead of two, so a concurrent write can no
  longer skew a value against the row it rides on. (Never promised —
  the batched plan stays legal — but it is the direction `annotate`'s
  column-grade credibility wants.)

One recorded edge: **sorted-and-limited reads.** The batched plan
computes scalars for exactly the fetched ids by construction. The
inline plan leaves deferral to the database — Postgres usually
postpones expensive target-list items below the Sort node, but that is
plan-shaped, not guaranteed, so a `SELECT *, (scalar) … ORDER BY …
LIMIT 10` may evaluate the scalar for every scanned row. The strategy
can consult order/limit presence per statement (inline when unlimited,
side query when sorted+limited), or accept the risk; decide at build
with `EXPLAIN` fixtures.

Observable deltas, neither semantic: recorded query logs change shape
(adapter-local test pins update with the adapter), and a scalar failure
(the >1-rows singular error) now fails the fetch statement instead of a
side query — the read rejects either way.

### Rung 3: JSON-aggregated record nodes

Record nodes return a SET per parent row — sets don't fit select-list
columns, which is why rung 2 can't reach them. JSON aggregation makes
them fit:

```sql
SELECT *,
  (SELECT coalesce(json_agg(to_jsonb(c)), '[]')
   FROM things c
   WHERE c.some_model_id = some_models.id AND c.kind = 'a') AS "$inc:0"
FROM some_models WHERE …
```

Singular nodes inline as one JSON object (`to_jsonb` of the single row,
NULL for none); nesting recurses — a child's own includes build inside
the child's JSON — so an arbitrarily deep include tree loads in ONE
round trip. This is the shape Prisma (relation-joins mode) and Drizzle
(relational queries) execute on Postgres, and what Kysely's
`jsonArrayFrom` helpers exist for. Unlike rung 2, it has REAL
tradeoffs, which is why it is a per-node choice and not a default:

- **Everything passes through JSON's type system.** Temporal columns
  arrive as ISO text — already fine: the temporal decode is
  driver-tolerant by design and accepts text. But bigint/numeric
  survive exactly on the wire (Postgres emits full-precision number
  tokens) and die at `JSON.parse` — JS floats past 2^53. The emission
  must cast such columns to text inside the JSON build, or the decode
  must parse numerics aware. A per-column-type audit is this rung's
  entry gate.
- **Payload bloat.** JSON text of child rows is bulkier than
  protocol-native rows; the round trips saved buy bytes spent.
- **Belongs-to inverts the economics.** The batched plan fetches each
  distinct parent ONCE (`WHERE id IN (<distinct fks>)`); inline JSON
  duplicates the same object into every referencing row. High fan-in
  makes batching strictly better — the sane heuristic is direction:
  hasMany inlines, belongsTo batches.
- **Through nodes need the correlated rewrite.** The batched plan
  routes through paths by semi-join over the parent id list; the
  correlated form needs the per-parent exists chain instead — the
  where-side emission (`buildScalar`'s routing) already builds exactly
  that chain for scalars, but the record-set variant must be verified
  at build, not assumed.
- Attachment order is unspecified in both plans (order is not a preload
  concept) — no contract moves.

### The endpoint, for orientation

All rungs composed: a whole include tree — records, aggregates,
`annotate` when it lands — in one statement, mixed per node with
batching wherever batching wins. Available, never mandatory, and
reached without the IR, the surface, or the matcher moving once.

## Shared primitives: lowering the adapter floor

The ladder is opt-in, but the FLOOR is not: the include walk — level
ordering, id collection, per-node batched queries, value/row attachment
(`attachIncludes`) — is adapter code today. Kysely owns one, FakeAdapter
owns its in-memory analogue, and every future SQL adapter would write it
again. The burden worth removing is the reference plan itself, not the
rungs. (The executor is the largest lever of a broader set — the rest of
the adapter floor is [adapter-authoring.md](adapter-authoring.md)'s.)

- **The include executor.** The batched reference plan written ONCE,
  exported as a helper the adapter CALLS — the `matcher.scalar` /
  `decodeAggregate` precedent: a library for adapter authors, never
  hooks core calls into (plugins.md's internals-as-API rejection is
  respected by construction). A new SQL adapter implements the flat
  statement primitives, calls the executor from its `select`, and gets
  correct preloading for free; the isomorphism suite tests the shared
  walk once. It must cover ALL node kinds — `polymorphicBelongsTo` and
  `via` included, whose attachment logic (`Polymorphic.key` grouping,
  delimited-id restoration) is the subtlest parity code in the current
  walk. A forwarding adapter ignores it entirely and ships the
  tree over the wire — which is exactly why includes stay in the IR.
- **The projection unlock.** The executor's clean form waited on
  [projection.md](../implemented/projection.md) — UNLOCKED 2026-07-11
  (projection entries BUILT, column AND scalar): EVERY side query
  in the batched plan is now portable IR. The record-node query already
  is a plain select (`fk IN (…)` + scope conditions), and the aggregate
  side query IS a projection statement
  (`{ k: { column: "id" }, v: { scalar } }`). The executor then drives
  ordinary statements through `context.run`, which fixes a standing
  observability gap as a side effect: today the adapter's internal
  preload queries are invisible to the plugin stack — a tracing plugin
  sees one select request while the N side queries happen behind it. As
  first-class requests they are traced, `lower-uncorrelated-subqueries`
  applies to them uniformly, and `lower-scalar-aggregates` (built)
  cures aggregate side queries on limited adapters with zero extra
  wiring. The reverse link is recorded: projection.md's sequencing
  item 4 names this executor as its consumer.
- **Rung leaves, shared decision logic.** With the executor shared,
  each rung splits into shared logic plus a dialect-sized leaf:
  - Rung 1 lives entirely in the executor — the same-level merge
    benefits every adapter that calls it.
  - Rung 2's when-to-inline heuristic (the sorted-and-limited edge) and
    alias synthesis (the indexed discipline) are shared; the adapter
    contributes one function — "add this compiled scalar to this select
    list" — a few lines around `compileScalar` on kysely.
  - Rung 3's entry audit largely dissolves: casting numerics to text
    inside the JSON build makes payload values IDENTICAL to what the pg
    driver hands back natively (numerics arrive as strings today;
    temporal decode already tolerates ISO text), so the existing column
    codecs decode JSON-aggregated children verbatim — no parallel
    decode path. The which-columns-cast list derives from column
    metadata, which CORE knows through model reflection; the adapter
    contributes only the dialect emission
    (`json_agg`/`to_jsonb`/`coalesce`).

The net contract for adapter authors: flat statements plus one executor
call is a complete adapter; the rungs are optional dialect leaves handed
to shared decision logic.

## Why this never becomes `eager_load`

AR's `eager_load` (one LEFT OUTER JOIN query, client-side dedup and
reassembly) exists to serve two masters at once: single-query loading
AND filtering the parent by association columns
(`.where(x: {…}).references(:x)`). Serving both from one join tree is
what makes it bad — sibling includes multiply into Cartesian row
explosions, and the folkloric `.distinct` chaser follows. This ORM
split the masters at the design level: filtering by associations is
semi-joins and scalars (shipped; `EXISTS` never multiplies), loading is
include nodes. So the row-multiplying strategy is never needed, and
rung 3 delivers `eager_load`'s remaining benefit — one round trip —
with none of its failure mode: sibling nodes are independent
select-list entries; there is no join tree for them to explode in, no
dedup pass, no distinct chaser. The strategies here are strictly better
than the AR pair they replace, and they stay invisible.

## Bounds and obligations

- **The isomorphism suite is the harness.** Any strategy ships behind
  it: same IR, same rows, same values as FakeAdapter (which is per-row
  already and has no strategies to pick). Round-trip counts are NEVER
  part of the contract; tests pinning recorded query counts are
  adapter-local and update with the adapter that changed.
- **Internal SQL aliases follow the indexed discipline** —
  `$agg:<key>:<n>` precedent: aliases are SQL identifiers, Postgres
  silently truncates at 63 bytes, so they are synthesized and indexed,
  never name-derived. Rung 3's `$inc:<n>` aliases are adapter-internal
  and never appear in the IR at all.
- **The Adapter IR contract is unchanged**: execute every node kind you
  receive or throw — a strategy changes HOW a node executes, never
  whether it may be skipped.
- **Capabilities are unchanged**: strategies alter execution, not the
  IR an adapter accepts. `scalarSubqueries` gates aggregate nodes up
  front exactly as before, whichever rung executes them.
- **Plugins are not the seam for this.** A strategy is never a plugin
  hook — the general extension mechanism stays statements-only
  (plugins.md), and the shared executor is a library the adapter calls,
  not a hook registry. The division stands: plugins own client-side
  plans, adapters own server-side ones. (Under the executor the batched
  plan's side queries DO re-enter the stack as first-class requests —
  observed by plugins exactly as lower-uncorrelated-subqueries' inner
  round trips are; observing is not implementing.)

## Explicitly not building

- **A user-facing strategy verb or per-query hint** — no `eager_load`
  analogue, ever. If evidence someday demands control, it is adapter
  CONSTRUCTION configuration, not relation surface and not IR.
- **Joins in the IR** — unchanged non-goal. Rung 3's subqueries are
  correlated scalars in disguise (one value per row, no aliases, no
  multiplication), not joins.
- **Cross-adapter round-trip guarantees** — the contract is rows and
  values; adapters differ in statement count by design.

## Triggers (no rung is scheduled)

- **`annotate` landing** ([annotations.md](../implemented/annotations.md), built
  2026-10-14): no longer a trigger. Annotations ride an entries list on each
  level's own fetch (the annotation arm), not aggregate include nodes,
  so they carry no snapshot skew of their own. Rung 2 now upgrades
  aggregate preloads only.
- **A latency-sensitive adapter materializing** (HTTP forwarding,
  pg-over-TLS serverless): rung 3's entire value is round trips, and
  it earns its complexity only where round trips dominate.
- **Profiling evidence** that preload round trips dominate a real app.
- **A second SQL adapter materializing** — the shared executor's own
  trigger, independent of any rung: the reference plan should be
  written once before it is written twice. Buildable now — projection's
  entries landed 2026-07-11 (the unlock above).
- Rung 3's entry gate regardless of trigger: the bigint/numeric
  decode audit and the through-node correlated rewrite.

Open questions: whether rung 2 consults order/limit presence per
statement or ships unconditional (decide with `EXPLAIN` fixtures);
whether rung 3's per-node choice stays a direction heuristic (hasMany
inline, belongsTo batch) or needs adapter configuration; whether its
payload decode reuses `Column.Json`'s driver-tolerant plumbing
([json.md](../implemented/json.md) grain 1) or stays adapter-local; where the shared
executor lives (a core export beside `Lower`, vs an `Adapter.Base`
helper — names provisional, audit the surfaces in context at build).
