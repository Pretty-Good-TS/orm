# Driver dates leave core (plan)

Status: ALL THREE STEPS BUILT. Step 1 (column vocabulary, tags), step 3
(Date out of core), and step 2 (the translation plugin) are done; the plugin
covers the four date/time kinds (interval is out — see its section). Step 1
(column vocabulary, tags) BUILT 2026-07-13, revised to a
generic `orm/kind` 2026-07-22, and `Column.Duration` (interval) added
2026-07-22, all under "Step 1 as built" below; steps 2 (the plugin) and 3
(core removals) remain. Designed 2026-07-13 from discussion settled
2026-07-12/13. Companions:
[implemented/projection.md](../implemented/projection.md)
(the raw-layer distinct contract, where the first piece already landed),
[implemented/plugins.md](../implemented/plugins.md) (statement middleware),
and the temporal section notes in `src/model/Column.ts`.

## Problem

The modeling layer is Temporal-only by design: no column decodes to a JS
Date, group keys refuse them, and the query vocabulary never produces one.
Yet core currently handles Dates in two places, because of one fact about
the ecosystem: Postgres sends temporal values as text on the wire, and the
JS client libraries mint Dates from that text by default. node-postgres
does it through pg-types (delegating to postgres-date), and PGlite through
its own bundled types module, which parses OIDs 1082/1114/1184 (date,
timestamp, timestamptz) with `parse: (t) => new Date(t)`. Only `time`
arrives as text (probed 2026-07-12).

The tolerance lives in:

- the four temporal codecs (`Column.ts`), each with a Date arm, including
  the per-value midnight branch in `PlainDate` that sniffs which midnight
  convention the parser used, and
- the matcher (`Matcher.ts`), with a Date-to-epoch comparable and one
  Date/Instant epoch coercion for undecoded rows.

That tolerance bakes parser assumptions into core semantics. Worse, for
zoneless types the Date has already destroyed information by the time core
sees it: a `timestamp` wall clock that falls in a DST spring-forward gap
does not exist in local time, so the parser mints a shifted epoch and no
inversion anywhere can recover what was written. The wire text never has
this problem.

Goal: no Date handling in core. The blessed route is configuring the
driver to pass temporal text through (pg: `types.setTypeParser`; PGlite:
the `parsers` constructor option). For drivers that cannot be configured,
an opt-in adapter plugin owns the translation under declared conventions.
Core codecs accept `Temporal | string`, nothing else.

Breaking changes are acceptable: the package is unreleased.

## A logical kind on every constructor (the standard metadata channel)

The translation plugin needs to know, per column, what temporal type it
is, because a bare Date is ambiguous without that (a `date` column's
UTC-midnight Date and a genuine midnight `timestamptz` Date are
byte-identical). But core must not name a physical database type to say
this: core is database/adapter generic, and `timestamptz`/`integer` are
Postgres spellings. The channel is a generic logical KIND (`orm/kind`),
the ORM's own vocabulary, and a dialect maps a kind to its physical type.

- Every built-in constructor tags its `orm/kind` from a closed vocabulary:
  the temporal four are `instant`, `plainDateTime`, `plainDate`,
  `plainTime`; the numeric vocabulary below is `int16`/`int32`/`int64`,
  `float32`/`float64`, `numeric`; plus `text` and `boolean`. No SQL type
  name appears in core.
- `Column.dbType(...)` stays, but as the author's explicit per-column
  PHYSICAL override, for specifics the kind doesn't capture (`uuid`,
  `citext`, a domain type). It pipes outermost and is the one deliberately
  dialect-specific column channel; nothing in core defaults it.
- Physical type = the author's `dbType` override if present, else the
  dialect's map of the kind. That map lives in the adapter / DDL tooling /
  the translation plugin, never in core.
- `Column.meta` learns to see through `Nullable` (a `NullOr` union) to the
  non-null member's annotations, where the constructor kind lives. Today
  it reads the top node and its checks only, per the documented
  outermost-pipe rule; the unwrap is a principled extension of that rule,
  not a replacement.

This is description, not handling. Core states what a column IS in its own
terms; boundary code (the plugin, future DDL tooling) maps that to a
database. The same channel later serves the rest of the
driver-representation family (bytea, int8-as-text, numeric-as-text) with
no new machinery.

## Explicit numeric representations

