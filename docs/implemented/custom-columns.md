# Custom column types: a codec over a base column

Status: BUILT 2026-10-13 in two slices (the codec primitive, then the
public surface); the "As built" sections at the end are the record.
Date: 2026-07-31, revised 2026-08-01, 2026-10-09, 2026-10-12, and
2026-10-13. Fills the [gaps.md](../gaps.md)
§6 "Attribute API" entry (AR `attribute :x, CustomType`). Also home to
composite comparison (`Condition.composite`), a general query feature
this design needs and other queries want on their own, and to the one
codec primitive the temporal, json, and custom columns share.

*Revised 2026-10-12 and 2026-10-13 from first principles against what
json.md and derived-values.md built. Four mechanisms this design
specified are now built under another name or made redundant: the
declaration is an effect codec and the ORM reads it; sort keys ride the
channel `Column.declarationOrder` built; `at` with typed paths is the
pick surface; and the type-level filtering the orderability brand needed
is done. One deferral is lifted (the brand ships in the first cut, with
a single job). Two live gaps turned up that earlier revisions did not
know about (group keys and the binder, below). Ordering now defaults to
the base, the declaration is a pipe whose target is a schema, `like` is
dropped, tuple comparison is a composite condition rather than a
refusal, group keys intern by wire form through the column rather than
by registering classes, and the temporal and json columns move onto the
same codec primitive the custom columns use. Earlier revision notes are
folded in; the 2026-10-09 column-dispatch decision stands and is
summarized under "The seams, as built".*

Both dependencies are built: [json.md](../implemented/json.md) for
`Column.Json(schema)` and the json-is-json codec rule, and
[derived-values.md](../implemented/derived-values.md) for `at`, the
operand tree, and the declaration-order channel. Nothing blocks this
design. It is implemented as one feature.

Examples use three worked types: `RRule` (a recurrence rule, shown stored
opaquely and stored queryably), `Money` (cents in an integer column), and
`Version` (major/minor/patch in a json column), plus a set of targets
that are not classes at all.

## What already exists (build on, don't rebuild)

- **Decode already works.** A column is an effect Schema, so a
  `Schema.declareConstructor<RRule>()` column returns `RRule` instances
  from a text column today. That is the gaps.md entry: it works, it is
  undocumented, and the seams downstream of decode are silently wrong for
  it (see "Two live gaps").
- **The seams dispatch by column** (2026-10-09). The builders encode
  every user value at the door through the column (`Column.encode`), the
  IR carries wire forms, the matcher compares wire forms and orders by
  the column's kind (`Column.compare`, fed by its `columns` hook), and
  the kysely binder binds raw. A custom column is the same shape with an
  author-supplied codec and a base kind. The alternative, a registry
  keyed by class, was built and replaced: it forces one encoding per
  class, and giving the adapter column context by name is impossible
  here, because forwarded scopes give two classes one wire name on
  purpose.
- **Kind brands on every column value** (`orm/<kind>`, `Column.KindOf<V>`,
  the `refKind` phantom on every ref family). Operators, derivation input
  checks, and the json gate already read the kind off the value type.
  `Column.info` filters reserved `orm/` brands out of `.tags` and
  `Column.TagOf` excludes them, so a second reserved brand costs nothing
  at those two sites.
- **The declaration-order channel.** `Column.declarationOrder` is a
  column-declared order that lowers to a derivation: `Info.order` on the
  column, `orderedOperand` emitting `among`, `gt`/`lt` through the
  positional channel with the value side converted at the door,
  `min`/`max` refused by name, `eq`/`in`/group by value. A sort key is
  this channel with `at` in place of `among`.
- **`at` with typed paths.** A json ref offers `.at(...)` typed from the
  schema phantom its value type carries (`Column.JsonSchemaOf<V>`,
  `JsonShape`), yielding a derived ref that is orderable for a leaf
  primitive and refused for a subtree. The sort-key pick uses this
  surface, so the declaration and the query site share one vocabulary.
- **json is json.** Conversion inside a json value is the developer's
  `Schema.decodeTo` codec and the schema is the single authority. This
  design applies the same rule one level up: a custom column is a codec
  over a base column, and so are the temporal and json columns.
- **The ORM owns Temporal.** It installs the global polyfill
  (`src/query/Temporal.ts`) and registers the Temporal types with
  record-tuple itself. The interim before Temporal ships natively
  everywhere is short, so nothing here is built to tolerate two Temporal
  implementations in one process: a Temporal value is an instance of the
  global's classes, full stop.
- **`Distinct.ts` dedupes raw wire tuples** through `RecordTuple.deep`.
  Grouping becomes its twin below.
- **Typed dialect capabilities** (`DialectCapabilities<D>`,
  `orderableDurations`, `jsonEquality`) are the established way a
  surface appears or disappears per dialect at compile time.

## First principles

1. **A column is a codec over a wire node, with a kind, and the ORM
   reads the codec.** One primitive builds the temporal columns, the
   json column, and a custom column: a `decodeTo` codec from the wire
   form to the decoded value, with the kind annotation and the
   `orm/<kind>` brand re-applied on top. `Column.encode` is the schema's
   own encode direction for every column. Every seam reduces to "encode
   to the wire form, then do what the kind does": binding, equality,
   interning, serialization, and the schema seam are all delegation.
2. **The ORM exposes the structure the storage has.** Predicates follow
   the base kind; order follows the base, or a declared sort key over a
   json base. A text base is opaque to SQL and gets equality and the
   base's order. A json base has fields SQL can see and gets `at`,
   `contains`, and `has` over its stored shape. Nothing parses a
   serialization only the author knows.
3. **Column dispatch, at the door.** Values cross into the IR already in
   wire form, encoded through the column by the builders, which are the
   one place that has the model in hand. No execution surface recognizes
   a rich value by inspecting it, and nothing registers a class anywhere.
4. **Wire forms are JSON.** A row, a condition value, a group key, and
   an update change are JSON values by contract. Anything else at those
   positions is refused by name, at the binder and at the group key, by
   one rule.
5. **Ship refusing, and refuse loudly.** Anything uncertain starts
   unavailable, and anything the system cannot honor fails by name rather
   than silently. The two live gaps below are silent today.

## The declaration

```ts
// Opaque: stored as text, equality, and the text's own order.
export const Rule = Column.String.pipe(
  Column.decodeTo(Schema.instanceOf(RRule), {
    decode: (text) => RRule.fromString(text),
    encode: (rule) => rule.toString(),
  }),
);
// hover: RRule & Brand<"orm/text">

// Numeric base: orders and compares as its integer does, min/max return Money.
export const Cents = Column.Int64.number.pipe(
  Column.decodeTo(Schema.instanceOf(Money), {
    decode: (cents) => new Money(cents),
    encode: (money) => money.cents,
  }),
);

// Json base, ordered lexicographically across three paths.
const VersionShape = Schema.Struct({
  major: Schema.Number,
  minor: Schema.Number,
  patch: Schema.Number,
});
export const Release = Column.Json(VersionShape).pipe(
  Column.decodeTo(Schema.instanceOf(Version), {
    decode: ({ major, minor, patch }) => new Version(major, minor, patch),
    encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
  }),
  Column.sortKey((f) => [f.major, f.minor, f.patch]),
);

// Nullable wraps outside; metadata pipes after, as for any column.
expires: Column.Nullable(Rule).pipe(Column.meta({ label: "Recurrence" })),
```

