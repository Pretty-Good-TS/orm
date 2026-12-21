# Array columns: `Column.Array`, its predicates, `pluck` per record and per group, grouping by element

Status: **DESIGN**, not implemented. Date: 2026-12-21, revised the same
day after a design review (session b4eaab82, "Record 1" and section F)
and Patrick's rulings and rules for deciding without him. Three slices,
each adoptable and testable alone. Fills the "array-column ops" part of
"Operator breadth" in [gaps.md](../gaps.md) §4, and is the Postgres
design record that the ticket "Array columns on MySQL and SQLite,
emulated over a JSON column" (same section) depends on. What the design
leaves out is ticketed one item per entry under "Array columns: left
out by the design" in gaps.md §4. The first consumer is crux-warden,
whose schema has three array columns
(`bookable_templates.accepted_payment_methods`,
`membership_plans.accepted_payment_methods`,
`customer_groups.dynamic_params`) and whose schedule endpoint needs
slice 1 only.

Examples use the generic cast: `SomeModel` (table `some_models`) with
array columns `tags` (`Column.Array(Column.String)`), `methods`
(`Column.Array(Column.Literal("card", "cash"))`), and `scores`
(`Column.Array(Column.Nullable(Column.Int32))`), and text columns
`primaryTag` and `kind`; `things` is a hasMany of `Thing` (columns
`name`, `label`, `createdAt`); `parent` is a belongsTo.

## Decided by Patrick (2026-12-21)

Scope, first round:

1. `Column.Array(element)`. The element is any scalar column, including
   `Column.Literal(...)` and custom columns. Nested arrays and json
   elements are refused. A null element is allowed only when the element
   column is declared nullable. The codec accepts a parsed array or
   Postgres' array text. Filters `eq`, `neq`, `has(element)`,
   `contains(list)`, `containedBy(list)`, `overlaps(list)`. Derived
   values `length()` and `at(index)`, zero-based. Ordering by a whole
   array is refused.
2. Element predicates with the association words `some`, `every`,
   `none`. `append`, `remove`, `concat` as derived values. An array
   aggregate at all three grains the ORM has (whole relation, per record,
   per group).
3. Grouping by element (for example, the number of rows per tag).

Left out: nested arrays, and arrays of foreign keys as associations.
Emulation on MySQL and SQLite is ticketed and is not designed here; this
design must not make it harder (see "The emulation ticket stays open").

Rulings after the review:

- **No new aggregate verb.** The existing `pluck` is extended to the
  per-record and per-group grains. It keeps NULLs, as `pluck` does. Its
  order argument has the shape `order()` takes, and distinct is spelled
  the way projection spells it.
- **`append`, `concat` and `remove` on a NULL array behave as Postgres
  does.** (Postgres treats a NULL array as empty for `array_append` and
  `array_cat`, and returns NULL from `array_remove`; see "Derived arrays".)
- **No new top-level exports.** The helpers live on `Column.Array`.
- **An unregistered program reads as capable**, as
  [typed-capabilities.md](typed-capabilities.md) proposes.
- **Every order entry carries explicit NULL placement**, and the record
  states a rule for text collation between SQL and the matcher.
- **Each arm a plugin could cure alone gets its own capability flag.**
- **Parent-column references inside element predicates, `having` over
  the aggregate, and derived arrays as group keys are built**, unless
  there is a real reason, which is then stated. (All three are built.)
- **Json `has`/`contains` through a path**: design the parity or ticket
  it with the reason. (Designed: "Json `has` and `contains` get the same
  reach".)
- **Slice 2 does not wait on computed values in writes**, except for the
  parts that truly need them.
- **The cases the review lists as unsettled are settled here**:
  criteria narrowing, run-time immutability, change detection,
  introspection, traits, driver `Date` arrays.

Patrick's rules for deciding without him: conventions must be
consistent, intuitive and what developers are used to; where the ORM's
internal rule and the database's behaviour disagree on something a
developer can call, the intuitive behaviour wins; a refusal is
acceptable only if it would not restrict someone in practice, and
everything left out gets its own entry in gaps.md; names follow the
ORM's existing vocabulary where a convention exists; any IR design that
is not clearly the best goes under "IR questions for Patrick" with the
alternative.

## What already exists (build on, don't rebuild)

- **The column codec primitive** ([custom-columns.md](../implemented/custom-columns.md)
  "One codec primitive"). A column is a `decodeTo` codec from a wire
  node to the decoded value, with an `orm/kind` annotation and an
  `orm/<kind>` brand on the value type. `Column.encode` is the schema's
  own encode. `Column.Array` is one more client of that primitive.
- **Wire forms are JSON** (custom-columns.md principle 4; `Wire.assert`
  in `src/query/Wire.ts`). A JS array of element wire forms is a JSON
  value, so an array's wire form needs no new rule.
- **Derived values** ([derived-values.md](../implemented/derived-values.md)).
  Every value position is an operand tree of unary derivations with
  literal arguments. A new operator is a definition (name, input kinds,
  evaluator, output column) plus a binding per adapter. A derived ref
  works in `where`, `order`, `groupBy` keys, aggregate picks, `having`
  (after this design), projection, and through a singular association
  path (pushed inside the scalar's select). Every array operator except
  the element predicates is a derivation.
- **Json's precedent for a non-scalar column** ([json.md](../implemented/json.md)):
  a column brand read by the ref surface, the operator block chosen per
  kind (`RefOperators` in `Relation.ts`), criteria `where({ col: [...] })`
  meaning one value, a capability gate that returns
  `Orm.TypeError<message>` from the operator, driver parsers configured
  so the column arrives as text.
- **Typed dialect capabilities** (`DialectCapabilities<D>` in
  `src/adapters/kysely.ts`; `CanOrderDurations` and `CanCompareJson` in
  `Relation.ts`), and the curing-plugin precedent: `compositeComparisons`
  is its own flag because `lower-composite-comparisons` cures that one
  arm.
- **Association `some`/`none`/`every`** (`ExistsRef` in `Relation.ts`).
  `every(X)` is `none(not X)`: vacuous truth over no rows, and a row
  where `X` is UNKNOWN does not witness against it. A filter may compare
  a target column to the enclosing builder's column (a correlated
  reference, one level out).
- **`pluck` and projection** ([projection.md](../implemented/projection.md)).
  `relation.pluck(pick)` returns one value per row, unwrapped, NULLs
  kept, in the relation's order. `distinct` is projection's word (the
  `distinct()` verb on the projected builder, the IR field
  `projection.distinct`).
- **The three aggregate grains** ([aggregation.md](../partially-implemented/aggregation.md),
  [scalar.md](../implemented/scalar.md),
  [aggregate-preloads.md](../implemented/aggregate-preloads.md),
  [annotations.md](../implemented/annotations.md)). One `Aggregate.Verb`
  union and one kind table serve the group statement (`keys: []` for the
  whole relation), the scalar subquery (per record: `where`, `order`,
  annotations, aggregate preloads, handle verbs), and the group statement
  with keys (per group).
- **Buckets ride the annotation arm** (annotations.md). `groupBy(...).all()`
  asks the database for each derived key beside each row and partitions
  client-side.
- **The matcher's override layer for database semantics** (the
  adapter's `matcher` extension; `Matcher.ts` says collations override
  text behaviour through it).

## First principles

1. **An array is a column with a kind, like every other column.** Its
   kind is the element's kind with `[]` after it (`"text[]"`), its wire
   form is a JS array of the element's wire forms, its codec is built by
   the shared primitive, and every seam (encode at the door, bind,
   decode, matcher comparison by kind, group-key interning, serialize,
   the trait requirement check, introspection) delegates to the element
   column. Nothing inspects a value to decide it is an array.
2. **Operators are definitions, not new IR arms, wherever the
   derivation contract can hold them.** Slice 1 adds no IR arm. Slice 2
   adds one condition arm (element existence) and extends `pluck` into
   the aggregate shapes; slice 3 adds one group-key arm. Each new arm
   exists because the derivation contract cannot express it, and each is
   its own union member so every exhaustive consumer fails to compile
   until it handles it.
3. **Parity is Postgres' semantics, pinned case by case.** Nulls inside
   arrays, empty arrays, duplicates, and NULL arrays behave differently
   per operator in Postgres. Every cited case was run against PGlite on
   2026-12-21 (see "Probes run"); the matcher mirrors each one, and the
   build pins each as a row of a parity matrix run on both executors.
   Where the matcher cannot reproduce the database (text collation), it
   reports the evaluation unsupported, so serving runs the query instead
   of answering differently.
4. **What a developer can call behaves as the database does.** Where
   the ORM's internal rule and Postgres disagree on something a person
   calls directly (`append` on a NULL array, the nullability of
   `length()`), the database's behaviour wins and the internal rule
   gains a declared exception, recorded where the rule lives.
5. **The capabilities say where arrays exist, one flag per curable
   arm.** Storage is a dialect fact (`arrayColumns`); the two arms a
   client-side plugin could compute alone have their own flags
   (`arrayAggregates`, `elementGroupKeys`).

## The field: names and semantics elsewhere

