# Projection

Status: **BUILT 2026-07-11** (same day as the revision) — the full
sequencing: the `projection` IR field, `select`/`pluck`/`ids`/`distinct`,
the projected builder type with entry narrowing, scalar entries +
path-pluck through the built emission, kysely native projection,
FakeAdapter parity, BOTH plugins (`@pretty-good/orm/plugins/lower-projection`,
`@pretty-good/orm/plugins/lower-scalar-aggregates`), and the capability-stripped
fixture runs. Implementation record: implementation-plan.md
"Projection". Deviations and sharpenings against the design below:

- **The raw-layer distinct dedupe is a shared module**,
  `src/query/Distinct.ts`, consumed by lower-projection, the scalar
  cure's hoist, and FakeAdapter — `RecordTuple.deep` over the value
  tuple, verbatim. The raw contract *(settled 2026-07-12, tightened
  2026-10-13)*: a SQL driver's temporal values are the wire's ISO text,
  and since custom-columns slice 1 so are an in-memory adapter's
  (FakeAdapter normalizes seeded instances to text; the temporal
  columns are text-only codecs), so nothing opaque reaches deep. Before
  that, in-memory rows held Temporal objects interned by value through
  record-tuple ≥ 3.0.0's canonical-kind registry (registered in
  `src/query/Temporal.ts`). A JS Date is a client parser default
  (pg-types, PGlite's types module), never wire data — deep refuses it
  loudly as foreign, and the cure is configuring the driver's parsers
  to pass temporal text through; converting by epoch instead would
  inherit the parser's midnight choice for date columns. (Temporal
  values and Dates rode tagged sentinels — the FakeAdapter
  group-normalize precedent — until 2026-07-12.)
- **Scalar-entry decode** is `decodeScalar` (Relation.ts):
  `decodeAggregate` for the aggregate arms plus the model-class
  recovery walk for `min`/`max` and singular-path columns —
  `modelByName` BFS over settled association targets recovers the class
  from the scalar's model NAME, `propForColumn` reverses the snake
  mapping so the terminal column's own codec applies.
- **`pluck`'s one IR entry carries `key: ""`** — "no user-facing key"
  made literal.
- **lower-scalar-aggregates v1 refuses two shapes beyond the design's
  list**: a scalar under NOT (the spliced in-list is two-valued, and
  NOT of UNKNOWN ≠ NOT of FALSE — under and/or at any depth FALSE and
  UNKNOWN select identically, so those splice), and a scalar nested
  inside a subquery/exists filter (correlated to that filter's own
  scope, not the statement's). Its distinct hoist also hoists
  limit/offset (SQL bounds AFTER distinct). Group values compare
  through `Matcher.defaults` after numeric normalization for
  count/sum/avg; min/max compare raw (recorded caveat in the plugin).
- **lower-uncorrelated-subqueries grew the projection descent**: a
  subquery nested in a scalar entry's filter lowers in place, per
  scalar.md's standing walker obligation.

Original design (REVISED 2026-07-11, drafted 2026-07-08) follows; the
code is authoritative where they diverge. Fills the gaps.md §4
"Projection" entry — `select` / `pluck` / `distinct` / `ids` — and owns
the problem [joins.md](../partially-implemented/joins.md) and
[aggregation.md](../partially-implemented/aggregation.md) both defer
here: **results that aren't full decoded records** — which values come
back, what shape they take, and how values that aren't plain columns
decode.

*(Update 2026-07-11: `annotate` — aggregation.md's grain 2 — is SPLIT
OUT to [annotations.md](../implemented/annotations.md): an annotation
extends the record world rather than leaving it, so it is an extension
riding the aggregate-include machinery, not a projection. This doc owns
the VALUE world only.)*

Examples reuse joins.md's generic cast: `SomeModel` (table
`some_models`, columns `kind`/`value`/`threshold`) with
`things = hasMany(Thing)`, `parent = belongsTo(Parent)` where
`Parent.owner = belongsTo(Owner)` (`owners.name`), and `scope1` standing
for any scope (read it as `kind = 'a'`).

