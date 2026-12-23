# JSON: the column, the predicates, the serializer

Status: **BUILT** in three slices (grain 1 on 2026-10-10, grain 2 on
2026-10-11, grain 3 on 2026-10-12) with the "json is json" revision built
between slices 2 and 3 (2026-10-12); the records are the "As built"
sections below. Date: 2026-07-11, revised 2026-10-09, 2026-10-10 (grain 2
re-based on the derived-values build; null compatibility flag; the
polymorphic gate), and 2026-10-12 (json is json). Subtree extraction
through `at` is the one named follow-up ("Builder sugar and typed
paths"); the `toJSON` options tree stays a gaps.md entry.
Fills three gaps.md entries: "JSON/serialized column helpers" and
"Serialization" ([gaps.md](../gaps.md) §6), and the JSON slice of
"Operator breadth" (§4). Three grains, deliberately independent. Each is
adoptable and testable alone.

*Revised 2026-10-09 after a first-principles review. The first cut let a
json value travel "as itself", which left its wire form undefined and
forced three places to guess from a value's shape: decode guessed whether
a string was json text or a json string, the adapter guessed whether an
object was a json document or something else (and got arrays wrong), and
the operator surface guessed from the TypeScript type. All three are
replaced by one declaration: a json column has a wire form, its text, and
every seam that the temporal columns already use (encode at the door,
bind raw, driver hands text back, matcher compares by kind) applies
unchanged. The review also closed gaps the first cut did not see: json
null against SQL NULL, an unchecked phantom form (since removed),
the incompleteness of the rich-value refusal, dialect equality, bigint in
`toJSON`, and the json-layout polymorphic reference.*

Examples use the generic cast: `SomeModel` (table `some_models`) with a
`data` JSON column; `Thing` where a `things` association exists.

## What already exists (build on, don't rebuild)

- **Matcher: semantic JSON equality** (`jsonEqual`, Matcher.ts). Plain
  objects and arrays compare with jsonb `=` semantics: key order
  irrelevant, numbers by value, a json value never equals a non-json
  value. Temporal values and Dates are excluded from the composite walk,
  since their state lives in internal slots and entry-wise comparison
  would read them all as `{}`. This becomes the parse-and-compare half of
  equality by kind below.
- **Column dispatch at the door** (2026-10-09, custom-columns.md "The
  seams, as built"). A column carries its wire encoder as the
  `orm/encode` annotation, the builders apply it to every condition
  value, criteria value, `in` list, and `updateAll` change
  (`Column.encode`), and the matcher reads a column's kind through its
  `columns` hook (`Column.compare`). `Column.Json` is one more column on
  that shape. Nothing below adds a seam.
- **The driver text route** (driver-dates.md). `PGliteDialect` installs
  identity parsers for the four temporal OIDs so columns arrive as text
  and decode through the column. Json is two more OIDs on the same list.
- **Records already stringify sanely**: columns are enumerable own
  properties, associations are non-enumerable getters, `$state` is
  symbol-keyed, so `JSON.stringify(record)` yields the column payload.
  Grain 3 adds the loaded-associations walk on top of this.
- **Custom conditions and the default plugin set**, the graduation path
  for predicates that are not core ops, with `matches` giving matcher
  parity by construction. Grain 2's `contains` and `has` are their
  first in-core consumers.
- **Derived values, slice 1, BUILT 2026-10-10** ([derived-values.md](derived-values.md),
  "As built, slice 1"). Every value position in the IR is an operand
  tree; a derivation is `Derivation.define(name)<Args>({ input, kind,
  evaluate? })` with three framework-enforced rules (declared input
  kinds checked at construction, strict null, wire in and wire out);
  adapters bind definitions through `Plugin.derivations` and
  `Adapter.Derivations.binder<E>()`, and the kysely adapter mounts core's
  bindings as its default set (`coreDerivations(dialect)`, proven by
  `among`). Conditions over own columns and order entries accepted derived
  operands then; group keys, scalars, chaining, and projection followed in
  derived-values slice 2 (2026-10-11, the definition reshaped to
  `Derivation.define(name, input)<Args>(evaluate?).output(column)`, applicable
  from the builder). Grain 2's `at` is the second core derivation and needs
  nothing from that machinery that `among` did not already exercise.
- **Typed dialect capabilities** (`DialectCapabilities<D>`, the
  `orderableDurations` precedent): the established way a semantic
  difference between dialects reaches the type level and the matcher.

## First principles

1. **A json column has a wire form, like every other column, and it is
   its text.** The driver boundary was always text; declaring it makes
   the IR carry wire forms uniformly (a temporal value is ISO text, a json
   value is JSON text), the adapter binds raw with no knowledge of the
   column, and the matcher compares by the column's declared kind. The
   first cut's "json is the IR's native currency" was the undeclared
   version of this fact. Its cost is cosmetic: a json document crossing
   the HTTP wire is a string inside the statement.
2. **Declared, never sniffed.** Decode accepts text only. The adapter
   never inspects a value's shape to decide how to bind it. The operator
   surface reads a column brand, not the value type. Each is the place
   the first cut guessed.
3. **Parity is the whole cost, and it is per dialect.** Every predicate
   means the same thing in the database and in the matcher, or is refused
   by whichever side cannot honor it. jsonb has quirky corners
   (containment's scalar-in-array rule); the design pins them as a test
   matrix. Where dialects genuinely differ (whole-value equality on
   SQLite), the difference is a typed capability the matcher reads, not a
   footnote.
4. **JSON values are plain JSON.** A value that `JSON.stringify` would
   alter or reject is refused at the boundary with the path named, rather
   than silently flattened. A validated schema may declare richer decoded
   types (an ISO text field decoding to an Instant) because the
   declaration, not a guess, says what the stored text is.

## Grain 1: `Column.Json`

```ts
class SomeModel extends Model.define("SomeModel", "some_models", {
  id: Column.Int32.pipe(Column.primaryKey),
  settings: Column.Json(Schema.Struct({ tags: Schema.Array(Schema.String) })),
  blob: Column.Json(Schema.Json),         // freeform, said so
  extra: Column.Nullable(Column.Json(Schema.Json)).pipe(Column.jsonNullAsNull),
}).base() {}
```

### One constructor, a schema always

`Column.Json(schema)` is the only form. The parsed text decodes through
the given effect Schema, failures surfacing like any column decode
failure, and condition values and record values encode back through it.
A typed column is a struct; a freeform column says so explicitly with
effect's own JSON schema, `Column.Json(Schema.Json)`, which checks that
the value is JSON and nothing more, a check `JSON.parse` already paid
for. The decoded type is `Exclude<S["Type"], null>` plus the brand
below, so top-level null is never a value under any schema (see "Null").
Unknown keys are preserved, not stripped (effect's default strips), so a
decoded value still equals its stored row; a schema that wants to refuse
them says so itself. (Since the effect 4 stable upgrade, 2026-10-14,
the column runs a copy of the schema whose every plain object node
carries an open `[key: string]: unknown` rest, built once from the AST;
effect 4 dropped its `preserve` option.) This form is load-bearing for custom columns with
struct bases ([custom-columns.md](custom-columns.md)).

Two forms were considered and dropped on 2026-10-10. A bare
`Column.Json()` defaulting to freeform made the unchecked case the
quiet one; the explicit schema argument makes it a choice the reader
can see. A phantom `Column.Json<T>()` trusted the stored json as `T`
with nothing checking it, which admits silent wrongness by construction,
the one thing this codebase refuses everywhere else; it also carried a
self-referential structural constraint and typed-path machinery that
exist only because a phantom `T` has no schema to index. A typed json
column is always a schema now, which is effect's premise anyway, and
the per-row decode is the honest price of a typed claim.

The `Json` namespace is a real export, like `Column` and `Derivation`,
carrying `Json.canonical(value): string`, the encoder's canonical
stringify, so an application that writes json outside the ORM can
produce the same bytes the ORM does (see "Equality by dialect", where
that is what `canonicalJson` asks it to vouch for).
The JSON value type is effect's `Schema.Json` type; the ORM adds none.

The column carries `kind: "json"`, a new member of `Column.Kind`. The dialect
maps it (Postgres `jsonb`, MySQL `JSON`, SQLite `TEXT`) wherever the kysely
adapter names physical types (the derivation cast table, once `at` lands);
core never names a physical type, and `Column.compare` has no order for
it. `Column.dbType("json")` remains the Postgres override for
insert-preserving storage, with the documented cost that Postgres defines
no `=` for `json`, so equality on such a column fails with the database's
own error. The ORM's json semantics are jsonb semantics; `json` storage is
a storage choice.

### Null

Top-level `null` is excluded from the column's value type whatever the
schema says (`Exclude<S["Type"], null>`); nested nulls are ordinary json
values the schema governs.
`Column.Nullable(Column.Json())` means SQL NULL and nothing else. A stored
top-level json `null` is refused at decode with a message naming the
column.

The reason is parity: a jsonb `null` and a SQL NULL both decode to JS
`null`, so with both admitted, `isNull()` would match the json null in the
matcher and miss it in SQL, and the type `S["Type"] | null` would not
even show the collapse. Excluding it is the "refuse when undeclared"
answer; a two-sentinel design (Prisma's `DbNull`/`JsonNull`) was
considered and declined as machinery for a value that is a poor schema
choice anyway.

**Compatibility flag.** The ORM never writes a top-level json null, so
one can only arrive from data written elsewhere, and an existing database
holding one would fail at `find`, not merely at `eq`. For that case a
per-column declaration, `Column.Nullable(Column.Json(S)).pipe(Column.jsonNullAsNull)`,
makes decode read a stored json `null` as JS `null`, the same value SQL
NULL decodes to. The pipe sits outermost like every other combinator, and
it does more than annotate: the decoder reads the flag off the json
declaration node, which is the `Nullable` wrapper's member, so the pipe
takes the wrapper apart (`NullOr` exposes its `members`), annotates the
json member, and rebuilds the wrapper. Applied to anything that is not
`Column.Nullable` around a json-kind column it refuses at the pipe,
naming the requirement, so it cannot be misplaced silently and no
define-time check is needed. The documented cost is exactly
the parity break above, confined to the columns that declared it: the
matcher's `isNull()` matches such a row and SQL does not. The
recommended setting is the default, refusal; the flag exists so legacy
data loads, not as a modeling choice. One decode branch, no other seam.

### Wire form and the seams

- **Encoder.** The column's `orm/encode` is canonical JSON text: keys
  sorted recursively, arrays in order, no whitespace. Sorting rides a
  `JSON.stringify` replacer so it runs after each value's own `toJSON`
  (a nested Temporal has already become ISO text when the replacer sees
  it; walking the raw instance would read it as `{}`). Canonical bytes
  are what lets a byte-comparing dialect (SQLite) honor semantic
  equality once the developer declares the whole database canonical
  (see "Equality by dialect"); on Postgres and MySQL the database
  normalizes on write anyway, so sorting costs nothing there. A decoded value comes back
  with sorted keys on backends that store text as written; JS code does
  not depend on key order, and the docs say so.
- **The door** applies the encoder through `Column.encode`, which it
  already does for every value position. `data.eq("hello")` reaches the
  IR as `"\"hello\""`, `data.eq([1, 2])` as `"[1,2]"`, `updateAll({
  data })` the same way. The first cut's "close the array hole by fiat"
  and its interlock with a future array column are gone: an array in a
  json condition stringifies by declaration, and an array column would
  declare its own encoder.
- **The adapter** binds raw. Postgres infers jsonb from the compared
  column and parses the text, as it casts temporal ISO text today. The
  kysely `isJsonObject` shape test is deleted.
- **The driver** is configured to hand json back as text, exactly as the
  temporal OIDs are: identity parsers for 114 (`json`) and 3802
  (`jsonb`) in `PGliteDialect` and the same `setTypeParser` lines for
  node-postgres. A driver that parses by default is cured by that config
  or by a translate plugin, never by decode guessing.
- **Decode** is text only: `JSON.parse`, then the validated form's
  schema. A parsed object or array reaching decode is refused as an
  InvalidType issue, the same refusal a JS Date gets on a temporal
  column. The first cut's tolerant decode was ambiguous for exactly the
  json case: text is a member of the domain, so a jsonb column holding
  the json string `"123"` arrived from a parsing driver as the JS string
  `123` and would have been re-parsed to the number.
- **Kysely schema compatibility.** The DB column type for a json column
  is `string`, like the temporal columns, so `Naming.ColumnCompatible`
  gains a json arm mirroring the temporal one. `JSONColumnType<T>` is
  not the shape, since the driver no longer parses.

### Refuse what stringify would change

The encoder deep-scans the authored value before stringifying and refuses,
with the path named (`data.meta.at: a value with its own toJSON is not
JSON`, which is what a Temporal instance under a json value is since
2026-10-13; it used to be named as a Temporal), anything `JSON.stringify`
would silently alter or reject: `undefined` properties (dropped), `NaN` and `Infinity` (become
`null`), `bigint` (throws), functions and symbols, class instances, and
any value carrying its own `toJSON`. Values are condition-sized, so the
scan is cheap. The `undefined` case is a live parity break today: the
matcher's `jsonEqual` counts an `undefined`-valued key, so `{ a:
undefined }` is unequal to `{}` in memory while SQL compares the
stringified `{}` as equal.

Revised 2026-10-12: the scan always runs; see "Revised 2026-10-12: json
is json".

Interlock with [custom-columns.md](custom-columns.md): a custom column's
value is a class instance until it is encoded, so its encoder runs before
this scan or `where({ price: money })` is refused by the wrong guard.

### Names

Settled 2026-10-10: `Column.Json(schema)`, freeform spelled
`Column.Json(Schema.Json)`; `Json.canonical` in a `Json`
namespace (the value type is effect's `Schema.Json`); kind `"json"`; the
capability `jsonEquality` and the adapter declaration `canonicalJson`;
the predicates `at`, `contains`, and `has` with wire names
`orm.json.at`, `orm.json.contains`, `orm.json.has`; the compatibility
pipe `Column.jsonNullAsNull`; the serializer output type
`Serialized<Inst, I>`.

### The operator surface

A json column ref offers `eq`, `neq`, `in`, `isNull`, and grain 2's
predicates, and nothing else: jsonb's btree ordering exists but means
nothing anyone intends, `like` on jsonb is a database error, and offering
either would demand matcher parity for semantics nobody wants.

`ColumnRef<V>` picks operators from `V`, which cannot distinguish
`Column.Json(Schema.String)` from a text column. So the json column's value
type carries a reserved column brand, the identity-tag mechanism, which
`Column.Untagged` already strips at every value position so plain values
flow in unchanged, and `ColumnRef` tests the brand before its string and
number arms. `Column.info` reads `.tags` from the `orm/tags` annotation
(since effect 4 stable, 2026-10-14, a brand lives on the schema object
only, not in the AST, so the ORM carries its own tag annotation and the
reserved `orm/` brands never reach `.tags`). This
is the one type-level piece the grain adds.

### Equality by dialect

Whole-value equality is semantic on Postgres (`jsonb =` compares the
normalized binary form: keys sorted, duplicates collapsed, numbers as
numerics, whitespace gone) and on MySQL (JSON values normalized on
write), and byte-wise on SQLite, which stores json as TEXT and compares
bytes. The matcher compares semantically, so on a byte dialect it agrees
with SQL only when every stored value is canonical text, a fact about the
data that the ORM can guarantee for its own writes and nobody but the
developer can guarantee for the rest.

So the fact is a typed dialect capability with a developer override.
`DialectCapabilities<D>` gains `jsonEquality`, named like its neighbours
for what is available rather than how: `true`
by dialect for Postgres and MySQL, `false` by dialect for SQLite, and
`true` on any dialect when the developer declares `canonicalJson: true`
on the adapter, the statement "every json value in this database is
canonical text". The ORM's own writes always are (the encoder sorts
keys on every dialect; Postgres and MySQL renormalize anyway, so it costs
nothing there), and the declaration extends that guarantee to rows
written outside the ORM, which only the developer can know and which
`Json.canonical` lets them make true. Like
`dialect`, it is declared, never sniffed, and it reaches the type level
the same way `orderableDurations` does. The shape (settled 2026-10-10):
a third type parameter on the adapter carries the developer's
declarations, `KyselyAdapter<DB, D, Declared = {}>`, the runtime option
is `canonicalJson?: true`, and the capability is computed from both,
`jsonEquality: [D] extends ["sqlite"] ? ([Declared] extends [{ canonicalJson: true }] ? true : false) : true`.
The registry augmentation reads `KyselyAdapter<Database, "sqlite", { canonicalJson: true }>`,
and `Relation` reads the capability program-wide off
`Orm.DefaultAdapter`. A registry `settings` field was considered and
declined: it would put an adapter fact beside app policy, and
typed-capabilities.md reserves that channel for subtractive masks.

What the capability gates. When it is `true`, whole-value `eq`, `neq`,
`in`, `groupBy`, and `distinct` on a json column are offered, and the
matcher has exactly one mode: parse both sides and compare with
`jsonEqual`. The database agrees by normalization (Postgres, MySQL) or
by canonical bytes (a declared SQLite), so parity is exact and the
matcher never needs a byte mode. When it is `false`, those five
surfaces are refused at the type level, in the ecosystem's shape
(effect.md "Type-level refusals"): the equality methods and `distinct`
RETURN `Orm.TypeError<message>` instead of their value, so the mistake
reads where the expression is consumed and hover shows the sentence, and
group picks reject the ref through the same required-marker mechanism
`unorderableSym` uses for durations. An unregistered program is gated
too, deliberately: the capability is read off the registered adapter, and
an application that has not registered its adapter type has not said what
its database can do; the refusal names registration as the first cure.
For the same reason `jsonEquality` is a required flag (and
`Adapter.capabilities` a required member to hold it), unlike the other
capabilities, which stay optional: an absent `correlatedSubqueries`
correctly reads as false, but `jsonEquality` is normally true, so an
adapter author who left it out would silently gate a basic surface for
everyone using the adapter. The type makes that a compile error at
authoring time instead. The capability is the adapter INSTANCE's truth:
the dialect supplies the default and `canonicalJson` lifts it, and the
instance's `capabilities.jsonEquality` is the result both the type level
and the matcher read; the pure dialect table stays introspectable on the
kysely adapter for anyone who wants the default alone. There is no
runtime gate:
no executor holds column kinds (the adapter has no model, by design), so
hand-built IR comparing a json column on an undeclared byte dialect is
outside the contract, the same standing hand-authored `eq`-null IR has.
`isNull` and grain 2's predicates stay available: path extraction compares
scalars, not documents, and `contains`/`has` are bound per dialect on
their own terms. A SQLite application that wants whole-value equality
therefore makes one declaration and takes on one obligation, which is
the shape the duration gate established.

Two divergences are pinned rather than papered over:

- **Number precision.** jsonb numerics are arbitrary precision;
  `JSON.parse` loses anything beyond a double. The matcher compares the
  lossy number while Postgres compares exactly. Known divergence.
- **Group and distinct** bucket by normalized value on Postgres and
  MySQL and by canonical bytes on a declared SQLite; both hand back text
  that decodes to equal values, and decoded bucket keys intern
  structurally in record-tuple, which canonicalizes key order. An
  undeclared byte dialect would bucket by bytes while the matcher
  buckets semantically, which is why the gate covers grouping and
  distinct, not only equality.

### The json-layout polymorphic reference joins the rule

A `belongsTo` with `layout: "json"` stores its reference in an implicit
column the model does not declare, and today builds its lookup conditions
as objects (`Reflect.ts`, `Polymorphic.refValue`) which the adapter
stringifies by layout and the matcher compares against driver-parsed
objects. Once the driver hands jsonb back as text, the row side is text
and object-against-text comparison silently fails. So the layout follows
the wire-form rule: the door stringifies the reference canonically, the
adapter's own `layout === "json"` stringify goes, and `Reflect` registers
the implicit column with kind `"json"` so the matcher's `columns` hook
parses both sides. `Polymorphic.read` already tolerates text, so loading
is unaffected.

The implicit column inherits the equality gate with the rest of its
kind: loading a json-layout `belongsTo` is a whole-value lookup, so on an
undeclared SQLite adapter it is refused, and the cure is the same
declaration (`canonicalJson`) or the delimited layout. The ORM writes
these references canonically, so the declaration is true for every row it
produced; imported rows are the developer's to vouch for, which is the
trade the declaration exists to make explicit. The polymorphic docs say
so where `layout` is introduced.

`is(Target)` in a query over a json-layout member is not gated (built
2026-12-23, [polymorphic-narrowing.md](polymorphic-narrowing.md)): it reads
the target's id out of the reference and compares no json, so it runs on a
SQLite adapter without the declaration.

## Grain 2: predicates inside the value

*Narrowed 2026-08-01 by [derived-values.md](derived-values.md) and
re-based 2026-10-10 on its slice 1 build. `orm.json.at` is not a custom
condition. It is a core derivation, so `data.at("weight").gt(3)`
is an ordinary condition over a derived operand,
`{ operand: { derived: { of: { column: "data" }, name: "orm.json.at", args, kind } }, op: "gt", value: 3 }`,
through the existing op set, with parity from the definition's own
evaluator rather than a per-definition `matches`. Only `contains` and
`has` are custom conditions, which is the right split: `@>` and `?`
carry Postgres-specific quirks worth pinning in a definition.*

### `at`, the derivation

Declared exactly like `among`, which is the proof that nothing here is a
json special case:

```ts
export const at = Derivation.define("orm.json.at", Column.Json(Schema.Json))<{
  readonly path: readonly (string | number)[];
}>((text, { path }) => walk(JSON.parse(text), path));
```

The output column is applied at the use (`at.output(Column.Int32)(r.data,
{ path })`) or indexed from the struct by the typed-path sugar; the output
kind is read from it, so `kind` is no longer an argument (derived-values.md,
"The definition contract").

What the built contract decides for it, so the grain does not re-decide:

- **Input is the json kind.** `Column.Json(Schema.Json)` as the input, the
  freeform column meaning any json column, means the builder refuses
  `at` over anything but a json-kind operand at construction, and the
  json column brand is what puts `.at` on the ref in the first place, so
  the two agree by construction. A column declared with a hand-written
  `Schema.Unknown` has no kind and gets neither.
- **Wire in, wire out.** The evaluator receives the column's wire form,
  JSON text, parses it, walks the path, and returns the wire form of the
  declared output kind: a number for a numeric kind, text for text, ISO
  text for a temporal kind (whatever the json held at the path, handed
  on, never a Temporal instance). This is the same rule grain 1's wire
  form gives rows, so a row, a subquery result, and another derivation
  are indistinguishable to it.
- **Strict null and UNKNOWN.** The framework returns null for a null
  column without calling the evaluator. The evaluator returns `undefined`
  for an absent path, a json `null` at the path (Postgres `#>>` yields
  SQL NULL for both), and a non-scalar hit when a scalar kind was
  declared, and the framework carries that as null. So `isNull()` on an
  `at` ref means absent-or-null, and the doc says so.
- **The ref.** `at` yields a `ColumnRef<T | null>` whose annex holds the
  operand and the output column schema (the `Column.Int32` the author
  passed, or the field schema indexed from a validated struct), so
  comparison values encode through it at the door and later select and
  group positions decode through it. The second argument is a column
  schema, not a kind name: `Int64.number` and `Int64.bigint` share a kind
  and differ in decode. `eq`, `neq`, `in`, `gt` and friends by kind
  family, `like` on a text kind, and `isNull` all fall out of the
  existing `Operators` block; `derivedSym` keeps the ref out of `RefOf`,
  so `r.x.gt(r.data.at(...))` does not compile.
- **Positions follow derived-values adoption.** Today: `where` over an
  own column and `order` (with the `nulls` flag, which matters here since
  absent paths are NULL far more often than columns are). Later steps:
  group keys (`$g:<i>` alias), `at` through a singular association
  (`LocalOperand` in a scalar select), aggregates over a path, chaining
  (`at(..., Column.Instant).part("month")`), and projection entries. The
  grain lands `at` on the two built positions and rides the others as
  they adopt.
- **Emission.** Postgres `col #>> $path` with the path bound as a
  parameter, MySQL `col ->> '$.a.b'`, SQLite `json_extract(col, '$.a.b')`,
  then the cast the kind names from the adapter's closed table. Bound in
  `coreDerivations(dialect)` beside `among`; a consumer dropping the
  default set through the `plugins` function form loses it and is
  refused by name at statement entry, naming the derivation and its path
  in the tree. Registered in `query/Derived.ts` beside `among` so a node
  rehydrated from JSON evaluates with no configuration.
- **Two divergences, pinned in derived-values.md "Dialect notes" and
  inherited here**: Postgres evaluates the cast for every scanned row, so
  one row holding non-numeric text at the path raises for the whole
  statement while the matcher yields UNKNOWN for that row alone; SQLite's
  dynamic typing yields 0 and misorders silently.

### `contains` and `has`, the custom conditions

Three routes were considered for predicates that are not derivations:
core IR ops (every adapter inherits an obligation, the closed op set
opens; declined), app-side custom conditions (possible today with zero
core work, and the null alternative any addition must beat), and
core-defined custom conditions with adapter-default bindings. The third
is chosen: route 2 with the work done once, in the right place, and the
same mounting story `among` and `at` use. The IR stays
`{ custom: "orm.json.contains", args }`, plain JSON, refused loudly by
adapters without bindings; matcher parity rides each definition's
`matches`; derived preload serving works with no registration.

*Amended 2026-12-22 ([array-columns.md](../partially-implemented/array-columns.md)
slice 1): `orm.json.has` and `orm.json.contains` are now boolean
derivations used through the condition form `{ predicate: operand }`, no
longer custom conditions. The wire names, the SQL and the semantics below
are unchanged, and both now also work through a singular association. An
app that overrides one in the matcher moves the override from
`conditions.custom` to `derivations`.*

- **`orm.json.contains`**, jsonb `@>`. The `matches` implementation must
  mirror Postgres exactly, quirks included: object containment is
  recursive subset; array containment is "every element of the needle is
  contained in some element of the haystack" (order-free, duplicates
  collapse); and the top-level special case, a scalar needle contained in
  a top-level array that includes it (`[1,2] @> 1` is true), exists at
  the top level only, not in nested positions. This quirk table is the
  test matrix, run against real Postgres (the PGlite integration suite)
  and the matcher side by side. The needle encodes through the column
  like any json value (canonical text, rich values refused), and
  `matches` parses the row's text before comparing.
- **`orm.json.has`**, jsonb `?` (key present on an object, element
  present in a text array, which is why the name is `has` and not
  `hasKey`). Included because `at` cannot distinguish absent from null
  and `contains` cannot ask about keys with unknown values; those three cover the questions the field asks (Prisma's
  `path`/`equals`/`string_contains` set, AR's store accessors, Drizzle's
  raw `@>` usage all reduce to them).

**Dialects.** The two custom conditions are bound per dialect in the
default plugin set. `contains` semantics are Postgres's: MySQL's
`JSON_CONTAINS` applies the scalar-in-array rule at every depth rather
than only at the top level, so the MySQL binding either emulates jsonb (a
`CASE` over `JSON_TYPE`) or is not shipped, in which case the condition is
refused by name; SQLite has no containment at all and refuses by name.
Which the MySQL binding does is decided when a MySQL adapter exists; the
definition's `matches` is jsonb semantics either way.

### Builder sugar and typed paths

The sugar rides the json column ref: `SomeModel.cols.data.at("tags",
0, Column.String).eq("a")`, `.contains({ weight: 3 })`, `.has("tags")`.
Scopes read as first-class predicates while the wire stays plain JSON.

Revised 2026-10-12: typed paths walk the schema itself at both levels,
take no column, and read a codec leaf as its decoded type; see "Revised
2026-10-12: json is json".

Revised 2026-10-13 ([renamable-references.md](renamable-references.md)):
the string path is gone. `at` takes a picker over a keys-only proxy typed
by the same walk, `d.data.at((f) => f.meta.points)`, `(f) => f.tags[0]`,
`(f) => f.tags[-1]`; the operators live on the ref `at` returns, never on
the proxy, so a field named `gt` or `at` is just a field. An index step
reads as `| undefined` under `noUncheckedIndexedAccess`, so a chain past
one takes `!` (`(f) => f.meta.flags[2]!.on`). The IR is unchanged. The
plain derivation door, `Json.at.output(C)(ref, { path })`, keeps its
string path as the untyped escape.

Not in the set: `contains` and `has` at a path (`data->'meta' @> ...`;
layers on as a path argument to the same two conditions once wanted),
`->`-style subtree extraction into results (reachable later as an `at`
whose output kind is `"json"`, emitted with `#>>` so the wire form stays
text, once projection adopts derived operands), json aggregation, path
wildcards (`jsonpath`/`@?`, a future custom condition), and index/DDL
advice (tooling's problem; custom-columns.md's generated-column
recommendation applies when indexing rather than filtering is the goal,
and the `at` docs should say so).

## Grain 3: `toJSON`: serialize what is loaded

The protocol method (`JSON.stringify` picks it up; explicit calls get the
same object):

```ts
const rows = await SomeModel.includes({ things: {} }).all();
JSON.stringify(rows);
// [{ id: 1, data: {...}, things: [{ ... }] }, ...]
```

- **The rule: serialize exactly what synchronous access would give you.**
  Own columns always, keyed by property name (camelCase), never column
  name; an association branch if and only if its bare access is served (a
  full-set record load), recursively, each level under the same rule. A
  scoped-only load (`{ things: Thing.scope1() }`) serializes nothing under
  `things`: the bare access is lazy there, and `toJSON` must never trigger
  a query or expose a subset as if it were the set. hasOne/belongsTo
  serialize their record or `null`; a served-but-empty hasMany serializes
  `[]`; absence of the key always means "not loaded", never "empty".
- **No cycles by construction.** Records materialize per include-tree
  node; a two-way include (`{ things: { parent: {} } }`) produces distinct
  record objects down a finite tree, and inverse associations install no
  back-references (verified: association members are lazy getters over
  handles). The walk needs no visited set; the type-level twin recurses
  over `I` the same way.
- **Typed output.** The record's own type already carries the include
  tree (`RecordType<Inst, I>`); `toJSON` returns the mapped
  `Serialized<Inst, I>`: column values with Temporal properties typed as
  what they stringify to (ISO `string`), `bigint` columns as `string`
  (`JSON.stringify` throws on a bigint, so `Column.Int64.bigint` records
  would otherwise break the protocol; the Int64 doc already recommends
  `.number` for JSON-bound ids for this reason), json columns as their
  schema's encoded side, exact (revised 2026-10-12 with "json is json":
  the value serializes through the schema's encode, so a codec field is
  its encoded form on the explicit call too, and the type reads
  `Column.JsonSchemaOf<V>["Encoded"]` off the schema phantom), loaded
  branch keys recursively serialized, everything else absent. Kind
  brands come off and identity tags stay (`Column.Unkinded`, what
  `ids()` yields), so a serialized id is still an id and a branded number
  flows into any `number` position. A custom column value serializes as
  its encoded form once those exist. This is the payoff gaps.md
  anticipated: serializer output that cannot mention an unloaded branch,
  checked.
- **Handles are not data** (settled 2026-10-12). Association getters are
  installed non-enumerable, so `Object.keys`, spread, and the protocol
  see columns only; before this, every unloaded branch leaked as `{}`
  under `JSON.stringify` and spread copied every handle, which was known
  to be undesirable.
- **The floor, not the convention** (settled 2026-10-12). Application
  payloads are explicit serializers over `Preload.Resolved`: a serializer
  cannot be a model method (a method demanding its own class's loadedness
  hits TS7022), and a per-model `toJSON` override would collide with the
  typed one on `RecordType`. The built-in exists so a record meeting
  `JSON.stringify` without a serializer (`res.json`, logging, snapshots,
  cache payloads, `structuredClone`) is safe, loaded-only, and typed, and
  so a serializer can start from `toJSON()`'s plain data. It exposes
  every column, which is the usual reason to write a serializer.
- **Polymorphic branches** serialize as the union of their targets'
  shapes with no added discriminator: the reference column is already in
  the parent's payload, and inventing a key is the options tree's job if
  it ever lands.
- **Aggregate preloads are not serialized** in this grain: served
  aggregates are verb calls (`record.things.count()`), not properties, so
  there is no key for them to appear under without inventing one. Revisit
  alongside an options tree if real payloads want counts embedded (the AR
  `methods:` analogue).
- **No options tree yet** (`only`/`except`/`methods`). The loaded-only
  rule plus include-tree control at query time already expresses most
  shaping ("serialize less" = "load less"); per-column redaction is the
  real residual and should arrive as a Column annotation so it composes
  with `Column.info` tooling. Recorded as the follow-up, deliberately not
  designed here. (Cross-ref: the over-exposure concern in
  [annotation-preloads](../exploration/annotation-preloads.md); if
  annotations land, they serialize under the same loaded-only rule.)

## Revised 2026-10-12: json is json

A json column's schema is a plain effect schema, and it is the single
authority for what a json value is, at the type level and at runtime. A
column constructor (`Column.Instant`, `Column.Int32`) names a database
column type, and a json field is not a database column, so `Column.Json`
refuses one inside its schema at construction, naming it and the path.
Conversion inside a json value is the developer's codec, in both
directions:

```ts
const InstantText = Schema.String.pipe(
  Schema.decodeTo(Schema.instanceOf(Temporal.Instant), {
    decode: SchemaGetter.transform((text) => Temporal.Instant.from(text)),
    encode: SchemaGetter.transform((instant) => instant.toString()),
  }),
);
data: Column.Json(Schema.Struct({ at: InstantText }))
```

What follows. The encoder is the schema's encode then canonical text,
and the scan refuses whatever is still not JSON (a Temporal there means
the codec has no encode direction). The decoded type carries the schema
as an optional phantom beside the `orm/json` brand, stripped at every
value position, so the builder and the serializer can read it; a shared
types-only walk (`JsonShape`) dispatches on the AST class each schema
interface carries, the same decision the runtime makes on a node's tag,
so the two cannot drift and nothing ever reads the shape of a value. A
codec is a leaf at both levels whatever its target's shape.

`at` takes no column. A path reads as the leaf's decoded type (an
`Instant` for the codec above), the comparison value encodes through the
leaf's codec at the door, a result decodes back through it, and the wire
read is the leaf's encoded JSON primitive: text, float64 (a json number
is a double by the JSON grammar), or boolean. A freeform `Schema.Json`
reads any path as text. A subtree, or a codec whose encoded side is not
a JSON scalar, is refused at both levels. The comparison happens on the
stored JSON: an `Instant` compares as its ISO text, which orders
chronologically for canonical UTC text and not across mixed offsets. A
database cast on top of a path is a derivation with an output column,
the derived-values plain form `Json.at.output(Column.Instant)(r.data, {
path })`, outside the json sugar.

