# Aggregate preloads: design record

Status: **BUILT 2026-07-10**, same day as the decision flow. Builds directly
on the Scalar primitive ([scalar.md](scalar.md)) — this document records the
decisions and the machinery; the scalar emission it reuses is documented
there and in implementation-plan.md.

## What this is

Association aggregates as *preloadable demands*, with the same N+1-as-a-type-
error discipline records have. A demand is written EXACTLY like its access
site — the same scope chain, the same verb:

```ts
const users = await User.includes({
  paymentMethods: Preload.aggregate(PaymentMethod, (p) => [
    p.count(),                                  // all
    p.cards().count(),                          // the scoped subset
  ]),
}).all();

users[0].paymentMethods.count();                //  Aggregate.Loaded<number>
users[0].paymentMethods.count().value;          //  3 — sync, typed
await users[0].paymentMethods.count();          //  3 — same as the lazy path
users[0].paymentMethods.cards().count().value;  //  2 — the scoped demand
await users[0].paymentMethods.busy().count();   //  Promise<number> — lazy
```

And the demand side standalone: plural handles carry `count()` /
`sum(pick)` / `avg(pick)` / `min(pick)` / `max(pick)` whether or not
anything was preloaded — unserved calls run one aggregate statement
(`count` via the adapter's count method, the rest as a zero-key `group`).

## Why the architecture is one mechanism

The pre-Scalar plan batched `SELECT fk, COUNT(*) … GROUP BY fk` per include
level, which made through paths nearly impossible (no owner key on the
target table; join fan-out breaks sum/avg — the Kim-1982 count bug family).
With Scalar built, an aggregate include is just **a `Query.Scalar`
correlated to the parent table**, batched per level:

```sql
SELECT id, (SELECT count(*) FROM payment_methods
            WHERE payment_methods.user_id = users.id AND kind = 'card') AS v
FROM users WHERE id IN (…)
```

Everything hard falls out of the where-side emission, already shipped:
through paths (any hop count) are distinct-by-target by construction —
EXISTS never multiplies — so `sum` over a through association is correct
with zero new machinery, and the refusal matrix (polymorphic members,
single-column `via` layouts, self-referential shadowing, unsettled
code-split targets) is *inherited* from `stepLevels`/`buildScalar`, not
invented. FakeAdapter parity is one line per row (`matcher.scalar`).

## The decisions (locked in the 2026-07-10 flow)

**1. Verb names: reserve + refuse at define.** The aggregate verbs are
reserved handle names, resolved before scope chaining (like `query`).
`Model.define` already refuses scope names colliding with relation methods
(`count`, `sum`, … and `query`), so a scope can never shadow a verb — the
collision that would otherwise be silent is impossible at definition time.

**2. Spec form: the demand mirrors the read** *(REVISED same day — v1
shipped as marker values (`Preload.count()`, `Preload.sum(Post, pick)`)
scoped through a generalized `Model.scoped(expr, marker)`; it was replaced
within hours because `Model.scoped(expr, X)` was visually ambiguous about
whether rows load — the answer lived in `X`'s type, not the sentence).*
A demand is authored through a target-anchored builder whose grammar IS the
disambiguation:

```ts
Preload.aggregate(Post, (p) => p.published().count())
Preload.aggregate(Post, (p) => [p.count(), p.sum((x) => x.score)])
```

Scope calls CHAIN (accumulating the same `(name, args)` set the handle
chain carries — the chain is the serving identity, folded to an AND
expression on the entry); the aggregate verbs TERMINATE (a chain without a
verb is a type error and a runtime refusal); several demands return as an
array. Consequences the v1 marker form had to legislate fall out of the
grammar: an OR-scoped aggregate (no access chain could read it back) is
UNWRITABLE rather than refused, a demand cannot be misread as eager-loading
rows, and `Model.scoped(expr, …)` reverts to meaning exactly one thing —
rows (its runtime now throws on an aggregate demand). The model anchor
stays for the v1 reason: the association key alone cannot type the callback
precisely through the include-value union; the anchor is checked
contravariantly at the include site (a `Preload.aggregate(Charge, …)` under
a `Post` association is a type error), and it buys full typing of scope
names, scope args, and picks. Filters remain scope-expression-shaped by
construction — a callback filter has no serializable identity and could
never be served.

**2b. Array include values: the single-literal merge.** An association's
value may be a non-empty ARRAY of demands — record forms and aggregate
demands mixed — meaning exactly what chained `.includes(...)` calls mean
(record branches OR together, aggregate entries accumulate, identical
demands dedupe; left fold, `normalizeIncludeValue` / type twin
`NormalizeValue`):

```ts
User.includes({
  posts: [
    Model.scoped(Post.scopes.recent(), { comments: {} }),   // rows
    Preload.aggregate(Post, (p) => p.published().count()),  // one number
  ],
})
```

`includes`/`include` take `const` type parameters for this — a widened
element-union array would normalize to nothing at the type level. The
merged combined form (record part under `recordsKey`) remains
merge-produced, never authored.

**3. Served shape: the bare value.** A served verb returns `T` itself
(`number` for a count); an unserved one returns the dual value,
`Orm.EffectPromise<T, Orm.ReadError, never>` (await it, or `yield*` it).
Awaiting is the *same expression* in both states (surface-never-flips).
On the accepting record form (`Preload.Resolved`, a parameter taking a
record at or above a demand) a verb the demand does not serve is the
union `T | Orm.EffectPromise<T, ...>`, under which a served record stays
assignable, and `Association.load` lifts it for `yield*`; on a query
result the verb is precisely one or the other (effect.md §3).
(As designed 2026-07-10 the served shape was a nominal box,
`Aggregate.Loaded<T> extends Promise<T> { value: T }`, with `.value` as
the type-gated sync door, because a primitive cannot intersect with a
Promise. The Effect-first rework, [effect.md](effect.md) "Loaded
associations are plain values", built 2026-10-15, made every loaded value
plain and dissolved the box, the `.value` door and its backstop.
"Aggregate" stays the public word for the operation; the IR keeps
"scalar" (`Query.Scalar`, `scalarSubqueries`), the SQL term adapter
authors work with.)

**4. Serving: exact identity from the store, subset+fold from records.**
An aggregate is ONE value over ONE row set — there are no rows to
re-filter — so the aggregate store serves **exact `(verb, column,
scope-set)` identity only** (`aggregateServeKey`; the set is order-free,
`Scope.setKey`). A loaded RECORD branch additionally serves any aggregate
on a chain it serves, by the in-memory fold (`foldAggregate` — SQL
semantics over decoded records: count 0 / others null on empty, NULL data
never contributes, Temporal total order for min/max; *update 2026-12-23:
`pluck` too, computed by the matcher over the records' stored rows, in the
adapter's text order; its identity also holds its order and distinct*); derived subsets
matcher-filter first, exactly like record serving. Aggregate preloads never
serve record demands. Both halves of this rule are what a `Preload.fn`
demand checks at the record level, through the aggregate serves-phantom
below.

**5. Merge: entries accumulate as a set, never OR.** The record-branch
merge move (scoped + scoped → OR union) is *wrong* for aggregates: an
OR-merged count is the union's count and serves neither component. Distinct
`(agg, pick, expr)` entries accumulate; identical entries dedupe (by pick
function identity at merge, by serveKey at resolve). A merged value that
carries both worlds moves its record part under `recordsKey` — a bare `{}`
already means "load the records whole", so a spread-together combined form
would be structurally identical to a bare marker.

## IR

One new include-node variant — plain JSON, HTTP-forwardable:

```ts
{ kind: "aggregate", key, alias, parentTable, scalar: Query.Scalar }
```

No children, no conditions of its own (the filter rides inside the scalar's
conditions). `alias` is the row key the raw value comes back under on the
PARENT's rows — indexed (`$agg:<key>:<n>`), not serveKey-derived, because it
is a SQL identifier and Postgres silently truncates those at 63 bytes.
Decode information (target model, picked prop) lives on `ResolvedInclude`
(`ResolvedAggregate.decode`, via `decodeAggregate` and the column codecs),
never in the IR — the same split as record includes. Gating: an aggregate
node IS a scalar, so `nodeHasScalar` is true for it and the
`scalarSubqueries` capability gates it up front; the exists/native walkers
and the lower-uncorrelated-subqueries plugin descend its scalar's conditions
(an uncorrelated `some()` inside a folded scope still lowers).

## Execution

- **KyselyAdapter**: one batched round trip per aggregate node —
  `SELECT id, (compileScalar(scalar)) AS alias FROM parentTable WHERE id IN
  (…)` — reusing `compileScalar` verbatim; values merge onto the parent
  rows. Nested nodes batch at their own level through the include walk
  (kysely's own `attachIncludes` then; since 2026-10-17 the
  `lower-includes` plugin, one projection statement per level).
- **FakeAdapter**: `matcher.scalar(node.scalar, row, node.parentTable)` per
  row — full parity by construction.
- **Lazy verbs**: routing conditions (`handleConditions` /
  `throughCondition`) + the chain's scope conditions; `count` through
  `Lower.count`, the picked verbs as a zero-key `group` (exactly one row by
  contract), decoded through the entry codecs. Not memoized — verbs are
  explicit calls (like `relation.count()`), unlike handle property access.

## Type machinery (the parts that are non-obvious)

- Demands ride include values under `aggKey` as a UNION of entry types
  `{ agg, name, value, expr, inst }`; `name` is the picked column's
  property name, supplied by the pick's `refName` phantom — the same
  identity grouping narrows by.
- Served picked-verb signatures are synthesized as **concrete overloads**,
  one per matching entry, intersected AHEAD of the generic lazy signature
  (`ServedPickSigs`). A conditional return type keyed on the pick's
  inferred `K` would make handle-to-handle assignability compare deferred
  conditionals that never settle (the serves-phantom lesson); concrete
  overloads keep the ACCESS site's reading decidable.
- Record-level subsumption rides a phantom of its own —
  `AggServesPhantom` (`aggServesKey`), beside `serves` on every plural
  branch. The verb signatures alone were enough for an unscoped demand
  (its verbs sit on the handle itself, compared as plain properties) but
  NOT for a scoped one: those verbs sit behind the scope-CALL signature,
  and relating two handles instantiates that generic signature with the
  chain left abstract, so the conditional inside never settles. Every
  scoped demand was silently accepted by every source until this landed
  (`sandbox/controllers/organizationBookables.ts` was the report). The
  space is the serves-phantom shape, one formula in both roles: a union of
  `(verb, picked column, scope set)` POINTS from the entries — set
  equality via the folded branch object plus its size, since subset
  matching is unsound here — union the FOLD space of the record branch,
  which is `ChainServed`'s two arms encoded exactly as the record channel
  encodes them (`ExactSpace` / `ServesSpace`). Each demanded point also
  carries `fold: DerivedOk<chain>`, so the transparency-and-setting gate
  rides the demand rather than being duplicated per source arm. A demand's
  own fold points ride along and only ever re-state what the record
  channel already checked on the same pair.
- Chain matching is `Scope.ChainMatches`: exact set identity (both-way
  `AndSetIn`), `null` expr ≡ empty chain, literal args required — dynamic
  args type as lazy, mirroring record serving. An OR expression never
  matches; the builder cannot spell one, and the resolve-time refusal
  ("no access path") backstops hand-built untyped values.
- The builder type (`AggregateBuilder`) maps the target's `scopes` static
  (homomorphic — scope renames propagate to demands), accumulating a tuple
  of `Scope.Call` types folded to the entry's expr; the same chain-depth
  cap as handles keeps the space finite.
- `Includes` gates demands to PLURAL members (`IncludeValue<TI, Plural>`);
  the record-branch arm carries optional-`never` `aggKey`/`recordsKey` so a
  bare demand (symbol keys only) cannot satisfy it structurally on singular
  members. Polymorphic values exclude both keys the same way.

## Bounds (all refused loudly)

- A builder chain without a verb (demands nothing) — type error + runtime
  refusal; OR-scoped aggregates are unwritable by grammar (resolve-time
  backstop for hand-built IR).
- Aggregate demands on singular members (aggregate a plural set or read a
  singular-path scalar in `where`; nothing to aggregate here), and
  `Model.scoped` over an aggregate demand (rows-only door).
- Empty demand arrays (load nothing — removed, not silently ignored).
- Polymorphic members, single-column `via` layouts, root-table shadowing:
  inherited from the scalar chain builder. Note the LAZY verbs on a
  `via`-routed handle still work (they route through `handleConditions`,
  no scalar involved) — only the preload form needs the scalar.
- `.value` on an unserved result throws (the types prevent it; the runtime
  backstops `any`).

## Future

`annotate` ([annotations.md](../implemented/annotations.md), split from
projection.md 2026-07-11, built 2026-10-14) lands typed members
instead of demands. It no longer shares this design's emission: since
2026-10-14 annotations ride an `annotations` entries list on each level's
own fetch, because a derivation over an own column cannot be a
correlated scalar. The aggregate include node stays the execution of
aggregate PRELOADS, which carry a serving identity. The lower-scalar-aggregates
plugin (BUILT 2026-07-11 with projection — plugins.md "Planned plugins")
could give incapable adapters a client-side plan for these nodes by
decorrelating into one `group` round trip per node — its v1 deliberately
intercept-and-throws on include-node scalars instead (the shape is
unclaimed, not forgotten; extend the cure when a limited adapter wants
aggregate preloads).
