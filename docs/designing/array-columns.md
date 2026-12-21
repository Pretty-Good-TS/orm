# Array columns: `Column.Array`, its predicates, its aggregate, grouping by element

Status: **DESIGN**, not implemented. Date: 2026-12-21. Three slices,
each adoptable and testable alone. Fills the "array-column ops" part of
"Operator breadth" in [gaps.md](../gaps.md) §4, and is the Postgres
design record that the ticket "Array columns on MySQL and SQLite,
emulated over a JSON column" (same section) depends on. The first
consumer is crux-warden, whose schema has three array columns
(`bookable_templates.accepted_payment_methods`,
`membership_plans.accepted_payment_methods`,
`customer_groups.dynamic_params`) and whose schedule endpoint needs
slice 1 only.

Examples use the generic cast: `SomeModel` (table `some_models`) with
array columns `tags` (`Column.Array(Column.String)`), `methods`
(`Column.Array(Column.Literal("card", "cash"))`), and `scores`
(`Column.Array(Column.Nullable(Column.Int32))`); `things` is a hasMany
of `Thing` (columns `name`, `createdAt`); `parent` is a belongsTo.

## Decided by Patrick (2026-12-21)

Arrays are supported "fully and properly with all of the standard
features they need, built in a way that fits nicely with our ORM", for
Postgres, behind an adapter capability, in three slices:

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
   aggregate verb beside `count`/`sum`/`avg`/`min`/`max` at all three
   grains the ORM has (whole relation, per record, per group).
3. Grouping by element (for example, the number of rows per tag).

Left out: nested arrays, and arrays of foreign keys as associations.
Emulation on MySQL and SQLite is ticketed and is not designed here; this
design must not make it harder (see "The emulation ticket stays open").

The separate later change "computed values in writes"
(`updateAll((p) => ({ viewCount: p.viewCount.plus(1) }))`) is what makes
an atomic append possible. What slice 2 needs from it is under "What
slice 2 needs from computed values in writes".

## What already exists (build on, don't rebuild)

- **The column codec primitive** ([custom-columns.md](../implemented/custom-columns.md)
  "One codec primitive"). A column is a `decodeTo` codec from a wire
  node to the decoded value, with an `orm/kind` annotation and an
  `orm/<kind>` brand on the value type. `Column.encode` is the schema's
  own encode. `Column.Array` is one more client of that primitive.
- **Wire forms are JSON** (custom-columns.md principle 4; `Wire.assert`
  in `src/query/Wire.ts`). A row value, a condition value, a group key
  and an update change are JSON values. A JS array of element wire forms
  is a JSON value, so an array's wire form needs no new rule.
- **Derived values** ([derived-values.md](../implemented/derived-values.md)).
  Every value position is an operand tree of unary derivations with
  literal arguments. A new operator is a definition (name, input kinds,
  evaluator, output column) plus a binding per adapter. The framework
  enforces three rules: input kinds checked when a node is built, strict
  null (a null input gives null without calling the evaluator), and wire
  form in, wire form out. A derived ref works in `where`, `order`,
  `groupBy` keys, aggregate picks, projection, and through a singular
  association path (pushed inside the scalar's select). Every array
  operator in slices 1 and 2 except the element predicates is a
  derivation.
- **Json's precedent for a non-scalar column** ([json.md](../implemented/json.md)).
  A column brand that the ref surface reads instead of the TypeScript
  shape; the operator block chosen per kind (`RefOperators` in
  `Relation.ts`); criteria `where({ col: [...] })` meaning one value, not
  `in`, for that column; an equality capability gate that returns
  `Orm.TypeError<message>` from the operator instead of removing it;
  driver parsers configured so the column arrives as text.
- **Typed dialect capabilities** (`DialectCapabilities<D>` in
  `src/adapters/kysely.ts`; `CanOrderDurations` and `CanCompareJson` in
  `Relation.ts`). A flag computed from the declared dialect, read at the
  type level off `Orm.DefaultAdapter`.
- **Association `some`/`none`/`every`** (`ExistsRef` in `Relation.ts`).
  `every(X)` is `none(not X)`: vacuous truth over no rows, and a row
  where `X` is UNKNOWN does not witness against it.
- **The aggregate family and its three grains**
  ([aggregation.md](../partially-implemented/aggregation.md),
  [scalar.md](../implemented/scalar.md),
  [aggregate-preloads.md](../implemented/aggregate-preloads.md),
  [annotations.md](../implemented/annotations.md)). One `Aggregate.Verb`
  union and one kind table (`Query.Aggregate.kindOf`) serve the group
  statement (`keys: []` for the whole relation), the scalar subquery (per
  record, in `where`, `order`, annotations and aggregate preloads), and
  the group statement with keys (per group). A new verb is one member of
  that union plus its fold in each executor.
- **Buckets ride the annotation arm** (annotations.md, built
  2026-10-14). `groupBy(...).all()` asks the database for each derived
  key beside each row and partitions client-side.

## First principles

1. **An array is a column with a kind, like every other column.** Its
   kind is the element's kind with `[]` after it (`"text[]"`), its wire
   form is a JS array of the element's wire forms, its codec is built by
   the shared primitive, and every seam (encode at the door, bind,
   decode, matcher comparison by kind, group-key interning, serialize)
   handles it by delegating to the element column. Nothing inspects a
   value to decide it is an array.
2. **Operators are definitions, not new IR arms, wherever the
   derivation contract can hold them.** Slice 1 adds no IR arm at all.
   Slice 2 adds one condition arm (element existence) and one aggregate
   verb; slice 3 adds one group-key arm. Each new arm exists because the
   derivation contract cannot express it (a predicate over each element;
   one row in several groups), and each is its own arm so every
   exhaustive consumer fails to compile until it handles it (the
   composite-arm precedent in `Query.ts`).
3. **Parity is Postgres' semantics, pinned case by case.** Nulls inside
   arrays, empty arrays, duplicates, and NULL arrays each behave
   differently per operator in Postgres. Every case below was run
   against PGlite on 2026-12-21 (see "Probes run"); the matcher mirrors
   each one, and the build pins each one as a row of a parity matrix run
   on both executors.
4. **The capability says where arrays exist.** Array storage is a
   dialect fact, so `arrayColumns` is a typed dialect capability like
   `orderableDurations`. Under a registration without it, the array
   surface returns `Orm.TypeError` at compile time; at run time the
   binder, the capability gate, and the unbound-derivation refusal each
   refuse by name.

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
| `collect(pick)` | (none) | (none) | `ArrayAgg` | `array_agg` |

Why these names. `has`, `contains`, `containedBy`, `overlaps` follow
Postgres' own operator names (`@>` is "contains", `<@` "is contained
by", `&&` "overlaps"), which is what Drizzle and Django chose; Prisma's
`hasEvery`/`hasSome` describe the same operators in other words. `has`
is kept beside `contains` for the one-element case Prisma users write
most, and because json columns already have a `has`. `contains` on an
array means what json's `contains` means on a json array (every needle
element is present), so the word means one thing across both column
kinds. Prisma's `isEmpty` is covered by `none()` with no filter (below),
which reads as the association word.