- **`Column.decodeTo(target, { decode, encode })`** takes a target
  schema and two plain functions, exactly effect's `decodeTo` with the
  transformation written as functions, and builds the codec through the
  shared primitive (next section): the base's wire node, the base's
  `orm/kind` annotation, the base's `orm/<kind>` brand on the value type,
  the base's json schema phantom when the base is json (so `at` and
  `contains` are typed on a custom json column exactly as on the base),
  and the composed encode direction. `decode` is typed against the
  base's untagged decoded type and `encode`'s return must satisfy it, so
  the bijection is checked in both directions from one declaration.
- **The target is a schema, and a class is spelled
  `Schema.instanceOf(Class)`.** The class case is one row in the table
  below and the only one `instanceOf` serves; a class overload beside
  the schema form would dispatch on the shape of the first argument at
  the one door this design otherwise keeps declared, to save one call.
  `Schema.instanceOf` checks against the one class the process loaded;
  a library loaded twice fails its own guard, which is the library's
  problem and not something the ORM detects around.
- **The base is a column constructor** and supplies the kind. Writing
  effect's `Schema.decodeTo` by hand compiles and silently drops the
  kind, because the composed schema's top node is the target's; that is
  why a `Column` pipe exists at all, and the doc shows that trap once.
- **Any column constructor is a base**, including the temporal ones: a
  Temporal base decodes text to a Temporal value and then to the
  target, and encodes back through the base's ISO encoder, ordering by
  the temporal kind. The one ordering rule is that metadata the base's
  own decoder reads pipes onto the base, inside `decodeTo`:
  `Column.jsonNullAsNull` reads its flag off the json node, so it applies
  to `Column.Nullable(Column.Json(S))` before the codec, or not at all.
- **Validation comes with the base.** The driver value decodes through
  the base first, so `decode` never sees data the base refuses, and
  failures surface as ordinary column decode failures. A `decode` that
  throws (an `RRule.fromString` on text the base accepted but the type
  does not) is caught and reported as a decode issue naming the column
  and the thrown message; `encode` is not guarded, since it runs on
  values the type itself produced.
- **Nothing detects instances, and nothing registers a class.** The
  codec rides the column, so the same class stored two ways (cents in
  one column, json in another) is two columns with two codecs, and no
  seam asks a value what it is. Group keys intern by wire form (below),
  which is what removes the last place that used to.
- **`Column.sortKey(pick)`** is a column declaration in its own right,
  usable on a plain json column too, and the same mechanism as
  `Column.declarationOrder`. The pick receives the base's ref surface,
  typed off the json schema phantom, and returns one orderable derived
  ref or a tuple of them. A subtree pick fails to compile for the same
  reason it does in a query. The pick is stored on the column (a column
  does not know its property name, so it cannot produce operands when
  piped) and evaluated once per model and property in `Reflect.of`
  against a ref over the column's own name, which is where a pick the
  types did not catch is refused by name, at define time rather than at
  the first query. On any base that is not json the pipe is refused by
  name: a scalar base orders as itself, and a sort key declares an order
  over a stored shape.
- **Nullability is the wrapper's job.** `Column.Nullable(Rule)` behaves as
  it does for any column; null never reaches `decode` or `encode`.
- **Piped metadata composes unchanged**: `Column.foreignKey`, `Column.dbType`,
  `Column.meta`, `Column.generated` all pipe onto the result.

### Targets that are not classes

What does not need a custom column: validation without transformation
is a check on the base, and a nominal type without transformation is a
tag. A custom column is for a transformation, where the decoded value is
not the stored value.

```ts
email: Column.String.check(Schema.isPattern(/@/)),          // validated, still a string
userId: Column.Int64.number.pipe(Column.foreignKey("User.id")),   // nominal, still a number
```

| Stored as | Read as | Why a class would be wrong |
| --- | --- | --- |
| text, any case | a trimmed, lower-cased, branded `Email` | a wrapper class holding a string, unwrapped at every use |
| a small integer code | `"draft" \| "published" \| "archived"` | an enum is a literal union; and ordering by the base is declaration order for free |
| `"a,b,c"`, `"lat,lng"` | `readonly string[]`, `readonly [number, number]` | arrays and tuples have no class |
| a json record | `Map<string, number>` | `instanceOf(Map)` types the field as `Map<any, any>`; `Schema.Map(K, V)` keeps the element types, as do `Schema.Set` and `Schema.Array` of a class |
| grams in an integer | kilograms, a plain number | a unit conversion, nothing to wrap |

```ts
const Email = Schema.String.pipe(Schema.brand("Email"));
email: Column.String.pipe(
  Column.decodeTo(Email, {
    decode: (text) => Email.makeSync(text.trim().toLowerCase()),
    encode: (email) => email,
  }),
),

const Status = Schema.Literals(["draft", "published", "archived"]);
const codes = ["draft", "published", "archived"] as const;
status: Column.Int16.pipe(
  Column.decodeTo(Status, {
    decode: (code) => codes[code],
    encode: (name) => codes.indexOf(name),
  }),
),
// Post.where({ status: "published" }) encodes to 1 at the door;
// Post.order((r) => r.status) orders by the code, which is the base's order.

counts: Column.Json(Schema.Record(Schema.String, Schema.Number)).pipe(
  Column.decodeTo(Schema.Map(Schema.String, Schema.Number), {
    decode: (record) => new Map(Object.entries(record)),
    encode: (map) => Object.fromEntries(map),
  }),
),
```

Two honest notes for the docs. A list stored as delimited text is opaque
to SQL, so `tags` above gets equality and nothing else; an app that
needs to query the list stores json, which is principle 2. And ordering
by the base assumes the transformation is monotone: grams to kilograms
is, a non-monotone mapping is not, and the author has no way to say so.
The rule is stated plainly rather than given a hook; a type whose order
is not its storage's order has the wrong storage.

## One codec primitive

Three column families are the same idea, "a codec from a wire text node
to a decoded value, with a kind," and today they are three mechanisms:
the temporal columns are declared schemas that accept text or an
instance plus an `orm/encode` annotation, consulted by name
(`TemporalValues.is`/`kindOf`/`encode`) at ten sites; the json column is
a declared schema carrying the user schema as a type parameter plus
`orm/encode` and `orm/encodeSubset`; and the first cut of this design
added a third. One internal primitive replaces all three: a `decodeTo`
codec over a kinded wire node, with the kind annotation and brand
re-applied. `Column.encode` becomes `Schema.encodeUnknownSync(column)`
for every column and the `orm/encode` annotation disappears.

