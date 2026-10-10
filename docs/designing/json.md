# JSON: the column, the predicates, the serializer (plan)

Status: DESIGN, not implemented. Date: 2026-07-11, revised 2026-10-09.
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
null against SQL NULL, the phantom constraint rejecting its own example,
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
  parity by construction. Grain 2's `contains` and `hasKey` are their
  first in-core consumers.
- **Derived values** ([derived-values.md](derived-values.md)) give the IR
  an operand tree. Grain 2's path comparison rides it; see that grain.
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
  data: Column.Json<{ tags: string[]; weight?: number }>(),
  blob: Column.Json(),                    // Json.Value, the honest default
  settings: Column.Json(SettingsSchema),  // validated decode
}).base() {}
```

### Three forms, one kind

- **Bare** `Column.Json()` types as `Json.Value`, the recursive
  `string | number | boolean | null | readonly Json.Value[] |
  { [key: string]: Json.Value }` (a `Json` namespace type this grain
  adds), minus `null` at the top level (see "Null").
- **Phantom** `Column.Json<T>()` trusts the decoded value as `T`,
  documented as a claim the database keeps honest, not a check. `T` is
  arbitrary: this is a general-purpose ORM and applications already hold
  json columns of every shape, so restricting `T` to objects would refuse
  real schemas. The constraint is a structural check over `T`'s declared
  keys that admits interfaces and optional properties and refuses
  functions, class instances, and `bigint`. It is not `T extends
  Json.Value`: that rejects interfaces (no implicit index signature) and
  rejects `weight?: number` (its type is `number | undefined`), which is
  to say it rejects the example above.
- **Validated** `Column.Json(schema)` decodes the parsed text through the
  given effect Schema, failures surfacing like any column decode failure,
  and encodes condition values and record values back through it. This
  form is load-bearing for custom columns with struct bases
  ([custom-columns.md](custom-columns.md)). Unknown keys are preserved,
  not stripped, so a decoded value still equals its stored row; a schema
  that wants to refuse them says so itself.

All three carry `kind: "json"`, a new member of `Column.Kind`. The dialect
maps it (Postgres `jsonb`, MySQL `JSON`, SQLite `TEXT`); core never names
a physical type. `Column.dbType("json")` remains the Postgres override for
insert-preserving storage, with the documented cost that Postgres defines
no `=` for `json`, so equality on such a column fails with the database's
own error. The ORM's json semantics are jsonb semantics; `json` storage is
a storage choice.

### Null

Top-level `null` is excluded from every form's value type. `Json.Value`
keeps `null` in nested positions, where it is an ordinary json value.
`Column.Nullable(Column.Json())` means SQL NULL and nothing else. A stored
top-level json `null` is refused at decode with a message naming the
column.

The reason is parity: a jsonb `null` and a SQL NULL both decode to JS
`null`, so with both admitted, `isNull()` would match the json null in the
matcher and miss it in SQL, and the type `Json.Value | null` would not
even show the collapse. Excluding it is the "refuse when undeclared"
answer; a two-sentinel design (Prisma's `DbNull`/`JsonNull`) was
considered and declined as machinery for a value that is a poor schema
choice anyway.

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
with the path named (`data.meta.at: Temporal values are not JSON; store
ISO text explicitly`), anything `JSON.stringify` would silently alter or
reject: `undefined` properties (dropped), `NaN` and `Infinity` (become
`null`), `bigint` (throws), functions and symbols, class instances, and
any value carrying its own `toJSON`. Values are condition-sized, so the
scan is cheap. The `undefined` case is a live parity break today: the
matcher's `jsonEqual` counts an `undefined`-valued key, so `{ a:
undefined }` is unequal to `{}` in memory while SQL compares the
stringified `{}` as equal.

The validated form does not run the scan. Its schema already says what
each node is, and condition values encode through the schema, so a node
declared as `Column.Instant` legitimately carries an instance that
stringifies as ISO text by the Temporal specification's own `toJSON`,
which is its canonical form. Rows arrive as text, so the matcher's
parse-and-compare sees ISO text on both sides and equality holds by
construction, including durations by written form, the same rule the
top-level `Column.Duration` has. This replaces an earlier plan to refuse
temporal nodes inside validated schemas at define time; pin it in tests
rather than reason about it. The phantom form still refuses Temporal
values through its structural check, since nothing declares them there.

Interlock with [custom-columns.md](custom-columns.md): a custom column's
value is a class instance until it is encoded, so its encoder runs before
this scan or `where({ price: money })` is refused by the wrong guard.

### The operator surface

A json column ref offers `eq`, `neq`, `in`, `isNull`, and grain 2's
predicates, and nothing else: jsonb's btree ordering exists but means
nothing anyone intends, `like` on jsonb is a database error, and offering
either would demand matcher parity for semantics nobody wants.

`ColumnRef<V>` picks operators from `V`, which cannot distinguish
`Column.Json<string>()` from a text column. So the json column's value
type carries a reserved column brand, the identity-tag mechanism, which
`Column.Untagged` already strips at every value position so plain values
flow in unchanged, and `ColumnRef` tests the brand before its string and
number arms. `Column.info` filters reserved `orm/` brands out of `.tags`,
the same edit custom-columns.md plans for its orderability brand. This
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
`DialectCapabilities<D>` gains `semanticJsonEquality` (name open): `true`
by dialect for Postgres and MySQL, `false` by dialect for SQLite, and
`true` on any dialect when the developer declares `canonicalJson: true`
on the adapter, the statement "every json value in this database is
canonical text". The ORM's own writes always are (the encoder sorts
keys on every dialect; Postgres and MySQL renormalize anyway, so it costs
nothing there), and the declaration extends that guarantee to rows
written outside the ORM, which only the developer can know. Like
`dialect`, it is declared, never sniffed, and it reaches the type level
the same way `orderableDurations` does: the registry augmentation names
it (`KyselyAdapter<Database, "sqlite", { canonicalJson: true }>`, shape
open), and `Relation` reads the capability program-wide off
`Orm.DefaultAdapter`.

What the capability gates. When it is `true`, whole-value `eq`, `neq`,
`in`, `groupBy`, and `distinct` on a json column are offered, and the
matcher has exactly one mode: parse both sides and compare with
`jsonEqual`. The database agrees by normalization (Postgres, MySQL) or
by canonical bytes (a declared SQLite), so parity is exact and the
matcher never needs a byte mode. When it is `false`, those five
surfaces are refused at the type level, through the same required-marker
mechanism `unorderableSym` uses for durations, and core refuses up front
at execution for hand-built IR, since capabilities are gates. `isNull`
and grain 2's predicates stay available: path extraction compares
scalars, not documents, and `contains`/`hasKey` are bound per dialect on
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

## Grain 2: predicates inside the value

*Narrowed 2026-08-01 by [derived-values.md](derived-values.md). Once the
IR can name a derived value, `orm.json.at` stops being a custom condition
and becomes an ordinary condition over
`{ operand: { derived: { of: { column }, name: "orm.json.at", args, kind } } }`
using the existing op set, with parity from the derivation's own
evaluator instead of a
per-definition `matches`. Route 3 is not bypassed, it is doubled down on:
`orm.json.at` ships as a core-defined derivation whose kysely binding
rides the same default plugin set, so the mounting story here is
unchanged and core now uses that path for its own vocabulary. Only
`contains` and `hasKey` remain custom conditions, which is the right
outcome: `@>` and `?` carry Postgres-specific quirks worth pinning in a
definition. The quirk test matrix is unchanged.*

Three routes were considered:

1. **Core IR ops** (`jsonAt` as a new `Query.Op` arm): every adapter
   inherits an obligation, the closed op set opens, and the matcher needs
   path semantics in core. Heaviest; justified only if json predicates
   were universal table stakes. Declined.
2. **App-side custom conditions**, possible today with zero core work
   (`Condition.custom("app.jsonAt")` plus a kysely binding and
   `matches`). That existing door is the null alternative every addition
   below must beat.
3. **Core-defined custom conditions, adapter-default bindings**: core
   ships the dialect-independent halves; the kysely adapter mounts its
   bindings in its default plugin set. Chosen.

Route 3 is route 2 with the work done once, in the right place, and the
first real consumer of both recent mechanisms: the definitions prove out
`Condition.custom` as core's own graduation path (the IR stays `{ custom:
"orm.json.contains", args }`, plain JSON, portable, refused loudly by
adapters without bindings), and the kysely bindings prove out the default
plugin set. A consumer using the `plugins` option's array form keeps them
for free; one taking the function form and dropping defaults loses json
predicates, its stated responsibility. Matcher parity rides each
definition's `matches`; derived preload serving works with no
registration, per the custom-conditions contract.

The predicate set, smallest honest grain first:

- **`orm.json.at`**, a derivation: path extraction plus the cast the kind
  names, then the ordinary op set. `at` yields a `ColumnRef` of the
  declared kind, so `eq`, `in`, `gt`, `like` on a text kind, and
  `isNull` all fall out, and `order`, `groupBy`, and `select` take the
  same ref. The evaluator walks the decoded value by path and yields
  UNKNOWN (`undefined`) when the path is absent or hits a non-scalar,
  mirroring SQL's NULL propagation; `isNull` therefore means absent or
  json-null, and the doc says so. One failure mode to pin: Postgres
  evaluates `(data->>'weight')::int` for every scanned row, so a single
  row holding non-numeric text at that path raises for the whole
  statement, including rows other predicates would have excluded, while
  the matcher yields UNKNOWN for that row alone. Known divergence, not a
  bug.
- **`orm.json.contains`**, jsonb `@>`. The `matches` implementation must
  mirror Postgres exactly, quirks included: object containment is
  recursive subset; array containment is "every element of the needle is
  contained in some element of the haystack" (order-free, duplicates
  collapse); and the top-level special case, a scalar needle contained in
  a top-level array that includes it (`[1,2] @> 1` is true), exists at
  the top level only, not in nested positions. This quirk table is the
  test matrix, run against real Postgres (the PGlite integration suite)
  and the matcher side by side.
- **`orm.json.hasKey`**, jsonb `?` (key present on an object, element
  present in a text array). Included because `at` cannot distinguish
  absent from null and `contains` cannot ask about keys with unknown
  values; those three cover the questions the field asks (Prisma's
  `path`/`equals`/`string_contains` set, AR's store accessors, Drizzle's
  raw `@>` usage all reduce to them).

**Dialects.** `at` lowers on all three (`->>`, `->>'$.path'`,
`json_extract`), see derived-values.md for the cast difference. The two
custom conditions are bound per dialect in the default plugin set.
`contains` semantics are Postgres's: MySQL's `JSON_CONTAINS` applies the
scalar-in-array rule at every depth rather than only at the top level, so
the MySQL binding either emulates jsonb (a `CASE` over `JSON_TYPE`) or
is not shipped, in which case the condition is refused by name; SQLite
has no containment at all and refuses by name. Which the MySQL binding
does is decided when a MySQL adapter exists; the definition's `matches`
is jsonb semantics either way.

**Builder sugar** rides the json column ref: `SomeModel.cols.data.at("tags",
0).eq("a")`, `.contains({ weight: 3 })`, `.hasKey("tags")`. Scopes read as
first-class predicates while the wire stays plain JSON.

**Typed paths.** The first cut deferred them as "template-literal
recursion over an arbitrary user type", which was the wrong cost model.
A variadic tuple signature (`at<K1 extends keyof T, K2 extends
keyof T[K1]>(k1, k2)`) is bounded by arity, the standard typing of a
`get` helper, and gives the phantom form typed paths and a typed value
cheaply. The validated form indexes its struct schema, which also
supplies the kind at the path so the explicit kind argument disappears
there (derived-values.md). The bare form keeps untyped `string | number`
elements.

Not in the set: `contains` and `hasKey` at a path (`data->'meta' @> ...`;
layers on as a path argument to the same two conditions once wanted),
`->`-style subtree extraction into results (output territory, a
[projection](../implemented/projection.md) entry or an
[annotation](annotations.md), reachable later as an `at` with kind
`"json"`), json aggregation, path wildcards (`jsonpath`/`@?`, a future
custom condition), and index/DDL advice (tooling's problem).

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
  decoded type, loaded branch keys recursively serialized, everything
  else absent. A custom column value serializes as its encoded form once
  those exist. This is the payoff gaps.md anticipated: serializer output
  that cannot mention an unloaded branch, checked.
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
- **No validation by default** on bare/phantom `Column.Json`; the
  validated form is one argument away and the cost stays visible.
- **No byte-comparison mode in the matcher.** An undeclared byte dialect
  is refused rather than mirrored: a second equality mode would make
  "equal" mean something different per dialect, and the declaration
  costs a SQLite developer one line.
- **No `Column.Store`-style accessor generation** (AR `store`); column
  properties are already typed.

## Sequencing & testing obligations

Order: grain 1 (the kind, the wire form, the driver config, the brand,
the capability) → grain 2 (`contains`/`hasKey` definitions, then `at`
once derived-values.md adoption step 1 lands, then builder sugar) →
grain 3 (independent; could land first, but its typed output is worth
more once json columns are typed). custom-columns.md waits on grain 1's
validated form.

- **Wire form, matcher against PGlite**: object, array, string, number,
  boolean, and nested values round-trip through text parsers; a parsed
  object reaching decode is refused; a top-level json `null` is refused;
  `eq`/`neq`/`in` with every shape bind raw and match; key order and
  whitespace differences compare equal on Postgres and in the matcher;
  `updateAll` writes canonical text.
- **Refusals**: `undefined`, `NaN`, `bigint`, a `toJSON` carrier, and a
  Temporal value inside a bare or phantom condition value, each with the
  path named; a Temporal node inside a validated schema accepted and
  matched; `json`-dbType equality failing with the database's own error.
- **Equality capability**: `semanticJsonEquality` typed `true` for a
  Postgres-registered adapter, `false` for an undeclared SQLite one with
  `eq`/`neq`/`in`/`groupBy`/`distinct` on a json column a compile error
  (the `tests/registry/dialect-durations` pattern), and `true` again
  for SQLite with `canonicalJson: true` declared; the runtime gate
  refusing hand-built IR up front; `isNull` and path predicates
  unaffected either way.
- **The operator surface**: `eq`/`neq`/`in`/`isNull` offered and `like`,
  `gt`, `order` refused at the type level for a json column of every
  phantom shape, including `Column.Json<string>()`; `Column.info().tags`
  excludes the brand.
- **Polymorphic json layout**: lookup and preload serving under text
  parsers, the matcher parsing the implicit column by kind.
- **Parity matrix per predicate**: the `@>` quirk table verbatim
  (scalar-in-array at top level true, nested false; duplicate collapse;
  empty object/array needles); `at` with absent path, non-scalar hit,
  null-vs-absent against `hasKey`; the cast-raises divergence pinned.
- **Custom-condition plumbing pins**: registry-free typing, unmounted
  binding refusal on a bindings-less adapter, default-set mounting and
  the function-form drop losing predicates.
- **`toJSON` pins**: loaded-only with adapter call-count assertions,
  scoped-vs-bare-vs-full matrix mirroring the serving rules,
  key-absent-vs-empty-array, Temporal ISO and bigint-to-string
  round-trip, type-level `Serialized` assertions (unloaded branch key
  absent, `@ts-expect-error` on access).
