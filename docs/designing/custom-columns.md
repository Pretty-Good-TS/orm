# Custom column types: the bijection to a base column (plan)

Status: DESIGN, not implemented. Date: 2026-07-31, revised 2026-08-01 and
2026-10-09. Fills the [gaps.md](../gaps.md) §6 "Attribute API" entry (AR
`attribute :x, CustomType`).

*Revised 2026-10-09: dispatch is by COLUMN, not by value. The first cut
designed a process-wide registry of value types keyed by class
(`is`/`encode`/`compare`), and step 1 built it. It was replaced the same
week: a value registry forces one encoding per class, and the one way to
give the adapter column context instead, a name→class registry, is
incompatible with forwarded scopes, which deliberately give two classes one
wire name. So the builders encode at the door, the IR carries wire forms,
and execution surfaces compare wire forms by the column's declared kind.
That groundwork is BUILT for the temporal columns (see "The seams, as
built"); the custom-column authoring surface is what remains.*

Two dependencies, both independent designs that stand on their own merits:
[json.md](../implemented/json.md) grain 1 for the `Column.Json(schema)` form that struct
bases use, and [derived-values.md](../implemented/derived-values.md) for the IR node that
sort keys lower to. Both are built as of 2026-10-10; this design is
implemented as one feature, not in pieces.

*Revised 2026-10-12 with json.md "json is json": a json schema is a plain
effect schema, so a struct base is written with plain schema nodes
(`Schema.Number`, `Schema.String`), never a column constructor, which
`Column.Json` now refuses at construction. The kind at a path is the
leaf's encoded JSON primitive (a json number reads as float64, a string
as text, a boolean as boolean), which is what the sort-key lowering
casts to; a field needing another representation is a codec
(`Schema.decodeTo`) inside the base. The examples and bullets below are
updated in place.*

Examples use the generic cast plus three worked types: `RRule` (a
recurrence rule stored as text), `Money` (amount and currency stored as
one json value), and `Version` (major/minor/patch).

## What already exists (build on, don't rebuild)

- **Decode already works.** A column is an effect Schema, so a
  `Schema.declareConstructor<RRule>()` column returns `RRule` instances
  from a text column today, with no core changes. That is exactly the
  gaps.md entry: it works, it is undocumented, and nothing tests it as a
  public path. Everything below is about the seams downstream of decode.
- **The temporal columns are the worked example, and the seams are
  already column-dispatched for them** (2026-10-09): each carries its wire
  encoder as the `orm/encode` annotation, the builders apply it at the door
  (`Column.encode`), the matcher orders wire text by the column's kind
  (`Column.compare`, fed by its `columns` hook), and the kysely binder
  refuses an unencoded instance. A custom column is the same shape with an
  author-supplied encoder and a base kind.
- **record-tuple `Canonical.register`** takes a class or tag string plus
  `canonicalize` and `key`, which is precisely what an opaque instance
  needs to survive `RecordTuple.deep` interning instead of being read as
  an empty object.
- **Identity tags** (`Column.tag`, `Column.TagOf`, `Column.Untagged`) are
  required phantoms on value types that every criteria position already
  strips. That mechanism is reused below for the one type-level fact
  custom columns need to carry.
- **Typed dialect capabilities** (`DialectCapabilities<D>`, the
  `orderableDurations` precedent) are the established way a comparison
  surface appears or disappears per dialect at compile time.
