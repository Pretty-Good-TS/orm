# Aggregation (plan)

Status: grains 1 and 3 IMPLEMENTED (2026-07-08) — whole-relation verbs,
`groupBy` buckets, `aggregate`/`having`, the `group` statement, adapter
`group` methods (kysely + FakeAdapter), narrowed `RecordTuple.Map`
lookups. Grain 2 (`annotate`) remains DESIGN — the Scalar primitive it
rides is now BUILT ([scalar.md](../implemented/scalar.md), 2026-07-10); what's left is
the projection-side surface (`Select.computed`, entry codecs at the
result seam — projection.md). *(Update 2026-07-11: grain 2 split out of
projection.md into its own fork record —
[annotations.md](../implemented/annotations.md). Design decided and
BUILT 2026-10-14: an `annotations` entries list on each level's fetch,
needed by derived values, with `Preload.annotate` as the face and the
relation verb as sugar. The 2026-07-11 ruling that annotations ride the
aggregate include nodes of
[aggregate preloads](../implemented/aggregate-preloads.md) is reversed.
All three grains are now built.)* Dates: 2026-07-07 (split out of
[joins.md](joins.md) as the grouped-output sketch), 2026-07-08 (reframed
around all three grains; whole-relation form added; `groupBy` alone now
returns record buckets — `aggregate` is the world switch; grouping
results unified on record-tuple's `RecordTuple.Map`, structurally keyed
via `RecordTuple.deep` over bare/tuple/object picks; implemented later
the same day).

*(Update 2026-12-23: `pluck` works at all three grains, and `having`
compares an operand whose leaf is an aggregate, so an array's operators
apply to a group's `pluck`: [array-columns.md](array-columns.md), slice
2.)*

An aggregate value can be asked for at three grains, and each is its own
form with its own result shape:

1. **Whole relation** → one value (`SomeModel.scope1().sum(…)`).
2. **Per record** → records plus computed values (projected scalars).
3. **Per group** → group rows (`groupBy().aggregate()`; `groupBy` alone
   keeps records — buckets, below).

Grain 2 builds on joins.md's association-scalar primitive (that doc only
ever READS a scalar — in a condition or an order entry; here one is
projected OUT). Grains 1 and 3 are the same IR statement at different
key counts. All three are sketches to be finalized with the projection
design — now drafted: [projection.md](../implemented/projection.md) — they share its
central problem: results that aren't plain decoded columns (resolved
there by per-entry codecs).

## Whole-relation aggregates: one value

What `count()` already is — extended to the rest of the family, as
chain-terminating relation verbs:

```ts
const total = await SomeModel.scope1().sum((m) => m.value);   // number | null
const newest = await SomeModel.max((m) => m.createdAt);       // Date | null
```

- **Semantics are SQL's, in every executor**: over an empty relation,
  `count` is `0` and `sum`/`avg`/`min`/`max` are `null` — hence the
  `| null` in the return types (`count()` alone stays plain `number`).
  NULL data never contributes (SQL aggregates skip NULLs; the matcher
  must too).
- **The column is a key-echo pick**, rename-safe like every other
  selector in the codebase; `sum`/`avg` picks are constrained to numeric
  columns at the type level.
- **First-principles unification**: a whole-relation aggregate IS a
  grouping with zero keys — SQL returns exactly one row for an
  aggregate query without GROUP BY, empty input included. So this is
  the group statement below with `keys: {}`, one adapter method serving
  both grains; no second IR kind. (`count()` keeps its existing
  dedicated adapter method — it predates this design and every adapter
  implements it; re-expressing it through `group` is an optional
  cleanup, not a migration.)

## Projected scalars: per-record aggregates

*(Update 2026-07-11: this grain is now
[annotations.md](../implemented/annotations.md)'s — a fork record split
from projection.md, built 2026-10-14. The `Select.computed` IR bullet
below is superseded: the built execution is an `annotations` entries
list on each level's fetch. Kept as drafted for the record.)*

"Each user with their membership count" is a record plus a computed
value — the scalar primitive in a third position:

```ts
const rows = await SomeModel.annotate((m) => ({
  thingCount: m.things.count(),
})).all();
// (SomeModel record) & { readonly thingCount: number }
```

- **Surface** *(update 2026-07-08: renamed from `select` to `annotate`)*:
  [projection.md](../implemented/projection.md) allocates `select` to the
  world-switching projection (plain rows, records left behind); this
  additive record-keeping form gets the distinct name.
- **IR**: `Select` gains `computed?: { [alias: string]: Scalar }` —
  plain JSON; SQL adapters emit `(SELECT …) AS alias` beside `*`.
- **Typing**: the computed value is NOT a column — it's an intersection
  member on the result type, never part of the model's column set (no
  rename obligation — the alias is caller-chosen; no interaction with
  future writes/dirty tracking; not settable). `sum`/`max`/`min`/`avg`
  project as `T | null` (empty set); `count` as `number`.
