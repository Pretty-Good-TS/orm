# Projection (plan)

Status: DESIGN, not implemented. Date: 2026-07-08. Fills the gaps.md §4
"Projection" entry — `select` / `pluck` / `distinct` / `ids` — and owns
the problem [joins.md](../partially-implemented/joins.md) and [aggregation.md](../partially-implemented/aggregation.md)
both defer here: **results that aren't full decoded records** — which
values come back, what shape they take, and how values that aren't plain
columns decode.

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
// { readonly kind: "a" | "b"; readonly n: number }[]

// Sugar: one value, unwrapped.
const values = await SomeModel.scope1().pluck((m) => m.value); // number[]
const keys = await SomeModel.scope1().ids();                   // number[]

// Distinct lives on the projected builder only.
const kinds = await SomeModel.select((m) => ({ kind: m.kind }))
  .distinct()
  .all(); // { kind: "a" | "b" }[]
```

- **The pick is the house key-echo selector**, over the same refs the
  extended `order` pick sees (joins.md): own columns; singular paths
  expose the target's columns (one scalar, chains flattened); plural
  paths expose **aggregates only**. Rename-safe like every other
  selector; result keys are caller-chosen aliases, so there is no
  collision or rename obligation.
- The projected builder keeps `where`/`order`/`limit`/`offset` (ordering
  by an unselected column is fine — SQL allows it; the order surface is
  unchanged).
- `pluck(pick)` is chain-terminating like `count()`: a single ref
  (column, singular path, or aggregate), returned unwrapped as `T[]`.
  `ids()` is `pluck` of the primary key (`id` — the hardcoded-PK gap in
  gaps.md §4 applies here unchanged).

## Keeping records: `annotate`

"Each record plus a computed value" — aggregation.md's grain 2 — is the
**additive** form, and it stays in the record world:

```ts
const recs = await SomeModel.annotate((m) => ({
  thingCount: m.things.count(),
})).all();
// ((SomeModel record) & { readonly thingCount: number })[]
```

Naming note: aggregation.md originally spelled this `select`. This doc
allocates `select` to projection — the meaning SQL, Kysely, and Prisma
users all expect (choose what comes back) — so the record-keeping form
gets the unusual name. `annotate` is Django's word for exactly this
semantic.

- Additive, never narrowing: `SELECT *, (…) AS alias`. Entries are
  scalars only — a plain column entry would duplicate what the record
  already carries.
- Typing is unchanged from aggregation.md: an intersection member, NOT a
  column (no rename obligation, not settable, no interaction with future
  writes/dirty tracking).
- Everything record-flavored still works: `includes`, `find`, scopes,
  handles.

## IR

`Select` gains two independent optional fields — plain JSON, `Scalar`
from joins.md:

```ts
// Projection — the value world. Presence implies includes: [] and no
// materialization; rows come back keyed by alias.
readonly projection?: {
  readonly entries: {
    readonly [alias: string]:
      | { readonly column: string }
      | { readonly scalar: Scalar };
  };
  readonly distinct?: boolean;
};
// Annotation — the record world, additive (aggregation.md grain 2).
readonly computed?: { readonly [alias: string]: Scalar };
```

The two are mutually exclusive by builder construction (a projected
builder has no `annotate`, and vice versa). Aliases are caller-chosen TS
keys; adapters quote them when emitting `AS`.

## Capabilities: force follows from lowerability

*(Reframed 2026-07-09 by [plugins.md](../implemented/plugins.md): plan-picking flags no
longer exist — anything with a client-side plan is a PLUGIN, mounting is
the declaration, and capabilities are uniformly GATES. As originally
drafted this section had `projection` PICK the way `subqueryConditions`
did; both dissolve the same way.)*

- **Column entries: a plugin, not a flag.** An adapter that cannot
  project natively mounts the projection plan (its own plugin beside
  `lower-uncorrelated-subqueries`, or a shared client-side-plans module — decide when
  built): it strips `projection`
  from the statement, runs the plain select (`SELECT *`), and finishes
  client-side — map alias → column, and for `distinct`, dedupe.
  Semantics identical everywhere; bandwidth is the price. Client-side
  dedupe compares the encoded raw values structurally with NULLs equal —
  SQL `DISTINCT` semantics, and the same matcher-parity obligation every
  operator carries (JSON columns compare structurally, matching pg's
  `jsonb` distinctness). An adapter with NEITHER native projection nor
  the plugin must throw on the field it can't execute (the Adapter IR
  contract), never return unprojected rows.
- **Scalar entries GATE.** A scalar's value cannot be recomputed from
  the fetched row, so a projection (or `computed`) containing one
  requires `scalarSubqueries` — which is defined from birth to cover
  scalars in every position: condition, order entry, projection entry,
  `computed`. Refusal happens in `Lower.assertCapabilities` (against the
  stack's effective capabilities), before any round trip.

## Decode: the entry-codec table

The central problem this doc owns. Drivers hand back raw values; column
schemas describe *columns*, but projection outputs aren't all columns.
Each entry kind owns its codec:

| entry | result type | decode |
|---|---|---|
| own column | the column's declared type | the column's own codec |
| singular-path column | target column type `\| null` | the target column's codec; NULL = no row |
| `count` | `number` | fixed integer codec (drivers may return string/bigint) |
| `min` / `max(col)` | column type `\| null` | the column's codec — the value comes FROM the column's domain |
| `sum` / `avg(col)` | `number \| null` | **fixed numeric codec** — the domain widens (pg returns numeric/bigint sums as strings) |

This resolves joins.md's open question: `avg`'s widening is a decode
step, owned by projection entry codecs — never bolted onto column
schemas. The table is shared by all three aggregation.md grains:
whole-relation verbs decode their one row through it, `annotate` decodes
its computed entries through it, and group rows use column codecs for
keys plus this table for aggregates.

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
  "projection": { "entries": {
    "kind": { "column": "kind" },
    "value": { "column": "value" } } } }
```
```sql
SELECT kind AS "kind", value AS "value" FROM some_models WHERE kind = 'a'
```