`Column.Number` is removed. Every numeric column names its logical
representation, which is the fidelity migrations need: a column definition
alone should be able to generate its DDL type once a dialect maps the kind.

- Integer constructors by bit width: `Int16`, `Int32`, `Int64`. Bit
  width, not the Postgres byte-count jargon: pg's `int8` means 8 bytes,
  which reads as 8 bits to anyone not steeped in pg. The byte-count names
  never appear in the API. The kinds are `int16`/`int32`/`int64`.
- `Int64` has two decode modes, chosen explicitly. The honest domain is
  `bigint`. The pragmatic mode is `number` with a `Number.isSafeInteger`
  refusal at decode: JSON-safe and arithmetic-safe, and the failure at
  2^53 is a loud decode error instead of silent corruption. Drivers hand
  int8 back as text either way, so both modes decode from the same
  input. Docs recommend the guarded number mode for ids: bigint breaks
  `JSON.stringify` (a TypeError on every API response carrying one) and
  mixed arithmetic, while ids that flow opaquely never notice, and
  9 quadrillion is not a realistic id ceiling. Bigint mode exists for
  the day someone stores genuine 64-bit values. Both modes share the
  `int64` kind (same column type; the mode is a decode choice).
- Floating point: `Float32`, `Float64`, both decoding to `number`, kinds
  `float32`/`float64`.
- `Numeric(precision, scale)` decodes to `string`: a JS number would lie
  about arbitrary-precision values. A dedicated decimal representation is
  future work. Kind `numeric`, with precision and scale carried as
  structured data (`meta.numeric`) for DDL, not a baked SQL string.

## Duration / interval columns (built 2026-07-22)

`Column.Duration` maps a Postgres `interval` to `Temporal.Duration` (kind
`duration`; core never says "interval"). The type match is clean: both
keep months/days/time components separate and unnormalized. Unblocked by
record-tuple 3.0.1, which registers `Temporal.Duration` as a canonical
kind keyed by its ISO string (`registerTemporal`), so a duration can key a
group or distinct tuple without hitting the foreign-object throw; the pin
moved to `^3.0.1`.

The settled scope (decided 2026-07-22, extended to a typed dialect
capability 2026-07-28): **storage plus by-value equality on every dialect;
full comparison — `gt`/`lt`/`order`/`min`/`max` — as a typed capability
gated on the registered dialect.** Postgres orders intervals; MySQL and
SQLite store durations as text and cannot, and their comparison surface is
a compile error.

- Decode accepts `Temporal.Duration` or ISO-8601 text (`"PT1H30M"`) only.
  A driver's interval OBJECT (postgres-interval shape) is the translate
  plugin's job, not core's — the same driver-representation split chosen
  for the date types (this took the `Temporal | string` route directly,
  not the transitional driver-object arm the four date codecs still have).
- **Equality is by value** *(ruled 2026-12-23; until then the in-memory
  matcher compared the written form)*. `eq`/`neq`/`in`, `groupBy` and a
  distinct projection hold two temporal values equal when the database's
  `=` does. For the four date and time kinds, a row that still holds the
  driver's spelling (`2026-01-01 00:00:00+00`) equals the ISO text a
  condition value encodes to. Durations of one length are equal under the
  30-day/24-hour convention: `PT90M` equals `PT1H30M`, and `P1M` equals
  `P30D`. The matcher uses `Column.sameValue`, and group keys and distinct
  rows use `Column.keyOf`.

  *Why the older rule went.* It rested on the claim that on Postgres only
  pairs that cross a stored field (`P1M` and `P30D`) could differ, since
  Postgres rewrites a duration when it stores it. That is true of two
  stored rows and false of a filter: a row written as 90 minutes reads
  back as `PT1H30M`, SQL finds it with `eq(90 minutes)`, and memory did
  not. The same lookup missed in `groups.get(...)`.

  *What it costs.* MySQL and SQLite store durations as text and compare
  the text, so there two spellings of one length are different to SQL, and
  equal to an in-memory filter or distinct. An application that writes
  durations in one spelling never sees it. `groupBy` follows the database:
  where the adapter does not declare `orderableDurations`, each spelling
  keeps its own group, since one key for two returned groups would lose one.
  Any other key for which the database returns two groups (an instant that
  SQLite holds in two spellings) is refused by name.

  *Limit.* The matcher needs the column's kind. Core supplies it for
  loaded records. The `lower-projection` and `lower-scalar-aggregates`
  plugins read it from the adapter's `matcher.columns`; without that,
  their distinct rows compare as stored. And Postgres keeps microseconds: a
  value written with nanoseconds is rounded when stored, so in memory it
  does not equal the row that came back ([gaps.md](../gaps.md) §4).