- **`Column.Json(schema)`**, json.md grain 1's one form, is the base for
  every struct-shaped custom type here. Built 2026-10-10 (json.md "As
  built, slice 1"), so this design is no longer sequenced behind it.

## The seams, as built (2026-10-09)

Five places used to hardcode `TemporalValues` and would have been silently
wrong for any other class instance. They now dispatch on the COLUMN:

1. **Binding.** The builders encode condition values, criteria, `in`
   lists, scalar comparisons, having values, and `updateAll` changes
   through the column (`Column.encode`) when they construct IR, so the IR
   carries wire forms and the kysely binder binds raw. A Temporal instance
   reaching the binder is refused by name, since the only way one can is
   hand-built IR violating the plain-JSON contract.
2. **Matcher equality** is `===` / `jsonEqual` over wire forms. `rowOf`
   encodes a record's values the same way, so record-side preload serving
   compares wire with wire.
3. **Matcher ordering** parses wire text back through the column's KIND
   (`Column.compare`): the matcher gets kinds from a `columns` hook, which
   record-side serving supplies from the model's metadata (root plus
   directly reachable association targets) and `FakeAdapter` from a
   `models` option. Without a kind, comparison is the primitives' order.
4. **In-memory min/max** (`foldAggregate`) takes the column and compares
   by its kind.
5. **Group keys** (`assertGroupKeyValue`) still gate on Temporal by value,
   deliberately: the gate is a record-tuple interning probe, and a custom
   column's group key interns by its encoded form.

The type-level seam is unchanged: `Naming.ColumnCompatible` keeps its
temporal arm, and `order`'s pick floor `SomeOrderableRef`
(model/Relation.ts:348) still admits an opaque ref, so `order(r => r.rule)`
compiles today. Those are the custom-column work proper.

## First principles

1. **A custom column is a bijection to a base column, and the base
   already knows how to be a column.** Every seam reduces to "encode to
   the base value, then do exactly what the base does." Binding, equality,
   interning, and DDL are all delegation, so the custom-type-specific
   surface is only detection plus the codec pair.
2. **Column dispatch, at the door.** Values cross into the IR already in
   wire form, encoded through the column by the builders, which are the
   one place that has the model in hand. No execution surface recognizes a
   rich value by inspecting it, and none needs a model: the adapter binds
   what it is given, and the matcher compares wire forms, reading a
   column's kind from a hook when it has one. The alternative, a value
   registry keyed by class, forces one encoding per class; and giving the
   adapter column context by name is impossible here, because forwarded
   scopes give two classes one wire name on purpose.
3. **Declared, never inferred.** Orderability in particular is a claim the
   author makes about their encoding, and the system's job is to make the
   claim explicit rather than to guess at one.
4. **Ship refusing.** Widening a refusal is always additive, so anything
   uncertain starts unavailable.

## The declaration

```ts
// Scalar base. Stored as text, no ordering claim.
export const Rule = Column.custom(RRule, {
  base: Column.String,
  decode: (text) => RRule.fromString(text),
  encode: (rule) => rule.toString(),
});

// Struct base, ordered by one path.
export const Price = Column.custom(Money, {
  base: Column.Json(
    Schema.Struct({ amount: Schema.Number, currency: Schema.String }),
  ),
  decode: ({ amount, currency }) => new Money(amount, currency),
  encode: (money) => ({ amount: money.amount, currency: money.currency }),
  order: (stored) => stored.amount,
});

// Struct base, ordered lexicographically across paths.
export const Release = Column.custom(Version, {
  base: Column.Json(
    Schema.Struct({
      major: Schema.Number,
      minor: Schema.Number,
      patch: Schema.Number,
    }),
  ),
  decode: ({ major, minor, patch }) => new Version(major, minor, patch),
  encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
  order: (stored) => [stored.major, stored.minor, stored.patch],
});
```

The struct bases spell json.md grain 1's `Column.Json(schema)` verbatim. If that
grain adds an object shorthand for struct fields, these lose a wrapper and
nothing else changes.

- **`base` is a schema of the encoded shape**, not a storage hint. It
  types `decode`'s input and constrains `encode`'s return, so the
  bijection is checked in both directions from one declaration. A
  scalar base is a column constructor and supplies its kind; a struct
  base is a plain schema whose nodes are JSON primitives or codecs, and
  the kind at a path is the leaf's encoded primitive, read the way
  json.md's `at` reads it (revised 2026-10-12: no column constructor
  inside a json schema).
- **Validation comes with it.** The raw driver value decodes through the
  base schema first, so `decode` never sees malformed data and failures
  surface as ordinary column decode failures.