**Temporal columns are the primitive's first client**, and most of what
is temporal-specific today becomes generic ("today" here is before slice
1; the right column is what slice 1 built, with its deviations recorded
under "As built, slice 1"):

| Today | Under the shared codec |
| --- | --- |
| five decoders each accept text or an instance | text only; the row contract is "wire forms", as the IR's already is |
| the `temporal()` helper, the `parsed` swallow, `orm/encode` | the primitive; a throwing `from` becomes a decode issue, the rule custom `decode` follows |
| `bindValue` refuses a Temporal instance by name | the generic non-JSON refusal (principle 4); no Temporal check |
| `Serialize.value` and `Serialize.Value` have Temporal arms | encode through the column; the type arm reads the kind |
| `Naming.ColumnCompatible` has a Temporal arm | the kind rule (below) |
| `Relation.OrderableValue` names the four Temporal types | `IsOrderable` reads `KindOf<V>`; the type level stops naming Temporal |
| `assertGroupKeyValue` has a Temporal arm plus a record-tuple probe | gone; group keys are wire forms (below) |
| `Derived.castScalar` keeps a `temporalParsers` table | decode then encode through `Column.ofKind(kind)`, which is what "canonical wire form" means |
| `FakeAdapter` normalizes seeded instances through `TemporalValues.encode` | encode seeds through the model's columns, which it already has |
| `Matcher.isJsonComposite` and `JsonText` exclude Temporal by name | instances never reach either once rows and IR are wire forms; the generic refusal carries the message |
| `translate-driver-dates` converts driver Dates to Temporal instances | converts them to ISO text, zone logic unchanged, one fewer thing the plugin and core agree on |

The temporal targets are `Schema.instanceOf(Temporal.Instant)` and so
on against the global the ORM installs. What stays temporal-specific,
because it is about these types: the five kinds, the dialect's physical
type mapping, `Column.compare`'s temporal arm (`TemporalValues.compare`,
with the duration convention), `registerTemporal`, and the duration
capability. `TemporalValues` shrinks to `compare`.

**The json column goes onto the primitive too**, with one seam kept:
json decodes with unknown keys kept inside its own call (an open rest on
every object node of a derived schema, since effect 4 stable),
and a `decodeTo` target runs with the caller's options, so json keeps its
inner decode and carries the user schema as an annotation rather than as
the codec's target. Same primitive, one documented seam, and it can land
after the temporal move rather than with it.

**One contract change.** Decoders stop accepting Temporal instances.
In-repo, the translate plugin and one test produce them. Outside, a
driver parser an app configured to mint Temporal values itself would
have its rows refused by name; the cure is the parser emitting text,
which [driver-dates.md](driver-dates.md) already names as the cure for
Dates.

## The seams, as built

Five runtime seams dispatch by column today; each is one lookup for a
custom column. Three more need a small generalization.

1. **Binding.** The builders encode condition values, criteria, `in`
   lists, scalar comparisons, having values, and `updateAll` changes
   through the column when they construct IR. A custom column's encoder
   is the author's encode then the base's, so the IR carries the base's
   wire form and the binder binds raw.
2. **Matcher equality** is `===` / `jsonEqual` over wire forms; `rowOf`
   encodes record values the same way, so preload serving compares wire
   with wire. A custom column's equality is its base's: text by string,
   numeric by value, json semantically under the `jsonEquality` gate.
3. **Matcher ordering** parses wire forms through the column's kind
   (`Column.compare`). A custom column's kind is its base's, so nothing
   changes: ordering a custom column is ordering its base.
4. **In-memory min/max** compares by kind and decodes the winner through
   the column, which yields an instance for a scalar base.
5. **Group keys** today decode through the column and intern the decoded
   value through `RecordTuple.deep`. They change to interning by wire
   form (below).

The generalizations:

- **The schema seam becomes a rule by kind.** `Naming.ColumnCompatible`
  has two hand-written text-backed arms, json and Temporal, and would
  need a third for custom columns. Every column value carries its kind
  brand now, so the rule is: a kind-branded model column accepts a
  database column of its kind's wire type (text, temporal, json, and
  numeric kinds against a string column; integer and float kinds against
  a number; int64 against number, bigint, or string; boolean against
  boolean), nullability aligned. That covers custom columns with no
  custom-specific code and deletes the Temporal special case. The plain
  "model type extends DB type" rule stays first.
- **Serialization falls out of the codec.** `Serialize.column` encodes
  through the column's codec and then applies the per-kind rule: a
  scalar base serializes as its wire text or number, a json base as the
  base's object form, a temporal column as ISO text, all by one path.
  The type side already reads `Column.JsonSchemaOf<V>["Encoded"]` for a
  json base; every other kind maps to its wire type.