- Comparison is a **typed dialect capability**. `TemporalValues.compare`
  orders durations by magnitude under Postgres's 30-day/24-hour convention
  (`durationNanos` reduces to exact BigInt nanoseconds — `extract(epoch)`
  and interval comparison both use those factors, verified in PGlite), so
  the in-memory paths (FakeAdapter, aggregate-preload folds) agree with SQL.
  The type surface offers `gt`/`lt`/`min`/`max`/`order` on a duration only
  when the registered adapter declares `orderableDurations`; see the
  "typed dialect capability" section below.

Encoding binds `duration.toString()` (an ISO `P…` string), which Postgres
casts to interval, so the write direction needs no plugin.

### The typed dialect capability (built 2026-07-28)

The capability is DIALECT-dependent, not adapter-dependent: one kysely
adapter drives several databases, and what a duration can do depends on the
one it is pointed at. So the dialect is declared and the capability derives:

- `KyselyAdapter<DB, D extends Dialect>` (`Dialect = "postgres" | "mysql" |
  "sqlite"`). The dialect is a required, declared constructor option
  (`new KyselyAdapter(db, { dialect: "postgres" })`), never sniffed from the
  kysely instance. `capabilities` is typed `DialectCapabilities<D>`: the
  three existing flags are flat `true`, `orderableDurations` is
  `[D] extends ["postgres"] ? true : false`. Registration carries the
  dialect: `interface Registry { adapter: KyselyAdapter<Database,
  "postgres"> }`.
- The relation comparison surface reads it program-wide off the registered
  adapter — `CanOrderDurations = Orm.DefaultAdapter extends { capabilities:
  { orderableDurations: true } } ? true : false` — the same channel that
  already types the query entry points, no new `Relation` type parameter.
  `OrderableValue = TemporalValues.Orderable | (CanOrderDurations extends
  true ? Temporal.Duration : never)` feeds the `ColumnRef` Comparable arm
  and every `min`/`max` domain.
- `order` is the one comparison the pick floor (`SomeColumnRef`) cannot gate
  by value type, so a non-orderable duration ref carries an `unorderableSym`
  marker and `order`'s floor is `SomeOrderableRef` (rejects it); grouping
  keeps `SomeColumnRef`, so durations group by value on every dialect.
- The scalar side is gated identically: `ScalarRef<T>` offers gt/lt only
  when `IsOrderable<T>` (a duration reached through a singular association
  path, otherwise it takes the same `unorderableSym` marker), and `order`'s
  scalar floor is `SomeOrderableScalarRef`. Filter positions and `pluck`
  keep the plain floor. So the gate is complete: no own-column or
  path-reached duration can compare or order under a non-ordering dialect.
- Both halves are pinned: the positive (Postgres registered → comparison
  offered) in tests/types/columns.test-d.ts, the negative (a "mysql"
  registration → the surface is a compile error) in the isolated program
  tests/registry/dialect-durations, run by registry.test.ts.

Per-query `.on(otherAdapter)` with a different dialect is not reflected —
the surface reads the registered default; threading per-`.on` capabilities
would need a new `Relation` parameter and was left out.

### Why not a comparison plugin (explored 2026-07-22, not built)