- **The first argument is the class**, for the decoded type and for
  nothing else at runtime. Nothing detects instances: the encoder rides
  the column, so the same class stored two ways (cents in one column,
  json in another) is two columns with two encoders, and a duplicate copy
  of a library is harmless, since no `instanceof` is ever consulted.
- **Nullability is the wrapper's job.** `Column.Nullable(Price)` behaves
  as it does for any column; null never reaches `decode` or `encode`.
- **Piped metadata composes unchanged**: `Column.tag`, `Column.dbType`,
  `Column.meta`, `Column.generated` all pipe onto the result.

## The column codec

Two operations, both keyed by the column, are all an execution surface
ever needs. They exist today for the temporal columns and a custom column
supplies the same two things from its declaration:

| Operation | Where it comes from |
| --- | --- |
| `Column.encode(column, value)` | the column's `orm/encode` annotation; identity when absent, for null, and for a property that is not a column |
| `Column.compare(kind, a, b)` | a closed table by `Column.Kind`: temporal kinds parse wire text back and order through the type, everything else orders as the primitives do |

`Column.custom` sets `orm/encode` to the declared `encode` composed with
the base's own encoder, and its kind is the base's kind, so `compare`
needs nothing new: ordering a custom column IS ordering its base. Equality
is wire-form equality, which is the base's equality (text by string, json
semantically through `jsonEqual`), and a group key interns by the encoded
form, which record-tuple already knows how to intern at every base kind.

### What the temporal columns taught

Reading the two operations off the first client settles what is a hook
and what is derived, on evidence rather than taste:

- **Ordering cannot be read off the encoding**, and the reason is the
  ordered four, not durations: ISO text does not sort the way the values
  do (`...T00:00:01.5Z` precedes `...T00:00:01Z` lexicographically, since
  `.` sorts under `Z`), so the matcher must parse by kind and call each
  type's own total order. That is why `compare` is keyed by kind and why
  the matcher needs the `columns` hook.
- **Equality IS the encoding.** The ordered four have canonical
  `toString`, so equal values encode identically and wire equality
  coincides with `compare === 0`. `Duration` encodes by written form and
  orders by magnitude, so `P1M` and `P30D` compare equal while encoding
  differently. That is the portable default's choice, not a property of
  durations: a text backend's `=` is by form, Postgres's is by magnitude,
  and per dialect equality and ordering agree. The Postgres difference is
  a matcher override (`Plugin.matcher`,
  [plugin-matcher.md](plugin-matcher.md)), which makes duration equality
  that facet's first real consumer. The pair is chosen because Postgres
  normalizes within a stored field on write (`PT60M` reads back as
  `PT1H`), so only cross-field forms like `P1M`/`P30D` ever reach a row
  distinct from it.

One edge to pin in tests rather than reason about: `PlainDate.compare`
reads ISO fields only while `toString` carries a non-ISO calendar
annotation, so a Hebrew-calendar `PlainDate` is the single case where wire
equality and `compare === 0` disagree. Decoded values always carry the ISO
calendar, so it can only arrive as a hand-authored condition value.

### Why encoding happens at the door, in core

Encoding is not a plugin and not the adapter's job, and the reason is
worth recording because both alternatives look natural.

Not a plugin: it fails clause 2 of the plugin admission test
([plugins.md](../implemented/plugins.md)). A dropped derivation binding
refuses at compile and names itself. A dropped outbound encoder has three
failure modes, and only one of them is safe: a Temporal value carries its
own `toJSON`, so it reaches the driver as a quoted ISO string and Postgres
raises on the cast, which is loud; a plain object is one the driver would
`JSON.stringify` anyway, which is inert; and a custom class instance
stringifies to its own fields, compares against a text column holding
`FREQ=DAILY`, and returns zero rows with no error on either side. That
third mode is silent, and it is precisely the case this design exists to
serve.