## First principles: records are all-or-nothing

A record here is a decode-once snapshot of a **full** row, with identity,
association handles, lazy loads, and (once writes land) dirty state. A
partially selected record breaks all of that quietly: lazy loads need FK
columns that may not have been fetched, dirty tracking needs the full
prior state, scopes and preload serving assume the declared column set.
AR ships this footgun (`.select(:id)` then `MissingAttributeError` at a
distance); Prisma's `select` narrows the return type instead — the right
instinct, taken one step further here:

**A partial record is not a weaker record; it is not a record.**
Selecting columns leaves the record world. `select` returns plain typed
rows, and the return type is the world switch — the projected builder's
surface simply lacks the record verbs (`find`, `includes`, record-typed
`all`/`first`, `updateAll`/`deleteAll`). No ceremonial marker call, same
principle as `aggregate` in aggregation.md (whose `groupBy` alone keeps
records — buckets).

A corollary worth recording: **record relations never need `distinct`.**
With no join verb, nothing multiplies rows — every record appears exactly
once by construction. AR's folkloric `.distinct` chaser exists to mop up
after `joins`; here `distinct` is meaningful only in the projected world,
so that is the only place it exists.

## The surface

```ts
// Projection: plain typed rows — the world switch.
const rows = await SomeModel.scope1()
  .select((m) => ({ kind: m.kind, n: m.things.count() }))
  .all();
// { readonly kind: "a"; readonly n: number }[]
// (kind narrows to "a" through a narrows-tagged scope1; untagged
//  scopes keep the declared "a" | "b" — N's reach, same as records.)

// Sugar: one value, unwrapped.
const values = await SomeModel.scope1().pluck((m) => m.value); // number[]
const keys = await SomeModel.scope1().ids();                   // number[]

// Distinct lives on the projected builder only.
const kinds = await SomeModel.select((m) => ({ kind: m.kind }))
  .distinct()
  .all(); // { kind: "a" | "b" }[]
```

- **The pick is the house key-echo selector**, over the same refs the
  extended `order` pick sees (joins.md's design — BUILT 2026-07-10,
  [scalar.md](scalar.md)): own columns; singular paths
  expose the target's columns (one scalar, chains flattened); plural
  paths expose **aggregates only**. Rename-safe like every other
  selector; result keys are caller-chosen TS properties and NEVER
  become SQL identifiers (see IR).
- The projected builder keeps `where`/`order`/`limit`/`offset`
  (ordering by an unselected column is fine — SQL allows it; the order
  surface is unchanged, scalar order entries included).
- *(Update 2026-12-23: `pluck(pick, { order?, distinct? })`; the order
  follows the relation's own.)* `pluck(pick)` is chain-terminating like `count()`: a single ref
  (column, singular path, or aggregate), returned unwrapped as `T[]`.
  `ids()` is `pluck` of the primary key (`id` — the hardcoded-PK gap in
  gaps.md §4 applies here unchanged).

### Narrowing (decided 2026-07-11)

Projected entry types narrow by the chain's narrowing accumulator `N`
at the RESULT seam, exactly as records narrow through
`Result<Inst, I, N>` — behavior matches the record-world expectation.
`pluck` narrows its single ref identically.

- The entry type for an own-column pick is "look up the ref's `refName`
  in `N`, fall back to the ref's own `V`". Both halves exist: `groupBy`
  already narrows bucket records off the pick's `refName` phantom, and
  `Result` already applies `N` per column — projection composes the two
  in one flat homomorphic mapped type over the pick's return. Path and
  scalar entries don't narrow (`N` tracks the root model; their domains
  are their own).
- The cost stays local to the `select` call site: the projected builder
  carries NO serving phantom (below), so this conditional never enters
  handle-assignability comparisons — it is not the `ChainServed` class
  of cost.