A configurable plugin could make interval comparison portable on non-Postgres
backends by reducing each duration to a canonical number under a declared
convention. Set aside because a plugin cannot own the fast path: there is no
DDL/schema layer and no `insert` statement flows through the plugin stack
(row inserts go through the native surface, which plugins don't see), so a
plugin can neither create nor populate a companion canonical-number column;
its only autonomous lever is parsing ISO text inside the query, which is
fragile per-dialect, unindexable, and risks silent wrong answers (`"PT1M"`
minutes vs `"P1M"` months). Cross-database duration comparison is a user
modeling choice (store integer nanoseconds yourself), deferred until a real
non-Postgres use case. The capability gate above makes that boundary a
compile error rather than a silent mis-order.

*Still not built after [derived-values.md](../implemented/derived-values.md)
(2026-08-01), and worth recording why, since that design supplies the half
this rejection blamed.* A plugin-bound derivation is exactly the
"autonomous lever" a comparison plugin lacked, so extensibility is no
longer the blocker. It changes nothing here anyway: on Postgres intervals
already order natively, and on MySQL and SQLite the column is ISO text, so
the derivation would have to parse that text in SQL, which is the fragile
lever this section already rejected. The blocker was never extensibility,
it was the text storage. Read this as a refusal specific to durations
rather than a general statement about what plugins can reach.

The primary-key gate (`Column.primaryKey` asserted onto `id` at define)
is unchanged; ids just use the new vocabulary.

## Identity tags

Ids should not be assignable across models. The substrate is effect's
own `Schema.brand` (pipe-able, intersects the schema's `Type` with a
nominal brand, rides the AST as annotations): no parallel ORM brand
machinery, and everything downstream inherits the brand for free because
`Props` maps columns through `Schema.Schema.Type`. `find`'s parameter,
criteria narrowing, and preload maps pick it up with zero changes to the
mapped types.

- `define` automatically tags the id column's brand as
  `` `${modelName}.id` `` ("SomeModel.id"). The name literal and the
  columns object are both in scope at define, so the brand appears in
  the instance type and, applied at runtime to the column schema, in the
  introspectable metadata. Build-time probe required: the type-level
  application must not disturb the homomorphic mapped-type invariants
  (the TS7022 history), so the exact encoding (conditional arm in
  `Props` versus an intersection on the returned class type) is settled
  by probing, not assumed.
- Foreign keys tag manually with the target's string:
  `someModelId: Column.Int64.pipe(Column.foreignKey("SomeModel.id"))` (surface
  name pending, see Naming). Association declarations verify it:
  `belongsTo`/`via` sees both sides, so it can require the fk column's
  brand to equal the target's id brand, making a wrong or stale tag a
  type error at the declaration site rather than a runtime surprise.
- A redundant manual tag on id intersects with the automatic one.
  Harmless, still unique.
- Brands are assignability guards only: no runtime validation, no wire
  effect, no bearing on dbType.

## Step 1 as built (2026-07-13)

Names settled by the per-surface pass:

- `Column.Int16`, `Column.Int32`, `Column.Float32`, `Column.Float64`,
  `Column.Numeric(precision?, scale?)` (all three SQL arities). The Int64
  modes are properties, `Column.Int64.number` and `Column.Int64.bigint`;
  bare `Column.Int64` is deliberately not a schema, so a declaration that
  skips the choice fails the columns constraint at define.
- The tag combinator is `Column.foreignKey` ("brand" is the substrate's word,
  "tag" is the ORM's; the design section already spoke of identity tags).
  Tags read back as `Column.meta(...).tags`, a new Meta field.
- The metadata channel is the generic `orm/kind`, NOT a physical SQL type
  (revised 2026-07-22, see below): built-ins tag `int16`/`int32`/`int64`,
  `float32`/`float64`, `numeric` (+ `meta.numeric` params), `text`,
  `boolean`, and the temporal `instant`/`plainDateTime`/`plainDate`/
  `plainTime`. `Literal` derives `text`/`boolean` where unambiguous and
  stays unset for integer/mixed unions. `Column.dbType(...)` remains as the
  author's per-column physical override only.
- The auto-tag encoding: `Owned<Name, Columns>` maps the columns type
  (`Schema.brand<C["Rebuild"], "${Name}.id">` on the id key) and define
  brands the runtime schema to match, skipping when the tag is already
  present. No TS7022 fallout; the homomorphic machinery held.

Two claims in the design above did not survive contact with the checker,
and the guard landed differently:

- "Everything downstream inherits the brand with zero changes to the
  mapped types" was wrong for input positions: a branded type refuses
  literals, and no consumer can mint a branded value, so `where({ id: 1 })`
  would have died everywhere. Criteria, `ColumnValues`, and every
  comparison value argument now take the untagged base
  (`Column.Untagged<V>`), and the guard lives at the inferred-criteria
  doors instead: `ValidTags<Inst, C>` intersects onto `where`, `findBy`,
  and `updateAll`, reading the tag from the caller's source type `C`
  (the only place it still exists after the widening). Untagged values
  always pass; a value carrying a different model's tag is refused at its
  key. `CriteriaNarrow`'s literal-union test strips tags first.
- "belongsTo/via sees both sides" is false at the type level: the member
  initializer sees only the target class, and the fk column is a sibling
  property no encoding can reach from there. Verification is runtime
  instead, once per model at first reflection (Reflect.of): the fk
  column's meta tags must include the target id's tag, with untagged
  columns passing and code-split targets skipped through the new
  side-effect-free `Association.peekTarget` (reflection must not start an
  import; the unresolved-target `.query` contract depends on laziness).

Ref positions are tag-blind by design: the invariance anchors
(`refValue`, `scalarValue`) hold the untagged type, so tags never
participate in ref-vs-ref matching (`chargesCount.gt(pm.id)` compares two
number columns), `sum((pm) => pm.id)` stays legal, and group-bucket keys
untag (a bucket key is a lookup handle, `groups.get(1)` must accept the
literal). The guard is the criteria doors plus the runtime association
check, not expression positions; tightening expression positions later
would be additive.

One fixture consequence: a table-twin model that borrows another model's
rows through a `foreignKey` override now needs its own untagged column
declarations when the borrowed fk is tagged (the forwarded-scopes and
kysely group tests grew a local TwinCharge for exactly this).

Revised 2026-07-22 (generic kind, not physical dbType): step 1 first
defaulted each constructor's `orm/dbType` to a Postgres type name
(`timestamptz`, `integer`, ...). That put a dialect's vocabulary in core,
which is meant to be database/adapter generic. Corrected the same session:
constructors tag a generic `orm/kind` (the ORM's own vocabulary, above),
`Column.dbType` becomes the author's physical override only, and mapping a
kind to a physical SQL type moves to the dialect layer. The plugin below
keys on `kind`, not `dbType`. `meta` gained `kind` and a structured
`numeric` field; `dbType` stays but is unset unless the author pins it.

## The translation plugin — BUILT 2026-07-28

`src/plugins/translate-driver-dates.ts`, subpath
`@pretty-good/orm/plugins/translate-driver-dates`. Statement middleware for
adapters whose drivers cannot be configured to pass temporal text through.
What landed matches the design below, with two scope notes:

*Changed 2026-10-13 ([custom-columns.md](../implemented/custom-columns.md) "As built,
slice 1"): the plugin converts a driver Date to ISO TEXT rather than to a
Temporal instance, because the temporal decoders are text-only codecs.
The zone logic is unchanged; only the output form is. Seeds in
FakeAdapter follow the same rule.*

- **Scope: the four date/time kinds.** `instant`, `plainDateTime`,
  `plainDate`, `plainTime`. `interval` (Column.Duration) is OUT: drivers
  return it as a database-specific string (PGlite `"1 day 02:00:00"`,
  verified) or a postgres-interval object, neither ISO-8601, so the codec's
  string arm can't parse it. The route for durations is
  `SET intervalstyle = 'iso_8601'` plus a text parser, or a future
  extension. This is a safe partial cure: a temporal value the plugin does
  not convert reaches core as a Date and fails decode LOUDLY (the bare-adapter
  integration test pins exactly that), never silently.
- **Response shapes covered: select rows (root + nested includes) and
  group key columns.** The walker converts each row's own temporal columns
  by the model's kind map, then descends `hasMany`/`hasOne`/`belongsTo`
  children (the nested shape the adapter attaches), and since 2026-12-22 a
  polymorphic `belongsTo`'s children, each by the model its parent's
  reference names. Aggregate include nodes, projection `$p:<index>` entries, and scalar
  subquery values are not walked — a temporal value there falls through to
  the same loud decode failure rather than being silently missed.

`Zone` = `"local"` (this process's zone) or a fixed offset (`"+00:00"`);
`Preset` = the per-zoneless-kind zones; shipped `pg`
(`{ plainDateTime: "local", plainDate: "local" }`) and `pglite`
(`{ plainDateTime: "local", plainDate: "+00:00" }` — PGlite splits the
convention, verified). `translateDriverDates({ models: [...], ...pglite })`.
Conversion: a Date → `Temporal.Instant.fromEpochMilliseconds` for `instant`
(no zone), or `.toZonedDateTimeISO(zone).toPlainDateTime()/.toPlainDate()/
.toPlainTime()` for the zoneless kinds; a Date meeting a zoneless kind with
no declared zone refuses loudly, naming the column and the three fixes.
Tests: tests/runtime/translate-driver-dates.test.ts (FakeAdapter seeded with
Dates — conversion, instant-needs-no-zone, the refusal, nested includes) and
a real default-parser-PGlite round-trip in the kysely integration.

The original design (kept for the record):

Statement middleware for adapters whose drivers cannot be configured to
pass temporal text through. Everything it needs exists in the plugin
architecture already.

- **Model registry option.** The plugin takes `models: [...]` and
  resolves `query.model` by the `modelName` static, the lower-scopes
  precedent: the IR deliberately carries only names, adapters stay
  model-blind, and the plugin layer is where a model import is allowed.
  From the model it reads each column's `meta.kind` and the prop to
  column-name mapping the ORM already reflects. (The plugin, being
  Postgres-specific, is free to translate the generic kind to Postgres
  terms internally; core is what stays dialect-free.)
- **Translations keyed by kind.** `instant` (timestamptz) needs no
  convention: the wire text carried an offset, the parser preserved the
  epoch, and `Temporal.Instant.fromEpochMilliseconds(d.getTime())` is
  lossless. `plainDateTime` (timestamp) and `plainDate` (date) are
  parser-choice territory and use the declared convention below.
  `plainTime` (time) is text in every known driver but is handled under
  the same config for completeness.
- **Declared conventions, no guessing.** Config gives a zone per zoneless
  kind, each `"local"` or a fixed offset like `"+00:00"`. Per-kind is
  forced by measurement, not taste: PGlite parses `timestamp` in local
  time but `date` at UTC midnight, two conventions inside one driver. When the plugin meets a Date for a
  column type with no declared zone, it refuses loudly, naming the
  column and the three fixes (preset, config, or driver parser
  configuration). The per-value midnight sniffing that the old
  `PlainDate` codec did is gone entirely: behavior is declared and
  deterministic.
- **Presets are plain values.** A public `Preset` type carrying those
  config fields; shipped presets for the known families (`pg`,
  `pglite`); a custom preset is written by authoring the same object.
  Mounting composes through the existing `Adapter.PluginEntry`
  flattening.
- **Response shapes.** The plugin maps every row-returning response back
  to columns using the request IR it saw: plain select rows by column
  name, include-node aliases from the include tree, projection
  `$p:<index>` entries through the projection's column entries, group
  rows (key columns by name, plus `min`/`max` aggregate aliases resolved
  to their source column), and scalar entries through the scalar IR's
  model and column. Requests are untouched: the binding direction is
  already Temporal-to-ISO-text in the adapters.
- **Mounting position matters.** The plugin belongs nearest the driver,
  inside any cure that computes on raw values: lower-projection's
  distinct interns raw tuples and lower-scalar-aggregates matches on
  them, so both must see translated values, not Dates. Document the
  rule with the mounting guidance; the function form
  `(defaults) => stack` gives exact placement when needed.
- **KyselyAdapter does not mount it by default.** Structural, not
  taste: the registry option is load-bearing and only the consumer has
  the models, so a default mount could translate nothing. Driver
  sniffing from inside the adapter would only pick a preset the
  consumer already knows. The mount is one line in the file that
  constructed the dialect, where the driver identity is a local fact.

The irreducible loss stays documented with the plugin: a zoneless wall
clock in a DST gap is destroyed at parse time, and the plugin cannot
recover what the parser deleted. That is the standing argument for text
parsers as the primary route and this plugin as the fallback.

## Core removals (the payoff) — BUILT 2026-07-28

Date left core. What landed:

*Superseded in part 2026-10-13 by custom-columns slice 1
([custom-columns.md](../implemented/custom-columns.md) "As built, slice 1"): the
temporal columns are now text-only codecs (a Temporal instance at decode
is refused too), the matcher's `isJsonComposite` keeps a plain-object bar
rather than a Date exclusion, and groupBy refuses a Date key through the
generic wire-form check instead of its own gate. The bullets below are
the 2026-07-28 state.*

- Codecs accept `Temporal | string`. The four Date arms and the
  `PlainDate` midnight branch are deleted; a Date reaching decode is an
  `InvalidType` issue (pinned in tests/runtime/temporal.test.ts).
- Matcher: the Date/Instant epoch coercion and the Date-to-epoch
  `comparable` are deleted (with them, the `temporalCompare` and
  `comparable` helpers — `equal`/`compare` now go straight to
  `TemporalValues.equals`/`compare` and `===`/`<`). The `isJsonComposite`
  Date exclusion stays as a one-line guard so a stray Date never silently
  compares as an empty JSON object; hand-written `Schema.Date` columns are
  outside matching and grouping (groupBy still refuses a Date key — the one
  remaining way a Date reaches a record).
- The kysely `isJsonObject` shape test was deleted 2026-10-10 when json
  gained a declared wire form (json.md); the adapter binds raw and
  refuses only an unencoded Temporal instance.
- The `Date` arm left the min/max domains and the ColumnRef Comparable
  arm; `Naming.ColumnCompatible`'s temporal arm now accepts a text-typed DB
  column only (a Date-typed one no longer decodes), so temporal DB columns
  are typed as text to match the text-parser runtime.
- FakeAdapter dropped its Date arms and the `$date` JSON-normalize sentinel
  (the `$temporal` one stays); seeds are Temporal values or database text.
- The blessed route is what the reference adapter exercises: the kysely
  integration's PGlite dialect installs identity `parsers` for the temporal
  OIDs (date 1082, time 1083, timestamp 1114, timestamptz 1184), so temporal
  columns arrive as text and the codecs parse them. Verified in PGlite that
  the text forms (incl. bare-hour offsets like `-08`) round-trip through
  `Temporal.*.from`.
- Tests: the temporal decode test seeds text + Temporal (was driver Dates);
  the midnight-fork and raw-driver-Date-matcher tests are gone (their
  behavior is gone); a Date-refused-at-decode test is the new contract pin;
  the aggregate group-key test seeds text; matcher.test uses Temporal
  instants; the distinct-boundary and groupBy Date refusals stay.
- The distinct boundary was already clean
  ([implemented/projection.md](../implemented/projection.md), 2026-07-12).

## Naming (per-surface pass at build time)

Step 1 names are settled (see "Step 1 as built"). Still open for the
remaining steps:

- Plugin: `translate-driver-dates` (verb style, matching `lower-*`,
  `flatten-scopes`, `forward-scopes`).
- Preset value names (`pg`, `pglite`) and the config field shape, keyed by
  zoneless kind (`{ plainDateTime: "local", plainDate: "+00:00" }`).

## Sequencing

1. BUILT 2026-07-13 (kind revision 2026-07-22). Column vocabulary: explicit
   numerics, generic `orm/kind` on every constructor, `meta` through
   `Nullable`, tags with the define auto-tag. Codecs keep their Date arms
   during this step; everything stays green.
2. BUILT 2026-07-28. The plugin: registry, presets, config, the
   response-shape coverage (select + plain includes + group keys), tests on
   default-parser PGlite. Scoped to the four date/time kinds; see "The
   translation plugin" above.
3. BUILT 2026-07-28. Core removals and the test sweep: codec narrowing,
   matcher deletions, FakeAdapter cleanup, seed updates, integration parser
   config. See "Core removals" above.

## Rejected along the way

- Registering Date as a canonical record-tuple kind: unsound without a
  ReadonlyDate companion (freeze does not stop `setTime`, so a shared
  canonical Date could drift from its cache key), and a process-wide
  policy leak into the application's own record-tuple use.
- A Date-to-Instant epoch conversion at the distinct boundary: built
  2026-07-12, removed the same day. It silently inherited the parser's
  midnight choice for `date` columns.
- The per-value UTC-midnight sniff as the plugin's fallback behavior:
  an undeclared convention. Conventions are declared or the plugin
  refuses.
- Default-mounting the plugin in KyselyAdapter, and driver sniffing to
  pick conventions: see the plugin section.
- A single zone config field: PGlite splits conventions across column
  types within one driver.
- A temporal-only annotation for the plugin's column lookup: the generic
  `orm/kind` covers every column, so no temporal-special channel is needed.
- Defaulting `orm/dbType` to physical SQL type names in core (the first cut
  of step 1): a dialect's vocabulary in a database-agnostic core. Replaced
  by the generic `orm/kind`, with physical names mapped in the dialect
  layer and `Column.dbType` kept as the author's per-column override.