The `contains` needle is any subset of the schema's shape with a codec
leaf written as its decoded type; the encoder recurses through structs
and arrays and encodes each leaf through its own node, so a partial never
meets whole-value validation and a codec leaf still converts.

Nothing under a json value is branded any more, so `Column.JsonValue<S>`
is the schema's type minus top-level null and `DeepUntagged` is gone.

The polymorphic json layout is the one place a column value lives inside
json, and that is a layout concern: `Polymorphic.refValue` writes a
bigint id as its decimal string and every single-column layout restores
ids through the target's id kind (`number`, `bigint`, `string`).
`Column.Json` never learns about ids.

This supersedes "A schema that declares rich nodes does not run the
scan" under grain 1, the declared-field-kind reading and the explicit
output column under grain 2, and the per-path Temporal admission and
`DeepUntagged` recorded in the slice 1 and 2 as-built sections, which
stand as history.

## As built, slice 1 (2026-10-10)

*History. The temporal admission, `temporalAsText`, `DeepUntagged`, the
explicit-column `at`, and the kind-declaring struct fields recorded here
were superseded on 2026-10-12; see "Revised 2026-10-12: json is json"
and its as-built section for the current rule.*

Grain 1 in full. Not yet: `at`, `contains`, `has`, builder sugar, typed
paths (slice 2); `toJSON` (slice 3).