- Pins land WITH the type: `(m: any) =>` pick bodies must degrade
  benignly (wide/`any` entries, never spurious errors — unlike opacity,
  degradation here is soundness-preserving); the lookup stays a FLAT
  indexed read of `N` (the recursion-limiter lesson), and the
  width-poisoning pins re-run with the change.
- Bare `where` never contributes to `N` and the projected builder has
  no scope methods, so entry types are FINAL at the world switch —
  there is no post-`select` narrowing staleness case.
- Interaction: when [narrowed-where-refs.md](../designing/narrowed-where-refs.md)
  lands, entry narrowing arrives directly from the picked ref's `V` and
  the entry-level `N`-application here becomes redundant (its
  sequencing item 3). Build projection's own application anyway — that
  design is independent and unscheduled.

### The projected builder type (decided 2026-07-11)

The world switch follows the `groupBy` precedent
(`GroupedRelation`/`AggregatedRelation`, src/model/Relation.ts):
leaving `Relation<...>` means TS stops threading the accumulators, so
the projected builder is its own interface, explicitly parameterized
over exactly what it consumes — `Inst` and `N` (order picks, entry
narrowing) — and nothing else:

- **No `I`**: projected queries have no includes by construction.
- **No serving phantom and no opacity accumulation**: both channels
  exist to drive preload serving (`ChainServed`), and projected rows
  never serve. Dropping them keeps the type flat and cheap; runtime
  chain state flows through `chain()` as everywhere (opacity is
  type-only, so there is nothing to thread at runtime either).

## IR

`Select` gains one optional field — plain JSON, `Query.Scalar` as built
(src/query/Query.ts):

```ts
// Projection — the value world. Presence implies includes: [] and no
// materialization; rows come back under synthesized indexed aliases.
readonly projection?: {
  readonly entries: readonly {
    /** Caller's TS key — decode-side only, never a SQL identifier. */
    readonly key: string;
    readonly value:
      | { readonly column: string }
      | { readonly scalar: Scalar };
  }[];
  readonly distinct?: boolean;
};
```

*(Revised 2026-07-11 — two changes from the draft, one decision each:)*

- **Aliases are synthesized and indexed** (`$p:<index>`), never
  caller-derived — the `$agg:<key>:<n>` lesson (aggregate preloads,
  src/model/Relation.ts): an alias is a SQL identifier, Postgres
  silently truncates identifiers at 63 bytes, so a caller key over the
  limit — or two keys sharing a 63-byte prefix — would silently
  misalign or clobber row values. Adapters emit `AS "$p:<index>"`
  positionally; decode maps index → `key` client-side. `pluck` is one
  entry with no user-facing key at all. This also makes the surface
  claim literal: caller keys carry no collision or rename obligation
  because they never leave TypeScript.
- **Entries are an ordered ARRAY, not a keyed record**: the index IS
  the alias, and a record cannot carry it faithfully — JS canonicalizes
  integer-like string keys ahead of insertion order, so a caller key
  like `"0"` would reorder across a JSON wire hop and desynchronize
  positional aliasing. The array gives the index a natural home.

*(The draft's second field here — `computed`, the annotation arm — was
decided AGAINST on 2026-07-11 (annotations would ride the built
`aggregate` IncludeNode). REVERSED 2026-10-14: a derivation over an own
column cannot be a correlated scalar, so an `annotations` entries list
on `Select` and on plain include nodes is decided, with `$a:<index>`
aliases on this field's positional rule; see
[annotations.md](../implemented/annotations.md).)*

## Capabilities and the two plugins

*(Reframed 2026-07-09 by [plugins.md](plugins.md):
plan-picking flags no longer exist — anything with a client-side plan
is a PLUGIN, mounting is the declaration, and capabilities are
uniformly GATES. Sharpened 2026-07-11: mounting is construction-time
composition — the `plugins` option, implementation defaults via the
`super` argument — and the review settled the split below, including
that BOTH plugins ship with this build.)*

