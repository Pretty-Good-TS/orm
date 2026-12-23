# Include execution: the reference plan as a plugin

Status: BUILT 2026-10-17 as `@pretty-good/orm/plugins/lower-includes`; the
"Implementation" section below is the record. Dated 2026-07-11; the
plugin decision 2026-10-16; moved here 2026-10-17 when the collapse
ladder (rungs 2 and 3, unscheduled and low priority) split off into
[include-collapse-ladder.md](../exploration/include-collapse-ladder.md).
Originally split off the same-day [projection.md](projection.md) review:
`annotate`'s execution options came down to "reuse the batched aggregate
node emission" vs "inline in the main select", and the choice was only
safe to make cheaply because the inline emission stays reachable later
with zero design change, which "First principles" below records. It
deliberately does NOT decide `annotate`'s shape; that is
[annotations.md](annotations.md)'s.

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
  server-side mirror of [plugins.md](plugins.md)'s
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

## The plan (what runs)

Per include level: one batched statement per record node
(`SELECT * FROM things WHERE some_model_id IN (<parent ids>)`;
belongs-to batches by DISTINCT fk), one per polymorphic target, and one
projection statement per level carrying every aggregate node at that
level (`SELECT id, (s1), (s2) FROM some_models WHERE id IN (…)`, values
merged onto the parent rows). Statement count grows with nodes and
levels, never with row count. This is AR's `preload` strategy, the
default and usually best one, with full parity: the batched plan is the
reference semantics and stays legal everywhere. It runs inside the
`lower-includes` plugin on every adapter that mounts it (kysely by
default) and in FakeAdapter's own in-memory walk, the oracle.

## The reference plan as a plugin: `lower-includes` (decided 2026-10-16, built 2026-10-17)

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

## Implementation (as built 2026-10-17)

Built as specified below, on the lower-uncorrelated-subqueries shape
(pass-through decided synchronously, child statements through
`context.run`), with the lowering path on the Effect lane (`Effect.gen`,
`yield*` on the dual value; effect.md "Plugins take either shape"), so
an inner statement's failure propagates typed once and the one failure
the plugin can name is raised typed. Details settled at build and in the
2026-10-18 follow-up: within a level the record and polymorphic nodes
run first, in node order, and the level's aggregate nodes run after them
as the one projection statement; rows are NOT copied by the plugin (step
1 below said so, for a bare FakeAdapter's sake): rows handed back through
the stack belong to the plugin that holds them, the convention
lower-projection and translate-driver-dates already rely on, driver rows
are fresh objects, and FakeAdapter's flat select path hands out copies so
the oracle honors the same convention; the plugin's one refusal of its
own is a level whose aggregate nodes disagree on `parentTable` (core
never builds one; a hand-built or wire-rehydrated tree could), checked
over the whole tree before any round trip; and an aggregate node under
an OUTER `lower-projection` is refused by that plugin by name, since the
level's aggregate statement is a scalar projection it cannot recompute
(the partial-cure rule, loud, never silently undefined; mount
`lower-scalar-aggregates` outermost, or leave `lower-projection` off an
adapter that projects natively; a kysely adapter that mounts
`lower-projection` for tests meets this).

Polymorphic drift is `DecodeFailed` on the model whose row holds the
reference, with a structured cause namespaced under it (effect.md §4),
on the lazy read, the oracle's walk and the plugin alike: a type no
declared target claims (`DecodeFailed.UnknownPolymorphicType`, raised by
the record layer, the rows carry null), a ref that cannot be read
(`DecodeFailed.MalformedPolymorphicRef`, raised where the ref is parsed:
the fan-out and the lazy read; the json layout's column codec rejects
malformed text at row decode before that), and an id that is not what
the target's id column holds (`DecodeFailed.UnreadablePolymorphicId`,
raised where the id is restored through `Polymorphic.targetId`, which
knows the layout: native for columns, integer text for delimited, the
native type for json). A target's id kind is read from its id column's
declaration (`Reflect.idKind`: the integer and float kinds, `int64` by
its declared mode, `text`), never probed through a decode, and only
where a single-column layout needs it (`Reflect.referenceIdKind`; the
IR's `idKind` is absent under the columns layout): a target whose id
kind no reference can carry still loads through the columns layout and
is refused by name under a delimited or json ref. The has
side never surfaces a malformed child: the batched predicate `ref IN
(owner refs)` is false for it in SQL, so the plugin and the oracle skip
it alike. A child attached under a row with no reference at all is the
adapter's contract violation, a defect. The single-column polymorphic
fixtures live in tests/helpers/polymorphic.ts, one seed shared with the
layouts suite. Tests: tests/runtime/include-plugins.test.ts (the oracle
rig) and the three kysely pins in tests/integration/kysely.test.ts.

### Module and mounting

- `src/plugins/lower-includes.ts`, exporting `lowerIncludes(): Adapter.Plugin`
  with `name: "lower-includes"` and no `capabilities` contribution.
  Subpath `@pretty-good/orm/plugins/lower-includes`: add the entry to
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
  non-empty ("mount @pretty-good/orm/plugins/lower-includes"), reachable only
  through the function form of the `plugins` option. `selectRows`
  stays: child statements carry their node's annotations at root level
  and it compiles them under `$a:<index>` as today.
- FakeAdapter: keeps its own walk (the oracle); its flat select path
  hands out copies, see the as-built paragraph. Forwarding adapters:
  unchanged (never mount it).

### The plan

Input: a `select` request with a non-empty `includes` tree. Output: the
rows the Adapter contract promises, each carrying its loaded
associations under the node's `key` (an array for hasMany, a row or
null for hasOne, belongsTo and polymorphicBelongsTo) and each aggregate
value under its node's `alias`.