Facts from the field that shaped choices below: Prisma's array filters
exclude NULL arrays from `NOT` and `isEmpty` and recommends a `[]`
default; Django's index is zero-based "to be consistent with Python";
Django's `ArrayAgg` includes NULLs and returns its `default` (None
unless set) over zero rows.

## The capability: `arrayColumns`

- **The flag.** `Adapter.capabilities` gains an optional
  `arrayColumns?: boolean`: "this adapter stores, binds and reads array
  columns, compiles the array derivations, the element-existence arm
  and the fan-out group key". Optional like the other flags; absent
  reads as false. The kysely adapter computes it from the dialect:
  `arrayColumns: [D] extends ["postgres"] ? true : false` in
  `DialectCapabilities`, `dialect === "postgres"` at run time.
  FakeAdapter declares it true (its semantics are the matcher's).
- **The type level.** `Relation.ts` gains `CanUseArrays`, read
  program-wide off `Orm.DefaultAdapter` the way `CanCompareJson` is.
  When it is false, every operator and derived value on an array ref
  (`eq`, `has`, `length`, `some`, `append`, `each`, ...) RETURNS
  `Orm.TypeError<"array columns need an adapter with the arrayColumns
  capability (the kysely adapter on Postgres); register that adapter,
  or declare Column.Json with an array schema">`, and an array column's
  slot in a write payload types as the same refusal. The mistake then
  reads where the expression is used, and hover shows the sentence
  (json.md's "Equality by dialect" shape). An unregistered program is
  gated too, for json's reason: it has not said what its database can
  do, and the refusal names registration as the first cure.
- **`Column.Array` itself is not gated.** Column declarations live in
  model modules that may be shared between programs, and `Column.ts`
  does not read the registry. A model declaring an array column
  compiles everywhere; using it is what is gated.
- **The run time.** Three refusals, each by name and before any round
  trip: `Lower.assertCapabilities` refuses a statement carrying the
  element-existence arm (slice 2) or a fan-out group key (slice 3) on an
  adapter whose effective capabilities lack `arrayColumns`; an array
  derivation with no mounted binding is refused at statement entry
  naming the derivation and its path (the existing derived-values rule);
  and the kysely binder refuses an array-valued parameter on MySQL and
  SQLite ("array values bind only on Postgres (arrayColumns)"), which
  catches whole-array `eq` and every write.
- **Principle 3 of derived-values.md.** That principle says core's
  derivations work on every supported dialect. The array derivations
  are core and bound on Postgres only, which is the `orm.json.at`
  precedent and the same question the 2026-11-14 ledger entry
  "`Derivation.startOf`, built and waiting on a ruling" puts to Patrick.
  For arrays the answer is stronger than for `startOf`: the column
  itself exists only where `arrayColumns` holds, so "every dialect that
  has the column" is exactly the dialects the derivations are bound on.
  Listed under "Choices for Patrick".

## Slice 1: the column, equality, the four containment filters, `length`, `at`

### The declaration

```ts
class Template extends Model.define("Template", "bookable_templates", {
  id: Column.Int32.pipe(Column.primaryKey),
  acceptedPaymentMethods: Column.Array(Column.Literal("card", "cash", "credits")),
  tags: Column.Array(Column.String),
  scores: Column.Array(Column.Nullable(Column.Int32)),       // null elements allowed
  aliases: Column.Nullable(Column.Array(Column.String)),     // the column may be NULL
  prices: Column.Array(Cents),                                // a custom column element
}).base() {}

// record fields
template.acceptedPaymentMethods; // readonly ("card" | "cash" | "credits")[]
template.scores;                 // readonly (number | null)[]
template.aliases;                // readonly string[] | null
template.prices;                 // readonly Money[]
```

- **One constructor.** `Column.Array(element)` takes a column schema.
  The element supplies the kind; the array's kind is that kind followed
  by `[]`. `Column.Kind` gains `` `${ScalarKind}[]` `` for the thirteen
  scalar kinds (every kind except `json`), a template literal, so every
  position typed `kind: Column.Kind` stays a plain string on the wire
  and the dialect's type name is the element's followed by `[]`.
- **Refused at the declaration, at the type level and at run time,
  each naming the cure:**
  - a nested array, `Column.Array(Column.Array(...))`: "nested arrays
    are not supported";
  - a json element, `Column.Array(Column.Json(...))`: "json elements are
    not supported; declare `Column.Json` with an array schema";
  - an element with no kind (an integer literal union, a bare
    `Schema.String`): "the element column has no kind; declare one"
    (the cure json.md and derived-values.md give for integer literal
    unions: a numeric constructor beside the check, or a codec over a
    numeric base).
- **Nullability.** `Column.Nullable` on the element allows null
  elements; on the array, a NULL column. The two are independent.
- **The value type** is `ReadonlyArray<Untagged<E>>` with the
  `orm/<kind>[]` brand and an optional phantom carrying the element
  column's value type (the json schema phantom's mechanism), so the ref
  surface reads the element type from the type alone. `Column.Untagged`
  strips the brand and the phantom at every value door, so a plain
  `["card"]` is accepted where the column's value is expected. Probed
  (see "Probes run"). Readonly because records are immutable values.
- **Piped metadata composes unchanged**: `Column.dbType`,
  `Column.meta`, `Column.defaultTo([])`, `Column.generated`.
  `Column.declarationOrder` and `Column.sortKey` on the array are
  refused (an array has no order); on the element they mean what they
  mean on a scalar, and they apply to `at(i)` and to slice 2's element
  predicates.

### Wire form, codec, driver, binding

- **Wire form.** A JS array of the element's wire forms, null for a
  null element: `["card", "cash"]`, `[1, null, 3]`,
  `["2026-01-02T03:04:05Z"]`. It is a JSON value, so `Wire.assert`
  accepts it, and the IR stays plain JSON for an HTTP adapter.
- **Encode (the door).** `Column.encode` runs each element through the
  element column's encode (a `Money` element becomes its cents, a
  Temporal its ISO text). A null element in a column whose element is
  not nullable is refused as a validation issue whose path names the
  index (`tags.2`), so a write fails with `Orm.ValidationFailed` like
  any other column.
- **Decode accepts both driver forms, and they are disjoint.** A driver
  hands an array column back either parsed (node-postgres and PGlite
  parse the array types they know) or as Postgres array text (both
  return text for an array of a type they do not know: an enum array
  came back as `"{card}"` from PGlite in the probe). The codec accepts a
  JS array, or a string starting with `{`, parsed by one function,
  `ArrayText.parse` (new, `src/query/ArrayText.ts`). This is not the
  sniffing json.md refused: there a string was a member of the value
  domain, so text and a json string were ambiguous; here an array value
  is never a string, so a string is always the text form.