- **Column entries: a plugin, not a flag.** An adapter that cannot
  project natively mounts the projection plugin — its own subpath
  export, the lower-uncorrelated-subqueries precedent (the draft's
  "shared client-side-plans module" alternative is dead by the
  one-plan-per-plugin precedent; name the subpath at build, checking
  the surface in context). The plan: strip `projection` from the
  statement, run the plain select (`SELECT *`), map index → key
  client-side, and for `distinct`, dedupe (semantics under Matcher
  parity below). Semantics identical everywhere; bandwidth is the
  price. An adapter with NEITHER native projection nor the plugin must
  throw on the field it can't execute (the Adapter IR contract), never
  return unprojected rows.
- **This plan covers COLUMN entries only — scalar entries
  intercept-and-throw** (the partial-cure rule, plugins.md "Planned
  plugins"): a scalar's value cannot be recomputed from fetched rows,
  and blind strip-and-map would return silently-undefined values — the
  forbidden failure class. The plugin inspects entries; any scalar
  entry gets its own loud error naming the routes out (native
  projection, or the scalar cure below). Under composition this throw
  is only a backstop — a mounted cure intercepts first.
- **Scalar entries GATE.** A projection or pluck entry carrying a
  scalar requires `scalarSubqueries` — the flag's contract has named
  projection entries from birth (the capability doc,
  src/query/Adapter.ts). Refusal happens in `Lower.assertCapabilities`
  against the stack's EFFECTIVE capabilities (adapter ∪ plugin
  contributions), before any round trip; the walker extension follows
  the `orderConditions` pattern already in place (order entries reify
  as pseudo-conditions for the walk — projection entries reify the
  same way).