**Path-pluck** (joins.md use-case 4, delivered): a singular chain
flattens into one scalar entry, hops as synthesized `exists` — the
emission shape from joins.md verbatim:

```ts
const names = await SomeModel.pluck((m) => m.parent.owner.name);
// (string | null)[] — null when the chain has a gap
```
```sql
SELECT (SELECT owners.name FROM owners
        WHERE EXISTS (SELECT 1 FROM parents
                      WHERE parents.id = some_models.parent_id
                        AND parents.owner_id = owners.id)) AS "value"
FROM some_models
```

(`pluck` synthesizes its single alias internally; nothing user-facing.)

**Annotate:**

```ts
const recs = await SomeModel.annotate((m) => ({ n: m.things.count() })).all();
```
```sql
SELECT some_models.*,
       (SELECT count(*) FROM things
        WHERE things.some_model_id = some_models.id) AS "n"
FROM some_models
```

Rows materialize as full records; `n` decodes through the fixed integer
codec and lands as the intersection member.

**Client-side lowering** — an adapter that can't project natively mounts
the projection plan (plugin): the statement reaches the adapter as the
plain select (no `projection` field), full rows come back, and the plugin
maps `{ kind, value }` out of each; with `distinct`, it dedupes the
mapped tuples structurally. Same rows, more bytes.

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

SomeModel.on(httpAdapter).pluck((m) => m.things.count());
// Lower.assertCapabilities throws BEFORE any round trip unless the
// adapter declares scalarSubqueries (a scalar entry cannot lower).
```

## Matcher parity and serving

- Projection shapes rows **after** matching — which rows qualify is
  untouched, so condition parity is inherited wholesale. Scalar entries
  evaluate in memory through the same `tables` hook as scalar
  conditions (joins.md), including the loud >1-row error on singular
  paths.
- Preload serving is unaffected by construction: projected queries have
  no includes and never serve as preload sources; `annotate` records
  serve exactly as their un-annotated selves do (the computed member is
  outside the column set, so subset-identity is unchanged).
- FakeAdapter projects directly (maps rows itself); an adapter that
  can't mounts the projection plugin for the client-side plan.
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

## Sequencing

1. **Column projection** — IR field + kysely compile + the client-side
   plan as a plugin + `select`/`pluck`/`ids`/`distinct` surfaces.
   Independent of the scalar work; the top §4 pain, shippable first.
2. **Scalar entries + `annotate` + path-pluck** — ride joins.md's
   sequencing items 2–3 (the Scalar primitive and the extended refs).
3. **aggregation.md's grains consume the entry-codec table** — grain 1
   needs only it; grains 2–3 ride step 2 and the group statement.

Open questions: whether `order` should accept projected aliases directly
(currently: re-pick the ref, which re-emits the scalar — correct but
recompiled); whether a whole-record pick entry
(`select((m) => ({ rec: m, n: … }))`) is worth building as the
generalization that subsumes `annotate`; whether `annotate` is the right
name (`with`/`compute` considered); whether live queries should ever
project; whether client-side `distinct` on exotic column codecs needs a
per-adapter override like `matcher` extensions.