- **The text parser** follows Postgres' array output rules: `{}` is
  empty; elements separated by `,`; an unquoted `NULL` (any case) is a
  null element and a quoted `"NULL"` is the text `NULL`; inside quotes
  `\"` and `\\` are escapes; whitespace around unquoted elements is
  dropped. Refused by name: text with a dimension decoration
  (`[0:1]={1,2}`, an array whose lower bound is not 1), and a nested
  `{` (a multi-dimensional value in a column declared one-dimensional,
  which Postgres does not prevent). Each element text then becomes the
  form the element column's decoder already accepts for that type from
  the driver: integer and float kinds `Number(text)`, `int64` and
  `numeric` the text itself (as node-postgres hands them), `boolean`
  from `t`/`f`, `text` and the temporal kinds the text itself (the
  temporal decoders already read Postgres' output text through the
  driver text route). Then each element decodes through the element
  column, so a `Literal` element outside its union, or a custom
  column's failing `decode`, is a decode issue naming the column and the
  index.
- **The driver text route gains the temporal array types.** The probe
  showed PGlite parsing `timestamptz[]` and `date[]` into arrays of JS
  `Date`, which the element decoders refuse (the generic non-JSON
  refusal). So `PGliteDialect` installs identity parsers for the array
  type OIDs 1115 (`timestamp[]`), 1185 (`timestamptz[]`), 1182
  (`date[]`), 1183 (`time[]`) and 1187 (`interval[]`) beside the four
  scalar temporal OIDs, and the node-postgres setup documents the same
  `setTypeParser` lines; those columns then arrive as array text and
  decode through the parser above.