Not the adapter: it has no model. The IR names models by string, and the
only way to turn a name into columns is a name→class registry, which
forwarded scopes rule out (`WirePM`/`BackendPM` share one wire name by
design). The builders have the class, so they encode, and the adapter's
one obligation is to refuse an instance that reaches it anyway.

## Ordering

`order` declares a **sort key**: what the value's order is, in terms of
its stored form. Absent, the column is not orderable and the ref carries
`unorderableSym` so `order`, `gt`/`lt`, and `min`/`max` are all refused.

- **Identity pick** (`(stored) => stored`) orders by the encoded value,
  and lowers to today's `{ column }` order entry. A scalar-base custom
  column therefore emits no new IR at all.
- **Path pick** (`(stored) => stored.amount`) orders by a node of the
  base schema, and lowers to core's `orm.json.at` derivation
  ([derived-values.md](../implemented/derived-values.md)). The leaf's
  encoded JSON primitive supplies the cast (float64, text, boolean), as
  json.md's `at` reads it, so no `as` declaration is needed and none is
  offered.
- **Tuple pick** (`(stored) => [stored.major, stored.minor]`) orders
  lexicographically, and lowers to one order entry per component, all
  carrying the query's direction. `Version` is the case that earns it: no
  single path is correct, and the single-key workaround is a zero-padded
  denormalized string. A `(term, index)` log position is the case where
  lexicographic comparison is definitional rather than convenient.

Rules that follow:

- **`min`/`max` are available for identity sort keys only.** `MIN(price)`
  over a scalar base returns the column's value and decodes back to an
  instance. `MIN((price->>'amount')::bigint)` returns the amount, not the
  Money, and reconstructing the row's own value under a derived sort key
  is `DISTINCT ON` or a window function, a different query shape. So a
  path or tuple sort key gives `order`, `gt`, and `lt` but refuses
  `min`/`max`, and the refusal is honest rather than a gap.
- **Orderability is a property of the picked node's kind**, not the
  base's. A json number is a double on both sides (exact for integers
  within 2^53, which `Money.amount` in cents is). Text inherits the
  collation gap `Column.String` already has. A json or struct node is
  refused at compile time, which is json.md grain 1's "jsonb ordering
  means nothing anyone intends" reached constructively: you never order a
  json value, you order a typed path into one.
- **Direction is the query's, uniformly.** Reversing a lexicographic
  order is descending on every component in the same priority, so there
  is no per-component `asc`/`desc`. A sort key needing one component
  inverted is expressing a query preference, which belongs at the
  `order()` call site.
- **Sort keys are stored paths only**, never arbitrary functions. Semver
  with prerelease tags probes this: `1.0.0-alpha` must sort before
  `1.0.0`, and no path over the stored fields expresses "null sorts
  last." The answer is to store the derived component as a
  `prereleaseRank` field. Anything computed outside the stored shape
  cannot be honored by SQL without an expression no index can see, and
  the two engines drift immediately.
- **Money should declare no order.** `[currency, amount]` is a report's
  ordering, not the value's, and comparing 100 USD to 100 JPY has no
  answer. This is the guardrail against `order` becoming a general
  sort-by-these-fields knob, and it belongs in the docs as the worked
  counter-example.

### The type-level channel

The fact has to ride the decoded value type, because `WhereRefs<Inst>`
(model/Relation.ts:523) maps over the record instance type and
`ColumnRef<V>` sees only `V`. A phantom key cannot work: an optional one
is satisfied by every type so it cannot be tested for, and a required one
would refuse a user-constructed `new Money(5)` at every criteria
position.

So it rides a reserved brand, the same required-phantom mechanism as
identity tags, which every value position already strips through
`Column.Untagged`. `IsOrderable<V>` gains an arm testing for it, and two
edits keep the mechanism out of the identity-tag vocabulary:
`Column.info` filters reserved `orm/` brands out of `.tags` and reports
the sort key under its own field, and `TagsAgree` ignores them so a
genuine tag mismatch never produces a message mentioning ordering.

