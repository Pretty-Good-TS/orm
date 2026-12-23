# Joins: what we build instead (plan)

Status: use-cases 1–4 SHIPPED (4 completed 2026-07-11 — path-pluck via
projection); 5 is the native anchor by design, nothing to build. Date:
2026-07-07.
Answers the question left open in [gaps.md](../gaps.md) §4 — AR's
`joins(:x).where(x: {...})` and everything users reach for it for — and
folds in three residuals recorded there: Prisma's `every`, aggregate
relation filters, and "ordering by association columns." *(Update
2026-07-09: the Scalar primitive and its read surfaces got an
implementation-ready design — [scalar.md](../implemented/scalar.md). Update 2026-07-10:
BUILT — the Scalar IR, `every`, aggregate filters, and ordering by
association values all shipped; see scalar.md's status note for the one
emission deviation. Update 2026-07-11: the projection positions shipped
too — `select`/`pluck` scalar entries and path-pluck,
[projection.md](../implemented/projection.md), now a build record.)*

Examples use a generic cast: `SomeModel` (table `some_models`, columns
`kind`/`value`/`threshold`) with `things = hasMany(Thing)` (table
`things`, fk `some_model_id`, columns `kind`/`value`/`createdAt`),
`detail = hasOne(Detail)` (table `details`), `parent = belongsTo(Parent)`
where `Parent.owner = belongsTo(Owner)`, and `targets = hasMany(Target)`
through the join model `Link` (table `links`, fks
`some_model_id`/`target_id`). `scope1` stands for any scope (read it as
`kind = 'a'`). Where a shape is easier to follow concretely, the generic
example comes first and a real one follows.

## First principles: joins are a mechanism, not a need

`joins(:x)` is relational algebra leaking through the API. Nobody wants a
join; they want one of five things a join happens to compute:

1. **Filter** outer rows by related rows — *shipped*: `some`/`none`
   compile to semi-joins (`IN` subquery / `EXISTS`), which return each
   outer row once. AR's join-based form multiplies rows per match and
   needs the folkloric `.distinct` chaser; ours can't.
2. **Order** outer rows by related values — unbuilt, designed below.
3. **Compare or aggregate** related rows inside a filter (`count >= 3`,
   `every`) — unbuilt, designed below.
4. **Project** related columns — served by typed includes (nested
   records, the shape we actually materialize); path-pluck fell out of
   the primitive below when §4 projection landed (*shipped 2026-07-11*:
   [projection.md](../implemented/projection.md)). Flat multi-table rows are a
   non-goal.
5. **Arbitrary graph shapes** — self-joins, aliased rejoins, lateral
   tricks — a permanent non-goal for the IR; the native anchor
   (`Model.query`, `relation.query`/`.filter`/`.filterAs`) is the
   committed answer.

The stance, then: **expose the use-cases, never the mechanism.** A `joins`
verb will not exist, for reasons that are already load-bearing invariants
rather than taste:

- **The IR has no aliases.** A join verb demands them the moment a table
  repeats (self-joins, two paths to one table). No-aliases is the recorded
  reason self-referential correlation is refused today; a join verb would
  reopen it everywhere.
- **The IR models reachability, not algebra.** Every node names a model
  (remote decode, matcher evaluation). A join's intermediate result — a
  row-multiplied tuple spanning tables — corresponds to no record we
  materialize and nothing the matcher can evaluate per row.
- **Matcher ↔ SQL parity.** Semi-joins and the scalar form below have
  well-defined per-outer-row in-memory evaluation through the matcher's
  `tables` hook. "The same IR selects the same rows everywhere" survives;
  a join verb's duplication semantics would break it.

Adapters remain free to *compile* any of this as joins — plan choice is
theirs (includes already say so). Joins are an execution strategy, never
a semantic.

## The primitive: association scalars

Use-cases 2 and 3 reduce to one thing: **a scalar computed per outer row
by walking an association path** — SQL's scalar subquery.

```sql
ORDER BY (SELECT max(value) FROM things WHERE things.some_model_id = some_models.id)
WHERE (SELECT count(*) FROM things WHERE things.some_model_id = some_models.id) >= 3
```

One additive IR kind, shaped like `Exists` plus a projection:

```ts
export type Scalar = {
  readonly model: string;   // decode/validation across HTTP, like Exists
  readonly table: string;
  readonly select:
    | { readonly column: string }                        // singular paths only
    | { readonly agg: "count" }                          // count(*)
    | { readonly agg: "max" | "min" | "sum" | "avg"; readonly column: string };
  /** Ordinary conditions; correlation via outerColumn/outerTable, same
   * scope rules as Exists (the routing predicate is one of these). */
  readonly conditions: readonly Condition[];
};
```

appearing in two positions:

```ts
// Condition (two new arms):
| { readonly scalar: Scalar; readonly op: Op; readonly value: unknown }
| { readonly scalar: Scalar; readonly op: Op;
    readonly outerColumn: string; readonly outerTable: string }
// OrderEntry becomes a union:
| { readonly column: string; readonly direction: "asc" | "desc" }
| { readonly scalar: Scalar; readonly direction: "asc" | "desc" }
```

Everything else is reuse:

- **Routing** is `existsRef`'s FK resolution verbatim (belongsTo /
  hasMany / hasOne / `as` on multi-column layouts / through). A through
  path chains one `exists` per hop inside the scalar's conditions — the
  CORRELATED through emission verbatim, never the uncorrelated
  `Subquery` (a scalar is correlated by construction, and `Subquery`'s
  contract forbids outer refs inside it). The aggregate runs over target
  rows, so `targets.count()` counts **distinct** targets by
  construction, agreeing with the committed distinct-by-id semantics.