- **Group keys intern by wire form, through the column.** The ORM owns
  the bucket map's construction and its narrowed `get`, so it is one
  wrapper over `RecordTuple.Map`: the internal key is the tuple of wire
  forms (what `$g:<i>` already holds for a database row, and what
  `rowOf` yields for the buckets form over loaded records); the exposed
  key on iteration is the decoded tuple, stored beside the bucket; and
  `get` and `has` encode the given key through each entry's column (or a
  derived entry's output column) before lookup, so `map.get(new
  Version(1, 2, 3))` works with nothing registered anywhere. Bucket
  equality is wire equality, which is what `eq` and the matcher already
  mean: one definition of "same value" instead of two. Json keys intern
  by canonical text, the same equivalence as today's structural
  interning; Temporal keys by ISO text, so `registerTemporal` stops
  being load-bearing for grouping. Duration keys keep today's divergence
  from Postgres (`P1M` and `P30D` are two buckets in memory and one in
  SQL), unchanged.
- **One refusal for a non-JSON wire value**, at the binder and at the
  group key: anything with a prototype other than `Object`, `Array`, or
  null, besides bigint, is refused naming the value's constructor and
  the column. It replaces the by-name Temporal refusal in `bindValue`,
  `assertGroupKeyValue` and its record-tuple probe, and the Date gate,
  and it is what turns both live gaps from silent into loud.

### What the temporal columns taught

The first client of the column codec settles what is a table and what is
derived, on evidence:

- **Ordering cannot be read off the encoding**, and the reason is the
  ordered four, not durations: ISO text does not sort the way the values
  do (`...T00:00:01.5Z` precedes `...T00:00:01Z` lexicographically,
  since `.` sorts under `Z`), so the matcher parses by kind and calls
  each type's own total order. That is why `Column.compare` is keyed by
  kind and why the matcher needs the `columns` hook.
- **Equality is the encoding.** The ordered four have canonical
  `toString`, so equal values encode identically. `Duration` encodes by
  written form and orders by magnitude, so `P1M` and `P30D` compare
  equal while encoding differently. That is the portable default's
  choice, not a property of durations: a text backend's `=` is by form,
  Postgres's is by magnitude, and per dialect equality and ordering
  agree. Postgres normalizes within a stored field on write (`PT60M`
  reads back as `PT1H`), so only cross-field forms like `P1M`/`P30D`
  ever reach a row distinct from each other. The Postgres difference is
  a matcher override ([plugin-matcher.md](plugin-matcher.md)), that
  facet's first real consumer.
- One edge to pin in tests rather than reason about: `PlainDate.compare`
  reads ISO fields only while `toString` carries a non-ISO calendar
  annotation, so a Hebrew-calendar `PlainDate` is the single case where
  wire equality and `compare === 0` disagree. Decoded values always
  carry the ISO calendar, so it can only arrive as a hand-authored
  condition value.

### Why encoding happens at the door, in core

Not a plugin: it fails clause 2 of the plugin admission test
([plugins.md](../implemented/plugins.md)). A dropped derivation binding
refuses and names itself. A dropped outbound encoder has three failure
modes, only one of them safe: a Temporal value carries its own `toJSON`,
reaches the driver as a quoted ISO string, and Postgres raises on the
cast, which is loud; a plain object is one the driver would stringify
anyway, which is inert; and a custom class instance stringifies to its
own fields, compares against a text column holding `FREQ=DAILY`, and
returns zero rows with no error on either side. That third mode is
silent, and it is the case this design exists to serve.

Not the adapter: it has no model. The IR names models by string, and the
only way to turn a name into columns is a name→class registry, which
forwarded scopes rule out. The builders have the class, so they encode,
and the adapter's one obligation is to refuse a value that is not JSON.

## Operators: the structure the storage has

Predicates follow the base kind; order follows the base, or a declared
sort key.

- **A scalar base** gets equality (`eq`, `neq`, `in`, `isNull`) by kind,
  and the comparison family (`gt`/`lt`, `order`, `min`/`max`) exactly
  when its base kind orders: text, numeric, and temporal kinds always, a
  Duration base under the dialect capability, as `Column.Duration`
  itself. Values are decoded values, encoded at the door. `min`/`max`
  return decoded values. Numeric bases keep `sum`/`avg` by kind,
  returning the base's number, not a decoded value, since a sum of cents
  is not a Money.
- **A json base** gets `at`, `contains`, and `has` over its stored shape
  by kind, plus `order` and `gt`/`lt` under a declared sort key, with
  `min`/`max` refused by name. A partial for `contains` is a plain
  object in the stored shape, typed `JsonShape.Subset` of the base
  schema, never a decoded value: encoding one fills in defaults, which
  is the opposite of partial. A per-type needle codec can layer on later
  if a type has its own partial form; nothing asks for it.
- **`like` is dropped from custom columns entirely.** It was a leak: it
  let an author query fields through a serialization the ORM treats as
  opaque, by hand-building patterns against a format only they know. A
  type that needs field queries declares a json base. That is the same
  conclusion the ordering design reached: when you need to reach inside
  a value, the shape must be stored, not parsed. Free-text search over a
  value's text is not a field query and goes to the native surface or a
  custom condition.

**Worked pair: RRule both ways.** Opaque (`Column.String` base, equality
and text order) when the app only loads and compares rules. Queryable
when it asks questions about them:

```ts
const RuleShape = Schema.Struct({
  freq: Schema.Literals(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]),
  interval: Schema.Number,
  byDay: Schema.optional(
    Schema.Array(Schema.Literals(["MO", "TU", "WE", "TH", "FR", "SA", "SU"])),
  ),
  until: Schema.optional(Schema.String),
});
export const Rule = Column.Json(RuleShape).pipe(
  Column.decodeTo(Schema.instanceOf(RRule), {
    decode: (shape) => RRule.fromOptions(shape),
    encode: (rule) => rule.options(),
  }),
  Column.sortKey((f) => f.until),
);