The brand is never named in the API. Authors write `order`, readers get
`Column.info().order`.

An interface-registry alternative (`declare module` widening a global
`OrderableValues`) was considered and declined on granularity:
orderability is a property of the column, not of the class, so a `Money`
stored as cents in one column and as formatted text in another must be
able to differ. A global registry cannot express that, and it puts the
declaration far from the encoding it is a claim about. (With column
dispatch at runtime, the brand is the matching per-column channel; the
interface registry would have matched the abandoned per-class registry.)

**Deferred to a second cut.** The brand does two jobs: refusing `order()`
for an undeclared type, and OFFERING `gt`/`lt`/`min`/`max` for a declared
one. The first cut ships without it: an undeclared custom column is
refused at build time in `order()` (the shape `orderEntryOf` had before
durations were type-gated), and `gt`/`lt`/`min`/`max` stay type-refused
for every custom column, since an opaque class type matches none of
`number | string | OrderableValue`. Declared types get `order()` only
until the brand lands. Widening a refusal is additive, and the brand's
filtering edits to `Column.info` and `TagsAgree` are the fiddliest part
of the feature.

## Dialect notes

The scalar-base half is dialect-neutral: codecs, equality, interning,
and binding never touch SQL beyond a scalar parameter.
Everything below arrives with struct bases.

- **Whole-value json equality** is semantic on Postgres (`jsonb =`) and
  MySQL (JSON value comparison, normalized on write), and byte equality
  on SQLite, which stores json as TEXT. The matcher compares
  semantically, so this is a capability entry, not a footnote.
- **Path extraction and its cast** belong to
  [derived-values.md](../implemented/derived-values.md), including the three spellings,
  the unmounted-binding refusal that stands in for a capability flag, and
  SQLite's silent cast difference. This feature inherits them rather than
  restating them.
- **Indexing a path** is expression indexes on Postgres and SQLite
  (3.9+, deterministic expressions), functional indexes on MySQL 8.0.13+.
  Generated columns exist on all three (Postgres 12+, MySQL 5.7+, SQLite
  3.31+), which is why they stay the recommendation when indexing rather
  than ordering is the actual goal.
- **Text collation** differs three ways and already does for
  `Column.String`. MySQL's utf8mb4 default is case- and
  accent-insensitive for equality as well as ordering, which is the
  sharpest case; SQLite's BINARY default is closest to the matcher.

Reality check: `dialectCapabilities` is a one-entry table today, and the
only non-Postgres presence in the test suite is the type-level negative
pin in `tests/registry/dialect-durations`. "Works on MySQL" here means
the design has a declared, gated answer for MySQL.

## Interlocks with json.md

Recorded in both places, since that plan is still a design and inherits
these:

- **Encoding runs before the boundary scan.** Grain 1 deep-scans
  condition values and refuses class instances, so `where({ price: money })`
  would be refused by the wrong guard unless custom-type encoding happens
  first.
- **Whole-value json equality is a typed dialect capability**
  (`jsonEquality`, json.md "Equality by dialect", revised
  2026-10-09), which a struct-base custom column inherits: its equality is
  the base's, offered where the dialect normalizes (Postgres, MySQL) or
  the developer declares `canonicalJson`, refused at the type level
  otherwise.
- **`Column.Json(schema)` becomes load-bearing**, not just the honest
  option one keystroke away. Since 2026-10-12 it refuses a column
  constructor inside its schema, so struct bases are plain schemas and
  conversion inside them is a codec; the custom column's own `decode`
  and `encode` sit outside the json value, at the column.
- **Grain 2 narrows under [derived-values.md](../implemented/derived-values.md).** Its
  `orm.json.at` predicate becomes an ordinary condition over a derived
  value, leaving `contains` and `has` as the two custom conditions that
  genuinely need one. Recorded there and in json.md.

## Deliberately not doing

- **The IR node sort keys lower to.** Path and tuple picks are
  unrepresentable in today's `Query.OrderEntry`, and the fix is
  [derived-values.md](../implemented/derived-values.md) rather than anything specified
  here. That design is justified by a cluster of gaps this feature is only
  one member of, so it is a dependency, not a rider. Identity picks need
  none of it.