- **lower-scalar-aggregates ships WITH this build** (decided
  2026-07-11) — the composition demonstration. Mounted OUTERMOST of
  the projection plugin, it intercepts scalar-carrying projections
  first: rewrite to a column-only projection plus the id, delegate
  inward through `context.run` (native projection or the projection
  plugin handles the residue), compute per-outer-id scalar values via
  its decorrelated `group` round trip, merge, and own `distinct`
  itself — dedupe FULL tuples after the merge; a distinct delegate
  would collapse rows differing only in scalar values. v1 scope: this
  projection-position plan plus the eq-routed condition-position
  decorrelation (plugins.md's core plan); every other shape
  (scalar-vs-outer-column, multi-hop chains, order position,
  singular-path columns) intercept-and-throws its own named error. It
  contributes `scalarSubqueries` — the first real
  capability-CONTRIBUTING plugin, the concrete instance
  [typed-capabilities.md](../designing/typed-capabilities.md)'s fold case wants —
  and requires the adapter to have `group`. Mount order is part of the
  contract (the cure outermost; recorded in plugins.md). Demonstrating
  it needs a capability-STRIPPED fixture adapter — kysely and
  FakeAdapter both declare `scalarSubqueries`, so no negative space
  exists today; the fixture also exercises the gate paths and runs the
  isomorphism suite through the cure.

## Decode: the entry-codec table (built — consume it)

*(Inverted 2026-07-11: the draft defined this table as "the central
problem this doc owns"; aggregation grains 1+3 then BUILT it —
`decodeAggregate`, src/model/Relation.ts:2282, whose comment tags
"(projection.md)". This doc now CONSUMES it.)*

Drivers hand back raw values; column schemas describe *columns*, but
projection outputs aren't all columns. Each entry kind owns its codec:

| entry | result type | decode |
|---|---|---|
| own column | the column's declared type | the column's own codec |
| singular-path column | target column type `\| null` | the target column's codec; NULL = no row |
| `count` | `number` | fixed integer codec |
| `min` / `max(col)` | column type `\| null` | the column's codec — the value comes FROM the column's domain |
| `sum` / `avg(col)` | `number \| null` | fixed numeric codec — the domain widens (pg returns numeric/bigint sums as strings) |

The table is shared by all three aggregation.md grains: whole-relation
verbs decode their one row through it, annotations
([annotations.md](../implemented/annotations.md)) decode their computed entries
through it, and group rows use column codecs for keys plus this table
for aggregates. What is genuinely NEW for this build:

- **Singular-path column entries** decode through the TERMINAL model's
  column codec, and `Query.Scalar` carries only the model NAME —
  resolution walks the association steps to recover the class
  (`columnDecoder` wants the class; the wrinkle the annotation-preloads
  exploration identified).
- One asterisk: the `count()` VERB predates the table and bypasses it
  (`Number(row.count ?? 0)` inside the adapter) — a recorded optional
  cleanup, not this build's problem. Projection `count` entries decode
  through the table.

## Worked examples

**Two columns, scoped:**

```ts
const rows = await SomeModel.scope1()
  .select((m) => ({ kind: m.kind, value: m.value }))
  .all();
```
```json
{ "type": "select", "model": "SomeModel", "table": "some_models",
  "conditions": [{ "column": "kind", "op": "eq", "value": "a" }],
  "order": [], "includes": [],
  "projection": { "entries": [
    { "key": "kind",  "value": { "column": "kind" } },
    { "key": "value", "value": { "column": "value" } } ] } }
```
```sql
SELECT kind AS "$p:0", value AS "$p:1" FROM some_models WHERE kind = 'a'
```

Decode maps `$p:0` → `kind`, `$p:1` → `value` positionally.

**Path-pluck** (joins.md use-case 4, delivered): a singular chain
flattens into one scalar entry — the built TARGET-ROOTED emission
(`buildScalar`, src/model/Relation.ts; scalar.md's status note records
the deviation from the draft-era sketch — the code is authoritative):

```ts
const names = await SomeModel.pluck((m) => m.parent.owner.name);
// (string | null)[] — null when the chain has a gap
```
```sql
SELECT (SELECT owners.name FROM owners
        WHERE EXISTS (SELECT 1 FROM parents
                      WHERE parents.id = some_models.parent_id
                        AND parents.owner_id = owners.id)) AS "$p:0"
FROM some_models
```

**Client-side lowering** — an adapter that can't project natively
mounts the projection plugin: the statement reaches the adapter as the
plain select (no `projection` field), full rows come back, and the
plugin maps the entries out of each by index; with `distinct`, it
dedupes the mapped tuples (semantics below). Same rows, more bytes.
Scalar entries never reach this plan — the gate or the cure fires
first, and the plugin's own throw backstops.

**Refusals, and where they land:**

```ts
SomeModel.select((m) => ({ v: m.things.value }));
//                                    ^^^^^ type error: a plural
// association exposes aggregates only — "which thing's?"

SomeModel.select((m) => ({ kind: m.kind })).includes({ things: true });
//                                          ^^^^^^^^ absent from the
// projected builder's type — projected rows aren't records

SomeModel.scope1().distinct();
//                 ^^^^^^^^ absent from the record world — nothing
// multiplies rows there

SomeModel.on(limitedAdapter).pluck((m) => m.things.count());
// Lower.assertCapabilities throws BEFORE any round trip unless the
// stack's EFFECTIVE capabilities carry scalarSubqueries (the adapter's
// own flag, or lower-scalar-aggregates' contribution).
```

## Matcher parity and serving

- Projection shapes rows **after** matching — which rows qualify is
  untouched, so condition parity is inherited wholesale. Scalar entries
  evaluate in memory through the SHARED scalar fold
  (`matcher.scalar` / `Instance.scalar` — extracted for exactly this
  consumer, [scalar.md](scalar.md)), including the loud
  >1-row error on singular paths.
- Preload serving is unaffected by construction: projected queries have
  no includes and never serve as preload sources.
- FakeAdapter projects directly: maps entries per row, `matcher.scalar`
  for scalar entries — full parity by construction.
- **`distinct` dedupe (settled 2026-07-11)**: key the mapped RAW value
  tuples with `RecordTuple.deep` — the groupBy bucket-keying precedent.
  NULLs-equal falls out (SQL DISTINCT semantics; `null` interns as
  itself); parsed jsonb objects compare structurally with key order
  canonicalized by record interning (the jsonb-equality alignment
  [json.md](json.md) pins); staying at the RAW layer keeps one driver's
  uniform per-value representation self-consistent and dodges the
  Temporal-interning gap that groupBy's DECODED keys hit (the
  record-tuple probe).
