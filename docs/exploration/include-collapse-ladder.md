# Include execution: the collapse ladder (exploration)

Status: EXPLORED, NOT PLANNED. Split 2026-10-17 out of
[include-execution.md](../implemented/include-execution.md) when the
reference plan shipped as the `lower-includes` plugin. Rungs 2 and 3 are
low priority: recorded so the headroom and its costs are not re-derived,
with no trigger scheduled. Rung 1 is built (the plugin folds a level's
aggregate nodes into one statement) and stays here only for the ladder's
shape. What runs today, and the bounds every rung must respect, live in
the implemented doc. annotations.md links here for rung 2, the one
consumer; nothing else depends on this document.

Examples reuse the generic cast: `SomeModel` (table `some_models`) with
`things = hasMany(Thing)` (table `things`, fk `some_model_id`),
`parent = belongsTo(Parent)`, and `targets = hasMany(Target)` through
`Link`.

## The ladder

Rungs in cost order; each is a pure execution change inside one
adapter, invisible above the statement seam.

### Rung 1: merge same-level aggregate side queries

Today each aggregate node gets its own side query. Same-level nodes
share the parent table and id list by construction, so they merge into
one: `SELECT id, (s1) AS a1, (s2) AS a2 FROM some_models WHERE id IN
(…)`. Trivial, no edges, worth taking whenever the code is open anyway.
Built 2026-10-17 inside `lower-includes`.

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
- Rung 3's entry gate regardless of trigger: the bigint/numeric
  decode audit and the through-node correlated rewrite.

Open questions: whether rung 2 consults order/limit presence per
statement or ships unconditional (decide with `EXPLAIN` fixtures);
whether rung 3's per-node choice stays a direction heuristic (hasMany
inline, belongsTo batch) or needs adapter configuration; whether its
payload decode reuses `Column.Json`'s driver-tolerant plumbing
([json.md](../implemented/json.md) grain 1) or stays adapter-local.