Checked against the current documentation on 2026-12-21 (Prisma v7
pages, Drizzle's operators page, Django 6.1 pages).

| Here | Prisma | Drizzle | Django | Postgres |
| --- | --- | --- | --- | --- |
| `eq(list)` | `equals` | `eq` | exact | `=` |
| `has(x)` | `has` | (none) | (use `contains=[x]`) | `@> ARRAY[x]` |
| `contains(list)` | `hasEvery` | `arrayContains` | `contains` | `@>` |
| `containedBy(list)` | (none) | `arrayContained` | `contained_by` | `<@` |
| `overlaps(list)` | `hasSome` | `arrayOverlaps` | `overlap` | `&&` |
| `length()` | (none) | (none) | `len` | `cardinality` |
| `at(i)`, zero-based | (none) | (none) | `tags__0`, zero-based | `col[i+1]` |
| `none()` (empty) | `isEmpty` | (none) | `len=0` | `cardinality = 0` |
| `append(x)` | `push` (update only) | (none) | (none) | `array_append` |
| `m.things.pluck(p)` | (none) | (none) | `ArrayAgg` | `array_agg` |

`has`, `contains`, `containedBy`, `overlaps` follow Postgres' operator
names (`@>` "contains", `<@` "is contained by", `&&` "overlaps"), which
Drizzle and Django chose too. `has` and `contains` are also json's words
for the same questions on a json array, so each word means one thing
across both column kinds; "Json `has` and `contains` get the same reach"
below gives them the same mechanism as well. Prisma's array filters
exclude NULL arrays from `NOT` and `isEmpty`; Django's index is
zero-based "to be consistent with Python"; Django's `ArrayAgg` keeps
NULLs and returns its `default` over zero rows.

## The capabilities

Three optional flags on `Adapter.capabilities`, absent reading false,
each named for the IR it lets the adapter execute:

| Flag | What it covers | Cure by plugin |
| --- | --- | --- |
| `arrayColumns` | binding, reading and storing array columns; the array derivations; the element-existence arm | none: every client-side plan for these changes which rows a `limit` returns or needs the storage itself |
| `arrayAggregates` | `pluck` as an aggregate (per record and per group) | a plugin computing the list from one extra fetch, ticketed |
| `elementGroupKeys` | the fan-out group key (grouping by element) | a plugin fanning out and aggregating in memory, ticketed |

- The kysely adapter computes all three from the dialect:
  `[D] extends ["postgres"] ? true : false` in `DialectCapabilities`,
  `dialect === "postgres"` at run time. FakeAdapter declares all three
  (its semantics are the matcher's).
- **The type level.** `Relation.ts` gains `CanUseArrays`,
  `CanAggregateArrays` and `CanGroupByElement`, read program-wide off
  `Orm.DefaultAdapter`. When the registered adapter's capabilities are
  a literal type without the flag, the surface the flag covers RETURNS
  `Orm.TypeError<message>` (the message names the flag and the cure:
  "register the kysely adapter on Postgres, or declare Column.Json with
  an array schema"); for `arrayColumns` that is every operator and
  derived value on an array ref and the array slot of a write payload,
  for `arrayAggregates` the `pluck` of a plural ref or a group builder,
  for `elementGroupKeys` `element()` in a group pick.
- **An unregistered program reads as capable** (typed-capabilities.md:
  "unregistered programs and non-literal capability types read as
  ENABLED"), because the run time refuses each case by name.
- **`Column.Array` itself is never gated.** Column declarations live in
  model modules that may be shared between programs, and `Column.ts`
  does not read the registry.
- **The run time.** `Lower.assertCapabilities` refuses, before any
  round trip, a statement carrying the element-existence arm without
  `arrayColumns`, a `pluck` aggregate without `arrayAggregates`, and an
  `element` group key without `elementGroupKeys`, each naming the flag.
  An array derivation with no mounted binding is refused at statement
  entry naming the derivation and its path (the derived-values rule).
  The kysely adapter refuses an array-valued parameter on MySQL and
  SQLite by name, which catches whole-array `eq` and every write.
- **Principle 3 of derived-values.md** says core's derivations work on
  every supported dialect. The array derivations are core and bound on
  Postgres only, the `orm.json.at` precedent and the same question the
  2026-11-14 ledger entry "`Derivation.startOf`, built and waiting on a
  ruling" asks. For arrays the column exists only where `arrayColumns`
  holds, so the derivations are bound wherever the column exists. This
  record reads principle 3 that way; the ruling on `startOf` should be
  made once for both (listed under "Decisions taken under Patrick's
  rules").

## Slice 1: the column, equality, the four containment filters, `length`, `at`

### The declaration

```ts
class Template extends Model.define("Template", "bookable_templates", {
  id: Column.Int32.pipe(Column.primaryKey),
  acceptedPaymentMethods: Column.Array(Column.Literal("card", "cash", "credits")),
  tags: Column.Array(Column.String).pipe(Column.defaultTo([])),
  scores: Column.Array(Column.Nullable(Column.Int32)),       // null elements allowed
  aliases: Column.Nullable(Column.Array(Column.String)),     // the column may be NULL
  prices: Column.Array(Cents),                                // a custom column element
}).base() {}

template.acceptedPaymentMethods; // readonly ("card" | "cash" | "credits")[]
template.scores;                 // readonly (number | null)[]
template.aliases;                // readonly string[] | null
template.prices;                 // readonly Money[]
```

- **One constructor.** `Column.Array(element)` takes a column schema.
  The element supplies the kind; the array's kind is that kind followed
  by `[]`. `Column.Kind` gains `` `${ScalarKind}[]` `` for the thirteen
  scalar kinds (every kind except `json`), so every `kind: Column.Kind`
  position stays a plain string on the wire.
- **The helpers live on the constructor**, as the review asked and
  Patrick ruled (no new top-level export): `Column.Array.has`,
  `Column.Array.contains`, `Column.Array.containedBy`,
  `Column.Array.overlaps`, `Column.Array.length`, `Column.Array.at`,
  `Column.Array.append`, `Column.Array.remove`, `Column.Array.concat`,
  `Column.Array.min`, `Column.Array.max`, `Column.Array.sum`,
  `Column.Array.avg` (the applicable definitions, what an adapter binds
  against and the plain door for the boolean value of a predicate), and
  `Column.Array.parse`/`Column.Array.format` (Postgres array text, for
  applications that read or write it outside the ORM). The parser lives
  in an internal module (`src/query/ArrayText.ts`, beside the internal
  `JsonText.ts`).
- **Refused at the declaration, at the type level and at run time,
  each naming the cure:** a nested array (`Column.Array(Column.Array(...))`),
  a json element ("declare `Column.Json` with an array schema"), and an
  element with no kind (an integer literal union, a bare
  `Schema.String`: "declare a kind", the cure json.md gives). Nested
  arrays and json elements are ticketed in gaps.md.
- **Nullability.** `Column.Nullable` on the element allows null
  elements; on the array, a NULL column. The two are independent.
- **The value type** is `ReadonlyArray<Untagged<E>>` with the
  `orm/<kind>[]` brand and an optional phantom carrying the element
  column's value type (the json schema phantom's mechanism), so the ref
  surface reads the element type from the type alone. `Column.Untagged`
  strips both at every value door, so a plain `["card"]` is accepted.
  Probed (see "Probes run").
- **Piped metadata composes unchanged**: `Column.dbType`, `Column.meta`,
  `Column.defaultTo([])`, `Column.generated`. `Column.declarationOrder`
  and `Column.sortKey` on the array are refused (ordering by a whole
  array is refused by decision, ticketed); on the element they mean what
  they mean on a scalar, and they apply to `at(i)`, the element
  predicates, and the element aggregates.

### Wire form, codec, driver, binding

- **Wire form.** A JS array of the element's wire forms, null for a
  null element: `["card", "cash"]`, `[1, null, 3]`,
  `["2026-01-02T03:04:05Z"]`.
- **Encode (the door).** `Column.encode` runs each element through the
  element column's encode. A null element in a column whose element is
  not nullable is a validation issue whose path names the index
  (`tags.2`), so a write fails with `Orm.ValidationFailed`.
- **Decode accepts both driver forms, which are disjoint.** A driver
  hands an array column back parsed (node-postgres and PGlite parse the
  array types they know) or as Postgres array text (both return text for
  an array of a type they do not know: an enum array came back as
  `"{card}"` from PGlite in the probe). The codec accepts a JS array or a
  string starting with `{`. This is not the sniffing json.md refused:
  there text was a member of the value domain; an array value is never a
  string.
- **The text parser** follows Postgres' output rules: `{}` is empty;
  elements are separated by `,`; an unquoted `NULL` (any case) is a null
  element and a quoted `"NULL"` is the text; inside quotes `\"` and `\\`
  are escapes; whitespace around unquoted elements is dropped. Refused
  by name: text with a dimension decoration (`[0:1]={1,2}`, an array
  whose lower bound is not 1) and a nested `{` (a multi-dimensional
  value, which Postgres does not prevent in a one-dimensional column).
  Each element text then becomes the form the element column's decoder
  already accepts from the driver for that type: integer and float kinds
  `Number(text)`, `int64` and `numeric` the text itself, `boolean` from
  `t`/`f`, `text` and the temporal kinds the text itself. Then each
  element decodes through the element column, so a `Literal` element
  outside its union or a custom column's failing `decode` is a decode
  issue naming the column and the index.
- **Driver `Date` arrays.** The probe showed PGlite parsing
  `timestamptz[]` and `date[]` into arrays of JS `Date`, which the
  element decoders refuse. Two cures, the two the ORM has for scalar
  temporal columns: `PGliteDialect` installs identity parsers for the
  array type OIDs 1115 (`timestamp[]`), 1185 (`timestamptz[]`), 1182
  (`date[]`), 1183 (`time[]`) and 1187 (`interval[]`) beside the four
  scalar temporal OIDs, so those columns arrive as array text; and the
  `translate-driver-dates` plugin, for a driver configured to mint
  `Date`s, converts each `Date` element of a temporal array column to
  ISO text with the zone logic it applies to a scalar column of the
  same kind. A `Date` anywhere else stays refused by the generic
  non-JSON refusal.
- **Binding on Postgres is array literal text, formatted by the ORM.**
  The probe showed PGlite binding a JS array for `text[]` and `int[]`
  but failing on an enum array ("malformed array literal"), while array
  text bound for every type tried. So the kysely adapter turns an
  array-valued parameter into array literal text (`Column.Array.format`:
  every element double-quoted with `"` and `\` escaped, a null element as
  unquoted `NULL`, `{}` for empty). Postgres infers the parameter's type
  from the other side of the operator (`col @> $1`, `col = $1`,
  `SET col = $1`), so the ORM never names the element's physical type and
  enum arrays work. Today `bindValue` is a module-level function in
  `src/adapters/kysely.ts` with no dialect; the build makes it a method
  of the adapter (or passes the dialect to it) at its call sites in
  `compile` (the value arm, the `in` list, the composite rows) and in
  the insert and update compilers.
- **Kysely schema compatibility.** `Naming.ColumnCompatible` gains an
  array arm: compatible with a database column typed `X[]` or
  `readonly X[]` where `X` is compatible with the element, or with
  `string`.
- **Serialization.** `toJSON` writes an array column as an array of the
  elements' serialized forms; `Model.Serialized` types it as
  `Serialized<E>[]`.
- **Run-time immutability.** The decoded array is frozen
  (`Object.freeze`). Records are shared per row object within one load,
  so an unfrozen array mutated through a cast would change every holder
  of the row; the type already says `readonly`. Json values decoded
  from a json column are not frozen today and have the same exposure;
  that is ticketed in gaps.md §6 rather than changed here.
- **Introspection.** `Model.columns(SomeModel)` reports an array column
  with `kind: "text[]"` and an `element` field holding the element
  column's own info (its kind, its literals for a `Literal` element, its
  `meta`), through `Column.info`, which gains `element` for array
  columns.
- **Traits.** A trait that requires an array column is checked by the
  existing value-type rule (kind brand plus decoded value): the host's
  column satisfies it only when its kind and decoded element type are
  the same (a `Literal` element must be the same union; element
  nullability must agree). Nothing changes in the trait machinery; the
  build pins it with a type test.
- **Change detection in writes.** None, as for every column:
  `record.update({ tags })` sends the value the caller set, and the
  hook context's `changes` holds every column the caller set, equal to
  the old value or not (writes.md: "there is no diff helper").
  `previous.tags` and `changes.tags` are both frozen arrays a hook can
  compare.

### Criteria and narrowing

- `where({ tags: ["a", "b"] })` is whole-array equality, one value, as
  for a json column; `in` over arrays is the ref form,
  `r.tags.in([["a"], ["b"]])`.
- **Narrowing.** Criteria equality narrows only literal-union columns,
  because only there does database equality match TypeScript's
  (implementation-plan.md, "Automatic narrowing only from the criteria
  shorthand"). An array of a literal-union element meets the same test:
  `where({ methods: ["card"] })` narrows `methods` to `readonly
  ["card"]` on the result records when the criteria value is inferred
  as a tuple of literals (the criteria type parameter is `const`). An
  array of any other element narrows nothing, as a text column does.
  The build's type probe checks that the `const` parameter infers the
  tuple; if it does not, no array narrows, which is ticketed rather than
  half-built.
- **Create defaults.** `SomeModel.where({ tags: ["a"] }).create({})`
  writes `tags: ["a"]`, as criteria equality supplies a default for
  every column.

### The operator surface

```ts
SomeModel.where((r) => r.tags.eq(["a", "b"]));      // element order matters; NULL elements equal each other
SomeModel.where((r) => r.tags.neq([]));
SomeModel.where((r) => r.tags.in([["a"], ["b"]]));

Template.where((t) => t.acceptedPaymentMethods.has("card"));
Template.where((t) => t.acceptedPaymentMethods.contains(["card", "cash"]));    // holds both
Template.where((t) => t.acceptedPaymentMethods.containedBy(["card", "cash"])); // holds nothing else
Template.where((t) => t.acceptedPaymentMethods.overlaps(["card", "credits"])); // holds either

SomeModel.where((r) => r.tags.length().gte(2));
SomeModel.where((r) => r.tags.at(0).eq("featured"));
SomeModel.order((r) => r.tags.length(), "desc");
SomeModel.order((r) => r.tags.at(0), "asc", { nulls: "last" });
SomeModel.select((r) => [r.id, r.tags.length(), r.tags.at(-1)]);
SomeModel.groupBy((r) => r.tags.length()).aggregate((g) => ({ n: g.count() }));

// the boolean value of a predicate, for select or a group key
SomeModel.select((r) => [r.id, Column.Array.has(r.tags, { value: "urgent" })]);

// through a singular association: the derivation is pushed inside the scalar
Booking.where((b) => b.template.acceptedPaymentMethods.has("card"));

// compile errors
SomeModel.order((r) => r.tags);                                // ordering by a whole array
Template.where((t) => t.acceptedPaymentMethods.has("cheque")); // not in the union
SomeModel.where((r) => r.scores.has(null));                    // a null needle never matches
SomeModel.max((r) => r.tags);                                  // min/max need an order
```

- **Equality family**: `eq`, `neq`, `in`, and `isNull`/`isNotNull` on a
  nullable array column. A ref of the same array type from the enclosing
  builder is accepted as for any column (a correlated comparison).
- **Containment**: `has(element)`, `contains(list)`, `containedBy(list)`,
  `overlaps(list)`. Each returns a where-expression; the boolean value
  itself (to select or group by) is the plain door,
  `Column.Array.has(ref, { value })`. The needle's element type excludes
  null: Postgres never matches a null in a needle (`@>` with
  `ARRAY[NULL]` is false, probe row 1), so a null needle is a compile
  error. "Holds a null element" is `r.scores.some((s) => s.isNull())`,
  so the refusal restricts nothing.
- **`length()`** yields a number ref, nullable only when the array is
  (see "Total derivations" below for the contract amendment).
- **`at(index)`** yields a ref over the element column, always nullable
  (out of range, or a null element). Zero-based: `at(0)` is the first
  element, as in JavaScript; a negative index counts from the end,
  `at(-1)` being the last element. The argument is a literal integer,
  unlike json's `at`, which takes a picker over the schema
  (`d.data.at((f) => f.tags[0])`): an array's elements have no keys to
  pick, so the index is the whole path.
- **Not offered**: `gt`/`gte`/`lt`/`lte`, `like`, ordering, and
  `sum`/`avg`/`min`/`max` picks over a whole array. The array ref carries
  `unorderableSym` and an `arrayRefSym` that keeps it out of the numeric
  and min/max picks. Element aggregates are slice 2's
  `r.scores.max()` and friends.
- **Grouping and `distinct` by a whole array value are offered**: they
  follow from equality; Postgres groups arrays by `=`, and the matcher's
  group keys intern an array as a tuple of element wire forms through the
  element column, so both executors bucket the same rows.

### Total derivations: a contract amendment

derived-values.md says a derived ref is "Nullable always", because an
absent json path or an `among` miss is NULL whatever the input. That is
wrong for a developer calling `r.tags.length()` on a non-nullable
column: Postgres' `cardinality` never returns NULL for a non-null array.
So a definition may declare itself **total** (its evaluator never
returns UNKNOWN for a non-null input), and a total derivation's ref is
nullable exactly when its input is. `has`, `contains`, `containedBy`,
`overlaps`, `length` are total; `at` and the element aggregates are not
(out of range, all-NULL elements). `append` and `concat` go further (see
"Derived arrays"). The flag is a property of the definition, so the IR
does not change and a rehydrated core node resolves it through the
built-in table. The build records the amendment in derived-values.md.

### IR

No new arm, no new op. Equality is the existing operand arm with an
array value; the four containment filters are boolean derivations
compared to `true`; `length` and `at` are derivations:

```ts
{ operand: { column: "tags" }, op: "eq", value: ["a", "b"] }

// r.tags.has("a")
{ operand: { derived: { of: { column: "tags" }, name: "orm.array.has",
                        args: { value: "a" }, kind: "boolean" } },
  op: "eq", value: true }

// r.tags.contains(["a", "b"]); containedBy and overlaps take the same args
{ operand: { derived: { of: { column: "tags" }, name: "orm.array.contains",
                        args: { list: ["a", "b"] }, kind: "boolean" } },
  op: "eq", value: true }

{ derived: { of: { column: "tags" }, name: "orm.array.length", args: {}, kind: "int32" } }
{ derived: { of: { column: "tags" }, name: "orm.array.at", args: { index: 0 }, kind: "text" } }
```

Definitions live in `src/query/Derived.ts` beside `among`, `at` and
`startOf`, registered as built-ins so a node rehydrated from JSON
evaluates with no configuration. Input: every array kind. Arguments are
element wire forms, encoded at the door through the element column by
the ref methods, since derivation args are opaque to core. Whether the
predicates should instead be new members of `Query.Op` is the first IR
question.

### Postgres SQL

Bound in a new default plugin, `coreArrays(dialect)` (name
`orm.arrays`), mounted by the kysely adapter beside `orm.derivations`
and `orm.json`, with bindings on Postgres only.

| Operation | SQL |
| --- | --- |
| `eq(list)` | `col = $1` |
| `neq(list)` | `col <> $1` |
| `in(lists)` | `col in ($1, $2)` |
| `has(x)` | `(of) @> $1`, `$1` the one-element array `{x}` |
| `contains(list)` | `(of) @> $1` |
| `containedBy(list)` | `(of) <@ $1` |
| `overlaps(list)` | `(of) && $1` |
| `length()` | `cardinality(of)` |
| `at(i)`, `i >= 0` | `(of)[$1]`, `$1 = i + 1` |
| `at(i)`, `i < 0` | `(of)[cardinality(of) + $1]`, `$1 = i + 1` |

- **A derived boolean compared to `true` compiles as the bare
  expression.** The kysely adapter compiles `{ operand, op: "eq", value:
  true }` whose operand is a derived node of kind `boolean` as the
  expression alone, not `(x) = $2`. The two are equal under
  three-valued logic (`NULL = true` is NULL, and so is `NULL`; under
  `NOT` both stay NULL), and the bare form is the one a GIN index on the
  column serves (a bound `true` parameter keeps a generic plan from
  simplifying `x = true` to `x`). The rule applies to derived operands
  only: `where({ active: true })` on a boolean column keeps its pinned
  SQL, `active = $1`.
- **`has` uses `@>`, not `= ANY`.** With a NULL element in the array and
  the needle absent, `x = ANY(col)` is NULL while `col @> '{x}'` is false
  (probe row 12): `@>` is two-valued for a non-null column, so
  `not(has(x))` keeps rows whose array holds a NULL, and a GIN index
  serves it.
- **`cardinality`, not `array_length`**: `array_length('{}', 1)` is
  NULL, `cardinality('{}')` is 0 (probe row 13).

### Matcher semantics (equal to Postgres, every row probed)

The matcher reads an array column's row value through the column
context (the `columns` hook), normalizing array text to the wire form,
so evaluators always receive a JS array of element wire forms. Element
equality is the element kind's equality the matcher already uses for
scalars (numbers by value, `numeric` through `Decimal.compare`, temporal
values by value, durations by Postgres' convention).

| Operation | NULL column | Empty array | NULL elements | Duplicates |
| --- | --- | --- | --- | --- |
| `eq(list)` | UNKNOWN | equal only to `[]` | a NULL element equals a NULL element | count and order matter: `[1,1]` is not `[1]`, `[1,2]` is not `[2,1]` |
| `neq(list)` | UNKNOWN | negation of `eq` | as `eq` | as `eq` |
| `has(x)` | UNKNOWN | false | never match `x` | irrelevant |
| `contains(list)` | UNKNOWN | true only for `contains([])` | in the column: ignored | ignored: `[1] @> [1,1]` is true |
| `containedBy(list)` | UNKNOWN | `[] <@ list` is true | a NULL element in the column makes it false | ignored |
| `overlaps(list)` | UNKNOWN | false | ignored | ignored |
| `length()` | NULL | 0 | counted | counted |
| `at(i)` | NULL | NULL | a NULL element reads NULL | positional |

`at(i)` out of range in either direction is NULL (probe row 14).

### Type-level behaviour

- The element type flows from the declaration into every needle and
  derived ref: `has` on a literal-union element accepts only the union's
  members; `at(0)` yields the element's type with null added;
  `length()` yields `number`, with null only for a nullable array.
- Compile errors: an out-of-union literal; a null needle; any array
  operator on a non-array column; `gt`/`like` on an array; ordering by a
  whole array; an array ref in a `sum`/`avg`/`min`/`max` pick; every
  array operator and write slot under a literal registration without
  `arrayColumns`; the three declaration refusals.
- The ref family is `ColumnRef`'s base block plus an
  `ArrayOperators<V>` block chosen in `RefOperators` by `IsArray<V>`
  (the kind brand ends in `[]`), tested before the string and number
  arms, as `IsJson` is. `ScalarRef` (a path-reached array, a per-record
  `pluck`) and `DerivedRef` (derived arrays) carry the same block.

### Json `has` and `contains` get the same reach

Today json's `has` and `contains` are custom conditions whose arguments
carry a column name (`coreJson` in `src/adapters/kysely.ts`), so they
work on an own json column only, while the array predicates of the same
names work through a singular path and over any array operand. One word
should have one reach. So slice 1 moves json's two predicates onto the
array predicates' mechanism:

- `orm.json.has` (args `{ key }`) and `orm.json.contains` (args
  `{ value }`, the canonical needle text) become boolean derivations over
  the json kind, total, with their current `matches` bodies as the
  evaluators (they already read one value: `parseStored(row[column])`
  becomes the evaluator's input). The wire names stay the same.
- Postgres: `(of) ? $1` and `(of) @> $2::jsonb`, compiled bare by the
  boolean rule above, so a GIN index on the column still serves them.
- Reach gained: `b.template.data.contains({ ... })` through a singular
  path (pushed inside the scalar), and later over a json subtree once
  `at` can yield json (json.md's named follow-up).
- Parity: unchanged. The quirk table in json.md grain 2 is the
  evaluator's test matrix already, and it is re-run through a path.
- What changes for code: the `columns` facet those two conditions
  declare for qualification is no longer needed (an operand is qualified
  by the existing operand walk); the ref sugar is unchanged.

The move changes the IR form of two existing predicates, so it is the
second IR question.

### Tests for slice 1

- **Codec** (`tests/runtime/arrays.test.ts`): the text parser matrix
  (empty, quoting, `NULL` against `"NULL"`, escapes, whitespace, empty
  string element, bounds decoration and nesting refused by name); a
  parsed array and the same array as text decoding to the same record;
  element decode failures naming the index; the declaration refusals;
  encode refusing a null element with the index in the issue path; the
  decoded array frozen.
- **Matcher against PGlite**: every row of the semantics table, as twins
  in `tests/integration/kysely.test.ts` and through FakeAdapter, and
  again through a JSON round trip of the node.
- **Binding**: `Column.Array.format` round trips through Postgres for
  text with quotes, backslashes, commas, braces, empty strings and NULL,
  for an enum array, `timestamptz[]`, `int8[]`; the refusal on SQLite and
  MySQL; a boolean column's `eq true` SQL unchanged.
- **Driver**: `PGliteDialect` hands the temporal array types back as
  text; `translate-driver-dates` converts a `Date[]` element by element.
- **Types** (`tests/types/arrays.test-d.ts`): the element type flowing
  into needles, `at`, `length` (nullable only for a nullable array);
  every compile error above; `Untagged`, `Serialized`; criteria
  narrowing of a literal-element array and no narrowing of a text one; a
  trait requiring an array column satisfied only by the same element.
- **Capability**: an isolated program `tests/registry/arrays-sqlite`
  where the gated surfaces are `Orm.TypeError`; `tests/registry/unregistered`
  showing them available; the run-time refusals.
- **Introspection**: `Model.columns` reporting `kind` and `element`.
- **Json predicates as derivations**: the existing json suite unchanged,
  plus `has` and `contains` through a singular path on both executors.
- **Positions and plugins**: `length` and `at` in where, order, group
  key, aggregate pick, projection, `having`, through a singular path; the
  nine plugins pass array derivations and array values through or refuse
  them by name.

## Slice 2: element predicates, derived arrays, element aggregates, `pluck` per record and per group

Slice 2 does not wait on computed values in writes. Everything below
works in reads as soon as it is built; only the atomic write of a
derived array needs that change (see the last section of this slice).

### Element predicates: `some`, `none`, `every`

```ts
SomeModel.where((r) => r.tags.some((t) => t.like("urgent%")));
SomeModel.where((r) => r.scores.every((s) => s.gte(50)));
SomeModel.where((r) => r.scores.none((s) => s.isNull()));
SomeModel.where((r) => r.tags.some((t) => t.eq(r.primaryTag)));   // a parent column
SomeModel.where((r) => r.tags.some());     // at least one element
SomeModel.where((r) => r.tags.none());     // empty, or the column is NULL
```

- **The element ref** offers the element's own operator block
  (equality, comparison when the element is orderable, `like` on text,
  `isNull` when the element is nullable, a declared order through
  `among`). Its comparisons accept a literal or a column ref of the
  enclosing builder (`r.primaryTag`), as an association filter accepts
  a column of the enclosing builder: the element scope sits one level
  inside the row, so the row's columns are one level out. A ref from any
  further scope is refused, the existing one-level rule.
- **Semantics are the association words'.** `some(X)`: at least one
  element satisfies `X`. `none(X)` is `not some(X)`. `every(X)` is
  `not some(not X)`: an empty array and a NULL array pass, and an
  element where `X` is UNKNOWN does not witness against it, which is
  `ExistsRef.every`'s rule, so one word means one thing on a hasMany and
  on an array. Postgres' `x = ALL(col)` is NULL when an element is NULL
  (probe row 12); it is not what `every` compiles to.
- **A NULL array behaves as an empty one** for all three words (SQL
  `EXISTS` over `unnest(NULL)` finds no row, probe row 20), as a
  belongsTo with a NULL foreign key counts as none. Slice 1's `has(x)`
  is UNKNOWN on a NULL column; the docs show the pair side by side:
  `not(r.tags.has("a"))` excludes NULL arrays, `r.tags.none((t) =>
  t.eq("a"))` includes them.
- `every` requires a filter, as on associations; `some()` and `none()`
  without one ask about emptiness (Prisma's `isEmpty` is `none()`).

**IR: one new condition arm, element existence.**

```ts
| {
    readonly element: {
      /** The array operand: an own column, a path scalar, or a derivation. */
      readonly of: StatementOperand;
      /** The element kind, for the matcher's comparisons. */
      readonly kind: Column.Kind;
      /** Over the element, read as the column `value` of a one-column
       * scope. An empty list means "any element". */
      readonly conditions: readonly ElementCondition[];
    };
  }

/** The closed language inside an element arm. Its own type, so no
 * condition walker descends into it by accident. */
type ElementCondition =
  | { readonly operand: Operand<{ readonly column: "value" }>; readonly op: Op; readonly value: unknown }
  | {
      /** The element compared to a column of the scope the arm sits in. */
      readonly operand: Operand<{ readonly column: "value" }>;
      readonly op: Op;
      readonly outerColumn: string;
      readonly outerTable: string;
    }
  | { readonly or: readonly ElementCondition[] }
  | { readonly and: readonly ElementCondition[] }
  | { readonly not: ElementCondition };
```

`none` and `every` are `{ not: ... }` around the arm, as association
`none`/`every` are around `exists`. `Query.Condition.operands` and
`withOperands` answer `[element.of]` for the arm, so the scalar walkers
and the qualification of `of` work unchanged. The one walker the outer
arm adds work to is filter composition under an alias (`filterAs`),
which rewrites `outerTable` inside the arm as it does inside `exists`.
Whether this arm is the best IR shape is the third IR question.

**Postgres SQL:**

```sql
-- some(X)
EXISTS (SELECT 1 FROM unnest(<of>) AS "$e"("value") WHERE <X over "$e"."value">)
-- none(X)
NOT EXISTS (SELECT 1 FROM unnest(<of>) AS "$e"("value") WHERE <X>)
-- every(X)
NOT EXISTS (SELECT 1 FROM unnest(<of>) AS "$e"("value") WHERE NOT (<X>))
-- a parent column: "$e"."value" = some_models.primary_tag
```

**Matcher.** Evaluate `of` to a JS array (NULL: false); for each
element, evaluate the inner conditions with the matcher's own condition
evaluator over the frame `{ value: element }` pushed on the current
frame stack (so an outer column resolves to the row the arm sits in),
with the element column as the column context; true when any element
yields true. The arm is two-valued, as `EXISTS` is.

### Derived arrays: `append`, `remove`, `concat`

```ts
SomeModel.where((r) => r.tags.append("new").length().gt(3));
SomeModel.select((r) => [r.id, r.tags.remove("draft")]);
SomeModel.annotate((r) => ({ all: r.tags.concat(["x", "y"]) }));
SomeModel.groupBy((r) => r.tags.remove(null)).aggregate((g) => ({ n: g.count() }));
```

| Derivation | Args | Postgres | Matcher | NULL array |
| --- | --- | --- | --- | --- |
| `orm.array.append` | `{ value }` | `array_append(of, $1)` | `[...a, value]` | acts as empty: `[value]` |
| `orm.array.concat` | `{ list }` | `array_cat(of, $1)` | `[...a, ...list]` | acts as empty: `list` |
| `orm.array.remove` | `{ value }` | `array_remove(of, $1)` | elements not distinct from `value` dropped | NULL |

- **NULL arrays behave as Postgres does** (Patrick's ruling).
  `array_append(NULL, 1)` is `{1}` and `NULL || '{1}'` is `{1}`;
  `array_remove(NULL, 1)` is NULL (probe row 15). So `append` and
  `concat` treat a NULL array as empty and `remove` returns NULL. Note
  the ruling's parenthesis ("a NULL array acts as empty") holds for
  `append` and `concat`; for `remove`, behaving as Postgres does means
  NULL in, NULL out.
- **Is that clean in the IR and the matcher? Yes, with one declared
  exception to the strict-null rule.** The derivation contract's rule 2
  has the framework return NULL for a NULL input without calling the
  evaluator. `append` and `concat` declare themselves **called on NULL
  input** (Postgres' own term for a non-strict function): the framework
  hands the evaluator `null` and the evaluator returns the list. The
  flag is a property of the definition, like `total`; the IR node is
  unchanged (name, args, kind), and a node rehydrated from JSON resolves
  the flag through the built-in table, so the matcher's fold reads one
  flag at one place. The binding emits the plain Postgres function; no
  `CASE` guard. One consequence the build pins: derived-values.md pushes
  a derivation over a singular path inside the scalar's select, which is
  equivalent only for strict derivations. For a called-on-NULL
  derivation the builder still pushes inside, so a missing associated
  row gives NULL (the empty subquery) rather than `[value]`; that is the
  SQL a person writes, and the matcher, evaluating inside the scalar the
  same way, agrees. Third-party definitions may not declare the flag
  (`Derivation.define` does not offer it), as they may not declare
  `check` today, so the exception stays inside core.
- `remove(null)` removes every NULL element (Postgres compares with "is
  not distinct from", probe row 15), offered only when the element is
  nullable; `append(null)` likewise.
- **Types**: the output column is the input array column, so `append`
  on a `Literal` array accepts only the union's members. `append` and
  `concat` on an own column are never null (a NULL column acts as
  empty); through a singular path they are nullable (a missing row).
  `remove` follows the total rule (nullable exactly when the input is).
- **Positions**: every position a column-rooted derived ref takes:
  `where` (every slice 1 operator chains off it), projection,
  annotations, group keys (grouping by a derived array, which the
  derived-values contract admits and which costs nothing to keep),
  `distinct`, and, once that change exists, write values. Ordering stays
  refused (an array).

### Element aggregates: `min`, `max`, `sum`, `avg`

```ts
SomeModel.where((r) => r.scores.max().gte(90));
SomeModel.order((r) => r.scores.avg(), "desc", { nulls: "last" });
SomeModel.select((r) => [r.id, r.scores.sum()]);
```

Derivations over the array's elements, with the aggregate family's
semantics: NULL elements skipped; an empty or NULL array gives NULL;
`sum` and `avg` on numeric elements only, `min`/`max` on orderable
elements; result kinds from `Query.Aggregate.kindOf`. Postgres:
`(SELECT max(v) FROM unnest(of) AS u(v))`, with the declared cast for
`sum` and `avg`. The count of non-NULL elements is
`r.scores.remove(null).length()`, so no `count` is added. Text
`min`/`max` follow the collation rule below.

### `pluck` per record and per group

```ts
// whole relation: today's pluck, NULLs kept, the relation's order
await Thing.where({ archived: false }).order((t) => t.createdAt, "desc").pluck((t) => t.name);

// per record: a scalar over the association, an array value
SomeModel.where((m) => m.things.pluck((t) => t.name).has("intro"));
SomeModel.annotate((m) => ({ names: m.things.pluck((t) => t.name) }));
SomeModel.includes({ things: Preload.aggregate(Thing, (t) => t.pluck((x) => x.name)) });
await record.things.pluck((t) => t.name);

// per group
SomeModel.groupBy((m) => m.kind)
  .aggregate((g) => ({
    names: g.pluck((m) => m.name, { order: [(m) => m.createdAt, "desc", { nulls: "last" }] }),
    labels: g.pluck((m) => m.label, { distinct: true }),
  }))
  .having((g) => g.pluck((m) => m.label).has("urgent"));
```

- **One verb at three grains.** `pluck(pick, options?)` on a relation
  (the whole relation, as today), on a plural association ref or a
  handle (per record), on a group builder (per group), and as the
  terminating verb of an aggregate-preload builder. Every grain keeps
  NULLs, as `pluck` does; the element type is the picked column's type,
  null included when the column is nullable.
- **The options are the same at every grain.** `order` takes the
  arguments `order()` takes, as one tuple or a list of tuples: `order:
  [pick, direction?, { nulls? }?]` or `order: [[pickA, "desc"], [pickB]]`.
  `distinct: true` is projection's word and projection's IR field
  (`projection.distinct`); it is an option and not the `distinct()`
  verb because `pluck` terminates the chain (whole relation) or sits in
  a position with no chain after it (a plural ref, a group builder), so
  a verb would have nothing to attach to.
- **Order.** Whole relation: the relation's order entries, then the
  option's (an option entry appends, as a second `order()` call does).
  Per record and per group: the option's entries, then the plucked value
  ascending as the tie-break; with no `order` option, the value
  ascending alone. The aggregated array needs a defined order because
  its value is compared (`eq`), served from memory, and returned;
  `array_agg` without `ORDER BY` has none. A handle's `pluck` with no
  order now sorts by the value too, so the lazy access and a served
  demand agree (today the handle's `pluck` has no defined order, so this
  defines it rather than changing a promise).
- **NULL placement is explicit in every order entry.** The builder
  writes `nulls` into each IR entry: the person's choice, or Postgres'
  default (last ascending, first descending) written out, so the result
  is the same on every dialect and the matcher needs no dialect setting
  to agree. The value tie-break is ascending with NULLs last.
- **Zero rows give `[]`**, never NULL: an empty list is the empty-set
  value as `count`'s 0 is, and the type has no `| null`. Postgres'
  `array_agg` over zero rows is NULL (probe row 17), so the binding wraps
  it in `coalesce(..., '{}')`.
- **`distinct`** deduplicates by the element kind's equality, keeping
  one NULL (Postgres' `array_agg(DISTINCT ...)`, probe row 16). Postgres
  requires the `ORDER BY` of a `DISTINCT` aggregate (and of `SELECT
  DISTINCT`) to use only the aggregated value, so `distinct` with an
  `order` option on another pick is a compile error and refused by name;
  `distinct` with `order: [(m) => m.label, "desc"]` (the value itself) is
  allowed. The general case is ticketed (it needs a subquery).
- **What can be plucked as an aggregate**: an own column or a
  column-rooted derived ref of a scalar kind. A json value and an array
  value are refused (no json elements, no nested arrays; both ticketed).
- **`having` over the aggregate is built**: `having((g) =>
  g.pluck(...).has("x"))`, `.length().gte(2)`, `.eq([...])`. Today
  `GroupHaving` compares one aggregate to a literal with an op; it
  becomes an operand whose leaf is an aggregate, so a derivation can sit
  over the aggregate (fourth IR question). This also lets `having` use
  any derivation over any aggregate (for example a `startOf` over `max`),
  which the ORM could not express before.
- **Serving.** An aggregate preload's identity is (verb, picked column,
  scope set); for `pluck` it also holds the order entries and the
  distinct flag, at the runtime key, in the alias and in the type-level
  served overload, so a demand with one order never serves an access
  with another.

**IR.** `Aggregate.Verb` gains `"pluck"`; the kind table gives
`kindOf("pluck", k) = k + "[]"`. This is the existing verb's name, not
a new verb at the API: the IR needs a member for the aggregate form
because the whole-relation `pluck` is a projection, not an aggregate.
The pluck form of `GroupAggregate` and of `Scalar.select`:

```ts
| {
    readonly agg: "pluck";
    readonly operand: LocalOperand;
    readonly kind: Column.Kind;                         // "text[]"
    readonly order: readonly OrderEntry<LocalOperand>[]; // required, nulls required in each
    readonly distinct?: boolean;
  }
```

`OrderEntry<O>` is today's `Query.OrderEntry` made generic over its
operand (`StatementOperand` by default), the type the has-one branch
defines separately as `Query.PickOrder`; sharing one type and one
matcher sort is the fifth IR question.

**Postgres SQL** (no cast: the result's type is the operand's array type):

```sql
coalesce(array_agg(v ORDER BY k DESC NULLS LAST, v ASC NULLS LAST), '{}')
coalesce(array_agg(DISTINCT v ORDER BY v ASC NULLS LAST), '{}')
(SELECT coalesce(array_agg(things.name ORDER BY things.name ASC NULLS LAST), '{}')
   FROM things WHERE things.some_model_id = some_models.id)
```

**Executors.** The matcher's scalar fold and FakeAdapter's group fold:
sort by the order entries, deduplicate when `distinct`, return `[]` for
no rows. `lower-scalar-aggregates` folds an absent group to `[]` for
`pluck`. The result decodes through `Column.Array(picked column)`.

### Text order: SQL and the matcher

The database orders text by the column's collation; the matcher
compares text by code point, which is Postgres' `C` collation and not
its default. This already differs for `Column.String` in `order()` and
`min`/`max` (custom-columns.md "Dialect notes"), and it matters more
here because an order now defines a value (`pluck`'s array, an element
`min`/`max`) that the matcher may compute in place of the database.
The rule, which follows "the intuitive behaviour wins":

- **SQL uses the database's collation**: no `COLLATE "C"` is added, so
  `m.things.pluck((t) => t.name)` lists names as `order()` would.
- **The matcher never substitutes code-point order for a value the
  database orders by collation.** An in-memory evaluation whose result
  depends on a text order (a `pluck` aggregate whose order entries or
  value tie-break are text, a text element `min`/`max`) reports the node
  unsupported, so derived preload serving and serving from loaded
  records run the database query instead. This is what the matcher
  already does for anything it cannot evaluate faithfully.
- **The adapter's `matcher` extension can lift it**: an adapter whose
  database uses a code-point collation, or that ships its collation's
  comparison, supplies a text comparison through the existing override
  layer, and the matcher then evaluates these nodes.
- **FakeAdapter**, a test executor, sorts by code point; tests that pin
  text order run on PGlite.

The same rule should govern the has-one branch's picked row (review
section F, item 3).

### What slice 2 needs from computed values in writes

Only one thing in slice 2 needs that change: writing a derived array
atomically (`updateAll((r) => ({ tags: r.tags.append("new") }))`).
Element predicates, element aggregates, derived arrays in reads, and
`pluck` at every grain do not. What the write needs, which that change's
record settles:

1. **An operand-valued change** in `Update.changes`, a tagged form (for
   example `{ operand: LocalOperand }` beside `{ value }`) that a literal
   array cannot be mistaken for.
2. **Admission**: a column-rooted derived ref over the same row whose
   output kind equals the target column's kind.
3. **Executors**: the kysely adapter compiles `SET tags = <operand>`
   (one statement, so the row lock makes concurrent appends safe); the
   in-memory executors fold the operand over the row's old values
   (`Lower.operandOver`).
4. **Validation and hooks**: a computed value is not known at the door;
   the change says what `Orm.ValidationFailed`, before-hooks and their
   patches see for a computed column. For arrays, `append(null)` on a
   non-nullable element is already a compile error.
5. **NULL arrays**: `append` on a NULL column writes `[value]`, as
   Postgres does; nothing extra is needed.

Until then, a write is `record.update({ tags: [...record.tags, "new"] })`,
guarded by `Column.lockVersion` where concurrency matters.

### Tests for slice 2

- Element arm parity on both executors: empty array, NULL array, NULL
  elements under a comparison (UNKNOWN), all passing, one failing,
  `some()`/`none()` without a filter, a parent-column comparison, the arm
  through a singular path and over a derived array, a ref two scopes out
  refused; the arm inside an association `some` filter (the `$e` scope);
  `filterAs` rewriting the outer table; JSON round trip; the capability.
- Derived arrays: NULL column (`append`/`concat` give the list, `remove`
  NULL), NULL element, duplicates for `remove`, a missing path row
  giving NULL; as a group key and under `distinct`.
- Element aggregates: NULLs skipped, empty and NULL arrays NULL, kinds
  and casts, text `min`/`max` reported unsupported to the matcher.
- `pluck` at each grain on both executors: zero rows `[]`, NULLs kept,
  order with ties and explicit NULL placement, `distinct` keeping one
  NULL, `distinct` with another order refused, `having` with `has`,
  `length` and `eq`, a handle's lazy `pluck` and its served demand
  agreeing, preload serving keyed on order and distinct, the scalar
  plugin's empty group, a text order reported unsupported to the matcher
  and served by the database, decode of an enum and a temporal element.
- Types: the element ref's operator block, a parent-column comparison
  accepted and a deeper one refused, `every` requiring a filter, the
  `pluck` result type at each grain (`readonly E[]`, never null),
  `distinct` with another order a compile error, the
  `arrayAggregates` gate.

## Slice 3: grouping by element

```ts
const perTag = await SomeModel.groupBy((r) => r.tags.element())
  .aggregate((g) => ({ n: g.count(), total: g.sum((r) => r.value) }))
  .all();
// RecordTuple.Map<[string, { n: number; total: number | null }]>
perTag.get("urgent"); // { n: 4, total: 120 } | undefined

SomeModel.groupBy((r) => [r.tags.element(), r.kind]).aggregate((g) => ({ n: g.count() }));
SomeModel.groupBy((r) => r.tags.remove("draft").element()).aggregate((g) => ({ n: g.count() }));

const buckets = await SomeModel.groupBy((r) => r.tags.element()).all();
buckets.get("urgent"); // the records whose tags hold "urgent"
```

The method is `element()`, and the IR uses the same word for both new
arms (the condition arm `element` and the key arm `element`), so one
word names "an element of this array" everywhere. (The first draft's
`each()` sat next to `every()` and used a second IR word.)

### Semantics

- **One membership per distinct element per row.** A row with tags
  `["a", "b"]` is in group `a` and group `b`; a row with `["a", "a"]` is
  in group `a` once. So `count()` is the number of rows per tag, and
  `sum` adds each row's value once per tag. Plain `unnest` counts
  occurrences (probe row 19); the design deduplicates per row.
- **A row whose array is empty or NULL is in no group.** A NULL element
  forms the NULL group, as a NULL key does for any grouping. In the
  bucket form this means `groupBy((r) => r.tags.element()).all()` loads
  every row the ungrouped `.all()` would, and a record with an empty or
  NULL array appears in no bucket; aggregation.md's sentence that
  buckets reshape exactly the loaded rows gains this one exception, and
  the docs say so where `element()` is introduced.
- **At most one `element()` key per grouping**, refused by name
  otherwise: two would group by the cross product of two arrays.
  Ticketed.
- Keys are not narrowed: a record in bucket `"card"` is not typed as
  holding `"card"`.

### Designs considered

**A. A set-returning derivation as the key.** `element` is a derivation
in `Group.keys`, compiled as a lateral `unnest`. Rejected: a derivation
yields one value per row by contract, and every generic consumer that
folds an operand (the matcher, `kindOf`, `translate-driver-dates`, the
bucket form's annotations) would compute one value where there are
several, silently, unless each learned to check this name.

**B. A fan-out group key arm (chosen).** `Group.keys` holds `GroupKey`,
a `LocalOperand` or `{ element: LocalOperand; kind }`. A statement with
an `element` key pairs each row with each distinct element of that
operand, and the other keys and every aggregate run over the pairs.
Exhaustive consumers of `keys` fail to compile until they handle it.

**C. A client-side plan.** Fetch each row's array and the aggregate
inputs, fan out and aggregate in memory. Correct everywhere but it loads
every row to return one number per tag. Kept as the shape of the plugin
that would cure `elementGroupKeys` on an adapter without it (ticketed),
not as the design.

### IR (design B)

```ts
export type GroupKey =
  | LocalOperand
  | {
      /** Fan-out: the row is paired with each DISTINCT element of this
       * array operand (a column or a derivation over one); a row whose
       * array is empty or NULL yields no pair. At most one per statement.
       * The key's value is the element. */
      readonly element: LocalOperand;
      readonly kind: Column.Kind; // the element kind
    };

export type Group = {
  ...
  readonly keys: readonly GroupKey[];
};
```

The key comes back under its positional alias `$g:<index>` like every
key and decodes through the element column (carried in process on the
node, as derived keys carry their output column). This is the sixth IR
question.

### Postgres SQL

```sql
SELECT "$u"."value" AS "$g:0", count(*) AS "n", sum(some_models.value)::bigint AS "total"
FROM some_models
INNER JOIN LATERAL (
  SELECT DISTINCT u.value FROM unnest(some_models.tags) AS u(value)
) AS "$u" ON true
WHERE <the relation's conditions over some_models>
GROUP BY 1
HAVING <having>
```

`SELECT DISTINCT` inside the lateral subquery gives one pair per
distinct element per row (probed on an enum array); `INNER JOIN LATERAL
... ON true` drops rows whose array is empty or NULL. A derived array
operand (`remove("draft")`) compiles in place of `some_models.tags`.

### Executors and the bucket form

- **Matcher and FakeAdapter**: for each row passing the conditions,
  evaluate the `element` operand, deduplicate by the element kind's
  equality (one NULL key at most), emit one pair per element, group the
  pairs by all keys and fold the aggregates over the pairs.
- **The bucket form needs no new IR.** It annotates the array operand
  (nothing for a bare own column, which the row already holds), and the
  client-side partition puts the record into the bucket of each distinct
  element through the same group-key interning, so both forms bucket the
  same rows under the same keys.
- **Plugins**: `translate-driver-dates` reads an `element` key's kind as
  the element kind; every other plugin passes the arm through or is
  refused by name (pinned).

### Tests for slice 3

- Aggregate form on both executors: duplicates in a row counted once,
  empty and NULL arrays in no group, NULL elements in the NULL group, a
  second plain key, a derived array operand, `having`, `sum` over the
  pairs, two `element` keys refused, the `elementGroupKeys` gate.
- Bucket form: a record in several buckets, a record with an empty array
  in none, the same keys as the aggregate form.
- Types: the key type is the element type (null added for a nullable
  element); records not narrowed; `element()` outside a group pick a
  compile error; the gate.

## Refused, by name

Each is refused at the type level where the type can see it, and at run
time with a message naming the operation and the cure. Each that could
restrict someone has its own entry in gaps.md §4, "Array columns: left
out by the design".

- `Column.Array` over an array, over a json column, or over an element
  with no kind (ticketed: nested arrays, json elements; the kindless
  element has a cure, declaring the kind).
- `Column.declarationOrder` and `Column.sortKey` on an array column, and
  ordering by a whole array, `gt`/`lt` on an array, `min`/`max`/`sum`/
  `avg` picks over a whole array (ticketed together: ordering whole
  arrays, which Postgres defines lexicographically).
- A null needle in `has`/`contains`/`containedBy`/`overlaps` (not
  ticketed: `some((e) => e.isNull())` asks the question, and a null
  needle never matches in Postgres).
- A non-integer `at` index; a null element written to a non-nullable
  element (not restrictions).
- Array text with a dimension decoration or nesting, at decode
  (ticketed with arrays whose lower bound is not 1).
- A column ref from further out than the enclosing builder inside an
  element predicate (the ORM's one-level correlation rule, ticketed
  there already in gaps.md §4 "Correlation limits").
- A json or array value plucked as an aggregate (ticketed with nested
  arrays and json elements); `distinct` with an order over another pick
  (ticketed).
- More than one `element()` key in one grouping (ticketed).
- Every gated surface under a literal registration without its flag;
  at run time each arm without its flag, an unbound array derivation,
  and an array-valued parameter on MySQL or SQLite (ticketed: the two
  client-side cures, and the MySQL/SQLite emulation, already ticketed).
- Arrays of foreign keys as associations (out of scope by decision,
  ticketed).
- Array slicing (Django's `tags__0_2`), not designed (ticketed).

## Pinned divergences

- **Arrays whose lower bound is not 1.** Postgres keeps them, compares
  them unequal to the same elements with lower bound 1, and subscripts
  them from their own bound (probe row 18). The ORM never writes one;
  text with a bounds decoration is refused at decode, and a driver that
  parses such an array drops the bound, so `eq` and `at` on such a row
  differ between Postgres and the matcher.
- **Element types whose database equality is not their text's
  equality** (`citext[]`, a nondeterministic collation) diverge in the
  matcher as the scalar column of that type does today.
- **Text order** is handled by the rule above (the matcher reports
  unsupported), so it is a fallback, not a divergence.
- **Precision**: elements inherit their scalar kind's pinned divergences
  (an integer beyond 2^53 under `Int64.number`, the duration convention).

## The emulation ticket stays open

The kind (`text[]`), the wire form (a JS array of element wire forms),
the ref surface and every IR shape are dialect-free. An emulating
adapter would declare the three flags for its dialect; its binder would
write an array parameter as JSON text instead of Postgres array text (an
array at a bind position is always an array column's value); the codec
already accepts a parsed array, and JSON text is told apart from
Postgres array text by its first character (`[` against `{`, since
bounds-decorated Postgres text is refused); and each derivation, the
element arm, the `pluck` aggregate and the `element` key get a binding
over that dialect's JSON functions (`json_each`, `JSON_TABLE`,
`JSON_ARRAYAGG`), with the matcher unchanged because it is the
definition of the semantics. Because `pluck` aggregates and element keys
have their own flags, an emulation can ship storage and predicates first.

## IR questions for Patrick

Each states the design this record takes, then the alternative and what
differs.

1. **The containment filters are boolean derivations compared to
   `true`.** IR: `{ operand: { derived: { name: "orm.array.has", ... },
   kind: "boolean" }, op: "eq", value: true }`, compiled as the bare
   expression. They then work through a singular path and over derived
   and plucked arrays with no further IR. Alternative: four new members
   of `Query.Op` (`has`, `contains`, `containedBy`, `overlaps`) with the
   needle as `value`. That reads more directly on the wire and needs no
   bare-boolean compile rule, but every adapter and consumer gains four
   ops that mean nothing on any other kind, and gaps.md §4 records that
   a new operator "is now a definition plus a binding". Confidence: high
   that derivations are the better fit; the cost if wrong is rewriting
   four definitions as ops before any IR consumer outside the repo
   exists.
2. **Json `has` and `contains` move from custom conditions to boolean
   derivations**, same wire names, same semantics. IR changes from
   `{ custom: "orm.json.has", args: { column, key } }` to the derived
   form in item 1. Alternative: keep them custom conditions and ticket
   the path reach. Moving gives one word one reach and one mechanism;
   it changes the IR of two predicates already released in
   0.1.0-alpha.0 (no HTTP adapter exists, so no stored or remote IR
   depends on it). Confidence: medium-high; the matcher bodies carry
   over unchanged.
3. **Element existence is one condition arm with a closed inner type**
   (`ElementCondition`: comparisons of the element to a literal or to an
   outer column, and `and`/`or`/`not`), and `none`/`every` are `not`
   around it. Alternative A: reuse `Query.Condition` inside the arm with
   a reserved column name, so every existing walker descends into it;
   this needs no new type but lets subqueries and custom conditions
   inside, which the arm cannot compile, and makes every column walker
   learn to skip `value`. Alternative B: a new operand leaf `{ element:
   true }` usable anywhere; that reaches every operand fold in the
   codebase (about sixty sites) for one feature. Confidence: medium-high.
4. **`having` takes an operand whose leaf is an aggregate**:
   `GroupHaving` becomes `{ operand: Operand<{ aggregate: GroupAggregate }>;
   op; value }`, the flat form being the leaf case. Alternative: keep
   `GroupHaving` flat and add an optional `derived` chain field beside
   `agg`. The operand form reuses the one fold every consumer already
   has and also opens `having` to any derivation over any aggregate;
   the field form is smaller but is a second way to spell a derivation
   chain. Confidence: medium; the change touches every `having`
   consumer (FakeAdapter, kysely, the scalar plugin).
5. **One order-entry type**: `Query.OrderEntry<O = StatementOperand>`,
   used by `Select.order` as today, by the `pluck` aggregate as
   `OrderEntry<LocalOperand>` with `nulls` required in that position,
   and by the has-one branch in place of its `Query.PickOrder`, with
   one matcher sort for all three. Alternative: separate types per
   position (today's `OrderEntry` and the has-one branch's `PickOrder`,
   plus an inline one here). Requiring `nulls` only in the aggregate
   position keeps `Select.order` unchanged; requiring it everywhere
   would make every order dialect-independent but changes existing IR.
   Confidence: high on sharing the type; medium on where `nulls` is
   required.
6. **Grouping by element is a group-key arm** (`{ element:
   LocalOperand; kind }` in `Group.keys`), design B above. Alternatives:
   a set-returning derivation (design A, rejected for silently wrong
   generic folds) or a client-side plan (design C, kept as the curing
   plugin). Confidence: high.
7. **Array kinds are template-literal members of `Column.Kind`**
   (`"text[]"`). Alternative: one kind `"array"` plus an `element`
   field on every node that carries a kind. The template literal keeps
   `kind` a single string everywhere (derivation nodes, aggregate kinds,
   casts) and makes the Postgres type name the element's plus `[]`;
   the field form would add a second field to every kind-carrying node.
   Confidence: high.
8. **`pluck` gains an IR aggregate member** (`agg: "pluck"`), while the
   whole-relation `pluck` stays a projection. Alternative: express the
   per-record and per-group forms as projections too. A scalar and a
   group aggregate are aggregates in the IR, so the verb needs a member
   there; the name matches the API. Confidence: high.

## Decisions taken under Patrick's rules (2026-12-21)

Not IR, decided by the rules above; each with the alternative.

- **`has` compiles to `@>`, not `= ANY`.** Two-valued on arrays holding
  NULL, index-served. Alternative: `= ANY`, where such a row is excluded
  from both `has` and `not(has)`.
- **`every` uses the association rule** (empty and NULL arrays pass, an
  UNKNOWN element does not fail it). Alternative: Postgres' `= ALL`.
- **`at(-1)` reads the last element.** Alternative: refuse negative
  indexes, as Django does.
- **A per-record or per-group `pluck` with no order sorts by the
  value**, NULLs last. Alternative: a required `order`.
- **Grouping by element counts a row once per distinct element; empty
  and NULL arrays are in no group.** Alternatives: per occurrence; empty
  and NULL arrays under the NULL key.
- **The method is `element()`.** Alternatives: `each()` (beside
  `every()`), `unnest()` (SQL's word).
- **Whole-array grouping and `distinct` are offered.**
- **`length()` and the other total derivations are nullable only when
  their input is**, amending derived-values.md's "nullable always".
- **Decoded arrays are frozen.**
- **The array derivations are core, bound on Postgres only**, reading
  derived-values.md principle 3 as "bound wherever the column exists";
  the `startOf` ruling should be made the same way.

## Probes run (2026-12-21)

- **Postgres semantics, PGlite 0.5** (a scratch script, not kept). The
  rows this record cites: (1) `{1,NULL} @> {NULL}` false; (2) `{1,NULL}
  @> {1}` true; (3) `{1} @> {1,1}` true; (4) `{1,NULL} <@ {1}` false;
  (5) `{1} <@ {1,NULL}` true; (6) `{1,NULL} && {NULL}` false; (7)
  `{1,NULL} && {1}` true; (8) `{} @> {}`, `{1} @> {}`, `{} <@ {1}` true,
  `{1} && {}` false; (9) `NULL @> {}` NULL; (10) `{NULL} = {NULL}` true;
  (11) `{1,2} = {2,1}` false; (12) `3 = ANY({1,NULL})` NULL, `1 =
  ANY({1,NULL})` true, `3 = ALL({3,NULL})` NULL; (13) `cardinality('{}')`
  0, `array_length('{}',1)` NULL, `cardinality(NULL)` NULL,
  `cardinality({NULL})` 1; (14) subscripts 0, 3 and -1 of `{10,20}`
  NULL, 1 is 10; (15) `array_append({1,2},2)` `{1,2,2}`,
  `array_remove({1,2,1,NULL},1)` `{2,NULL}`, `array_remove({1,NULL},
  NULL)` `{1}`, `array_append(NULL,1)` `{1}`, `NULL || {1}` `{1}`,
  `array_remove(NULL,1)` NULL; (16) `array_agg` keeps NULLs, `DISTINCT`
  sorts and keeps one NULL; (17) `array_agg` over zero rows NULL; (18)
  `'[0:1]={1,2}' = '{1,2}'` false, its subscript 1 is 2; (19) `cross
  join lateral unnest` counts occurrences and drops empty and NULL
  arrays, a NULL element groups under NULL; (20) `EXISTS` over
  `unnest(NULL)` false, `NOT EXISTS ... WHERE NOT (v > 0)` over
  `{1,NULL}` true. Binding: a JS array bound for `text[]`, `int[]` and
  an empty array but failed for an enum array; array literal text bound
  for an enum array, `timestamptz[]` and `date[]`; an enum array came
  back as text `{card}`, `timestamptz[]` and `date[]` as arrays of JS
  `Date`. The lateral `SELECT DISTINCT` over an enum array ran as
  written above.
- **Types** (a scratch program compiled with the fork compiler, not
  kept). Mirroring `Column.ts`'s brand helpers: a kind brand on a
  readonly array plus an element phantom strips through `Untagged` to
  the plain element array, a literal union included; `KindOf` reads
  `"text[]"`; the element type flows into `has`, `contains`, `at` and
  the element ref of `some`/`every`; `Column.Array` refuses a nested
  array, a json element and an unkinded element at the type level; an
  out-of-union needle, a null needle, `isNull` on a non-nullable
  element, and `has` on a text column are compile errors; under a false
  capability the operators return `Orm.TypeError`. Not probed: the
  wiring into the real `RefOperators`, `ScalarRef` and `DerivedRef`
  blocks and its effect on type-check time; criteria narrowing of an
  array through a `const` type parameter; the build's first task is
  those probes, with the width-poisoning pins typed-capabilities.md
  requires.
- Not re-probed after the revision: `array_cat` with a NULL first
  argument (row 15 probed `NULL || {1}`, the same function), and
  `array_agg(... ORDER BY ... NULLS LAST)` (standard Postgres syntax).

## Sequencing

1. **Slice 1** (crux-warden's milestone 7 needs it): the kind and its
   template-literal members, `ArrayText`, the codec, the driver parsers
   and the `translate-driver-dates` extension, the dialect-aware binder,
   `ColumnCompatible`, serialization, freezing, introspection, the
   capabilities with their type gates and isolated program, the total
   flag, the derivations and the ref block, criteria narrowing, then the
   json predicates moved to derivations.
2. **Slice 2**, not waiting on computed writes: the element arm, the
   derived arrays with the called-on-NULL flag, element aggregates,
   `OrderEntry<O>` and `pluck` at the per-record and per-group grains,
   `having` over an aggregate operand, the text-order rule.
3. **Slice 3**: the `element` key arm, the bucket fan-out.
4. **Computed values in writes** (its own record) adds the atomic write
   of a derived array whenever it lands; nothing above waits on it.

Each slice ends with the package's `pnpm typecheck`, `pnpm test` and
lint, and an independent review of the slice's diff.