- **The namespace.** `src/query/Json.ts`: `Json.canonical(value, { path?,
  temporalAsText? })` (sorted keys through a stringify replacer so each
  value's `toJSON` runs first; the refusal scan always, naming the path;
  `temporalAsText` admits Temporal values). Exported from the package
  index. No value type of its own: the JSON value type is effect's
  `Schema.Json`.
- **The column.** `Column.Json(schema)`, one form; kind `"json"`;
  `orm/encode` encodes through the schema then stringifies canonically;
  decode is text only, a parsed value is an InvalidType issue, malformed
  text and a top-level json null are InvalidValue issues naming the cure;
  the schema decodes and encodes with unknown keys kept (effect's default
  strips; the mechanism is an open rest on every object node of a derived
  schema, since effect 4 stable has no preserve option), so a decoded
  value encodes back to the text it was read from. The decoded type is `Exclude<S["Type"], null>` with
  the reserved `orm/json` brand; `Column.TagOf` and `Column.info(...).tags`
  exclude `orm/` brands; `Info` gained `jsonNull`. `Column.compare("json",
  ...)` is undefined. `Column.jsonNullAsNull` takes a `Column.Nullable`
  json column apart, annotates the json member, and rebuilds the wrapper,
  refusing at the pipe (and at the type, `S extends Schema.NullOr<...>`)
  for anything else.