- **Parity/serving**: computable in memory through the same `tables`
  hook; a serving matcher without table access degrades to a lazy query,
  exactly like scalar conditions.
- The cheap look-alike — preload then `record.things.length` — stays
  available but loads every row to count them; projected scalars are
  the honest form.

## Grouping: buckets of records, group rows on aggregate

`groupBy` names the intent — group these — and what you ask for next
decides what runs. Asked for the groups themselves, the records
survive; asked only for aggregates, the rows collapse:

```ts
// Buckets: grouping as a reshape — records, keyed and NARROWED.
const groups = await SomeModel.scope1()
  .groupBy((m) => m.kind)
  .all();
// RecordTuple.Map<["a", ((SomeModel record) & { kind: "a" })[]]
//               | ["b", ((SomeModel record) & { kind: "b" })[]]>
groups.get("a"); // ((SomeModel record) & { kind: "a" })[] | undefined

// Composite keys: tuple or object pick, caller's choice.
SomeModel.groupBy((m) => [m.kind, m.other]);   // keyed Tuple("a", "x")
SomeModel.groupBy((m) => ({ kind: m.kind }));  // keyed Record({ kind: "a" })

// Aggregates: the collapse — values ARE groups, records are gone.
const rows = await SomeModel.scope1()
  .groupBy((m) => m.kind)
  .aggregate((g) => ({ n: g.count(), total: g.sum((m) => m.value) }))
  .having((g) => g.count().gte(2))
  .all();
// RecordTuple.Map<["a" | "b", { n: number; total: number | null }]>
```

The bucket form is deliberately cheap machinery: **zero new IR** — the
relation's ordinary select runs and the ORM partitions client-side, so
it works on every adapter with trivial matcher parity, and full records
mean `includes`/`annotate` compose (buckets of preloaded, annotated
records). It loads exactly the rows the ungrouped `.all()` would — a
reshape of data you were loading anyway, never a way to load less;
asking for records means loading records. SQL `GROUP BY` never runs for
buckets: GROUP BY is the *mechanism of the collapse*, and every
ecosystem already separates the two (Ruby's `Enumerable#group_by` and
JS's `Map.groupBy` are client-side reshapes; SQL's GROUP BY
aggregates) — here one verb serves both intents and the execution
follows from what's asked.