- **Scope discipline** is `whereRefs`' token machinery unchanged: one
  outer level, same-builder comparisons refused, and the **shadowing
  refusal** applies identically (the outer table reappearing anywhere in
  the scalar's chain → refuse toward the native anchor). Note the
  consequence for tree tables: a self-targeting `node.parent.name`
  ordering is refused (`nodes` twice, no aliases) — native anchor.
- **Refused inputs** carry over: polymorphic multi-target members,
  single-column polymorphic layouts (computed refs). *Residual, recorded
  2026-10-27 (user ruling): a polymorphic member can be narrowed to one
  target by `r.source.is(Membership)`, which returns the ordinary
  single-target ref surface, so `some`, `none`, `every`, the
  scope-expression form and the singular path refs all come for free,
  with `discriminator = "Membership"` folded into every lowering (the
  semi-join, the correlated scalar, the matcher's row test). The same
  word as `Model.is` for records, the same declared choice. `none` on the
  narrowed ref holds for a non-membership source and for a null source,
  so crux-warden's `ClassVoucher.available` is
  `r.source.is(Membership).none((m) => m.activatedAt.isNull())`, with no
  explicit not and no null handling. The narrowed ref is never a
  predicate on its own (`.some()` is the bare "is a membership"). The
  pair layout gets it (built 2026-12-22); the single-column presets stay refused at `is`,
  the one place a dialect capability could later lift them (reversed
  below, and built 2026-12-23). A class not
  among the member's targets is refused at the argument. No new IR kind:
  the discriminator predicate joins the inner conditions of the existing
  exists and scalar shapes. Builds after traits. Update 2026-12-21:
  designed, with the include-tree half, in
  [polymorphic-narrowing.md](../implemented/polymorphic-narrowing.md). The
  type predicate reads the owner's row, so semi-joins carry it beside the
  subquery (no IR change), and scalars need one new condition arm (an
  enclosing scope's column compared with a literal); Patrick accepted the
  arm on 2026-12-21. The same day Patrick reversed the single-column
  refusal above ("having a JSON polymorphic column isn't uncommon"): `is`
  works on every layout. Since a measurement on 2026-12-22 it does so by
  parsing the stored reference strictly into the target id, so the
  target's primary key serves the lookup.*

A scalar's truth varies per outer row, so like `exists` it has **no
client-side lowering** — the capability **GATES**. It gets its own flag,
`scalarSubqueries`, rather than riding `correlatedSubqueries`: capability
names enumerate the IR an adapter accepts, and widening an existing
flag's meaning would silently break already-deployed forwarding (HTTP)
adapters that declared it honestly. Same force, new name;
`Lower.assertCapabilities` grows a third walker.

NULL semantics stay SQL's, in every executor: `max`/`min`/`sum`/`avg`
over zero rows is NULL, `count` is 0, a missing singular row is NULL, and
comparisons touching NULL are UNKNOWN (the eq-null-means-IS-NULL
convention applies to condition values, never computed data — same rule
as correlated comparisons today).

## Ordering by association values

`order` already takes a pick over `whereRefs` — the surface extends in
place, no new verb:

```ts
SomeModel.order((m) => m.detail.createdAt, "desc")           // singular path
SomeModel.order((m) => m.things.count(), "desc")             // plural → aggregate
SomeModel.order((m) => m.things.max((t) => t.value))
SomeModel.order((m) => m.targets.count(Target.scopes.scope1), "desc")
```

The type surface encodes the first-principles rule AR leaves to runtime
accident: **a plural association has no "the value"** — which thing's
`createdAt`? So association refs expose:

- singular kinds (belongsTo, hasOne, hasOneThrough): the target's column
  refs, one more proxy level (`m.detail.createdAt` → a bare-`column`
  scalar). Singular chains flatten into ONE scalar over the terminal
  table, linked by one `exists` hop per intermediate association (the
  through-emission shape; `Scalar.select` stays non-recursive) — fine to
  any depth, since the hop refs are synthesized, not user-written.
  Parity note: SQL errors if a "singular" subquery yields two rows; the
  matcher must error just as loudly (hasOne discipline), not pick one.
- plural kinds: **aggregates only** — `count(filter?)`,
  `max(pick, filter?)`, `min`/`sum`/`avg` likewise. The filter argument
  is `some`'s (a target scope or nested builder); the column pick is the
  house key-echo selector.

Where a joined `ORDER BY` would put rows with no match is dialect
folklore; here it's just SQL NULL ordering of the scalar. `NULLS FIRST /
LAST` remains the separate gap it already was (an `OrderEntry` flag,
orthogonal).

## Aggregate filters and `every`

The same refs work in `where` — scalar-vs-value, and scalar-vs-outer-
column one level out (the second Condition arm; `sum(things.value) >
some_models.threshold` is the canonical want):

```ts
SomeModel.where((m) => m.things.count().gte(3));
SomeModel.where((m) => m.things.sum((t) => t.value).gt(m.threshold));
```

One scope-classification note: a scalar ref comparing against a column
of the builder it was created in (`m.threshold` above) is the useful
case, not the refused one — from the subquery's viewpoint that column IS
an enclosing-scope ref, so it emits as `outerColumn`/`outerTable` and
`filterAs` rewrites it like any other. The same-builder refusal stays
what it always was: plain column-vs-column with no subquery between them.

`every` needs **no new IR at all** — it is definitionally the dual of
`some`, and the pieces exist:

```ts
SomeModel.where((m) => m.things.every(Thing.scopes.scope1));
// ≡ NOT EXISTS (target WHERE routing AND NOT inner)
{ not: { exists: { …routing…, conditions: [routing, { not: inner }] } } }
```

Semantics to state, not decide (they follow from 3VL):

- **Vacuous truth**: no associated rows → `every` passes (matches Prisma;
  belongsTo with NULL fk passes).
- **NULL data**: a row where the inner filter is UNKNOWN doesn't satisfy
  `NOT inner` either, so it cannot witness against `every` — NULL-data
  rows pass, in SQL and matcher alike. Same standing caveat as every
  other comparison on NULL data.

Because it's sugar over shipped IR, `every` runs everywhere `some` does
today — including client-side lowering when uncorrelated — and can ship
independently of (and before) the scalar work.

## Worked examples

Surface → IR → SQL, on the generic cast from the intro.

**`every`, uncorrelated — no new IR.** `none` with the inner negated:

```ts
SomeModel.where((m) => m.things.every(Thing.scopes.scope1));
```
```json
{ "not": { "column": "id", "op": "in", "subquery": {
    "model": "Thing", "table": "things", "select": "some_model_id",
    "conditions": [{ "not": { "column": "kind", "op": "eq", "value": "a" } }] } } }
```
```sql
WHERE some_models.id NOT IN (SELECT some_model_id FROM things
                             WHERE NOT (kind = 'a') AND some_model_id IS NOT NULL)
```

On an adapter with the lower-uncorrelated-subqueries plugin mounted (one that can't compile
subqueries inline), it splits exactly like any `some`: the inner select of
*failing* owner ids runs as its own round trip, and the values splice in
as `{ not: { column: "id", op: "in", value: [...] } }`. A thing with NULL
`kind` satisfies neither `kind = 'a'` nor its negation, so it never
witnesses against `every`.

**Count filter:**

```ts
SomeModel.where((m) => m.things.count().gte(3));
```
```json
{ "scalar": { "model": "Thing", "table": "things",
    "select": { "agg": "count" },
    "conditions": [{ "column": "some_model_id", "op": "eq",
                     "outerColumn": "id", "outerTable": "some_models" }] },
  "op": "gte", "value": 3 }
```
```sql
WHERE (SELECT count(*) FROM things
       WHERE things.some_model_id = some_models.id) >= 3
```

**Aggregate vs own-row column** (the second Condition arm):

```ts
SomeModel.where((m) => m.things.sum((t) => t.value).gt(m.threshold));
```
```json
{ "scalar": { "model": "Thing", "table": "things",
    "select": { "agg": "sum", "column": "value" },
    "conditions": [{ "column": "some_model_id", "op": "eq",
                     "outerColumn": "id", "outerTable": "some_models" }] },
  "op": "gt", "outerColumn": "threshold", "outerTable": "some_models" }
```
```sql
WHERE (SELECT sum(value) FROM things
       WHERE things.some_model_id = some_models.id)
      > some_models.threshold
```

A record with no things gets `sum = NULL` → the comparison is UNKNOWN →
the row is excluded, in SQL and matcher alike.

**Ordering by a singular path:**

```ts
SomeModel.order((m) => m.detail.createdAt, "desc");
```
```json
{ "scalar": { "model": "Detail", "table": "details",
    "select": { "column": "created_at" },
    "conditions": [{ "column": "some_model_id", "op": "eq",
                     "outerColumn": "id", "outerTable": "some_models" }] },
  "direction": "desc" }
```
```sql
ORDER BY (SELECT created_at FROM details
          WHERE details.some_model_id = some_models.id) DESC
```

Records without a detail sort as NULL (dialect default placement, until
the `NULLS FIRST/LAST` flag exists). Two details for one record is a
loud error in every executor, never an arbitrary pick.

**Ordering by an aggregate:**

```ts
SomeModel.order((m) => m.things.max((t) => t.value), "desc");
```
```sql
ORDER BY (SELECT max(value) FROM things
          WHERE things.some_model_id = some_models.id) DESC
```

**Through count with a scope filter** — one `exists` per hop, aggregate
over target rows (distinct by construction):

```ts
SomeModel.where((m) => m.targets.count(Target.scopes.scope1).gte(2));
```
```json
{ "scalar": { "model": "Target", "table": "targets",
    "select": { "agg": "count" },
    "conditions": [
      { "column": "kind", "op": "eq", "value": "a" },
      { "exists": { "model": "Link", "table": "links",
          "conditions": [
            { "column": "target_id", "op": "eq",
              "outerColumn": "id", "outerTable": "targets" },
            { "column": "some_model_id", "op": "eq",
              "outerColumn": "id", "outerTable": "some_models" } ] } } ] },
  "op": "gte", "value": 2 }
```
```sql
WHERE (SELECT count(*) FROM targets
       WHERE targets.kind = 'a'
         AND EXISTS (SELECT 1 FROM links
                     WHERE links.target_id = targets.id
                       AND links.some_model_id = some_models.id)) >= 2
```

Concretely, on the test fixtures (users → organizations through
memberships): "users in at least two pro organizations" —

```ts
User.where((u) => u.organizations.count(Organization.scopes.pro).gte(2));
```
```sql
WHERE (SELECT count(*) FROM organizations
       WHERE organizations.tier = 'pro'
         AND EXISTS (SELECT 1 FROM memberships
                     WHERE memberships.organization_id = organizations.id
                       AND memberships.user_id = users.id)) >= 2
```

Note the hop ref reaching TWO scopes out (`some_models` from inside
`links`) — synthesized routing already does this in correlated through
filters; the one-level limit binds user-written refs only.

**Singular chain, flattened** — scalar over the terminal table, hops as
`exists`:

```ts
SomeModel.order((m) => m.parent.owner.name);
```
```sql
ORDER BY (SELECT owners.name FROM owners
          WHERE EXISTS (SELECT 1 FROM parents
                        WHERE parents.id = some_models.parent_id
                          AND parents.owner_id = owners.id))
```

**Refusals, and where they land:**

```ts
SomeModel.order((m) => m.things.createdAt);
//                             ^^^^^^^^^ type error: a plural
// association exposes aggregates only — "which thing's?"

Node.order((n) => n.parent.name);
// runtime refusal (self-targeting belongsTo): `nodes` reappears inside
// its own scalar chain, and the IR carries no aliases — native anchor.

SomeModel.on(httpAdapter).where((m) => m.things.count().gte(3));
// Lower.assertCapabilities throws BEFORE any round trip unless the
// adapter declares `scalarSubqueries`.
```

**In memory** (FakeAdapter / derived serving with a `tables` hook), the
count-filter example evaluates per outer row as: probe
`tables("things")`, keep rows where `some_model_id` equals the outer
row's `id` (scope stack, as with `exists`), compare `rows.length >= 3`.

## Aggregate output is elsewhere

Everything here only READS a scalar — in a condition or an order entry.
Getting aggregate values OUT (whole-relation aggregates; per-record
projected aggregates; group rows with `groupBy`/`having`) is its own
design, not a join concern: [aggregation.md](aggregation.md). It builds
on the scalar primitive above.

## Matcher parity and serving

- Scalar conditions evaluate through the same `Extension.tables` hook as
  `exists`: probe the scalar's table, apply conditions against the scope
  stack, aggregate the matches (or extract the singular column, erroring
  on >1). `Matcher.supports` treats a scalar condition like an exists one:
  supported iff the hook is present and inner conditions are supported.
- Derived preload serving: order was never a preload concept (unchanged);
  scalar **conditions** degrade exactly as exists conditions do today —
  unsupported by a matcher without table access → serve via a lazy query.
- FakeAdapter orders in memory; its sort gains scalar evaluation through
  its own matcher extension — an adapter concern, no library change.

## Explicitly not building

Recorded so they don't get "fixed":

- **A `joins` verb / IR aliases / row-multiplied results** — see first
  principles; the native anchor is the escape, and `filterAs` exists
  precisely to compose relation conditions into hand-written aliased
  joins.
- **Self-referential ordering/aggregation** (the outer table inside its
  own scalar chain) — refused toward the native anchor, same rule and
  same error family as correlated `some`.
- **Flat cross-table projection** (`SELECT some_models.*, things.value …`)
  — typed nested records via includes are the answer; cross-table report
  rows are native-anchor territory.
- **Window functions, expression grouping, cross-table GROUP BY** —
  native anchor. (Single-model grouping is NOT on this list — it keeps
  model-locality and matcher parity, and is sketched in
  [aggregation.md](aggregation.md).)

## Sequencing

1. **`every`** — sugar over shipped IR; smallest, independent.
2. **Scalar IR + capability + kysely compile + matcher `tables`
   aggregation** — the primitive.
3. **`order` pick extension + aggregate/singular refs on `whereRefs`** —
   the surfaces.
4. Path-pluck and aggregation ([aggregation.md](aggregation.md)) ride
   the §4 projection design — now drafted:
   [projection.md](../implemented/projection.md) (they share its "result isn't plain
   columns" problem, resolved there by per-entry codecs); `NULLS
   FIRST/LAST` stays its own small gap.

Open questions: whether `avg`'s numeric widening needs a decode step at
the type level (column type vs `number`) — *update 2026-07-08: resolved
by [projection.md](../implemented/projection.md)'s entry codecs: `sum`/`avg` decode
through a fixed numeric codec as `number | null`, `min`/`max` reuse the
column's own codec*; whether scalar-vs-scalar
comparison (two paths) is worth an IR form or waits for demand; whether
the `order` pick should also accept plain aggregates of the OWN table
(`count(*)` windows — currently out of scope with GROUP BY).