- Live queries (`subscribe`) stay record-world for now — see open
  questions.

## Explicitly not building

- **Partial records** — unrepresentable, not discouraged; the whole
  design above.
- **Expression selects** (`value * 2`, `coalesce`, `date_trunc`) —
  native anchor, same line as expression grouping in joins.md.
- **Association records inside a projection** — `includes` is the
  record-world answer; flat cross-table rows stay a non-goal (joins.md
  use-case 4).
- **Column renaming on records via select-aliases** — aliases exist only
  in the value world.
- **`COUNT(DISTINCT x)` sugar** — compose grain-3 grouping or the native
  anchor; revisit on demand.
- **`order` by projected alias** — resolved 2026-07-11 against:
  re-pick the ref (re-emits the scalar — correct, recompiled),
  consistent with the built scalar order surface, which already
  re-emits per entry.

## Sequencing (revised 2026-07-11 — every prerequisite is BUILT)

1. **IR + surfaces + narrowing**: the `projection` field (ordered
   entries, `$p:<index>` aliases), `select`/`pluck`/`ids`/`distinct`,
   the projected builder type (the `GroupedRelation` precedent), entry
   narrowing with its pins.
2. **Scalar entries + path-pluck**: consume `buildScalar`/`scalarRef`
   verbatim ([scalar.md](scalar.md) — built); extend
   `Lower.assertCapabilities` via the `orderConditions` reification
   pattern; decode through `decodeAggregate` plus the model-class
   recovery walk for singular-path entries.
3. **The plugins**: the projection plugin (column-only cure + the
   scalar-entry throw backstop), lower-scalar-aggregates v1 (scope
   above), the capability-stripped fixture adapter, the mount-order
   pin; plugins.md's "Planned plugins" section updates with them.
4. **The include-execution unlock** (the reverse link that doc asked
   for): once projection entries land, every side query in the batched
   include plan is portable IR — the record-node query already is, and
   the aggregate side query IS a projection statement — so the shared
   include executor ([include-execution.md](include-execution.md)
   "Shared primitives") becomes buildable on top and is a CONSUMER of
   this sequencing.

Tests this build owes (beyond the standing isomorphism obligation —
same relation, kysely vs FakeAdapter, `select`/`pluck`/`distinct`, with
and without scalar entries):

- **Alias discipline**: >63-byte and integer-like caller keys
  round-trip correctly; positional mapping pinned across a JSON wire
  hop of the statement.
- **Narrowing types**: narrowed entries under tagged scopes/criteria;
  full-union under untagged scopes; `(m: any) =>` degradation benign on
  every pick surface; width-poisoning pins re-run.
- **Distinct matrix**: NULLs equal; jsonb key-order insensitivity;
  duplicate collapse; Temporal columns deduped at the raw layer.
- **Plugin composition**: cure-outermost merge path end to end; the
  throw backstop when no cure is mounted; the distinct hoist (rows
  differing only in scalar values survive); gate refusal on the
  stripped fixture WITHOUT the cure — in condition AND projection AND
  pluck positions.
- **Projected-world negative space**: record verbs absent (type
  errors); `distinct` absent from the record world; no scope methods on
  the projected builder.

Open questions (narrowed 2026-07-11): whether live queries should ever
project; whether client-side `distinct` ever needs a per-adapter
override — narrowed to drivers whose RAW representation is not
canonical per value (none known; revisit on evidence). *(The
whole-record pick entry and the `annotate` naming question moved to
[annotations.md](../implemented/annotations.md) with the rest of the annotation
fork.)*
