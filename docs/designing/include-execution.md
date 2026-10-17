# Include execution: collapsing preload round trips (plan)

Status: DESIGN. Dated 2026-07-11; revised 2026-10-16. The reference plan
is now decided as a plugin, `lower-includes`, and that part is
BUILD-READY: "The reference plan as a plugin" and "Implementation" below
carry everything a build session needs. The ladder of collapse
strategies (rungs 1 to 3) stays unscheduled. Originally recorded so the
headroom is not re-derived (the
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

## The reference plan as a plugin: `lower-includes` (decided 2026-10-16)

The ladder is opt-in, but the FLOOR is not: the include walk (level
ordering, id collection, per-node batched statements, row and value
attachment) is adapter code today. Kysely owns one copy
(`attachIncludes`, src/adapters/kysely.ts), FakeAdapter owns its
in-memory analogue (`attach`, tests/helpers/FakeAdapter.ts), and every
future SQL adapter would write it again, including the subtlest parity
code in the codebase: polymorphic ref parsing and grouping, `via` join
values, delimited-id restoration. The burden worth removing is the
reference plan itself, not the rungs.

The 2026-07-11 draft of this section proposed a shared "include
executor" as a library an adapter calls from its `select`. The decision
now is a statement middleware plugin instead, for the reasons the
plugins.md admission test lists:

- **It is a cure, not a semantic core.** An include node is IR the
  adapter may not be able to execute (nest children under parent rows);
  the per-node plan lowers it into flat selects the adapter can run.
  That is exactly what `lower-uncorrelated-subqueries` and
  `lower-projection` are.
- **Absence is loud.** An adapter that neither nests nor mounts the
  plugin throws `Adapter.Refusal` on a non-empty tree. `includes` does
  NOT become a capability flag: the rule for flags is "IR with no
  client-side plan at all", and this IR has one.
- **A second implementation is plausible.** The HTTP forwarding adapter
  never mounts it and ships the whole tree in one request; an adapter
  with a better dialect plan (the rungs) leaves it unmounted and nests
  itself. Both are reasons the tree stays in the IR.

What the plugin form gives that the library form did not: the side
statements run through `context.run`, which since the Effect-first
rework (docs/implemented/effect.md) is the dual value. They are
first-class requests: traced under their own `orm.select` spans,
interruptible with the root statement, observed by outer plugins (a
tracing plugin sees every round trip, where today kysely's preload
queries are invisible), and cured by the other lowering plugins
uniformly. In particular an aggregate preload's side statement is a
projection statement, which `lower-scalar-aggregates` already cures on
limited adapters; mounted outside it, `lower-includes` turns that
plugin's standing "include node carries a scalar" refusal into a cure
with no new code.

The seam stance of the earlier draft survives, reworded: strategies are
never plugin HOOKS into an adapter's walk, and the general extension
mechanism stays statements-only. A plugin that owns the entire reference
plan is statements-only middleware, so it is inside the mechanism, not
an exception to it. Per-node mixing (batch one node, inline another)
remains an adapter-internal strategy: an adapter that wants it does not
mount the plugin for the nodes it inlines. If a rung ever needs the
plugin to lower SOME nodes and leave others, that is a `nodes` predicate
on the plugin's options, a later addition.

**Rung 1 is included.** Same-level aggregate nodes share the parent
table and id list by construction, so the plugin folds every aggregate
node at one level into one projection statement. It costs a loop, and
the doc said to take it whenever the code is open.

**FakeAdapter stays the oracle.** It keeps its in-memory `attach` and
does not mount the plugin. The parity suite (the PGlite integration
tests and every FakeAdapter-versus-kysely expectation) is only a parity
test if its two sides are independent implementations; with kysely on
the plugin and the fake on its own walk, the suite checks the plugin's
plan against an independent reference, which is stronger than today's
two hand-written walks. The plugin also gets the test every other
lowering plugin has: FakeAdapter with it mounted against a bare
FakeAdapter, same records.

## Implementation (for a build session)

Everything below is as of 2026-10-16, after the Effect-first rework.
Read docs/implemented/plugins.md (the plugin contract: `execute(request,
next, context)`, `next` and `context.run` are `Orm.EffectPromise`,
return an `Adapter.Outcome`) and the three shipped lowering plugins in
src/plugins/ first; `lower-uncorrelated-subqueries.ts` is the closest
shape (pass-through decided synchronously, lowering paths `async`,
re-entry through `context.run`).

### Module and mounting

- `src/plugins/lower-includes.ts`, exporting `lowerIncludes(): Adapter.Plugin`
  with `name: "lower-includes"` and no `capabilities` contribution.
  Subpath `@repo/orm/plugins/lower-includes`: add the entry to
  package.json `exports` and to `tsdown.config.ts` beside the other
  plugins. Imports: `Adapter` (for `Refusal` and types), `Query`,
  `Polymorphic` from src/query. Nothing Node-only (plugins are their
  own entry points, but keep them isomorphic like core).
- `execute` passes through synchronously (hand `next(request)` back
  unawaited, so the hop stays on the calling fiber) when
  `request.kind !== "select"` or `request.query.includes.length === 0`.
  A statement with `projection` has `includes: []` by the IR's own
  contract, so it passes through by that test. Otherwise call the
  async lowering function.
- Kysely mounts it in its default set:
  `super(options, [coreDerivations(options.dialect), coreJson(options.dialect), lowerIncludes()])`
  (the other two are binding-only plugins, order among defaults is
  irrelevant). Delete `attachIncludes` and the `attachIncludes` call
  in `select`; `select` throws `Adapter.Refusal` when `includes` is
  non-empty ("mount @repo/orm/plugins/lower-includes"), reachable only
  through the function form of the `plugins` option. `selectRows`
  stays: child statements carry their node's annotations at root level
  and it compiles them under `$a:<index>` as today.
- FakeAdapter: unchanged (the oracle). Forwarding adapters: unchanged
  (never mount it).

### The plan

Input: a `select` request with a non-empty `includes` tree. Output: the
rows the Adapter contract promises, each carrying its loaded
associations under the node's `key` (an array for hasMany, a row or
null for hasOne, belongsTo and polymorphicBelongsTo) and each aggregate
value under its node's `alias`.