- **Recommending the IR path over a generated column for indexing.** An
  expression index has to match the emitted expression exactly, while a
  generated column cannot drift from what was indexed and exists on
  Postgres 12+, MySQL 5.7+, and SQLite 3.31+. When indexing rather than
  ordering is the goal, a generated column exposed as an ordinary
  `Column.generated` column stays the recommendation, and the docs should
  say so.
- **Multi-column composites** (one property, several columns, the
  `composed_of` / embeddable shape). Orthogonal rather than an extension:
  a composite never reaches the matcher or the adapter as a composite,
  because the criteria door expands it into ordinary scalar conditions,
  so it shares none of the machinery above. If it lands it is a sibling
  constructor, `Column.composite`, not a widened `base`. It would need a
  declared null rule (all components null, any, or a loud refusal on a
  half-null row), and `groupBy` is the one place it reaches the IR rather
  than a door.
- **Author-supplied `compare`.** Ordering a custom column is ordering
  its base kind, by construction; a type whose order is not its stored
  form's order is a storage choice to revisit, not a hook to add.
- **A name→class registry.** Would let the adapter encode by itself, and
  is incompatible with forwarded scopes, where two classes share one wire
  name on purpose. The door encodes instead.
- **Encode-side effects on writes beyond `updateAll`.** Change values
  encode at the door like condition values; inserts land with the writes
  work.
- **Re-expressing Temporal columns as transforms.** `ColumnCompatible`
  gains an `Encoded`-based rule, which custom columns satisfy for free
  because their `Encoded` is the base's. Temporal's existing
  decodes-from-text arm stays until someone rewrites those columns.

## Sequencing & testing obligations

Both dependencies are met: json.md grain 1 (the validated
`Column.Json(schema)` form) was built in json slice 1 (2026-10-10), and
derived-values.md is built in full (step 2, `OrderEntry` taking a derived
operand, in slice 1; the rest in slice 2, 2026-10-11). The "json is
json" revision (2026-10-12, built) settles how a struct base is spelled
and how a path's kind is read. Nothing blocks this design now.
Implement as one feature once it lands: within it, the
scalar-base seams come first because the struct-base work builds on them,
but there is no intermediate release.

- **Round trip**: decode/encode through every base kind, including
  through `Column.Nullable`, and the validated-base failure surfacing as
  a column decode error.
- **Seam parity, matcher against PGlite**: `eq`/`neq`/`in` on text,
  numeric, and json bases; the json case pinned as semantic on both sides
  and marked as the SQLite capability gap.
- **Group keys**: two equal-by-encoding instances share a bucket, two
  different ones do not, and the returned bucket key decodes back to an
  instance. The negative pin is an opaque class instance from a plain
  `Schema.declareConstructor` column still hitting `assertGroupKeyValue`.
- **Door encoding**: a custom value in `where`, criteria, an `in` list, a
  scalar comparison, a having value, and `updateAll` arrives in the IR
  as its wire form; the kysely binder refuses an instance that reaches it
  unencoded. (The temporal half of this is pinned already in
  `tests/runtime/column-codec.test.ts` and the integration suite.)
- **Orderability, first cut.** A declared scalar base offers `order()`
  and returns decoded instances; an undeclared one is refused at build
  time with a message naming `order`. `gt`/`lt`/`min`/`max` stay compile
  errors for every custom column until the brand lands, pinned the way
  `tests/registry/dialect-durations` pins the dialect half. Third pin: a
  path sort key offers `order` and refuses `min`/`max`.
- **Tag vocabulary**: `Column.info().tags` excludes the reserved brand,
  `Column.info().order` reports the sort key, and a genuine identity-tag
  mismatch message mentions no ordering.
- **Null path ordering parity** once the IR arm exists: a missing path is
  SQL NULL and the matcher's sort must place it identically.