- **Temporal admission is decided per path.** Effect's own `Schema.Json`
  guard reads a Temporal instance as `{}` (an object with no enumerable
  keys), so the schema alone cannot refuse an undeclared Temporal, and a
  declared schema has no encode direction, so effect's encoder cannot
  convert a declared one. The encoder walks the value and the schema AST
  together (`temporalsToText`): a Temporal at a declared temporal column
  node (through `Nullable`, arrays, optional fields, and unions whose
  member matches the value's shape) becomes its ISO text, and the
  canonical scan then refuses any Temporal left anywhere else, naming
  the path. `Json.canonical`'s `temporalAsText` option stays for
  applications writing json outside the ORM; the column no longer uses
  it.
- **The surface.** `ColumnRef` and `ScalarRef` test the brand before the
  shape arms: a json ref offers `eq`/`neq`/`in` (and `isNull` when
  nullable) and carries `jsonRefSym` and `unorderableSym`; under a
  dialect without `jsonEquality` (including an unregistered program) the
  three equality methods RETURN `Orm.TypeError<...>` instead of a where
  expression and the ref carries `jsonGateSym`, which the group floor
  (`SomeGroupableRef`) rejects and which makes `distinct()` return the
  refusal. `Orm.TypeError<Message>` (`{ "~orm.typeError": Message }`) is
  the one type-level refusal shape from here on; `SomeColumnRef`'s floor
  returns `unknown`. `NumericRef` excludes `jsonRefSym`; the min/max pick
  is `OrderedColumnRef<V>`, a conditional that resolves to `never` for a
  json value (an intersection with a marker would have lost the
  inference of `V` through the `ColumnRef` alias).
- **`jsonEquality` is required.** `Adapter.capabilities` is a required
  member and `jsonEquality` a required boolean inside it (the other
  flags stay optional); `Adapter.Base` declares it abstract so every
  adapter class says it; every implementer declares it (FakeAdapter, the
  transaction guard forwards the inner adapter's, kysely computes it).
- **The capability.** `KyselyAdapter<DB, D, Declared>` with
  `KyselyAdapter.Declarations = { canonicalJson?: true }` as the third
  parameter and the construction option (kept for transactions);
  `DialectCapabilities<D, Declared>.jsonEquality` true on Postgres and
  MySQL and otherwise only under the declaration, so a registration that
  names no dialect (the `Dialect` union) is gated like
  `orderableDurations` treats it; `CanCompareJson` in Relation reads it
  off `Orm.DefaultAdapter`. Pinned positive in
  `tests/types/json.test-d.ts` (with the per-dialect table) and in two
  isolated programs, `tests/registry/json-undeclared` and
  `tests/registry/json-canonical`.
- **The seams.** Matcher `eq`/`neq`/`in` parse both sides when the
  operand's kind is json (`equalByKind`); kysely's `isJsonObject` is
  deleted and `bindValue` only refuses an unencoded Temporal;
  `Naming.ColumnCompatible` tests the json brand FIRST and accepts only a
  string-typed DB column for a json model column (an object-typed column,
  kysely's `JSONColumnType`, is refused: the decoder reads text only),
  and the seam now compares `DeclaredColumns<Inst>` (brands intact)
  rather than `ColumnValues<Inst>`, whose untagging strips the json brand
  along with identity tags; `PGliteDialect` installs identity
  parsers for OIDs 114 and 3802; FakeAdapter group keys parse by kind.
- **The polymorphic json layout.** `Polymorphic.refValue` returns
  canonical text for the json layout, `Polymorphic.key(ref, value)`
  canonicalizes by layout through `Polymorphic.read` (so a malformed
  stored ref is refused by name on the has side exactly as on the lazy
  path), the kysely and FakeAdapter stringify branches are gone, and
  `Reflect` registers the implicit reference column as one shared
  `Column.Json(Schema.Json)` through a `columnsByName` getter memoized on
  the resolved json-layout columns (the layout can be globally configured
  after reflection; the matcher reads the map per row). An in-memory
  adapter needs the model to know that kind (FakeAdapter's `models`
  option); a database adapter needs nothing, the database compares.
- **Criteria.** `where({ col: [...] })` means `in` over the members on
  every column but a json one, where an array is one json value (the
  criteria type admits it as a value, so the runtime reads it the same
  way); a json `in` is the ref form, `d.col.in([...])`.
- **Deviations from the design text.** None of substance; the design was
  revised during planning for the two it would have had (the single
  constructor and the pipe that rebuilds the wrapper). The per-column
  temporal admission above is a build-time finding, not a design change.
  No kind-to-type table exists in the kysely adapter yet; the `at`
  binding introduces it in slice 2. The kysely adapter narrows the
  inherited `options` field (`protected declare`) to its own options type
  rather than keeping a second copy for transactions; FakeAdapter
  resolves group-key kinds once per statement.

## As built, slice 2 (2026-10-11)

*History. The temporal admission, `temporalAsText`, `DeepUntagged`, the
explicit-column `at`, and the kind-declaring struct fields recorded here
were superseded on 2026-10-12; see "Revised 2026-10-12: json is json"
and its as-built section for the current rule.*

Grain 2 on the two built positions. Not yet: `at` in group keys, through
a singular association, under an aggregate, chained, or in a projection
entry (derived-values adoption steps 3 to 5); `contains` and `has` at a
path; MySQL and SQLite bindings (an adapter that can test them brings
them); `toJSON` (slice 3).

Derived-values slice 2 (2026-10-11) lifted the position limits above:
`at` now rides group keys, singular paths (pushed inside the select),
aggregates, chains, and projection entries. The typed `at(picker)` sugar
on a json column reached through a singular association path landed
2026-10-14 ([renamable-references.md](renamable-references.md) "As
built"); before that, a path through an association took the plain
derivation door only. `Json.at` became a PENDING
definition (`Derivation.pending(Derived.at, [Column.Json(Schema.Json)])`,
built on first access): the typed-path sugar is its typed application
and `Json.at.output(Column.Int32)(r.data, { path })` the plain one; the
output kind rides the node, not the args, and the evaluator and the
binding receive it beside the args.

- **The derivation.** `Derived.at` (`orm.json.at`, input `["json"]`,
  kind from the args) beside `among`, registered as a built-in, carried
  publicly as `Json.at`. The evaluator parses the wire text, walks the
  path (object keys, array indexes, negative from the end, a numeric-text
  step indexing an array as Postgres reads it), and casts the scalar's
  text by the declared kind the way Postgres casts `#>>` output: integer
  kinds read integer text, float kinds finite text, numeric decimal text
  kept as text, boolean the Postgres spellings plus json booleans,
  temporal kinds ISO text that parses, handed back in the kind's canonical
  wire form (the text the door encodes a comparison value to, so the
  matcher's text equality is equality by value, as the cast's is on
  Postgres). Anything else, an absent path, a
  json null, and a non-scalar hit are UNKNOWN. A json output kind is
  refused at the builder (subtree extraction is a later slice).
- **The derived ref.** `ColumnRef` is now a base block plus a shared
  `RefOperators<V>` block, and `DerivedRef<V>` is that same operator
  block over `V | null` with `derivedSym` required where `ColumnRef`
  forbids it, so a derived ref offers the column's operators (values
  encode at the door through the output column; gt/lt/like/isNull follow
  the output kind) without being a `ColumnRef`: it is never a `RefOf`
  value, never satisfies `OrderedColumnRef`, `SomeColumnRef`, or
  `ColumnPick`, and the five `order` picks (relation, projected, and the
  static `Model.order`, which also gained the `nulls` option it had
  missed) accept `SomeOrderableDerivedRef`. Building it as `ColumnRef &
  marker` with an exclusion folded into `RefOf` was tried first and
  broke the served aggregate overloads; the block form does not. At
  runtime the ref carries `operandSym` and never `columnSym`, so the
  existing pick refusals name it, and `outerRef` refuses it as a value
  by name. The column ref's operator object moved into `operatorsFor`,
  which both refs share.
- **Typed paths.** The value type is indexed (`JsonKey`, `JsonAt`, four
  depths, each with an explicit-output-column twin); the runtime resolves
  the output column through `Column.jsonFieldAt` (the schema AST through
  structs, arrays, nullable and optional unions, suspend). A freeform
  column (`IsFreeformJson`) takes untyped steps and requires the output
  column last. Refusals, each naming column and path: a struct or array
  field (a subtree), no kind at the field, nothing declared at the path,
  an explicit kind disagreeing with the field, an empty path.
- **The custom conditions** (boolean derivations since 2026-12-22, see
  the amendment under grain 2; `Json.has(r.data, { key })` now takes a
  ref). `Json.contains` and `Json.has`, built in
  the `Condition.custom` shape inside `Json.ts` (Condition.ts imports
  the model layer, which imports Json). `matches` mirrors jsonb: the
  quirk table in `containsValue` (recursive object subset; array every-
  in-some, order-free, duplicates collapsing, a nested array never
  supplying a top-level element; a primitive needle in a top-level array
  only) and `has` (object key, string array element, the string scalar
  itself), verified row by row against PGlite with no case moved. The
  needle type is `JsonNeedle<T>` (a deep subset, or one primitive element
  of an array-shaped column: the top-level quirk admitted by the type and
  nothing more, since jsonb does not read an object or array element as
  contained, PGlite confirms) and encodes through the json column's
  `orm/encodeSubset` annotation (`Info.encodeSubset`: declared Temporal
  nodes to text, then canonical), since a subset cannot pass the schema's
  own encode; the one-element form walks the array node's element, so a
  declared temporal element converts like a wrapped one.
- **The bindings.** `coreJson(dialect)`, the `orm.json` default plugin
  beside `orm.derivations`: on Postgres, `at` is `(col #>> array[...]::
  text[])::<type>` through the adapter's first kind-to-type table
  (`postgresTypes`), `contains` is `@> $1::jsonb`, `has` is `? $1`. The
  other dialects carry no bindings and refuse by name at statement entry;
  a consumer dropping the default set gets the same refusal. `filter` and
  `filterAs` qualify the column these two carry in their args (since
  2026-10-11 through the general `columns` facet every custom condition
  may declare, no longer a by-name special case), so a composed json
  predicate survives a join and an alias like any column condition.
- **Pinned divergence.** Text the cast cannot read raises on Postgres
  for the whole statement and is UNKNOWN per row in the matcher
  (derived-values.md "Dialect notes"); a non-scalar hit under a text kind
  is UNKNOWN in the matcher where Postgres would hand back the json text.
- **Review (2026-10-11).** Three defects fixed test-first: the needle type
  admitted an object element on an array-shaped column (narrowed to
  primitives, and a declared temporal element now converts); the temporal
  cast returned the stored spelling rather than the canonical form, so
  matcher `eq` on an `at` ref diverged from Postgres for offset-form text;
  `contains` and `has` bound an unqualified column, so a composed filter
  over a join was ambiguous. Five minors fixed the same day, each with a
  failing test first: the matcher reads a json number by its SOURCE text
  as jsonb renders it (`1.0` stays `1.0`, so integer refuses it and text
  reads it; an exponent form prints as numeric does, `1e2` as `100`, `1e-2`
  as `0.01`, `1.50e1` as `15.0`; a zero drops its sign), through
  JSON.parse's reviver source text on Node 21 and later (older runtimes
  render as JavaScript does), verified row by row against PGlite; the new
  `Decimal` module (`src/query/Decimal.ts`: parse, render, normalize,
  compare) gives `Column.compare` a `numeric` arm, so a numeric output
  orders as a number on both executors, which closes the same gap for
  `Column.Numeric` columns; `Reflect.columnsByName` memoizes on the global
  default layout and costs one config read per hit; the `contains` needle
  is parsed once per condition (a WeakMap on the args object); the array
  step rule is `Derived.arrayStep`, shared by the evaluator and
  `Column.jsonFieldAt`. Still UNKNOWN in the matcher: an integer beyond
  2^53 under an integer kind (the wire form is a number), which Postgres
  reads under `bigint`.

## As built, json is json (2026-10-12)

Built as revised. `Column.Json` walks its schema's AST at construction
and refuses an `orm/kind` node anywhere; a node under `Schema.suspend` is
out of reach there and is caught by the scan on the first value.
`temporalsToText`, the per-path admission, `Json.canonical`'s
`temporalAsText` option, `DeepUntagged`, and the explicit-column `at`
overloads are deleted. The decoded type is `JsonValue<S> & { readonly
[jsonSchemaKey]?: S }` under the brand; `Column.JsonSchemaOf<V>` reads it
and `Column.Untagged` strips it (the intersection-splitting trick
`Brand.Unbranded` uses does not factor an optional key out, so the strip
reads the schema off the phantom and yields its type minus null, exact
for a literal union or a tuple too).
`src/model/JsonShape.ts` holds `Keys`, `NodeAt`, `Leaf`, `Subset`,
`Needle`, `IsFreeform`, and `IsCodec`, dispatching on `S["ast"]` with a
codec (`decodeTo`) tested first since its `ast` is its target's, an
`optionalKey` or `mutableKey` wrapper read through (`Schema.optional` is
`optionalKey(UndefinedOr(S))`, so a path ref's value type excludes null
and undefined, the ref being nullable on its own), and `Schema.Literals`
read as the primitive its members share. `Column.jsonSchema` reads the
declared schema through `Nullable`; `Column.jsonFieldAt` is the runtime
twin, returning the leaf node with its wire kind, `"subtree"`,
`"freeform"`, or nothing, following a codec's last encoding link to
classify by the encoded side and never stepping into a codec. The
derivation's output for a path is the leaf schema annotated with that
kind and the leaf's own encode, so values encode through the codec at
the door and results decode back through it. `encodeSubset` recurses and
encodes leaves through `Schema.make(node)`, a codec node whole, and
passes a value under a freeform node straight to the scan so the refusal
names the path. `idKind` gained `"bigint"`, `refValue` writes a bigint id
as a JSON string, and `convertId` runs under both single-column layouts.
Tests that cast a freeform path through an explicit column moved to the
plain form `Json.at.output(Column.X)(ref, { path })`. One gap met on the
way, not of this slice but closed the same day: `find` was typed `number
| string`, so a bigint id could not go through it; it now takes the
model's own id type (`IdOf<Inst>`, tags and brands stripped), on the
static and the relation forms, so a bigint id takes a bigint and a
string id a string.

The independent review (high effort) found six defects, each fixed with
a failing test first: the leaf at a path was the FIRST value member of a
union, so a literal union encoded only its first literal (now a union of
exactly the value members, every literal encodes and decodes); the
needle encoder picked a union member by shape and refused a primitive
matching a later member (a primitive now encodes through the whole
union); the runtime walkers tested `types` before `encoding`, so a codec
whose target is a union was walked as a union against `IsCodec` (one
shared `descend`/`leafOf`/`valueMembers` reading, codec first, in every
walker); freeform was structural by type and identity at runtime, so an
annotated `Schema.Json`, `Schema.Unknown`, or `Schema.Any` compiled and
then threw (runtime now reads the declaration's parser identity and the
two keywords); the strip widened a literal union to `string` and a tuple
to an array; and `convertId` for a bigint target accepted a JSON number
beyond 2^53 that `JSON.parse` had already rounded and raised a raw
`SyntaxError` for a non-integer (both refused by name now). One plan
deviation restored: the columns layout keeps its native id, `convertId`
runs under the two single-column layouts only. Both minors fixed the
same day: `find` takes the model's id type (above), and the encoders are
built once per node (a WeakMap of leaf encoders for the needle,
`Column.jsonFieldAt` memoized per column and path so its leaf node is
one object, and the path output column memoized on that node).

## As built, slice 3 (2026-10-12)

Grain 3 as designed, revised 2026-10-12. `toJSON` is a prototype method
on every `Model.define(...).base()` class, so the protocol and an explicit
call agree; it runs `Serialize.record` (`src/model/Serialize.ts`): own
columns by property name, then every preload branch whose stored DNF is
`"all"`, the same test `resolveServed` applies to a bare access, with
arrays mapped, a singular record recursed, and an absent singular `null`.
No visited set (records install no back-references; a two-way include is
pinned finite). The walk reads live state, so a record widened through
`include` serializes what it now holds. Aggregates never appear; an
aggregate-only branch has no key, a combined branch serializes its
records. An instance built outside a query serializes its column
properties as they are.

- **Values convert on the explicit call too.** A json column serializes
  through its schema's encode, so a codec field is its encoded form
  whichever door is used (json is json: the developer's codec decides the
  JSON form, through `Column.jsonEncoder`, built once per column); every
  other column converts its scalar to the JSON wire form, Temporal as ISO
  text and bigint as a string, with no value-shape walk, since a non-json
  column never holds a composite. The type is the schema's encoded
  side, exact, read off the schema phantom the json value type carries
  since "json is json" (the spec's "Typed output" bullet, as revised
  2026-10-12). A json value mutated in memory until it no longer
  satisfies its schema makes `toJSON` throw the schema's encode error,
  naming the field: the schema is the authority, and refusing beats
  emitting data it would reject.
- **Kind brands are stripped and identity tags kept** (`Column.Unkinded`,
  what `ids()` yields): a serialized user id is still a `User.id`, and a
  branded number flows into any `number` position without a cast. A
  bigint or Temporal id becomes a string that keeps the same tag. The
  one cost is that a hand-built `Model.Serialized<User>` literal needs a
  cast for the tag.
- **A key is a column or a loaded branch, nothing else.** The typed twin
  keeps a key when its value carries a kind brand (the test the refs use
  to tell a column from a plain value) or is a served association, so an
  instance field, a getter, or a method the walk never emits has no key
  either. A branch member serializes through its own `toJSON` when it has
  one: a per-model override is not the convention, but the protocol would
  honor it at the top level, so the walk honors it at every level.
- **Association getters are non-enumerable** now. Before this slice,
  `JSON.stringify(record)` leaked every association key as `{}` (the
  handle getters inherited `enumerable` from the class field they
  replace) and `Object.keys` and spread saw handles; both end here.
- **The typed twin** `Serialized<Inst, I>` (`Model.Serialized`) maps
  `keyof Inst`: a column through `SerializedValue`, an association key
  present iff the include value is a full-set record load (absent, a
  scope expression, a scoped entry, and an aggregate-only value are not;
  an array value normalizes first and a combined records-plus-aggregate
  value reads its record part), recursing with the branch's children;
  methods, `include`, and handle verbs are absent. `RecordType` carries
  `toJSON(): Serialized<Inst, I>` beside `include`: the record's declared
  type is built from the columns, not from the runtime class, so the
  prototype method is typed there and nowhere else. A variable's
  serialized type follows the demand it was loaded with; widening the
  same record object through `include` is visible at runtime and on the
  widened variable, not on the original binding.
- **The floor, not the convention.** Application payloads are explicit
  serializers over `Preload.Resolved`; a serializer cannot be a model
  method (a method demanding its own class's loadedness hits TS7022), and
  a per-model `toJSON` override would collide with the typed one on
  `RecordType`. The built-in exists so a record meeting `JSON.stringify`
  without a serializer (`res.json`, logging, snapshots, cache payloads,
  `structuredClone`) is safe, loaded-only, and typed, and so a serializer
  can start from `toJSON()`'s plain data. It exposes every column, which
  is the usual reason to write a serializer; per-column redaction remains
  the follow-up.

## Deliberately not doing

- **No Postgres-array column type**, its own gap. The first cut's
  interlock with an array-equality fiat is gone with the fiat: an array
  column would declare its own encoder.
- **No two-sentinel null** (`DbNull`/`JsonNull`); top-level json null is
  excluded instead.
- **No partial-update / json-patch write ops**: `updateAll` sets whole
  column values; JSON-path writes are a different feature with a
  two-phase-parity problem, and writes broadly are gaps.md §1. In-place
  mutation dirty-tracking of json values is likewise the writes design's
  problem.
- **No unchecked form.** Dropped 2026-10-10 with the phantom; see "One
  constructor, a schema always".
- **No byte-comparison mode in the matcher.** An undeclared byte dialect
  is refused rather than mirrored: a second equality mode would make
  "equal" mean something different per dialect, and the declaration
  costs a SQLite developer one line.
- **No `Column.Store`-style accessor generation** (AR `store`); column
  properties are already typed.

## Sequencing & testing obligations

Order, as slices (settled 2026-10-10): slice 1 is grain 1 alone (the
kind, the `Json` namespace and wire form, the driver config, decode, the
brand and operator surface, `jsonEquality` with its gate and
`canonicalJson`, the null flag, the polymorphic column,
`ColumnCompatible`), roughly the size derived-values slice 1 was. Slice 2
is grain 2 (`at` on the two built positions, then `contains`/`has`
definitions and bindings, then builder sugar; `at` in group, scalar,
chained, and projection positions rides derived-values adoption steps 3
to 5 as they land). Between slices 2 and 3 sits the "json is json"
revision of 2026-10-12 (built the same day), which slice 3 reads: its
typed output is the schema's encoded side. Slice 3 is grain 3. Derived-values slice 1 is
built, so nothing in grain 2 waits on it; custom-columns.md is unblocked
(re-evaluated 2026-10-12: a custom column is a codec piped onto a base
column, and its json bases follow the json-is-json rule, plain schema
nodes with no column constructors inside json). The MySQL and SQLite
bindings for `at`, `has`, and a compiled `contains` needle are unbuilt
work under this design, not a capability limit (custom-columns.md
"Dialect notes" records the per-dialect spellings). One fact the slice 1 plan must probe rather than assume:
whether the installed effect's `Schema.Struct` decode preserves unknown
keys by default; the validated form commits to preserving, so the task
that builds it starts with that check.

- **Wire form, matcher against PGlite**: object, array, string, number,
  boolean, and nested values round-trip through text parsers; a parsed
  object reaching decode is refused; a top-level json `null` is refused
  with the column named, and reads as JS `null` under
  `Column.jsonNullAsNull` (the pipe refused at the pipe, naming the
  requirement, on a non-nullable column and on a non-json column);
  `eq`/`neq`/`in` with every shape bind raw and match; key order and
  whitespace differences compare equal on Postgres and in the matcher;
  `updateAll` writes canonical text.
- **Refusals**: `undefined`, `NaN`, `bigint`, a `toJSON` carrier, and a
  Temporal value inside a `Column.Json(Schema.Json)` condition value,
  each with the path named; a codec field inside a struct schema encoded
  at the door and matched, a column constructor inside a json schema
  refused at construction; `json`-dbType equality failing with the database's own error.
- **Equality capability**: `jsonEquality` typed `true` for a
  Postgres-registered adapter, `false` for an undeclared SQLite one with
  `eq`/`neq`/`in`/`groupBy`/`distinct` on a json column a compile error
  (the `tests/registry/dialect-durations` pattern, one isolated program
  per registration), and `true` again for SQLite with `canonicalJson:
  true` declared; `isNull` unaffected either way, and the gate reaching
  a json column through a singular association path like the duration
  gate does.
- **The operator surface**: `eq`/`neq`/`in`/`isNull` offered and `like`,
  `gt`, `order` refused at the type level for a json column of every
  schema, including `Column.Json(Schema.String)`; `Column.info().tags`
  excludes the brand.
- **Polymorphic json layout**: lookup and preload serving under text
  parsers, the matcher parsing the implicit column by kind; the load
  refused on an undeclared SQLite adapter and offered with
  `canonicalJson`.
- **`at` at the leaf**, per the derived-values contract (the composition
  suite there already covers a derivation over a column, a scalar, and
  another derivation): object and array paths, absent path, json null at
  the path, non-scalar hit, the leaf's encoded JSON primitive deciding
  the kind (text, float64, boolean) with a codec leaf encoding its value
  at the door, the input-kind refusal on a non-json column, the subtree
  and missing-path refusals at both levels, `order` by a path with the
  `nulls` flag on PGlite and the matcher, and the JSON round trip of a
  node evaluating through the built-in table.
- **Parity matrix for the custom conditions**: the `@>` quirk table
  verbatim (scalar-in-array at top level true, nested false; duplicate
  collapse; empty object/array needles); null-vs-absent, `at` against
  `has`; the cast-raises divergence pinned where derived-values.md
  pins it.
- **Custom-condition plumbing pins**: registry-free typing, unmounted
  binding refusal on a bindings-less adapter, default-set mounting and
  the function-form drop losing predicates.
- **`toJSON` pins**: loaded-only with adapter call-count assertions,
  scoped-vs-bare-vs-full matrix mirroring the serving rules,
  key-absent-vs-empty-array, Temporal ISO and bigint-to-string
  round-trip, a json column through its schema's encode (a codec field
  as its encoded form on the explicit call), non-enumerable association
  getters, type-level `Serialized` assertions (unloaded branch key
  absent, `@ts-expect-error` on access, the encoded side exact).