1. **Root.** `const rows = await next({ kind: "select", query: { ...query, includes: [] } })`.
   Copy each row (`{ ...row }`) before attaching anything: a bare
   FakeAdapter returns references into its tables, and the plugin must
   never mutate an adapter's rows. If `rows.length === 0`, return them;
   no side statement runs for an empty level.
2. **Record nodes** (`kind` is `hasMany`, `hasOne` or `belongsTo`), one
   statement each, in node order (sequential, so adapter call logs stay
   deterministic; sibling nodes are independent and could run
   concurrently later):
   - belongsTo: `keys` = distinct non-null `row[node.foreignKey]` over
     the level's rows. Child statement:
     `{ type: "select", model: node.model, table: node.table, conditions: [...node.conditions, { operand: { column: "id" }, op: "in", value: keys }], order: [], includes: node.children, ...(node.annotations ? { annotations: node.annotations } : {}) }`.
     Attach by a `Map` from `child.id` to the child; `row[node.key] = byId.get(row[node.foreignKey]) ?? null`.
     The SAME child object is attached to every parent that references
     it (kysely does this today, and the integration test "a child
     object shared by several parents is annotated once" pins the
     sharing count at two; `lower-projection`'s `annotateRows` is
     written for it).
   - hasMany / hasOne without `via`: `values` = distinct non-null
     `row.id`. Child statement as above with
     `{ operand: { column: node.foreignKey }, op: "in", value: values }`.
     Group children by `child[node.foreignKey]`; `row[node.key]` is the
     group (hasMany) or `group[0] ?? null` (hasOne).
   - with `via` (a has-side node riding a single-column polymorphic
     member on the target): join values are whole refs in wire form,
     `Polymorphic.refValue(via.ref, via.type, row.id)`, and grouping
     keys go through `Polymorphic.key` on both sides
     (`Polymorphic.key(via.ref, Polymorphic.refValue(...))` for the
     parent, `Polymorphic.key(via.ref, child[node.foreignKey])` for the
     child) so json refs collide by value, matching jsonb equality.
     Copy this from kysely's `attachIncludes` verbatim; it is the
     parity code the plugin exists to write once.
   - Children recurse through re-entry, not through the plugin's own
     recursion: the child statement carries `includes: node.children`
     and `context.run` sends it through the full stack, where this
     plugin lowers the next level. The gates run again on each child
     statement (that is correct: a nested node's conditions gate like a
     root's).
   - `node.scope` is ignored, as the IR documents: the equivalent row
     filter is always in `node.conditions`.
   - Through associations need nothing special: `resolveEntry`
     (src/model/Relation.ts) encodes a through path as ordinary nested
     hasMany and belongsTo nodes, and the preload store walks the
     nested rows by `path` and dedupes by id (`extractThrough`,
     src/model/Record.ts).
3. **Polymorphic belongsTo nodes.** Parse each row's ref once with
   `Polymorphic.read(node.ref, row)`; default `row[node.key] = null`.
   For each `target` in `node.targets`: the rows whose `ref.type ===
   target.type`; their ids restored to the native type when the layout
   is not `columns` (`Polymorphic.convertId(target.idKind, ref.id)`);
   skip the target when there are none; child statement
   `{ type: "select", model: target.model, table: target.table, conditions: [{ operand: { column: "id" }, op: "in", value: keys }], order: [], includes: [] }`;
   attach by `String(child.id)` (kysely keys this map by string on
   purpose: the restored id and the fetched id may differ in
   representation). A ref whose type no target claims stays null;
   materialization rejects it with the model's own message.
4. **Aggregate nodes**, all of one level in ONE projection statement
   (rung 1): `ids` = distinct non-null `row.id`; statement
   `{ type: "select", model: <the lowered select's model>, table: nodes[0].parentTable, conditions: [{ operand: { column: "id" }, op: "in", value: ids }], order: [], includes: [], projection: { entries: [{ key: "id", value: { column: "id" } }, ...nodes.map((n) => ({ key: n.alias, value: { scalar: n.scalar } }))] } }`.
   Rows come back under positional aliases: `$p:0` is the id, `$p:<i+1>`
   is node `i`'s value. Attach `row[node.alias] = values.get(row.id)`
   (undefined for a parent with no id, as today). Every aggregate node
   at a level has the same `parentTable` by construction (the enclosing
   select's table). The `model` is the enclosing statement's `model`
   (the root's at the root; a node's `model` inside a child statement,
   since child statements are built from the node).

Statement count for a tree: one root plus one per record or polymorphic
target plus one per level that has aggregate nodes, independent of row
count. Round-trip counts are never part of the contract (see Bounds);
tests that pin them are adapter-local.

### Ordering in the stack

- **Outside `lower-scalar-aggregates`.** That plugin refuses include
  trees that carry scalars (`includesCarry`); with `lower-includes`
  outside it, the aggregate node has already become a projection
  statement by the time it arrives, and the plugin cures it. Mounted
  the other way round, the refusal fires first. Consumer-mounted
  plugins are outermost, and kysely declares native `scalarSubqueries`
  so the pair never meets there; the pair meets in tests on a
  capability-stripped FakeAdapter, mounted `[lowerIncludes(), lowerScalarAggregates()]`.
- **Either side of `lower-projection`.** Outside it, nested node
  annotations arrive at root level on each child statement and the
  root annotation arm handles them. Inside it (the kysely case: a
  consumer mounts `lower-projection` outermost), `lower-projection`
  strips node annotations, `lower-includes` nests, and `annotateRows`
  walks the nested rows as today.
- **Either side of `lower-uncorrelated-subqueries`**: it lowers
  subqueries inside node conditions when it sees the tree, or inside
  the child statement's root conditions when it does not.
- **Inside `translate-driver-dates`** (which mounts nearest the driver
  by its own rule): each child statement is a root select to it, so
  nested rows are walked exactly as before. Aggregate values travel in
  a projection statement, which it does not walk; that position was
  unwalked before too (its doc lists aggregates among the positions
  that fall through to core's Date refusal). No change.
- Capability gates: a root tree with an aggregate node still gates on
  `scalarSubqueries` before any plugin runs, and the contribution from
  `lower-scalar-aggregates` satisfies it as it does for where-side
  scalars.

### Tests

- New `tests/runtime/include-plugins.test.ts` on the pattern of
  `tests/runtime/projection-plugins.test.ts`: a bare `FakeAdapter`
  (the oracle) against one with `plugins: [lowerIncludes()]`, same
  models from `tests/helpers/models.ts`, records compared through
  `toEqual` on the materialized results (or `toJSON`). Cover: hasMany,
  hasOne, belongsTo with a child shared by two parents (identity of the
  attached object, `toBe`), a scoped node, two levels of children, a
  multi-hop through association (`organizations`, `features`), a
  polymorphic belongsTo on each of the three layouts (the fixtures in
  `tests/runtime/polymorphic-layouts.test.ts`), a `via` node (the
  polymorphic-ref column fixtures), an aggregate preload (count and a
  picked verb) with two aggregate nodes at one level pinning ONE
  projection statement, nested annotations
  (`Preload.annotate` on a child), an empty parent set (no side
  statement), null foreign keys (no `in` value, child stays null), and
  the statement log shape via `adapter.calls`: root select with
  `includes: []`, one child select per node carrying `includes:
  node.children` and the node's annotations, polymorphic selects per
  target.
- The combination on a capability-stripped FakeAdapter
  (`capabilities: { scalarSubqueries: false }`, mounted
  `[lowerIncludes(), lowerScalarAggregates()]`): an aggregate preload
  that `lower-scalar-aggregates` alone refuses today now loads, with
  the same values as the oracle.
- `lower-projection` outside `lower-includes` on FakeAdapter: nested
  annotations and the shared-child count.
- A row-copy pin: after a lowered select, the bare fake's table rows
  carry no association keys.
- Integration: the existing PGlite suites exercise includes through
  kysely heavily (preloads, through, polymorphic, aggregate preloads,
  the annotation arm, forwarded scopes); they must pass unchanged with
  kysely on the plugin, and the "annotated once" pin stays at two. Any
  test pinning kysely's statement count or SQL text through
  `capturingDialect` updates with the adapter (Bounds).
- A kysely refusal pin: the function form of `plugins` dropping the
  default set, then a select with includes rejects with
  `Adapter.Refusal` naming the plugin.

### Docs to touch on build

- docs/implemented/plugins.md: add `lower-includes` to the worked
  plugins and reword "Plugins are not the seam for this" there if it
  is repeated; the admission test's three clauses are the record of
  why it is a plugin.
- docs/designing/adapter-authoring.md: lever 1 and the audit row
  become "mount `lower-includes`" instead of "call the executor";
  the floor contract becomes "flat statements plus the default plugin
  set".
- src/query/Adapter.ts, the `select` doc comment: "An adapter that
  cannot nest an include tree mounts `@repo/orm/plugins/lower-includes`
  in its default set; one with neither must throw `Adapter.Refusal` on
  a non-empty tree."
- docs/README.md plugins list; this doc's status line (the plugin
  section becomes a record, the ladder stays design).

### Rulings carried into the build

- The plan is a plugin, not a library or an `Adapter.Base` default.
- Rung 1 ships inside it; rungs 2 and 3 remain adapter-internal and
  unscheduled.
- FakeAdapter keeps its own walk as the oracle and never mounts it.
- Shared belongsTo child objects, root rows copied, sequential node
  order, `node.scope` ignored, aggregate values undefined for parents
  without an id: all kept as kysely has them, because the fake's walk
  and the existing pins encode the same behavior.
- `includes` is not a capability flag.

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
- **Strategies are never plugin hooks.** The general extension
  mechanism stays statements-only (plugins.md). The reference plan
  itself IS statements-only middleware (`lower-includes`, above), which
  is why it may be a plugin; a rung is an adapter-internal choice about
  how to execute nodes the plugin did not take, never a hook into the
  plugin or the adapter. The division stands: plugins own client-side
  plans, adapters own server-side ones, and the plan's side statements
  re-enter the stack as first-class requests that outer plugins observe.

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
- **The reference plan as `lower-includes`**: no trigger needed, it is
  build-ready (sections above). Its original trigger, a second SQL
  adapter, was relaxed on 2026-10-16 because the Effect-first rework
  made `context.run` the dual value, so the plan's side statements get
  spans, interruption and plugin coverage for free, and because owning
  the plan is what lets the forwarding adapter, FakeAdapter and kysely
  be one family instead of three walks.
- Rung 3's entry gate regardless of trigger: the bigint/numeric
  decode audit and the through-node correlated rewrite.

Open questions: whether rung 2 consults order/limit presence per
statement or ships unconditional (decide with `EXPLAIN` fixtures);
whether rung 3's per-node choice stays a direction heuristic (hasMany
inline, belongsTo batch) or needs adapter configuration; whether its
payload decode reuses `Column.Json`'s driver-tolerant plumbing
([json.md](../implemented/json.md) grain 1) or stays adapter-local. (Where the
reference plan lives is decided: the `lower-includes` plugin.)