Event.where((r) => r.rule.contains({ freq: "WEEKLY", byDay: ["MO"] }))
Event.where((r) => r.rule.at((f) => f.interval).gt(1))
Event.where((r) => Model.not(r.rule.has("until")))
Event.order((r) => r.rule)
```

**Richer surfaces: three existing extension points, no new hook.**
Functions over refs (`Rule.isWeekly(r.rule)`, the house idiom since
applications became callable), a `Derivation.define` with the custom
column as input (checked by kind; refusing by column identity would need
a nominal brand and waits for demand), and `Condition.custom` for
predicates the base cannot express. Declined: a `methods` hook on the
declaration (a type-level merge into every ref family to save one
argument) and an operator allow-list (a second vocabulary repeating what
the kind decides).

## Ordering

**Default: the base's order.** A scalar-base custom column orders as its
base does, with no declaration, and is refused where the base is: a json
base has no order, a Duration base follows `orderableDurations`. This is
how every column already behaves; a custom column is not special. The
assumption is that the codec is monotone (see "Targets that are not
classes").

**`Column.sortKey` declares an order over a json base**, in terms of the
stored shape. It lowers through the declaration-order channel:

- **A single path**, `(f) => f.points`, orders by that
  leaf, and `gt`/`lt` take a decoded value: the author's encode gives
  the stored object, the path is read on it, and the leaf encodes
  through its own node, the same three steps a query-site `at` value
  takes:

  ```ts
  Review.order((r) => r.score)
  Review.where((r) => r.score.gt(new Rating(80, "")))
  // ORDER BY (score #>> '{points}')::float8
  // WHERE (score #>> '{points}')::float8 > 80
  ```

- **A tuple**, `(f) => [f.major, f.minor, f.patch]`, orders
  lexicographically as one order entry per
  component, all carrying the query's direction, and `gt`/`lt` lower to
  a composite comparison (next section):

  ```ts
  Release.order((r) => r.version, "desc")
  Release.where((r) => r.version.gt(new Version(1, 9, 0)))
  // ORDER BY (version #>> '{major}')::float8 DESC, (...minor...) DESC, (...patch...) DESC
  // WHERE ((version #>> '{major}')::float8, (...), (...)) > (1, 9, 0)
  ```

- **`eq`, `neq`, `in`, and group keys stay by value** under a sort key,
  whole-json equality under the `jsonEquality` gate, exactly as
  `declarationOrder` keeps them by literal. A sort key says how the
  value orders, not what it is.
- **`min`/`max` are refused by name** under any sort key, the rule
  `declarationOrder` already applies: `MIN((score #>> '{points}')::float8)`
  returns the points, not the Rating, and reconstructing the row's own
  value under a derived sort key is `DISTINCT ON` or a window function, a
  different query shape.
- **Orderability is a property of the picked leaf's kind.** A json number
  is a double on both sides (exact for integers within 2^53). Text
  inherits the collation gap `Column.String` already has. A subtree pick
  is refused at compile time, which is json.md's "jsonb ordering means
  nothing anyone intends" reached constructively.
- **Direction is the query's, uniformly.** Reversing a lexicographic
  order is descending on every component in the same priority, so there
  is no per-component direction. A sort key needing one component
  inverted is expressing a query preference, which belongs at the
  `order()` call.
- **Sort keys are stored paths only**, never arbitrary functions. Semver
  with prerelease tags probes this: `1.0.0-alpha` must sort before
  `1.0.0`, and no path over the stored fields expresses "null sorts
  last." The answer is to store the derived component as a
  `prereleaseRank` field. Anything computed outside the stored shape
  cannot be honored by SQL without an expression no index can see, and
  the two engines drift immediately.
- **Money should declare no sort key.** `[currency, amount]` is a
  report's ordering, not the value's, and comparing 100 USD to 100 JPY
  has no answer. This is the guardrail against `sortKey` becoming a
  general sort-by-these-fields knob, and it belongs in the docs as the
  worked counter-example. (`Cents`, a single integer, orders by default
  because its base does.)

## Composite comparison: `Condition.composite`

A tuple sort key's `gt` needs to say "this row of values is greater than
that row of values." That is SQL's row value comparison, and it is wanted
on plain columns independently of custom columns, so it is a general
condition with its own surface.

**The surface.** A composite is a tuple of refs, compared against a tuple
of values:

```ts
// Keyset pagination, the case that earns the feature on plain columns.
Post.where((r) => Condition.composite(r.publishedAt, r.id).lt([cursor.publishedAt, cursor.id]))
  .order((r) => r.publishedAt, "desc")
  .order((r) => r.id, "desc")
  .limit(20)

// Three plain integer columns compared as a version.
Release.where((r) => Condition.composite(r.major, r.minor, r.patch).gte([1, 9, 0]))

// A list of tuples.
Seat.where((r) => Condition.composite(r.row, r.number).in([[3, 12], [3, 13], [4, 1]]))
```

```sql
WHERE (published_at, id) < ($1, $2)
WHERE (major, minor, patch) >= (1, 9, 0)
WHERE (row, number) IN ((3, 12), (3, 13), (4, 1))
```

- **Components** are any orderable ref: an own column, a derived ref
  (`r.data.at("points")`), or an association scalar. A json ref or a
  non-orderable duration is refused at compile time by the floor `order`
  uses. Every component encodes its value through its own column at the
  door, so Temporal and custom values arrive as wire forms.
- **Values** are typed per position as the component's untagged type,
  and `in` takes a list of such tuples. Operators: `eq`, `neq`, `gt`,
  `gte`, `lt`, `lte`, `in`.
- **Composite against composite is deferred.** The IR compares a
  component against a value or against an enclosing scope's column
  (`outerColumn`/`outerTable`); it has no same-scope column-vs-column
  arm anywhere, and a correlated composite would need an outer-ref twin
  of the arm below. Neither is asked for by keyset pagination or by sort
  keys, so the first cut takes values only and refuses a ref on the
  right by name.
- **Not mixed directions.** `publishedAt` descending with `id` ascending
  is not one row comparison in any SQL. That case writes the or-tree by
  hand or orders by one key; the doc says so rather than offering a
  per-component direction that would lower to something else.

**The IR.** One new condition arm, closed:

```ts
| { readonly composite: readonly StatementOperand[]; readonly op: Exclude<Op, "in" | "isNull" | "like">; readonly value: readonly unknown[] }
| { readonly composite: readonly StatementOperand[]; readonly op: "in"; readonly value: readonly (readonly unknown[])[] }
```

Two arms so a tuple value and a list of tuples cannot be confused on the
wire. Components are orderable, so no component value is itself an
array.

A separate arm rather than an optional field on the scalar arm, so every
exhaustive consumer fails to compile until it handles it, the discipline
the `OPERATORS` map already uses.

**Null semantics, verified against PGlite (2026-10-12)**, which the
matcher mirrors exactly: components compare left to right and stop at the
first pair that is unequal or null. If that pair holds a null the result
is UNKNOWN; otherwise that pair decides.

```
(1, NULL) > (0, 5)   -> true      (first pair decides)
(1, NULL) > (1, 5)   -> UNKNOWN   (the deciding pair holds a null)
(1, 2)    > (1, 2)   -> false
(1, 2)   >= (1, 2)   -> true
(1, 2)    = (1, NULL) -> UNKNOWN
(2, 0) IN ((1, 9), (2, 0)) -> true
```

SQLite (3.15+) and MySQL define the same rule for row value comparison.

**The plugin.** All three dialects have native row values, so the kysely
adapter declares a `compositeComparisons` capability true for each.
`@pretty-good/orm/plugins/lower-composite-comparisons` is the portable cure for
an adapter that lacks it: it rewrites the arm to the or-tree, `a > x OR
(a = x AND b > y) OR ...`, which is equivalent under three-valued logic,
and contributes the capability, following the lower-uncorrelated-subqueries
precedent. Capabilities gate, plugins cure. The matcher evaluates the arm
natively and needs no cure.

**What custom columns get from it.** A tuple sort key lowers both of its
surfaces to existing IR plus this arm: `order` to one entry per
component, `gt`/`lt` to `{ composite: [at(major), at(minor), at(patch)],
op, value: [1, 9, 0] }` with the value side the decoded value encoded
through the column and read at each path.

## The type-level channel

Refs are built from the record instance type (`WhereRefs<Inst>` maps over
`Inst`), so every fact a ref needs rides the value type. Two facts, two
mechanisms, both existing:

- **The kind**, from the `orm/<kind>` brand `Column.decodeTo` re-applies.
  `IsOrderable<V>` reads `KindOf<V>` for any value that is not a
  primitive: text, numeric, and temporal kinds order, a json kind does
  not, a duration kind follows `CanOrderDurations`. The Comparable arm,
  which keys on `number | string | OrderableValue`, becomes the same
  kind test over `Column.Untagged<V>`, the `min`/`max` floor reads
  `IsOrderable` rather than listing types, and `OrderableValue` stops
  naming the Temporal types. So a scalar base needs no further brand:
  ordering by default is reading the kind the value already carries. A
  value with no kind at all and no primitive type (a hand-rolled
  `declareConstructor` column) is not orderable: today `order` compiles
  for it and the matcher has nothing to compare by, which is the one
  leak the old design named.
- **A declared sort key**, as a reserved `orm/sortKey` brand that
  `Column.sortKey` adds to the value type. Its one job is to make a
  json-kind ref orderable: the json arm of `RefOperators` drops
  `unorderableSym` and offers Comparable over the untagged decoded type
  when the brand is present, and `min`/`max` stay refused there. The
  brand is never named in the API; authors write `Column.sortKey`, readers
  get `Column.info().sortKey`. `Column.info` already filters reserved
  brands out of `.tags` and `TagOf` already excludes them, built for the
  json brand, so a genuine identity-tag mismatch never mentions ordering.

One probe before the plan, not a design question: `KindOf<V>` and
`TagOf<V>` on a value carrying two reserved brands (`orm/json` plus
`orm/sortKey`). `Brand.Brand<infer B>` over an intersection should infer
the union and the conditionals distribute, so the kind is still `json`
and the tags are still none; pin it in a type test.

An interface-registry alternative (`declare module` widening a global
`OrderableValues`) was considered and declined on granularity:
orderability is a property of the column, not of the class, so a `Money`
stored as cents in one column and as json in another must be able to
differ. A global registry cannot express that, and it puts the
declaration far from the encoding it is a claim about.

## Two live gaps

Both existed for the undocumented "decode already works" path, a
hand-rolled `Schema.declareConstructor` column, and both were silent. The
feature fixes them for every column, not only custom ones, with the one
refusal under "The seams, as built". Both are closed by slice 1 (see "As
built, slice 1"); the text below is the state they were found in.

- **Group keys collapse.** A decoded instance interns through
  `RecordTuple.deep` as an empty object, so every row shares one bucket.
  `assertGroupKeyValue` catches Temporal and Date only. Under wire-form
  keys nothing opaque is ever interned, and a hand-rolled column, whose
  encode is identity, hands the instance to the group key where the
  non-JSON refusal names it and the column.
- **The binder binds an instance.** `bindValue` refuses a Temporal
  instance by name and passes everything else through, so an unencoded
  class instance reaches node-postgres, gets stringified to its own
  fields, and a comparison returns zero rows with no error. The same
  refusal, at the binder.

## Dialect notes

The scalar-base half is dialect-neutral: codecs, equality, interning,
and binding never touch SQL beyond a scalar parameter. Field querying on
a json base is exactly as portable as json is, and json is more portable
than the built bindings suggest:

- `at` is native on all three: `#>>` (Postgres), `->>'$.x'` (MySQL),
  `json_extract` (SQLite), then a cast from a per-dialect type table
  (the Postgres column exists; MySQL and SQLite columns are unbuilt).
- `has` is native on all three: `?` (Postgres), `JSON_CONTAINS_PATH`
  (MySQL), `json_type(col, '$.x') IS NOT NULL` (SQLite; `json_type`
  distinguishes a missing path from a json null, which `json_extract`
  cannot).
- `contains` is an operator on Postgres (`@>`) and a compiled needle
  elsewhere: the binding walks the needle's shape and emits conjunctions,
  `EXISTS` over `json_each` (SQLite) or `JSON_TABLE` (MySQL) for array
  elements, and leaf comparisons, mirroring the matcher's `containsValue`
  quirk table exactly. MySQL's native `JSON_CONTAINS` is deliberately not
  used: it disagrees with jsonb on the pinned nested-array case
  (`[1,2,[1,3]] @> [1,3]` is false in jsonb, true in MySQL).
- Whole-value equality is the one genuine gap: SQLite compares bytes, so
  `eq` stays behind the `canonicalJson` declaration. Nothing in json1
  changes that.
- Composite comparison is native on all three (above).
- Text collation differs three ways and already does for `Column.String`;
  a text-base custom column inherits it for ordering.

**Kysely 0.29.2, checked.** `eb.ref(col, "->>")` and `eb.ref(col, "->>$")`
give typed path builders with sanitized literal legs, but the caller
picks the spelling, not the dialect, so one binding cannot be
dialect-agnostic through it. Kysely has no node for `@>`, `?`,
`json_type`, `JSON_CONTAINS_PATH`, or `json_each`; its own json helpers
are three separate per-dialect modules. The cast is raw SQL with the
adapter's type names on every dialect. So: one shared needle compiler in
the kysely adapter, three leaf emitters per dialect (path extraction,
array enumeration, cast table), `has` one line per dialect, `at` gains
two spellings. One decision when `at` moves: literal path legs
(expression-index friendly) versus the current bound parameter (stable
SQL text).

**Requirement carried forward.** Every operator a custom column exposes
(`eq`/`neq`/`in`/`isNull`, `at`, `contains`, `has`, `gt`/`lt`/`order`/
`min`/`max` by kind or under a sort key, `sum`/`avg` by kind, and
`Condition.composite`) gets designed support: a binding on all three
dialects with matcher parity pinned against the real database where one
runs (PGlite today), not Postgres-only bindings with by-name refusals
elsewhere. The MySQL and SQLite json bindings are unbuilt work scheduled
under [json.md](../implemented/json.md), not a capability limit to
document here.

Reality check: no MySQL or SQLite runs in the test suite; the only
non-Postgres presence is the type-level pin in
`tests/registry/dialect-durations`. "Works on MySQL" means the binding
exists and the matcher's semantics are pinned against Postgres.

## Facts inherited from json.md

Everything that was an interlock is built; these are the facts a custom
column relies on:

- A custom column's encoder runs before json's boundary scan, by
  construction: the scan is inside the base's encoder, which the custom
  encoder calls last.
- Whole-value json equality is the typed `jsonEquality` capability, which
  a json-base custom column inherits: offered where the dialect
  normalizes (Postgres, MySQL) or the developer declares `canonicalJson`,
  refused at the type level otherwise.
- A json base is a plain schema (no column constructors inside, refused
  at construction); conversion inside it is a codec, and the custom
  column's own codec sits outside the json value, at the column.
- `at` on a custom column reads the base's schema from the phantom the
  value type keeps, so `r.rule.at((f) => f.interval)` is typed and
  refused exactly as on a plain json column. (The pick surface of `at`
  and `Column.sortKey` is the keys-only proxy since 2026-10-13,
  [renamable-references.md](renamable-references.md); the string form is
  gone.)

## Deliberately not doing

- **Multi-column properties** (one property spread over several
  columns, AR's `composed_of`). Not deferred, not planned: the valid
  cases are few, Rails removed the feature from core for the same
  reason, and a value that spans columns is a model with those columns.
  `composite` in this doc means row value comparison and nothing else.
- **A class overload on `Column.decodeTo`**, and detection of a class
  loaded twice (above).
- **Decoding SQL NULL into a value**, `Column.Nullable(Column.String)`
  read as `Option<string>`. Null never reaches a codec, because `isNull()`
  has to mean the stored null on both sides. An Option-valued property
  is a record-level concern, not a column codec.
- **Decoding Temporal instances**, and tolerating two Temporal
  implementations in one process (above, "One codec primitive").
- **Registering classes with record-tuple for grouping.** Group keys are
  wire forms through the column. `registerTemporal` stays because the
  ORM owns Temporal, but nothing in grouping depends on it.
- **Recommending a path sort key over a generated column for indexing.**
  An expression index has to match the emitted expression exactly, while
  a generated column cannot drift from what was indexed and exists on
  Postgres 12+, MySQL 5.7+, and SQLite 3.31+. When indexing rather than
  ordering is the goal, a generated column exposed as an ordinary
  `Column.generated` column stays the recommendation, and the docs say
  so where `sortKey` and `at` are introduced.
- **Author-supplied `compare`.** Ordering a custom column is ordering its
  base kind, by construction; a type whose order is not its stored form's
  order is a storage choice to revisit, not a hook to add. (The temporal
  columns' `compare` is keyed by kind because ISO text does not sort as
  the values do, `...01.5Z` before `...01Z`; that is core's table, not an
  author hook.)
- **A name→class registry.** Would let the adapter encode by itself, and
  is incompatible with forwarded scopes. The door encodes instead.
- **`like` on custom columns**, and a `methods` hook or operator
  allow-list on the declaration (above).
- **Per-component direction in a composite**, mixed-direction keyset as
  one condition, and composite against composite (above).
- **Encode-side effects on writes beyond `updateAll`.** Change values
  encode at the door like condition values; inserts land with the writes
  work.

## As built, slice 1 (2026-10-13)

The codec primitive, the temporal columns on it, the wire-form refusal,
and wire-form group keys, behavior-preserving on the suite except for
instance decoding. Not yet: `Column.decodeTo`, the kind-based schema seam,
serialization's type arm by kind, `Condition.composite`, `Column.sortKey`,
the brand, and the json column onto the primitive (it keeps `orm/encode`;
`Column.encode` looks for a codec first, then the annotation).

- **`codec(wire, target, kind, label, { decode, encode })`** in
  `model/Column.ts`: effect's `decodeTo` with the transformation as two
  plain functions, a throwing `decode` turned into a decode issue naming
  the column, then the kind annotation and brand re-applied. The temporal
  constructors are `temporal(kind, Class, label)` over it: text in,
  `Schema.instanceOf` against the ORM's own global as the target (with the
  column's name as its identifier), ISO text out. A Temporal instance at
  decode is refused by the wire node; text or a Date at encode is refused
  by the target as "Expected Column.Instant, got ...". `TemporalValues`
  keeps `compare` and the two types.
- **`Column.encode`** runs the codec's own encode direction when the column
  or its `Nullable` member carries an encoding link, else `orm/encode`,
  else identity.
- **`query/Wire.ts`**: `isJson` and `assert`, the one refusal for a
  non-JSON wire value, naming the first offending leaf's constructor and
  the position, always with the word "unencoded". The kysely binder and
  the group-key container both call it.
- **`model/Buckets.ts`**: the container `groupBy` returns, extending
  `RecordTuple.Map`, keyed by each component encoded through its column
  and shaped like the decoded key; decoded keys ride beside the buckets
  and are what iteration yields; `get`/`has`/`delete` encode their
  argument the same way, a key of the wrong shape is a miss before any
  encoding, and Map's own `getOrInsertComputed` is overridden so the
  buckets form encodes each key once. `assertGroupKeyValue` and the record-tuple
  Temporal probe are deleted; a declared column whose decoded value has
  no codec is refused by name at the group key instead of collapsing.
- **`translate-driver-dates`** emits ISO text. **FakeAdapter** normalizes
  instance seeds against the Temporal global by `instanceof`. `Matcher`,
  `JsonText`, `Derived`, and `Serialize` no longer recognize a Temporal
  value by sight; a Temporal under a json value is refused as a value
  with its own `toJSON`. The matcher keeps one bar that is not by sight:
  a json composite is an array or a plain object, so an instance a
  hand-written column still puts in a row (a `Schema.Date`) compares by
  identity rather than as `{}`. One deviation from the spec's table:
  `Derived.castScalar` keeps its own table of Temporal parsers (`from`
  then `toString`) rather than going through `Column.ofKind`, because
  `Column.ts` imports `Derived.ts` and the reverse import would be a
  cycle; the behavior is the same canonical wire text.

## As built, slice 2 (2026-10-13)

The public surface, on the primitive slice 1 built. Deviations from the
text above, each with its reason:

- **`Column.decodeTo`** is the pipeable the declaration section shows,
  typed `(target, { decode, encode }) => (base) => Column.DecodedTo<Base,
  Target>`; the base's type reaches `decode`'s parameter through the pipe
  (probed, not assumed). The thrown-decode label is `Column.decodeTo over
  <base constructor>`, since a column does not know its property name;
  the struct decode names the property around it. A `Nullable` base and a
  base with no kind are refused at declaration. `orm/numeric` and
  `orm/encodeSubset` ride onto the codec; literals and a declared order do
  not. **`like`** follows the decoded type being a string (an Email column
  keeps it; an RRule column never had it), not the presence of a codec:
  a string-decoded custom column is text on both sides, so it is not the
  leak the section above describes.
- **The kind channel.** `IsComparable<V, Kind>` and `IsOrderable<V, Kind>`
  read the brand; `RefOperators` takes the kind as a parameter, which
  `DerivedRef` passes explicitly (a json path's leaf is unbranded, kinded
  by the derivation) and `ColumnRef` leaves at the brand's own kind, since
  the `RefOf` floor instantiates it with `any`. The min/max gate lives on
  `OrderedColumnRef<V, Kind>`, which carries a `refKind` anchor of its
  own: the value type infers untagged through the `refValue` anchor (the
  brand is gone by the time a gate on V alone could read it), so the kind
  must come from the ref's phantom, the way an application reads it. The
  demand builder's `min`/`max` wrap the `ColumnRef` alias in the gate
  instead of intersecting it (an intersection flattens the alias and
  inference falls back to the untagged value). The six value constraints
  that named `OrderableValue` are gone with it. Boolean orders but never
  compares, as before. A `sum`/`avg` pick admits any ref whose kind
  phantom is `int16`, `int32`, `int64`, `float32`, or `float64`; `numeric`
  stays out as it is today. `Naming.ColumnCompatible` tests the kind
  first (a kinded column accepts its kind's wire type and nothing else,
  so an object-typed json DB column is still refused; an unkinded column
  follows the plain rule) and `Serialize.Value` is the kind rule the
  seams section describes; a literal column keeps its literals in the
  serialized type because its decoded type already is its wire type.
- **The json column on the primitive.** A `Schema.String` codec whose
  target is an identity declaration with one job, the stored-null flag
  (`Column.jsonNullAsNull` annotates the declaration node, which is the
  codec's own top node, so the pipe needs no rebuild). Decode parses and
  runs the schema with unknown keys preserved inside the primitive's
  `decode`; encode is the schema's encode then canonical text. The schema
  rides as the `orm/jsonSchema` annotation and `Column.jsonSchema` finds
  it through encoding links, which is how a custom column over a json base
  gets `at`, `contains`, and `has`. `orm/encode`, `Info.encode`, and
  `Column.jsonEncoder` are deleted: `Column.encode` is the schema's own
  encode or identity for every column, and `Serialize.column` serializes a
  json-kind column as the parsed canonical text of its wire form. The
  phantom slot became an object, `{ schema }` on a json column and
  `{ schema, decoded }` on a custom column over one, so `Untagged` yields
  the decoded type.
- **`Condition.composite`** takes any ref `order` accepts: own columns,
  derived refs, association scalars, declaration-ordered columns (the
  value lowers to its position), and sort-keyed json columns (expanded to
  their paths). The one refusal is a ref on the right: the IR has no
  same-scope column-vs-column arm anywhere, and the outer-ref twin waits
  for a case. What made scalar components cheap is an IR change rather
  than seven plugin patches: `Query.Condition.operands` and
  `withOperands` are the one way a walker reaches what a condition
  compares, so every walker over nested conditions (the three scope
  plugins, the subquery and scalar cures, the capability gates, the kysely
  qualifier and aliaser) reads them instead of enumerating arm shapes, and
  a future arm with operands is added in those two functions only. The
  scalar cure (`lower-scalar-aggregates`) refuses a scalar inside a row
  comparison by name, the partial-cure rule. The kysely adapter declares
  `compositeComparisons` on all three dialects; SQLite's row values take
  `IN` only against a subquery, so its `IN` arm is spelled with `VALUES`
  (untested, no SQLite runs in the suite; Postgres and MySQL take the
  tuple list). `lower-composite-comparisons` remains the cure for an
  adapter without the capability. **The null rule has two halves**,
  verified against PGlite and pinned on both executors: the ordering
  operators compare left to right and stop at the first pair that is
  unequal or null (a null there is UNKNOWN); row equality is the AND of
  the pairs, so one non-null unequal pair decides `eq` false and `neq`
  true whatever the other pairs hold (`(NULL, 1) <> (1, 2)` is TRUE), and
  only an otherwise all-equal row with a null pair is UNKNOWN. The
  or-tree lowering had this right by construction; the matcher decides
  each pair with the adapter's `eq` evaluator and the operator's own, so
  overrides apply. The ref's `positionalSym` now carries the whole
  `Positional` record (literals included) so `composite` and the
  positional comparisons share one lookup.
- **`Column.sortKey`** validates its paths at declaration (earlier than
  the define-time refusal the section above planned, and for the same
  reason: the column has its schema in hand), stores `{ path, output }`
  per path under `orm/sortKey`, and the relation builds the `orm.json.at`
  operands when the ref is built: own columns directly, columns through a
  singular association path with each node pushed inside the path's
  scalar select, the way `among` travels. Both order, compare, and serve
  as composite components. A missing path is SQL NULL and takes the
  dialect's placement under `order` (Postgres: first under `desc`), on
  both executors.

## Sequencing & testing obligations

One feature, in this order within it:

1. **The codec primitive, with the temporal columns as its first
   client** (built, above), plus the non-JSON wire refusal at the binder and the group
   key, and wire-form bucket keys. Behavior-preserving on the existing
   suite except for instance decoding, which proves the mechanism on
   code the suite already covers before any new public surface exists.
   `translate-driver-dates` emits text in the same step.
2. **`Column.decodeTo`** over scalar bases, then json bases (built, below).
3. **The kind-based schema seam and serialization** (built, below).
4. **`Condition.composite`** with its plugin (built, below).
5. **`Column.sortKey`** over json bases, single path, then tuple lowering
   to composite (built, below).
6. **The brand and the type pins** (built, below).

The json column onto the primitive landed with slice 2.

- **Codec round trip**: the five temporal kinds decode text only and
  encode ISO text; a Temporal instance at decode is refused by name; the
  translate plugin converts a driver Date to text and the column decodes
  it; `Column.encode` of a temporal, json, and custom value is the
  schema's encode.
- **Round trip, custom**: decode/encode through every base kind,
  including through `Column.Nullable`, a validated-base failure surfacing
  as a column decode error, and a throwing `decode` surfacing as a
  decode issue naming the column. One pin per row of "Targets that are
  not classes".
- **Door encoding**: a custom value in `where`, criteria, an `in` list, a
  scalar comparison, a having value, and `updateAll` arrives in the IR
  as the base's wire form; the kysely binder refuses a non-JSON value
  naming its constructor, pinned with a Temporal instance and a class
  instance.
- **Seam parity, matcher against PGlite**: `eq`/`neq`/`in` on text,
  numeric, and json bases; the json case pinned as semantic on both sides
  and marked as the SQLite capability gap.
- **Group keys**: two equal-by-encoding values share a bucket, two
  different ones do not, the exposed key is the decoded value,
  `map.get(decodedValue)` finds the bucket, Temporal and json keys keep
  working with `assertGroupKeyValue` and the record-tuple probe deleted,
  and a hand-rolled `declareConstructor` column's instance is refused by
  name instead of collapsing.
- **Ordering by default**: a text base and a numeric base offer `order`,
  `gt`/`lt`, and `min`/`max` returning decoded values; the integer-code
  enum orders by code; a Duration base follows the dialect pin in
  `tests/registry/dialect-durations`; a json base without a sort key is
  refused at compile time.
- **Sort keys**: a single path offers `order` and `gt`/`lt` with the
  value side read from the encoded value, refuses `min`/`max` by name; a
  tuple orders lexicographically and compares through
  `Condition.composite`; a subtree pick fails to compile; `sortKey` on a
  plain json column works the same; `sortKey` on a scalar base is
  refused by name.
- **Composite comparison**: every operator against PGlite including the
  null table above; the matcher yields identical results row by row; the
  lowering plugin's or-tree matches the native arm on the same rows; a
  json or non-orderable-duration component fails to compile; a ref on
  the right is refused by name; mixed directions are documented, not
  tested.
- **Schema seam**: a custom column over each base kind composes against a
  kysely schema typed with the kind's wire type and refuses a mismatched
  one; the Temporal and json cases keep passing under the kind rule.
- **Serialization**: a scalar-base value serializes as its wire text or
  number, a json-base value as the base's object form, a temporal value
  as ISO text, both at the type level and at runtime.
- **Type vocabulary**: `Column.info().tags` excludes the reserved brands,
  `Column.info().sortKey` reports the declaration, a genuine identity-tag
  mismatch message mentions no ordering, `KindOf`/`TagOf` read
  correctly through two reserved brands, `OrderableValue` no longer
  names a Temporal type and the temporal pins still pass, and `order`
  over an unkinded opaque column fails to compile.
- **Null path ordering parity**: a missing path is SQL NULL and the
  matcher's sort places it identically under the dialect's placement
  rule.