- **Binding on Postgres is array literal text, formatted by the ORM.**
  The kysely binder turns an array-valued parameter into Postgres array
  literal text (`ArrayText.format`: every element double-quoted with
  `"` and `\` escaped, a null element as unquoted `NULL`, `{}` for
  empty). The probe showed why the ORM formats it rather than handing
  the driver a JS array: PGlite bound a JS array correctly for `text[]`
  and `int[]` but failed on an enum array ("malformed array literal"),
  while array text bound correctly for every type tried, enum arrays
  included. Postgres infers the parameter's type from the other side of
  the operator (`col @> $1`, `col = $1`, `SET col = $1`), so the ORM
  never names the element's physical type, and enum arrays work without
  the ORM knowing the enum. An `in` list over an array column binds
  each member this way.
- **Kysely schema compatibility.** `Naming.ColumnCompatible` gains an
  array arm: an array model column is compatible with a database column
  typed `X[]` or `readonly X[]` where `X` is compatible with the element
  under the existing rules, or with `string` (a column the codegen typed
  as text, which the codec reads).
- **Serialization.** `toJSON` writes an array column as an array of the
  elements' serialized forms (a Temporal as ISO text, a bigint as a
  string, a custom column as its encoded form); `Model.Serialized` types
  it as `Serialized<E>[]`.
- **Criteria.** `where({ tags: ["a", "b"] })` is whole-array equality,
  one value, as for a json column; `in` over arrays is the ref form,
  `r.tags.in([["a"], ["b"]])`.

### The operator surface

```ts
// whole-array equality (element order matters; NULL elements equal each other)
SomeModel.where((r) => r.tags.eq(["a", "b"]));
SomeModel.where((r) => r.tags.neq([]));
SomeModel.where((r) => r.tags.in([["a"], ["b"]]));
SomeModel.where({ tags: ["a", "b"] });               // the criteria form of eq

// containment
Template.where((t) => t.acceptedPaymentMethods.has("card"));
Template.where((t) => t.acceptedPaymentMethods.contains(["card", "cash"]));   // has both
Template.where((t) => t.acceptedPaymentMethods.containedBy(["card", "cash"])); // nothing else
Template.where((t) => t.acceptedPaymentMethods.overlaps(["card", "credits"])); // has either

// derived values
SomeModel.where((r) => r.tags.length().gte(2));
SomeModel.where((r) => r.tags.at(0).eq("featured"));
SomeModel.order((r) => r.tags.length(), "desc");
SomeModel.order((r) => r.tags.at(0), "asc", { nulls: "last" });
SomeModel.select((r) => [r.id, r.tags.length(), r.tags.at(-1)]);
SomeModel.groupBy((r) => r.tags.length()).aggregate((g) => ({ n: g.count() }));

// through a singular association: the derivation is pushed inside the scalar
Booking.where((b) => b.template.acceptedPaymentMethods.has("card"));

// refused at the type level
SomeModel.order((r) => r.tags);                       // an array has no order
Template.where((t) => t.acceptedPaymentMethods.has("cheque")); // not in the union
SomeModel.where((r) => r.scores.has(null));           // a null needle never matches
SomeModel.max((r) => r.tags);                         // min/max need an order
```

- **Equality family**: `eq`, `neq`, `in`, and `isNull`/`isNotNull` on a
  nullable array column. `eq` and `neq` take a list whose element type
  is the element's untagged type including null when the element is
  nullable; a ref of the same array type from the enclosing builder is
  accepted as for any column (a correlated comparison).
- **Containment**: `has(element)`, `contains(list)`,
  `containedBy(list)`, `overlaps(list)`. The needle's element type is
  the element's untagged type without null: Postgres never matches a
  null in a needle (`@>` with `ARRAY[NULL]` is false, probe row 1), so
  a null needle is a compile error and, for IR built by hand, refused at
  the door. "Has a null element" is slice 2's
  `r.scores.some((s) => s.isNull())`.
- **`length()`** yields an `int32` derived ref (`cardinality` returns
  integer). Nullable only when the array column is.
- **`at(index)`** yields a derived ref over the element column, always
  nullable (out of range, or a null element). Zero-based: `at(0)` is the
  first element. A negative index counts from the end, `at(-1)` the last
  element, as json's `at` reads `f.tags[-1]`. The index is a literal
  integer, refused at the builder otherwise.
- **Not offered**: `gt`/`gte`/`lt`/`lte`, `like`, `order`, `min`/`max`
  and `sum`/`avg` picks. The array ref carries `unorderableSym`, which
  the order floors reject, and `jsonRefSym`'s twin (`arrayRefSym`),
  which keeps it out of the numeric and min/max picks.
- **Grouping and `distinct` by a whole array value are offered**: they
  follow from equality, Postgres groups arrays by `=`, and the matcher's
  group keys intern an array as a tuple of element wire forms through
  the element column (the custom-columns rule), so the two executors
  bucket the same rows together.

### IR

No new arm, no new op. Equality is the existing operand arm with an
array value:

```ts
{ operand: { column: "tags" }, op: "eq", value: ["a", "b"] }
```

The four containment filters are boolean-valued derivations compared to
`true`; `length` and `at` are derivations with the output their kind
names:

```ts
// r.tags.has("a")
{ operand: { derived: { of: { column: "tags" }, name: "orm.array.has",
                        args: { value: "a" }, kind: "boolean" } },
  op: "eq", value: true }

// r.tags.contains(["a", "b"]); containedBy and overlaps take the same args
{ operand: { derived: { of: { column: "tags" }, name: "orm.array.contains",
                        args: { list: ["a", "b"] }, kind: "boolean" } },
  op: "eq", value: true }

// r.tags.length()
{ derived: { of: { column: "tags" }, name: "orm.array.length", args: {}, kind: "int32" } }

// r.tags.at(0)
{ derived: { of: { column: "tags" }, name: "orm.array.at", args: { index: 0 }, kind: "text" } }
```

- **Definitions** live in `src/query/Derived.ts` beside `among`, `at`
  and `startOf`, registered as built-ins so a node rehydrated from JSON
  evaluates with no configuration. Input: every array kind (a list
  computed from the scalar kinds). `has`, `contains`, `containedBy`,
  `overlaps` output `Column.Boolean`; `length` outputs `Column.Int32`;
  `at` outputs the element column, applied at the use (the `at`
  precedent: the output depends on the use). Arguments are element wire
  forms, encoded at the door through the element column by the ref
  sugar, since derivation args are opaque to core.
- **Public carriers**: an `Arrays` namespace exported beside `Json`,
  holding `Arrays.has`, `Arrays.contains`, `Arrays.containedBy`,
  `Arrays.overlaps`, `Arrays.length`, `Arrays.at` (pending definitions
  built on first access, as `Json.at` is), and `ArrayText.parse`/
  `ArrayText.format` for applications that read or write array text
  outside the ORM. The ref methods are the sugar.
- **Why derivations and not custom conditions or new ops** (listed
  under "Choices for Patrick"). Json made `contains`/`has` custom
  conditions, whose arguments carry a column name, so they work only on
  an own column. As derivations the array predicates work on any
  operand: an own column, a singular association path
  (`b.template.acceptedPaymentMethods.has("card")`, which the
  derived-values push-inside rule turns into one scalar subquery), a
  derived array (slice 2's `append`), and a collected array (slice 2's
  `collect`, as a scalar). New members of the closed `Query.Op` set
  would put an obligation on every adapter and consumer for operators
  that mean nothing on any other kind; gaps.md §4 records that a new
  operator "is now a definition plus a binding".

### Postgres SQL

Bound in a new default plugin, `coreArrays(dialect)` (name
`orm.arrays`), mounted by the kysely adapter beside `orm.derivations`
and `orm.json`, with bindings on Postgres only. `$n` is a parameter;
`ArrayText.format` produces every array parameter.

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

- **A boolean operand compared to `true` compiles as the bare
  operand.** The kysely adapter compiles `{ operand, op: "eq", value:
  true }` whose operand's kind is `boolean` as the operand alone, not as
  `(x) = $2`. The two are exactly equal under three-valued logic (`NULL =
  true` is NULL, and so is `NULL`; under `NOT` both stay NULL), and the
  bare form is the one a GIN index on the column serves; a bound `true`
  parameter would keep a generic plan from simplifying `x = true` to
  `x`.
- **`has` uses `@>`, not `= ANY`.** With a NULL element in the array and
  the needle absent, `x = ANY(col)` is NULL while `col @> '{x}'` is false
  (probe row 12). `@>` gives a two-valued answer for a non-null column,
  so `not(has(x))` keeps rows whose array holds a NULL, and it is the
  form a GIN index serves. Listed under "Choices for Patrick".
- **`cardinality`, not `array_length`.** `array_length('{}', 1)` is
  NULL; `cardinality('{}')` is 0 (probe row 13).

### Matcher semantics (equal to Postgres, every row probed)

The matcher reads an array column's row value through the column
context (the `columns` hook), normalizing array text to the wire form
with `ArrayText.parse`, so evaluators always receive a JS array of
element wire forms (rule 3, wire in). Element equality is the element
kind's equality the matcher already uses for scalars (numbers by value,
`numeric` through `Decimal.compare`, temporal values by value, durations
by Postgres' convention).

| Operation | NULL column | Empty array | NULL elements | Duplicates |
| --- | --- | --- | --- | --- |
| `eq(list)` | UNKNOWN | equal only to `[]` | a NULL element equals a NULL element (`ARRAY[NULL] = ARRAY[NULL]` is true) | count: `[1,1]` is not `[1]`; order counts: `[1,2]` is not `[2,1]` |
| `neq(list)` | UNKNOWN | negation of `eq` | as `eq` | as `eq` |
| `has(x)` | UNKNOWN | false | never match `x` | irrelevant |
| `contains(list)` | UNKNOWN | true only for `contains([])` | in the column: ignored | ignored: `[1] @> [1,1]` is true |
| `containedBy(list)` | UNKNOWN | `[] <@ list` is true | a NULL element in the column makes it false | ignored |
| `overlaps(list)` | UNKNOWN | false | ignored | ignored |
| `length()` | NULL | 0 | counted | counted |
| `at(i)` | NULL | NULL | a NULL element reads NULL | positional |

`at(i)` out of range (either direction) is NULL. `at(-k)` with `k`
greater than the length is NULL (Postgres reads an index of 0 or less as
NULL, probe row 14). Each row of this table is one row of the parity
matrix.

### Type-level behaviour

- The element type flows from the declaration into every needle and
  every derived ref: `has` on a literal-union element accepts only the
  union's members; `at(0)` yields a ref over the element's type with
  null added; `length()` yields a number ref.
- Compile errors: an out-of-union literal; a null needle; `has` (or any
  array operator) on a non-array column; `gt`/`like` on an array;
  `order` by a whole array; an array ref in a `sum`/`avg`/`min`/`max`
  pick; every array operator under a registration without
  `arrayColumns` (the operator returns `Orm.TypeError`); and the three
  declaration refusals above.
- The ref family is `ColumnRef`'s base block plus an
  `ArrayOperators<V>` block chosen in `RefOperators` by `IsArray<V>`
  (the kind brand ends in `[]`), tested before the string and number
  arms, as `IsJson` is. `ScalarRef` (a path-reached array) and
  `DerivedRef` (slice 2's derived arrays, `collect` as a scalar) carry
  the same block.

### Tests for slice 1

- **Codec** (`tests/runtime/arrays.test.ts`): the text parser matrix
  (empty, quoting, `NULL` against `"NULL"`, escapes, whitespace, empty
  string element, bounds decoration and nesting refused by name), a
  parsed array and the same array as text decoding to the same record,
  element decode failures naming the index, the declaration refusals,
  encode refusing a null element in a non-nullable element with the
  index in the issue path.
- **Matcher against PGlite**: the semantics table above, every row, as
  twins in `tests/integration/kysely.test.ts` and in the runtime suite
  through FakeAdapter, plus each row again through a JSON round trip of
  the node (the built-in table).
- **Binding**: `ArrayText.format` round trips through Postgres for
  text with quotes, backslashes, commas, braces, empty strings, NULL,
  for an enum array, a `timestamptz[]` and an `int8[]`; the binder's
  refusal on SQLite and MySQL.
- **Driver**: `PGliteDialect` hands the temporal array types back as
  text, and they decode to Temporal values.
- **Types** (`tests/types/arrays.test-d.ts`): the element type flowing
  into needles, `at` and `length`; every compile error listed above;
  `Untagged` and `Serialized` of an array column.
- **Capability**: an isolated program `tests/registry/arrays-sqlite`
  (excluded from the root tsconfig like `json-undeclared`) where every
  array operator and write slot is `Orm.TypeError`, and the main
  program (Postgres) where they are not; `tests/registry/unregistered`
  gains the gated case.
- **Positions**: `length` and `at` in where, order (with `nulls`),
  group key, aggregate pick, projection, and through a singular path;
  the derived-values composition suite already covers the machinery,
  so these are leaf pins only.
- **Plugin survival**: the nine plugins pass a statement carrying an
  array derivation and an array-valued condition through unchanged, or
  refuse it by name.

## Slice 2: element predicates, derived arrays, `collect`

### Element predicates: `some`, `none`, `every`

```ts
SomeModel.where((r) => r.tags.some((t) => t.like("urgent%")));
SomeModel.where((r) => r.scores.every((s) => s.gte(50)));
SomeModel.where((r) => r.scores.none((s) => s.isNull()));
SomeModel.where((r) => r.tags.some());     // at least one element
SomeModel.where((r) => r.tags.none());     // empty, or the column is NULL
```

- **The element ref** in the filter offers the element's own operator
  block (equality, comparison when the element is orderable, `like` on
  text, `isNull` when the element is nullable, a declared order through
  `among`), with literal values only. A ref from the outer builder as a
  comparison value is a compile error and refused by name at run time
  ("element predicates compare elements to values"): the inner scope is
  one column with no table to correlate through.
- **Semantics are the association words' semantics.** `some(X)`: at
  least one element satisfies `X`. `none(X)` is `not some(X)`.
  `every(X)` is `not some(not X)`: an empty array and a NULL array pass,
  and an element where `X` is UNKNOWN (a NULL element under `gte`) does
  not witness against it. This is `ExistsRef.every`'s rule, so the same
  word means the same thing on a hasMany and on an array. It differs
  from Postgres' `x = ALL(col)`, which is NULL when an element is NULL
  (probe row 12); listed under "Choices for Patrick".
- **A NULL array behaves as an empty one** for all three words (SQL
  `EXISTS` over `unnest(NULL)` finds no row, probe row 20), matching the
  association rule that a belongsTo with a NULL foreign key counts as
  none. This differs from slice 1's `has(x)`, which is UNKNOWN on a NULL
  column. The docs state the pair side by side:
  `not(r.tags.has("a"))` excludes NULL arrays; `r.tags.none((t) =>
  t.eq("a"))` includes them.
- `every` requires a filter, as on associations; `some()` and `none()`
  without one ask about emptiness (Prisma's `isEmpty` is `none()`).

**IR: one new condition arm, element existence.**

```ts
| {
    readonly elements: {
      /** The array operand: an own column, a path scalar, or a derivation. */
      readonly of: StatementOperand;
      /** The element kind, for the matcher's comparisons. */
      readonly kind: Column.Kind;
      /** Over the element, read as the column `value` of a one-column
       * scope. An empty list means "any element". */
      readonly conditions: readonly ElementCondition[];
    };
  }

/** The closed language inside an element arm: comparisons of the element
 * (or a derivation over it) to literal values, and the combinators. No
 * subquery, exists, scalar, custom, native, outer column, or nested
 * element arm. Its own type, so no condition walker descends into it by
 * accident: it holds no table column to qualify and no scalar to gate. */
type ElementCondition =
  | { readonly operand: Operand<{ readonly column: "value" }>; readonly op: Op; readonly value: unknown }
  | { readonly or: readonly ElementCondition[] }
  | { readonly and: readonly ElementCondition[] }
  | { readonly not: ElementCondition };
```

`none` and `every` are `{ not: ... }` around the arm, as association
`none`/`every` are around `exists`. `Query.Condition.operands` and
`withOperands` answer `[elements.of]` for the arm, so the walkers that
descend into scalar leaves and the qualification of `of` in a composed
filter work with no other change (the "a new arm with operands is added
in these two functions and nowhere else" rule in `Query.ts`).

**Why an arm and not a derivation.** A derivation's arguments are
opaque literals and its evaluator is a pure function of one value; an
element predicate needs the matcher to evaluate a condition per element
and the adapter to compile a condition inside a subquery. An arm with a
closed inner type gives both executors that, without a new operand leaf
(which would reach every fold in the codebase).

**Postgres SQL:**

```sql
-- some(X)
EXISTS (SELECT 1 FROM unnest(<of>) AS "$e"("value") WHERE <X over "$e"."value">)
-- none(X)
NOT EXISTS (SELECT 1 FROM unnest(<of>) AS "$e"("value") WHERE <X>)
-- every(X)
NOT EXISTS (SELECT 1 FROM unnest(<of>) AS "$e"("value") WHERE NOT (<X>))
```

`$e` cannot collide: arrays do not nest, and an element arm inside an
association filter sits in its own subquery scope.

**Matcher.** Evaluate `of` to a JS array (null for a NULL array, then
false); for each element, evaluate the inner conditions with the
matcher's own condition evaluator over the one-column row `{ value:
element }`, with the element column as the column context; true when any
element yields true. UNKNOWN never counts as true, so the arm is always
two-valued, as `EXISTS` is.

### Derived arrays: `append`, `remove`, `concat`

```ts
SomeModel.where((r) => r.tags.append("new").length().gt(3));
SomeModel.select((r) => [r.id, r.tags.remove("draft")]);
SomeModel.annotate((r) => ({ all: r.tags.concat(["x", "y"]) }));
// atomic write, once computed values in writes exist:
SomeModel.where({ id }).updateAll((r) => ({ tags: r.tags.append("new") }));
```

| Derivation | Args | Postgres | Matcher |
| --- | --- | --- | --- |
| `orm.array.append` | `{ value }` | `CASE WHEN (of) IS NULL THEN NULL ELSE array_append(of, $1) END` | `[...a, value]` |
| `orm.array.remove` | `{ value }` | `array_remove(of, $1)` | every element not distinct from `value` dropped |
| `orm.array.concat` | `{ list }` | `CASE WHEN (of) IS NULL THEN NULL ELSE array_cat(of, $1) END` | `[...a, ...list]` |

- Output: the same array column as the input, so `append` on a
  `Literal` array accepts only the union's members and the result
  decodes through the input column.
- **Strict null.** A NULL array gives NULL, the derivation contract's
  rule 2. Postgres' `array_append(NULL, 1)` and `NULL || '{1}'` give
  `{1}` (probe row 15), so those two bindings carry the `CASE` guard;
  `array_remove(NULL, 1)` is already NULL. The consequence for writes:
  appending to a NULL column leaves it NULL. Listed under "Choices for
  Patrick".
- `remove(null)` removes every NULL element (Postgres compares with "is
  not distinct from": `array_remove('{1,NULL}', NULL)` is `{1}`, probe
  row 15), offered only when the element is nullable; `append(null)` the
  same.
- A derived array is never orderable and never a group key in this
  slice (a whole-array key over a derivation adds nothing a person has
  asked for); it is valid in `where` (every slice 1 operator chains off
  it), projection, annotations, and, once that change exists, write
  values.

### `collect`: the array aggregate, at three grains

```ts
// whole relation: one array
const names = await Thing.where({ archived: false }).collect((t) => t.name);
// readonly string[]

// per record: a scalar, usable in where, annotate and preloads (never in order: an array has no order)
SomeModel.where((m) => m.things.collect((t) => t.name).has("intro"));
SomeModel.annotate((m) => ({ names: m.things.collect((t) => t.name) }));
SomeModel.includes({ things: Preload.aggregate(Thing, (t) => t.collect((x) => x.name)) });
await record.things.collect((t) => t.name);

// per group
SomeModel.groupBy((m) => m.kind).aggregate((g) => ({
  names: g.collect((m) => m.name, { order: (m) => m.createdAt, direction: "desc" }),
  distinctTags: g.collect((m) => m.label, { distinct: true }),
}));
```

- **Name**: `collect`, a verb like its neighbours. Alternatives listed
  under "Choices for Patrick".
- **NULL values are skipped**, as every other aggregate skips them in
  every executor ("NULL data never contributes to any aggregate",
  `Query.GroupAggregate`). Postgres' `array_agg` keeps NULLs (probe row
  16), so the binding adds `FILTER (WHERE v IS NOT NULL)`. The result's
  element type is the picked column's type without null.
- **Zero rows give an empty array, never null.** Postgres' `array_agg`
  over zero rows is NULL (probe row 17); the binding wraps it in
  `coalesce(..., '{}')`. The empty list is the empty-set value the way
  `count`'s 0 is, and the type is `readonly E[]` with no `| null`.
- **Element order is always stated.** `array_agg` without `ORDER BY`
  has no defined order, and the matcher would follow row order, so
  parity needs an order on both sides. The builder always writes one
  into the IR: the `order` option's pick and direction (any orderable
  own column or column-rooted derived ref of the target), followed by
  the collected value ascending as the tie-break; with no `order`
  option, the collected value ascending alone. NULL placement of the
  order key follows the dialect default, overridable with `nulls`, as in
  `order`.
- **`distinct: true`** deduplicates by the element kind's equality.
  Postgres requires `ORDER BY` of an `array_agg(DISTINCT ...)` to use
  only the aggregated value, so `distinct` with an `order` option is a
  compile error and refused by name.
- **What can be collected**: an own column or a column-rooted derived
  ref of a scalar kind. A json value and an array value are refused
  (no json elements, no nested arrays).
- **`having` over a collected array is refused** by name in this slice:
  `GroupHaving` compares an aggregate to a literal with an op, and the
  questions worth asking of an array (`has`, `length`) are derivations
  over the aggregate, which `having` has no arm for.

**IR.** `Aggregate.Verb` gains `"collect"`; the kind table gives
`kindOf("collect", k) = k + "[]"`. The collect form of `GroupAggregate`
and of `Scalar.select` carries its order and distinct flag:

```ts
| {
    readonly agg: "collect";
    readonly operand: LocalOperand;
    readonly kind: Column.Kind;          // "text[]"
    readonly order: readonly {           // required; the builder always writes it
      readonly operand: LocalOperand;
      readonly direction: "asc" | "desc";
      readonly nulls?: "first" | "last";
    }[];
    readonly distinct?: true;
  }
```

**Postgres SQL** (the adapter casts nothing for `collect`, as for
`min`/`max`: the result's type is the operand's array type):

```sql
coalesce(array_agg(v ORDER BY k DESC, v ASC) FILTER (WHERE v IS NOT NULL), '{}')
coalesce(array_agg(DISTINCT v ORDER BY v ASC) FILTER (WHERE v IS NOT NULL), '{}')
-- per record, inside the existing scalar subquery
(SELECT coalesce(array_agg(things.name ORDER BY things.name) FILTER (WHERE things.name IS NOT NULL), '{}')
   FROM things WHERE things.some_model_id = some_models.id)
```

**Executors.** The matcher's scalar fold and FakeAdapter's group fold:
drop NULL values, sort by the order entries (the element kind's
`Column.compare`, the dialect's NULL placement), deduplicate when
`distinct`, return `[]` for no rows. `lower-scalar-aggregates` folds an
absent group to `[]` for `collect` (today: 0 for `count`, NULL for the
rest). The result decodes through `Column.Array(picked column)`.

**Serving.** An aggregate preload's identity is (verb, picked column,
scope set); for `collect` it also includes the order entries and the
distinct flag, at the runtime key, in the alias, and at the type-level
served overload, so a demand with one order never serves an access with
another. A collected array is a valid annotation; it serializes under
the loaded-only rule like any annotation.

### What slice 2 needs from computed values in writes

Slice 2's derived arrays are ordinary derived refs, so an atomic append
needs nothing array-specific from that change, only these five things,
which the change's design record settles:

1. **An operand-valued change.** `Update.changes` today maps a column
   to a literal wire value, and a literal array or a json text is
   itself a JSON value, so a computed change needs its own tagged form
   (for example `{ operand: LocalOperand }` beside `{ value }`) that no
   literal can be mistaken for.
2. **Admission rule**: a column-rooted derived ref over the same row,
   whose output column's kind equals the target column's kind
   (`text[]` into a `text[]` column). Scalar-rooted operands
   (`m.things.collect(...)` into a column) are a separate question the
   change may leave refused.
3. **Executors**: the kysely adapter compiles `SET tags = <operand>`
   (one statement, so the row lock makes concurrent appends safe); the
   in-memory executors fold the operand over the row's old wire values
   (`Lower.operandOver`, the existing seam) before writing.
4. **Validation and hooks**: a computed value is not known at the door,
   so encode-on-write validation cannot run on it; the change must say
   what `Orm.ValidationFailed`, before-hooks and their patches see for
   a computed column (for an array: a NULL element appended to a
   non-nullable element column is the case to cover; the builder can
   refuse `append(null)` by type, which slice 2 already does).
5. **NULL arrays**: under strict null, `append` on a NULL column leaves
   it NULL; the change documents this where it introduces computed
   writes, since that is where a person meets it.

Until that change lands, `append`/`remove`/`concat` work in reads and a
write is a read followed by `record.update({ tags: [...record.tags,
"new"] })`, guarded by `Column.lockVersion` where concurrency matters.

### Tests for slice 2

- The element-arm parity matrix on both executors: `some`/`none`/
  `every` over an empty array, a NULL array, NULL elements with a
  comparison (UNKNOWN), all elements passing, one failing; `some()`
  and `none()` without a filter; the arm through a singular path and
  over a derived array; the correlation refusal.
- The arm through every walker: qualification inside a composed
  `filter`, an element arm inside an association `some` filter (the
  `$e` scope), `Condition.operands`, JSON round trip, the capability
  gate.
- `append`/`remove`/`concat` leaf parity (NULL column, NULL element,
  duplicates for `remove`), and the `CASE` guard pinned against PGlite.
- `collect` at each grain on both executors: zero rows (`[]`), NULL
  values skipped, order with ties, `distinct`, `distinct` with `order`
  refused, `having` refused, through a path; the scalar plugin's empty
  group; preload serving keyed on order and distinct; decode of an
  enum element and a temporal element.
- Types: the element ref's operator block, `every` requiring a filter,
  `collect`'s result type (`readonly E[]`, never null), the
  `distinct`-with-`order` compile error.

## Slice 3: grouping by element

```ts
// aggregate form: rows per tag
const perTag = await SomeModel.groupBy((r) => r.tags.each())
  .aggregate((g) => ({ n: g.count(), total: g.sum((r) => r.value) }))
  .all();
// RecordTuple.Map<[string, { n: number; total: number | null }]>
perTag.get("urgent"); // { n: 4, total: 120 } | undefined

// with another key
SomeModel.groupBy((r) => [r.tags.each(), r.kind]).aggregate((g) => ({ n: g.count() }));

// buckets form: records per tag (a record appears under each of its tags)
const buckets = await SomeModel.groupBy((r) => r.tags.each()).all();
buckets.get("urgent"); // SomeModel records whose tags hold "urgent"
```

### Semantics

- **One membership per distinct element per row.** A row with tags
  `["a", "b"]` is in group `a` and group `b`; a row with `["a", "a"]`
  is in group `a` once. So `count()` is the number of rows per tag and
  `sum` adds each row's value once per tag. Postgres' plain
  `unnest` counts occurrences (probe row 19: `a` counted 3 from
  `['a','b']` and `['a','a']`); the design deduplicates per row. Listed
  under "Choices for Patrick".
- **A row whose array is empty or NULL is in no group.** A NULL element
  forms the NULL group, as a NULL key does for any grouping. Listed
  under "Choices for Patrick" (the alternative puts empty and NULL
  arrays under the NULL key too, where they cannot be told apart from
  NULL elements).
- **At most one `each()` per grouping**, refused by name otherwise (two
  would group by the cross product of two arrays, which nobody asks for
  by accident).
- Keys are not narrowed: a record in bucket `"card"` is not typed as
  holding `"card"` (no type expresses "an array containing this
  member").

### Designs considered

**A. A set-returning derivation as the key.** `each` is a derivation
(`orm.array.each`) in `Group.keys`, compiled by the adapter as a
lateral `unnest` when it meets it. No new arm. Rejected: a derivation
yields one value per row by contract, and every generic consumer that
folds an operand (the matcher, `kindOf`, `translate-driver-dates`, the
bucket form's annotations) would compute one value where there are
several, silently, unless each one learned to check for this name. It
is a new arm disguised as an old one.

**B. A fan-out group key arm (chosen).** `Group.keys` holds
`GroupKey`, which is a `LocalOperand` or `{ each: LocalOperand; kind }`.
A statement with an `each` key pairs each row with each distinct element
of that operand, and the other keys and every aggregate run over the
pairs. Exhaustive consumers of `keys` fail to compile until they handle
the arm, which is the point; the rest of the statement is unchanged.

**C. A client-side plan.** Fetch each row's array and the aggregate
inputs, fan out and aggregate in memory. Correct on every adapter and
the obvious cure for one without `arrayColumns`, but it loads every row
to return one number per tag, the cost aggregation exists to avoid.
Kept as the shape of a possible later plugin, not the design.

B is chosen: it is exact on both executors, it is one lateral join in
SQL, and the type system finds every place that must handle it.

### IR (design B)

```ts
export type GroupKey =
  | LocalOperand
  | {
      /** Fan-out: the row is paired with each DISTINCT element of this
       * array operand; a row whose array is empty or NULL yields no
       * pair. At most one per statement. The key's value is the element. */
      readonly each: LocalOperand;
      /** The element kind (decode, the matcher's equality, the casts). */
      readonly kind: Column.Kind;
    };

export type Group = {
  ...
  readonly keys: readonly GroupKey[];
};
```

The key comes back under its positional alias `$g:<index>` like every
key, and decodes through the element column (carried in process on the
node, as derived keys carry their output column).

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
distinct element per row (probed: an enum array grouped this way gave
one row per label); `INNER JOIN LATERAL ... ON true` drops rows whose
array is empty or NULL. `WHERE` filters the base rows; it references
only `some_models` columns, so evaluating it per pair selects the same
rows.

### Executors and the bucket form

- **Matcher and FakeAdapter**: for each row passing the conditions,
  evaluate the `each` operand, deduplicate its elements by the element
  kind's equality (one NULL key at most), emit one pair per element,
  then group the pairs by all keys and fold the aggregates over the
  pairs, exactly as the existing group fold does over rows.
- **The bucket form needs no new IR.** `groupBy(...).all()` already asks
  the database for each derived key beside each row (the annotation
  arm). For an `each` key it annotates the array operand itself (no
  annotation when it is a bare own column, which the row already holds),
  and the client-side partition puts the record into the bucket of each
  distinct element, through the same group-key interning by element
  wire form, so both forms bucket the same rows under the same keys.
- **Plugins**: `translate-driver-dates` reads an `each` key's kind as
  the element kind; the scalar and projection plugins never see a group
  statement's keys; every other plugin passes the arm through or is
  refused by name (pinned).

### Tests for slice 3

- Both executors, aggregate form: duplicates within a row counted
  once, empty and NULL arrays in no group, NULL elements in the NULL
  group, a second plain key, `having`, `sum` over the pairs, two `each`
  keys refused, the capability gate on an adapter without
  `arrayColumns`.
- Bucket form: a record in several buckets, the same keys as the
  aggregate form for the same rows, an `each` over a derived array
  riding the annotation.
- Types: the key type is the element type (with null when the element
  is nullable); records not narrowed; `each()` outside a `groupBy` pick
  is a compile error.

## Refused, by name

Each is refused at the type level where the type can see it, and at run
time with a message naming the operation and the cure:

- `Column.Array` over an array (nested arrays), over a json column, or
  over an element with no kind.
- `Column.declarationOrder` and `Column.sortKey` piped onto an array
  column.
- Ordering by a whole array (own column, path scalar, derived array,
  collected array); `gt`/`gte`/`lt`/`lte`/`like` on an array;
  `min`/`max`/`sum`/`avg` over an array.
- A null element in a needle (`has`, `contains`, `containedBy`,
  `overlaps`); a non-integer `at` index.
- A null element written to a column whose element is not nullable
  (`Orm.ValidationFailed`, the index in the issue path).
- Array text with a dimension decoration or nesting, at decode.
- An outer-builder ref inside an element predicate.
- `collect` over a json or array value; `collect` with both `distinct`
  and `order`; `having` over a collected array.
- More than one `each()` key in one grouping.
- Every array operator, derived value and write slot under a
  registration without `arrayColumns` (`Orm.TypeError`); at run time,
  the element arm and the `each` key on an adapter without the
  capability, an unbound array derivation, and an array-valued
  parameter bound on MySQL or SQLite.
- Arrays of foreign keys as associations, and nested arrays: out of
  scope by decision.

## Pinned divergences

- **Arrays with a lower bound other than 1.** Postgres keeps them
  (`'[0:1]={1,2}'`), compares them unequal to the same elements with
  lower bound 1, and subscripts them from their own bound (probe row
  18). The ORM never writes one. Text with a bounds decoration is
  refused at decode; a driver that parses such an array drops the
  bound, so `eq` and `at` on such a row differ between Postgres and the
  matcher. Documented, not cured.
- **Element types whose database equality is not their text's
  equality** (`citext[]`, a nondeterministic collation) diverge in the
  matcher exactly as the scalar column of that type does today.
- **Precision**: elements inherit their scalar kind's pinned
  divergences (an integer beyond 2^53 under `Int64.number`, the
  duration convention), no new ones.

## The emulation ticket stays open

What the MySQL and SQLite ticket would add, and why nothing here blocks
it: the kind (`text[]`), the wire form (a JS array of element wire
forms), the ref surface, and every IR shape are dialect-free. An
emulating adapter would declare `arrayColumns` for its dialect; its
binder would write an array parameter as JSON text instead of Postgres
array text (an array at a bind position is always an array column's
value, so the choice needs no column knowledge); the codec already
accepts a parsed array, and JSON text is told apart from Postgres array
text by its first character (`[` against `{`, since bounds-decorated
Postgres text is refused); and each derivation, the element arm and the
`each` key get a binding over that dialect's JSON functions
(`json_each`, `JSON_TABLE`), with the matcher unchanged because it is
the definition of the semantics. The open points the ticket already
names (element types JSON cannot carry losslessly, NULL-element
semantics in JSON functions) stay the ticket's.

## Choices for Patrick

Each is decided in this record as stated first; the alternative follows.

1. **Containment filters as boolean derivations.** `has`, `contains`,
   `containedBy`, `overlaps` are derivations compared to `true`, so they
   work through a singular association path and over derived and
   collected arrays. Alternative: json's route, custom conditions, which
   only work on an own column.
2. **`has` compiles to `@>`, not `= ANY`.** On an array holding a NULL
   and not holding the needle, `has` is false rather than UNKNOWN, so
   `not(has(x))` keeps that row, and a GIN index serves it.
   Alternative: `= ANY`, Postgres' other spelling, where that row is
   excluded from both `has` and `not(has)`.
3. **`every` uses the association rule.** Empty and NULL arrays pass,
   and a NULL element where the filter is UNKNOWN does not fail it.
   Alternative: Postgres' `= ALL` rule, where a NULL element makes the
   whole answer UNKNOWN, so the row is excluded.
4. **`at(-1)` reads the last element**, as json's `at` does.
   Alternative: refuse negative indexes, as Django does.
5. **`append`/`concat` on a NULL array give NULL** (the derivation
   contract's strict-null rule), so an atomic append to a NULL column
   leaves it NULL. Alternative: Postgres' own behaviour, where a NULL
   array acts as empty and the append gives `[x]`; that needs a new
   per-definition exception to the strict-null rule.
6. **The aggregate verb is named `collect`.** Alternatives: `arrayAgg`
   (the SQL name), `list`.
7. **`collect` skips NULL values**, as every other aggregate does here.
   Alternative: keep them, as Postgres' `array_agg` and Django's
   `ArrayAgg` do, with a nullable element type.
8. **`collect` over zero rows gives `[]`**, never null. Alternative:
   null, as SQL and Django 5 and later do, with `| null` in the type.
9. **`collect` always has an order**: the collected value ascending
   unless an `order` option is given (with the value as the
   tie-break). Alternative: make `order` a required argument.
10. **Grouping by element counts a row once per distinct element.**
    `["a", "a"]` is one member of group `a`. Alternative: once per
    occurrence (plain `unnest`), so that row counts twice.
11. **Rows with an empty or NULL array are in no group.** Alternative:
    put them in the NULL group, where they mix with NULL elements.
12. **The grouping method is named `each()`**
    (`groupBy((r) => r.tags.each())`). Alternatives: `element()`,
    `unnest()`.
13. **Grouping and `distinct` by a whole array value are offered**,
    because equality is offered and both executors agree. Alternative:
    refuse them until someone asks.
14. **An unregistered program sees the array surface gated**, as json
    equality is. Alternative: treat an unregistered program as able,
    as typed-capabilities.md proposes for the portable surface, relying
    on the run-time refusals.
15. **Array derivations are core, bound on Postgres only**, which reads
    derived-values.md principle 3 as "bound where the column exists"
    (the same question as the open `startOf` ruling). Alternative: ship
    them as a plugin export, as that principle literally asks.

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
  `{1,NULL}` true. Binding: a JS array bound correctly for `text[]`,
  `int[]` and an empty array but failed for an enum array; array
  literal text bound correctly for an enum array, `timestamptz[]` and
  `date[]`; an enum array came back as text `{card}`, `timestamptz[]`
  and `date[]` as arrays of JS `Date`. The lateral `SELECT DISTINCT`
  over an enum array and the `CASE`-guarded `array_append` in an
  `UPDATE` both ran as written above.
- **Types** (a scratch program compiled with the fork compiler, not
  kept). Mirroring `Column.ts`'s brand helpers: a kind brand on a
  readonly array plus an element phantom strips through `Untagged` to
  the plain element array, a literal union included; `KindOf` reads
  `"text[]"`; the element type flows into `has`, `contains`, `at` and
  the element ref of `some`/`every`; `Column.Array` refuses a nested
  array, a json element and an unkinded element at the type level; an
  out-of-union needle, a null needle, `isNull` on a non-nullable
  element, and `has` on a text column are compile errors; under a
  false capability the operators return `Orm.TypeError` and using the
  result as a where expression fails to compile. Not probed: the
  wiring into the real `RefOperators`, `ScalarRef` and `DerivedRef`
  blocks and its effect on type-check time; the build's first task is
  that probe, with the width-poisoning pins typed-capabilities.md
  requires.

## Sequencing

Slice 1 first (milestone 7 of crux-warden needs it): the kind and its
template-literal members, `ArrayText`, the codec, the driver parsers,
the binder, `ColumnCompatible`, serialization, the capability with its
type gate and isolated program, then the derivations and the ref block.
Then computed values in writes (its own record), then slice 2 (the
element arm, the three derived arrays, `collect`), then slice 3. Each
slice ends with the package's `pnpm typecheck`, `pnpm test` and lint,
and an independent review of the slice's diff.