1. **Root.** `const rows = await next({ kind: "select", query: { ...query, includes: [] } })`.
   Attach in place: rows that come back through the stack are the
   plugin's (as built; the draft had the plugin copy them to protect a
   bare FakeAdapter, which now copies on its own flat path). If
   `rows.length === 0`, return them; no side statement runs for an
   empty level.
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
     This was kysely's own walk before the plugin (deleted with it); it
     is the parity code the plugin exists to write once.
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
   Since 2026-12-22 a target may carry its own `conditions`, `children`
   and `annotations` (`Preload.is`, capability
   `polymorphicTargetIncludes`, contributed by this plugin): the
   conditions come before the `id in` condition of that target's
   statement, and the children are loaded over that target's rows.
   For each `target` in `node.targets`: the rows whose `ref.type ===
   target.type`; their ids restored to what the id column holds
   (`Polymorphic.targetId(node.ref, ref, target.idKind)`: native under
   the columns layout, parsed from integer text under delimited, the
   native type required under json);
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

An include node of any other kind is refused by name before any round
trip (2026-12-22; before that it was executed as a has node).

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
- **Either side of `translate-driver-dates`.** Mounted nearest the
  driver (its own rule, inside this plugin), each child statement is a
  root select to it and every level is converted once. Mounted by a
  consumer on kysely it sits outside the default set, so it converts
  each child statement's rows as they come back and then walks the
  nested rows under the root again; the second pass meets Temporal
  values, not Dates, and leaves them alone, so the cost is one wasted
  walk over the nested rows, never a wrong value. Polymorphic target
  rows are converted now, which the old kysely walk never did. Aggregate
  values travel in a projection statement, which it does not walk; that
  position was unwalked before too (its doc lists aggregates among the
  positions that fall through to core's Date refusal).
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
- Aggregate nodes of a level run after the level's record and polymorphic
  nodes, as one statement.
- `lower-projection` mounted outside the plugin refuses aggregate nodes
  by name; `lower-scalar-aggregates` outermost cures them.

## Bounds and obligations

- **The isomorphism suite is the harness.** Any strategy ships behind
  it: same IR, same rows, same values as FakeAdapter (which is per-row
  already and has no strategies to pick). Round-trip counts are NEVER
  part of the contract; tests pinning recorded query counts are
  adapter-local and update with the adapter that changed.
- **Internal SQL aliases follow the indexed discipline** —
  `$agg:<key>:<n>` precedent: aliases are SQL identifiers, Postgres
  silently truncates at 63 bytes, so they are synthesized and indexed,
  never name-derived. The ladder's rung 3 `$inc:<n>` aliases
  (include-collapse-ladder.md) are adapter-internal and never appear in
  the IR at all.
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
- **Joins in the IR** — unchanged non-goal. The ladder's rung 3
  subqueries (include-collapse-ladder.md) are correlated scalars in disguise (one value per row, no aliases, no
  multiplication), not joins.
- **Cross-adapter round-trip guarantees** — the contract is rows and
  values; adapters differ in statement count by design.