**One container, structurally keyed.** Every grouping — buckets and
aggregates alike — returns a `RecordTuple.Map` (record-tuple ≥ 3.0.0):
a `Map` subtype with structural keys, interned via `RecordTuple.deep`.
One mechanism covers every key use-case: a bare pick keys by the primitive itself, a tuple pick
becomes a `Tuple`, an object pick a `Record`, and nesting — including
non-primitive key VALUES, like a JSON column used as a group key —
interns deeply, which makes the Map's key equality agree with the IR's
jsonb semantic equality by construction (`Record` ignores property
order exactly as the matcher's deep-compare does). Nullable keys need
no special case: `null` is an honest Map key. One value class IS
special-cased *(implementation note, 2026-07-08; revised 2026-07-12)*:
values whose state lives in internal slots — `RecordTuple.deep` interns
an object by its enumerable entries, and these have none, so distinct
instants would silently share one bucket. **Temporal keys intern by
value**: record-tuple ≥ 3.0.0's canonical-kind registry keys them by
their own identity, and the ORM registers the Temporal types itself
(`registerTemporal(Temporal)` beside the polyfill install in
`src/query/Temporal.ts`), so a Temporal key just works. The runtime
gate that refused Temporal keys before the registry stays as the
defense — probed against the installed package itself, no version
sniffing in the ORM — and now passes by construction. A **JS Date key
is refused outright** (the column vocabulary is Temporal now, and a
Date has no registered kind). Tuple and object picks
are both supported on purpose — same-typed tuple keys can transpose
silently at a `get` site, and the object pick is the named form for
when that matters; key names have no other role, since group keys
never become result members (aggregate VALUES stay an object pick
precisely because their aliases DO name members).

**Lookups take plain shapes and narrow — the package's own contract.**
`RecordTuple.Map#get` accepts the plain value (`get("a")`,
`get(["a", "x"])`, `get({ kind: "a" })`) and interns it internally, so
consumers never import record-tuple to look anything up — and because
`get` interns whatever it receives, even `Record`/`Tuple` values from
a second package instance resolve structurally. Since 3.0.0 the
interning state itself is shared process-wide across copies of the
library, so structural identity holds across version skew outright and
the single-instance hazard reduces to type identity. Dependency shape
(settled 2026-07-08): a REQUIRED peer — `peerDependencies:
{ "record-tuple": "^3.0.0" }`, deliberately NOT optional like the
adapter peers — so the app's copy is shared by default while npm ≥ 7
and pnpm's auto-install-peers provide it automatically as the
fallback when the app declares none (yarn doesn't auto-install peers;
those apps add it once). Declaring it in both `dependencies` and
`peerDependencies` was considered and rejected: the double-listing's
semantics differ across package managers. Narrowing is likewise the
package's: `RecordTuple.Map`'s type argument is a union of
`[Key, Value]` entry pairs, and `get` narrows the value by the key —
exactly the key-dependent value typing a raw `Map` cannot express. So
the ORM's whole job reduces to CONSTRUCTING the entry union: buckets
distribute over a literal key's declared union, pairing each key with
records intersected with it (the example above) — the existing
criteria-narrowing overlay (README "Query narrowing from `where`"),
keyed by the partition instead of a `where`. Sound because the
partition keys each record by its own decoded column value; narrowed
records stay assignable to the plain record type everywhere. The
house `IsLiteral` discipline applies (non-literal keys collapse to
one uniform pair — no narrowing), and iteration yields the
distributed union of entry pairs — weaker than lookup (TS won't
narrow a destructured value from its sibling key check), which is
fine: lookup is where narrowing pays. Type-level prerequisite for
both pick shapes: column refs must carry their property NAME as well
as their type (narrowing needs the column name from the ref — even an
object pick's alias never supplies it).

**`aggregate` is the world switch** (not `groupBy`, which keeps
records): its return type is aggregates-only — the record verbs are
absent, since a group row is **not a record**: no identity, no handles,
no loadedness, never materialized — but still **typed data with matcher
parity** (grouping one model's rows is fully computable in memory), so
single-model grouping does not have to be a non-goal; what it needs is
a result shape deliberately outside `materialize`. No ceremonial marker
call; the return type carries the fork. The collapsed rows reshape into
the same `RecordTuple.Map` (keys per the pick shape, values the
aggregate objects) — the container is always a client-side reshape, of
group rows here exactly as of records in the bucket form. Group keys carry honest
column types in both forms (the declared literal union above). `having`
belongs to aggregate-space and chains after it.

- **IR** (the collapse only — buckets emit the relation's plain select):
  a new statement kind — `{ type: "group", model, table,
  conditions, keys, aggregates, having }` — where `conditions` is the
  relation's accumulated WHERE (scopes compose before grouping, so
  `SomeModel.scope1().groupBy(…)` just works), `keys` is an ordered
  list of own COLUMN NAMES (empty for grain 1) — the pick's shape
  (bare/tuple/object) is a client-side reshape concern that never
  reaches the IR, so the IR carries no key aliases — `aggregates` name
  `{ agg, column? }` per alias, and `having` compares aggregate refs
  to values. Plain JSON throughout. *(Implementation note, 2026-07-08:
  result rows come back FLAT — key columns by name, aggregates by
  alias — so an aggregate alias equal to a key column name is refused
  at build time.)*
- **Adapter surface**: a new optional method (`group?`), so it is a
  capability by construction — absent method, refused loudly.
- **Matcher parity**: full — same-table grouping needs no `tables` hook,
  and FakeAdapter implements it directly.
- **Decode wrinkle**: drivers return `sum`/`avg` as strings for pg
  numerics; aggregate results need a decode step that column schemas
  don't describe. Applies to all three grains. *Update 2026-07-08:
  resolved — [projection.md](../implemented/projection.md)'s entry-codec table
  (`sum`/`avg` decode through a fixed numeric codec as `number | null`;
  `min`/`max` reuse the column's own codec; `count` a fixed integer
  codec).*
- **Scope kept deliberately narrow**: group keys are own columns (maybe
  singular-path scalars later); grouping by arbitrary expressions
  (`date_trunc`), cross-table report joins, and windowed aggregates stay
  native-anchor territory (see joins.md's non-goals).
