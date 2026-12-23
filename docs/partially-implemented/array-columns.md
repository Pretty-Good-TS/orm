# Array columns: `Column.Array`, its predicates, `pluck` per record and per group, grouping by element

Status: **slices 1 and 2 BUILT** (2026-12-22 and 2026-12-23; the records
are "As built, slice 1" and "As built, slice 2" below); slice 3 is
designed and not built. Date: 2026-12-21, revised the same
day after a design review (session b4eaab82, "Record 1" and section F)
and Patrick's rulings, and again on 2026-12-22 after his rulings on that
revision (operators as a plugin, one new condition form, kind `array`
with an element field, NULLs last by default). Three slices,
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
  [typed-capabilities.md](../designing/typed-capabilities.md) proposes.
- **Every order entry carries explicit NULL placement** (narrowed on
  2026-12-22: not over a non-nullable column), and the record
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

Rulings on the revision (2026-12-22):

- **The array operators are a plugin.** Their definitions and SQL
  bindings ship as a plugin; `Column.Array`, the codec and the types stay
  in core, gated by the capability the plugin contributes. (See "What is
  a plugin and what is core". This replaces the ruling that was pending
  on derived-values.md principle 3, for arrays only. `startOf` was ruled
  the same way on 2026-12-23.)
- **One new condition form takes a boolean-valued operand directly**,
  in place of "a boolean derivation compared to `true`". Json's `has`
  and `contains` move to it. (See "The `predicate` condition form".)
- **The kind is `"array"` with an `element` field**, in place of the
  string `"text[]"`. (See "The kind pair".)
- **ORM-wide: an order entry that states no NULL placement puts NULLs
  last, in both directions; an entry over a column the model declares
  non-nullable carries no placement at all.** `pluck` follows it here;
  `order()` itself is a separate change (see "NULL placement: the
  ORM-wide rule"). *Narrowed 2026-12-23: `order()` keeps the database's
  placement, so the rule holds for `pluck` and the hasOne row only.*
- **Everything else in the revision is accepted as designed.**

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
- **The three aggregate grains** ([aggregation.md](aggregation.md),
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
   kind is `"array"` and its element's kind sits beside it, its wire
   form is a JS array of the element's wire forms, its codec is built by
   the shared primitive, and every seam (encode at the door, bind,
   decode, matcher comparison by kind, group-key interning, serialize,
   the trait requirement check, introspection) delegates to the element
   column. Nothing inspects a value to decide it is an array.
2. **Operators are definitions, not new IR arms, wherever the
   derivation contract can hold them, and the definitions are a
   plugin's.** Slice 1 adds one condition form (`predicate`), which is
   not about arrays: it lets any boolean-valued operand be a condition.
   Slice 2 adds one condition arm (element existence) and extends
   `pluck` into the aggregate shapes; slice 3 adds one group-key arm.
   Each exists because the derivation contract cannot express it.
3. **Parity is Postgres' semantics, pinned case by case.** Nulls inside
   arrays, empty arrays, duplicates, and NULL arrays behave differently
   per operator in Postgres. Every cited case was run against PGlite on
   2026-12-21 (see "Probes run"); the matcher mirrors each one, and the
   build pins each as a row of a parity matrix run on both executors.
   Where the matcher cannot reproduce the database, it reports the
   evaluation unsupported, so serving runs the query instead of answering
   differently. (Text was such a case until the adapter owned its order:
   [text-ordering.md](../implemented/text-ordering.md).)
4. **What a developer can call behaves as the database does.** Where
   the ORM's internal rule and Postgres disagree on something a person
   calls directly (`append` on a NULL array, the nullability of
   `length()`), the database's behaviour wins and the internal rule
   gains a declared exception, recorded where the rule lives.
5. **The capabilities say where arrays exist, one flag per curable
   arm, and each flag is declared by the code that provides what it
   covers.** The operators' plugin contributes `arrayColumns`; the
   adapter, which compiles the two aggregate-side arms itself, declares
   `arrayAggregates` and `elementGroupKeys`.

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

## What is a plugin and what is core

The question (Patrick, 2026-12-22): can the array derivations be a
plugin rather than core derivations? **Yes, all of them.** Core keeps no
array definition, no array evaluator and no array SQL. This section says
where each part lives, and why the parts that stay in core stay.

### The parts

| Part | Where | Why there |
| --- | --- | --- |
| The operator definitions: wire name, input kind, in-memory evaluator, the "called on NULL input" flag (`has`, `contains`, `containedBy`, `overlaps`, `length`, `at`; in slice 2 `append`, `concat`, `remove`, `min`, `max`, `sum`, `avg`) | plugin: `@pretty-good/orm/plugins/arrays` | they are ordinary derivations; nothing in core needs them to build a query |
| The operators' SQL bindings | plugin: `postgresArrays()`, exported by `@pretty-good/orm/adapters/kysely` | they are written against kysely's expression form |
| The capability `arrayColumns` | contributed by `postgresArrays()` | mounting the operators is what makes array columns usable |
| `Column.Array`, the kind, the codec, the array-text parser, freezing, introspection, criteria narrowing | core | models declare columns, and model modules are shared between programs that have different adapters or none |
| The ref methods (`r.tags.has("a")`) and their types | core | refs are built by the relation; TypeScript types cannot arrive with a value mounted at run time |
| The `predicate` condition form | core | it is a member of the condition union, and is not about arrays |
| The element-existence arm, the `pluck` aggregate, the `element` group key: their IR, their matcher evaluation, their SQL in the kysely adapter | core and the adapter | see "What cannot leave core" |
| Binding an array parameter as array text; the PGlite parsers for temporal arrays | the adapter and the dialect | see "What cannot leave core" |

### How a core method builds a node for a definition it does not have

`r.tags.has("a")` runs in core, and core does not import the
definition. The method knows only the operator's **signature**: its wire
name, how its arguments are encoded, and its output column. It builds
the same plain node as any derivation,

```ts
{ of: { column: "tags" }, name: "orm.array.has", args: { value: "a" }, kind: "boolean" }
```

without the in-process reference to a definition that
`Derivation.define` nodes carry. Everything downstream then finds the
definition **by wire name in the adapter's plugin stack**:

1. The kysely adapter compiles the node through
   `Adapter.Base.derivedExpression`, which already falls back to the
   wire name for a node that carries no definition (the path for a node
   rehydrated from JSON). Nothing changes there.
2. The matcher evaluates the node with the evaluator of the definition
   mounted under that name. This is new, and small (next heading).

`Derived.node` takes the signature (`{ name, input }`) where it takes a
definition today; a definition is a signature with an evaluator, so
existing callers do not change.

### The evaluators travel with the plugin

A binding already holds its whole definition, evaluator included
(`Derivations.Binding.definition`). So mounting `postgresArrays()`
delivers the evaluators as well as the SQL; the matcher only has to look
at the stack:

- The matcher gains one lookup layer: the definitions mounted on the
  adapter, by wire name. Order of precedence: the app's
  `Orm.configure({ matcher })`, the adapter's `matcher` extension, the
  definition the node carries, **the mounted definitions**, core's
  built-in table. The layer is added where matchers are created from an
  adapter: `matcherFor` in `Record.ts` (serving from loaded records),
  `Evaluate.matcherOf` (the client-side plugins and the bucket form), and
  FakeAdapter.
- `Plugin` gains one facet, `definitions`: derivation definitions with
  no SQL. The factory `arrays()` in `@pretty-good/orm/plugins/arrays`
  returns `{ name: "orm.arrays", definitions: [...] }`. It is for an
  adapter that compiles nothing itself: an in-memory one (FakeAdapter
  mounts it) or an HTTP one (it lets a browser serve preloads from
  loaded records). Without it such a program is still correct: the
  matcher reports the node unsupported and the query is sent.
- This also closes a gap for third parties: today a derivation
  rehydrated from JSON resolves only from core's table or from an
  override the app configures by hand (derived-values.md "Rehydrated
  nodes"). With the layer, mounting the plugin is enough.
  [plugin-matcher.md](../designing/plugin-matcher.md)'s `derivations` table is then
  only for overriding an evaluator.

**One correction to the contract, needed wherever the evaluators live.**
An evaluator receives the value, the arguments and the *output* column.
`has` outputs a boolean, so it cannot tell a `numeric` element from a
text one, and `"1.0"` equals `"1"` only as numerics. So the matcher
passes the **input column** as a fourth argument, `undefined` when it is
unknown (no `columns` hook), as it already passes the column to the
comparison operators. Existing evaluators ignore it. The previous
revision missed this.

### What a developer writes

- **Kysely on Postgres: nothing.** The adapter mounts `postgresArrays()`
  in its default plugin set when its dialect is `postgres`, beside
  `orm.derivations` and `orm.json`.
- **Kysely on MySQL or SQLite:** nothing is mounted and the array
  surface is a type error naming the cure. A plugin that emulates arrays
  there would bind the same definitions.
- **Another adapter that compiles SQL:** its author imports the
  definitions (`Arrays.has`, `Arrays.contains`, ...) from
  `@pretty-good/orm/plugins/arrays` and binds each, as for `Json.at`.
- **Dropping it:** `plugins: (defaults) => defaults.filter((p) => p.name
  !== "orm.arrays")`. Reading, writing and comparing array columns with
  `eq`/`neq`/`in` then still work; every operator is refused by name,
  and the element-existence arm is refused for the missing
  `arrayColumns`. The types still offer the operators, the cost
  derived-values.md already accepts for a dropped default.

### What cannot leave core, and why

1. **Element existence (`some`, `none`, `every`).** It is not a
   derivation: `r.tags.some((t) => t.eq(r.primaryTag))` reads a second
   column, and a derivation has exactly one input. A custom condition
   does not fit either: its arguments are opaque, so no walker could
   qualify or re-alias the column references inside them. So it is an IR
   arm, and a plugin has no facet for compiling an arm that contains
   further conditions. Rewriting it in a plugin's `execute` would miss
   `Model.query` and `relation.filter`, which plugins never see.
2. **`pluck` as an aggregate, and the `element` group key.** One folds
   many rows into a value and the other gives a row several keys; a
   derivation maps one value to one value.
3. **Binding an array parameter.** `eq`, `in` and every write bind array
   values with no operator involved, and `relation.filter` compiles
   outside statement dispatch, so the conversion to array text has to be
   in the adapter's own binder.
4. **The signatures.** Core names each operator's wire name, argument
   encoding and output once, in the module that builds the ref methods.
   A test holds the two sides together: every signature has a mounted
   definition of the same name and input kind, and every definition a
   signature.

Two consequences. A third party can bind or replace the array
definitions, but cannot add a method to an array ref; a new operator of
theirs is applied as a function (`myOp(r.tags, args)`), as for every
derivation. And `append` and `concat` declare "called on NULL input",
which `Derivation.define` does not offer, so a plugin outside this
package could not have declared those two.

**Weighed against json's arrangement** (definitions in core, only the
bindings in the default plugin set). That is less work: the matcher needs
no new layer. It keeps the array evaluators in every bundle and makes
Postgres-only operators "core derivations", which derived-values.md
principle 3 says must work on every dialect. As a plugin's, they fall
under that principle's own last sentence ("derivations that fail
either half are legitimate and belong to plugins, refused loudly where
unbound"), so the principle stands unamended. Confidence that the plugin
is the better arrangement: medium-high. The by-name path in the adapter
existed before slice 1; the matcher layer was built with it and holds.

## The capabilities

Three optional flags on `Adapter.capabilities`, absent reading false,
each named for what it lets the stack execute:

| Flag | What it covers | Declared by | Cure by plugin |
| --- | --- | --- | --- |
| `arrayColumns` | the array surface as a whole: the array slot of a write payload, every operator, the element-existence arm | contributed by `postgresArrays()` | an emulation over a JSON column, ticketed |
| `arrayAggregates` | `pluck` as an aggregate (per record and per group) | the kysely adapter, from its dialect | a plugin computing the list from one extra fetch, ticketed |
| `elementGroupKeys` | the fan-out group key (grouping by element) | the kysely adapter, from its dialect | a plugin fanning out and aggregating in memory, ticketed |

- **Run time.** `Adapter.effectiveCapabilities` already merges what
  plugins contribute. `DialectCapabilities` and `dialectCapabilities`
  gain the two adapter-declared flags, true on Postgres. FakeAdapter
  declares those two and mounts `arrays()`; since its executor is the
  matcher, it also declares `arrayColumns` itself.
- **Mounted on the wrong dialect** (`postgresArrays()` on a kysely
  adapter for SQLite): the flag is claimed but the adapter's own code
  refuses, by name, an array parameter and the element-existence arm on
  any dialect but Postgres.
- **The type level needs one addition.** The types read the registered
  adapter's `capabilities`, and a plugin's contribution is not visible
  there. The adapter must not add the flag to its own `capabilities`
  either, because core reads that field as what the adapter executes by
  itself (typed-capabilities.md). So an adapter class declares what its
  default plugins contribute under a type-only member, beside the two it
  already has (`Adapter.queryTypes`, `Adapter.failureType`):

  ```ts
  declare readonly [Adapter.contributes]:
    [D] extends ["postgres"] ? { readonly arrayColumns: true } : {};
  ```

  `CanUseArrays` is true when either place has the flag. An app that
  mounts an array plugin itself registers
  `KyselyAdapter<DB, "sqlite"> & Adapter.Contributes<{ arrayColumns: true }>`.
  This is the hand-written form of what typed-capabilities.md plans to
  infer from the constructor, and that design would replace it. Probed
  (see "Probes run").
- `Relation.ts` gains `CanUseArrays`, `CanAggregateArrays` and
  `CanGroupByElement`. When the registered adapter's types are literal
  and lack the flag, the surface the flag covers RETURNS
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
- **The run-time refusals.** `Execute`'s `assertCapabilities` refuses,
  before any round trip, a statement carrying the element-existence arm
  without `arrayColumns`, a `pluck` aggregate without `arrayAggregates`,
  and an `element` group key without `elementGroupKeys`, each naming the
  flag. An array derivation with no mounted binding is refused naming
  the derivation. The kysely adapter refuses an array-valued parameter
  on MySQL and SQLite by name, which catches whole-array `eq` and every
  write.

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
  The element supplies the element kind; the column's own kind is
  `"array"` ("The kind pair").
- **The helpers live on the constructor** (no new export from the main
  entry): `Column.Array.has`, `.contains`, `.containedBy`, `.overlaps`,
  `.length`, `.at`, and in slice 2 `.append`, `.remove`, `.concat`,
  `.min`, `.max`, `.sum`, `.avg`. Each is a function from a ref and
  arguments to a derived ref, the plain door for the boolean value of a
  predicate (to select it or group by it). They build nodes from the
  signatures, so they stay in core; the definitions an adapter author
  binds are `Arrays.has` and so on, from the plugin.
  `Column.Array.parse`/`Column.Array.format` read and write Postgres
  array text, for applications that do so outside the ORM. The parser
  lives in an internal module (`src/query/ArrayText.ts`, beside the
  internal `JsonText.ts`).
- **Refused at the declaration, at the type level and at run time,
  each naming the cure:** a nested array (`Column.Array(Column.Array(...))`),
  a json element ("declare `Column.Json` with an array schema"), and an
  element with no kind (an integer literal union, a bare
  `Schema.String`: "declare a kind", the cure json.md gives). Nested
  arrays and json elements are ticketed in gaps.md.
- **Nullability.** `Column.Nullable` on the element allows null
  elements; on the array, a NULL column. The two are independent.
- **The value type** is `ReadonlyArray<Untagged<E>>` with the
  `orm/array` brand and an optional phantom carrying the element
  column's value type (the json schema phantom's mechanism), so the ref
  surface reads the element type and the element kind from the type
  alone. `Column.Untagged` strips both at every value door, so a plain
  `["card"]` is accepted. Probed (see "Probes run").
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
  with `kind: "array"` and an `element` field holding the element
  column's own info (its kind, its literals for a `Literal` element, its
  `meta`), through `Column.info`, which gains `element` for array
  columns.
- **Traits.** A trait that requires an array column is satisfied only by
  a host column with the same element kind and the same decoded element
  type (a `Literal` element must be the same union; element nullability
  must agree). The existing check compares `KindOf` and the decoded
  value, and two array columns now have the same `KindOf`, so an `Int16`
  array would satisfy a requirement for an `Int32` array; `ColumnAgrees`
  in `Trait.ts` therefore compares the kind pair. The build pins it with
  a type test.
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
  (see "`length()` and the filters are not 'nullable always'" below).
- **`at(index)`** yields a ref over the element column, always nullable
  (out of range, or a null element). Zero-based: `at(0)` is the first
  element, as in JavaScript; a negative index counts from the end,
  `at(-1)` being the last element. The argument is a literal integer,
  unlike json's `at`, which takes a picker over the schema
  (`d.data.at((f) => f.tags[0])`): an array's elements have no keys to
  pick, so the index is the whole path.
- **Not offered**: `gt`/`gte`/`lt`/`lte`, `like`, ordering, and
  `sum`/`avg`/`min`/`max` picks over a whole array. The array ref carries
  `unorderableSym`, which keeps it out of the numeric and min/max picks. Element aggregates are slice 2's
  `r.scores.max()` and friends.
- **Grouping and `distinct` by a whole array value are offered**: they
  follow from equality; Postgres groups arrays by `=`, and the matcher's
  group keys intern an array as a tuple of element wire forms through the
  element column, so both executors bucket the same rows.

### `length()` and the filters are not "nullable always"

derived-values.md says a derived ref is "Nullable always", because an
absent json path or an `among` miss is NULL whatever the input. That is
wrong for a developer calling `r.tags.length()` on a non-nullable
column: Postgres' `cardinality` never returns NULL for a non-null array.
So the signature of `has`, `contains`, `containedBy`, `overlaps` and
`length` in core says the result is nullable exactly when the input is;
`at` and the element aggregates stay nullable always (out of range,
all-NULL elements). `append` and `concat` go further (see "Derived
arrays"). This is a fact about types only: it is on the signature, not
on the plugin's definition, and neither the IR nor the evaluation
changes. The build records the exception in derived-values.md.

### IR: the `predicate` condition form

Equality is the existing operand arm with an array value; `length` and
`at` are derivations in the existing arm. The four containment filters
are boolean derivations, used as conditions through one new form:

```ts
| {
    /** A boolean-valued operand used as a condition: the row passes when
     * it is true; NULL is UNKNOWN, as in SQL. */
    readonly predicate: StatementOperand;
  }
```

```ts
{ operand: { column: "tags" }, op: "eq", value: ["a", "b"] }

// r.tags.has("a")
{ predicate: { derived: { of: { column: "tags" }, name: "orm.array.has",
                          args: { value: "a" }, kind: "boolean" } } }

// r.tags.contains(["a", "b"]); containedBy and overlaps take the same args
{ predicate: { derived: { of: { column: "tags" }, name: "orm.array.contains",
                          args: { list: ["a", "b"] }, kind: "boolean" } } }

{ operand: { derived: { of: { column: "tags" }, name: "orm.array.length",
                        args: {}, kind: "int32" } }, op: "gte", value: 2 }
```

- **What it replaces.** The previous revision wrote `{ operand, op:
  "eq", value: true }` and needed a rule in the kysely adapter to compile
  that as the bare expression for derived booleans only. The rule is
  gone: each form compiles as written. The difference matters for
  indexes: with a generic plan Postgres served `tags @> $1` from a GIN
  index and `(tags @> $1) = $2` by reading the whole table (probed).
- **Who emits it.** The four containment filters and json's `has` and
  `contains`. `r.active.eq(true)` on a boolean column keeps the operand
  arm and its SQL, `active = $1`.
- **In `having`** (slice 2) the same form is offered over an aggregate
  leaf, for `having((g) => g.pluck(...).has("x"))`.
- Arguments are element wire forms, encoded at the door through the
  element column by the ref methods, since derivation arguments are
  opaque to core.

**The condition consumers it touches.** Counted by reading every
function in `src` that tells condition shapes apart:

| Function | Change |
| --- | --- |
| `Query.Condition.operands`, `Query.Condition.withOperands` | answer with, and replace, the one operand |
| `KyselyAdapter.compile` | compile the operand, and nothing around it |
| the matcher's `evaluate3` | the operand's value: true, false, or UNKNOWN for NULL |
| the matcher's `supportsOne` | supported when the operand is |
| `lower-scalar-aggregates`, `validate` and `rewriteCondition` | a predicate over a per-record aggregate is classified and spliced into an id list like a comparison (keep the ids whose value is true) |

**Seven functions change.** Twelve more reach operands only through the
two helpers and need no edit: `qualify` and `aliasOuterRefs` (kysely),
`nested` and `hasScalar` (`Execute.ts`), the condition walkers of
`flatten-scopes`, `forward-scopes`, `lower-scopes` (two), `lower-uncorrelated-subqueries`
and `lower-composite-comparisons`, and `hasScalar` and `disqualified` in
`lower-scalar-aggregates`. `hasSubquery` in
`lower-uncorrelated-subqueries` is also unchanged, through
`scalarConditions`. Five look for something a predicate is not, and are
right to pass over it: `knownEmpty`, `Write`'s create defaults, the
MySQL id lookup in the kysely `update`, `assertNativeTables` and
`hasOuterRefs`.

The compiler finds none of these: the chains of `if` end without an
exhaustive check. A missed `compile` or `evaluate3` throws by name on
the first use, but the two `lower-scalar-aggregates` sites are quiet:
left out, a
predicate over an aggregate would pass through that plugin unlowered to
an adapter that never declared `scalarSubqueries`. The build pins both
with a test.

**Is it worse than what it replaces? No.** It costs seven small edits
once, and removes a compile rule that treated one operand shape
specially. Confidence: high; the count is from reading, not from a
build.

### The kind pair: `"array"` with an `element` field

`Column.Kind` gains one member, `"array"`. Wherever a node carries a
kind that can be an array, the element's kind sits beside it, and the
type ties the two together:

```ts
type Kinded =
  | { readonly kind: Exclude<Column.Kind, "array">; readonly element?: never }
  | { readonly kind: "array"; readonly element: Column.ScalarKind }; // every kind but json and array
```

An array kind with no element, and an element on a scalar kind, do not
compile (probed).

**Every IR node that carries a kind:**

| Node | Today | Change |
| --- | --- | --- |
| `Query.Derived` | `kind` | `Kinded`: `append`, `concat` and `remove` yield arrays |
| `Query.Scalar.select`, `count` | `kind?` | none, always `int64` |
| `Query.Scalar.select`, `max`/`min`/`sum`/`avg` | `kind?` | none: these never yield an array |
| `Query.GroupAggregate` (and `GroupHaving`) | `kind?` | none for the existing verbs |
| the `pluck` aggregate (slice 2, per record and per group) | new | always `kind: "array", element` |
| the element-existence arm (slice 2) | new | none: its `kind` is the element's own, a scalar kind |
| the `element` group key (slice 3) | new | none: its `kind` is the element's own, a scalar kind |

So one existing node changes and one new node carries the pair.
`IncludeNode.kind`, `Adapter.Request.kind` and an association's `kind`
are other vocabularies.

**What carries a kind outside the IR, and what changes:**

- `Column.info` has `kind: "array"` and the `element` info.
  `Column.ofKind` takes the pair, since a rehydrated array node needs its
  element to find the column.
- `Query.Aggregate.kindOf` returns the pair, and is given the element
  for `pluck`.
- The matcher's equality compares two arrays through the element kind,
  read from the column it is already handed.
- A definition's `input` is `["array"]`, one entry, where the string
  form listed thirteen. Operators limited to some elements (`sum` on
  numbers) check the element where the ref method is built.
- A binding's `compile(args, kind)` is unchanged: no array binding casts.
- A ref carries the element kind beside its kind, at run time and in its
  type, so an `Int16` array ref is not accepted where an `Int32` array
  ref is wanted.

**Places the compiler would not find.** Each decides by excluding or by
falling through to "text", so `"array"` would pass silently. The build
handles each and pins it with a test (it found a seventh, the kysely
table type `KyselyAdapter.Table`): `ComparableKind` in `Relation.ts`
(would allow `gt` and ordering), `WireOf` in `Naming.ts` and `Wire` in
`Serialize.ts` (would call an array a string), `ColumnAgrees` and
`KindName` in `Trait.ts` (would accept any array for any other), and
`convertible` in `translate-driver-dates` (would skip an array of
timestamps). The two places that list every kind (`constructorNames` and
`canonicalColumn` in `Column.ts`) do fail to compile, and each gains one
case.

**Is it worse than the string form? No, on balance slightly better.**
The cost is that comparing kinds means comparing two fields, which is
the trait hazard above. Against that, exhaustive lists gain one entry
instead of thirteen, nothing parses a kind out of a string, and nested
arrays, if ever built, widen `element` rather than the name. The
previous revision's argument for the string, that the field would go on every kind-carrying
node, does not hold: it goes on two. Confidence: high.

### Postgres SQL

Bound by `postgresArrays()` (plugin name `orm.arrays`).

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
| `at(i)`, `i >= 0` | `(of)[n]`, `n = i + 1` written into the text |
| `at(i)`, `i < 0` | `(of)[cardinality(of) + n]`, `n = i + 1` |

- **A `predicate` compiles as the bare expression**, so `has` is
  `tags @> $1`, which a GIN index on the column serves.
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
equality is `Column.sameValue` (named `sameElement` until 2026-12-23): numbers by value, `numeric` through
`Decimal.compare`, temporal values by value. (The draft said the matcher
already compared scalars this way. It did not: see "As built, slice 1",
"Found on the way".)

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
  (the kind brand is `orm/array`), tested before the string and number
  arms, as `IsJson` is. `ScalarRef` (a path-reached array, a per-record
  `pluck`) and `DerivedRef` (derived arrays) carry the same block.

### Json `has` and `contains` get the same reach

Today json's `has` and `contains` are custom conditions whose arguments
carry a column name (`coreJson` in `src/adapters/kysely.ts`), so they
work on an own json column only, while the array predicates of the same
names work through a singular path and over any array operand. One word
should have one reach. So slice 1 moves json's two predicates onto the
same mechanism:

- `orm.json.has` (args `{ key }`) and `orm.json.contains` (args
  `{ value }`, the canonical needle text) become boolean derivations over
  the json kind, used through the `predicate` form:

  ```ts
  // before
  { custom: "orm.json.has", args: { column: "data", key: "k" } }
  // after
  { predicate: { derived: { of: { column: "data" }, name: "orm.json.has",
                            args: { key: "k" }, kind: "boolean" } } }
  ```

  Their current `matches` bodies become the evaluators (they already
  read one value: `parseStored(row[column])` becomes the evaluator's
  input). The wire names stay the same. The definitions stay in core
  beside `orm.json.at`; the ruling moves the array operators only.
- Postgres: `(of) ? $1` and `(of) @> $2::jsonb`, the SQL they have now.
- Reach gained: `b.template.data.contains({ ... })` through a singular
  path (pushed inside the scalar), and later over a json subtree once
  `at` can yield json (json.md's named follow-up).
- Parity: unchanged. The quirk table in json.md grain 2 is the
  evaluator's test matrix already, and it is re-run through a path.
- What changes for code: `Json.has` and `Json.contains` are applied to a
  ref (`Json.has(r.data, { key })`) instead of being given a column
  name; an app that overrides one in the matcher moves the override from
  `conditions.custom` to `derivations`. The `columns` list custom
  conditions declare for qualification loses its only user in core and
  stays for third parties. The ref sugar is unchanged.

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
- **Plugin**: every signature matched by a mounted definition; the
  default stack on each dialect; the plugin dropped (operators refused by
  name, reads, writes and `eq` working); an in-memory adapter with
  `arrays()` serving from loaded records and without it querying; a node
  that has crossed JSON evaluated through the mounted definition; a
  `numeric` element compared by value (the input column reaching the
  evaluator).
- **The `predicate` form**: UNKNOWN under `not`; through a singular path;
  under `filterAs`; every plugin passing it through; both
  `lower-scalar-aggregates` sites.
- **The kind pair**: the six silent sites listed above.
- **Capability**: an isolated program `tests/registry/arrays-sqlite`
  where the gated surfaces are `Orm.TypeError`, and the same program
  with `Adapter.Contributes` where they are not;
  `tests/registry/unregistered` showing them available; the run-time
  refusals.
- **Introspection**: `Model.columns` reporting `kind: "array"` and
  `element`.
- **Json predicates as derivations**: the existing json suite unchanged,
  plus `has` and `contains` through a singular path on both executors.
- **Positions and plugins**: `length` and `at` in where, order, group
  key, aggregate pick, projection, `having`, through a singular path; the
  nine plugins pass array derivations and array values through or refuse
  them by name.

## As built, slice 1 (2026-12-22)

Built as designed, on the merged hasOne branch. What follows is what the
unproven parts showed, what differs from the text above, and what was
found on the way.

### The four unproven parts

1. **The matcher's lookup of mounted definitions: holds.**
   `Adapter.definitions` walks the plugin stack, bindings and the
   `definitions` facet alike, and every matcher made from an adapter
   carries the result (`Matcher.forAdapter`).
2. **Nodes built by wire name: hold.** The kysely adapter compiled them
   through its existing by-name path unchanged, and they evaluate the
   same after a JSON round trip.
3. **The operators in the real ref types: hold.** Every compile error
   listed under "Type-level behaviour" is pinned. Four alternating runs
   on 8cf1202 and on the finished slice: check time 5.1 s before and 5.2 s
   after on average, within the spread of the runs (4.6 to 5.7 s); 19.70
   million type instantiations before and 20.01 million after (1.6 %
   more), the slice's eight new files included.
4. **Criteria narrowing: holds.** `where({ methods: ["card"] })` infers
   the tuple, so `methods[0]` is `"card"` on the results. The narrowed
   column is an intersection, so `Column.Untagged` of it still shows the
   wide array type. A text array does not narrow.

### Where the build differs from the text above

- **`Plugin.definitions` lists carriers**: what `Derivation.define`
  returns can be listed as it is.
- **The node carries its input column in process**, beside the output
  column. The kysely adapter has no `columns` hook, so a client-side
  plugin over it had no other way to read array text or to know the
  element kind. A node that crossed JSON has no such annex and uses the
  hook; with neither, elements compare as text.
- **An evaluator refuses a value that is still array text** and names the
  `columns` hook, rather than answering from the text.
- **`KyselyAdapter.Table` was a seventh silent kind site.** It now writes
  `Element[]`, takes `{ array: string }`, and applies the per-kind
  overrides to the element.
- **More places bind values than the draft listed**: the first-row
  subquery and the group `having`. `update` bound its values without
  `bindValue` at all; both write compilers now go through one function.
- **`ColumnCompatible` does not compare element nullability**: generated
  kysely schemas cannot express it, since Postgres does not record it.
- **`Column.Array` is a function with a `length` operator on it.** A
  function's own `length` is read-only, so the namespace is assembled
  with `Object.defineProperties`.
- **The plain door reaches the boolean ref through a symbol on the ref**
  (`ArrayOperators.tests`), because the ref's own `has` returns a filter.
- **A correlated comparison of two array columns needs the same element
  kind**: Postgres has no `int2[] = int4[]`.
- **A boolean derivation's SQL is wrapped in parentheses**, so it can be
  negated, selected or compared without a precedence rule.
- **`CustomCondition.builtins` is removed.** Json's two predicates were
  its only entries.
- **The gate reads a literal type.** An adapter whose `capabilities` type
  is literal and lacks the flag is refused; one whose flag is `boolean`
  or optional reads as capable.
- **`at(i)` writes its index into the SQL text** instead of binding it,
  so a distinct projection ordered by the same element runs, and holds
  the subscript within `int4`. In memory it returns the element in its
  kind's canonical form, so comparing the result reads a driver's
  timestamp text as the instant it is.
- **A `numeric[]` the driver parsed into numbers is refused**, naming the
  parser to set (node-postgres 8 does this by default).
- **An array that holds arrays or objects stays the driver's to bind.**
  Only a column declared with a plain schema can hold one;
  `Column.Array.format` refuses it.

### Found on the way

Fixed, because `at(i)` reached it: the matcher compared scalar `numeric`
values as text, so `"1.0"` did not equal `"1"` in memory. It now compares
them by value, as custom-columns.md says, for every `numeric` column.

Not fixed. Each predates this work and has a ticket in
[gaps.md](../gaps.md) §4:

- The matcher compares scalar temporal columns by their text, where
  array elements compare by value. *Fixed 2026-12-23.*
- A distinct projection ordered by a selected derived value that binds a
  parameter is refused by Postgres (`Json.at`, and now also
  `Column.Array.has` and the other tests). *Fixed in slice 2.*
- `Column.declarationOrder` on a column of a Postgres enum type fails in
  SQL (`array_position(text[], some_enum)` does not exist).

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
      readonly kind: Column.ScalarKind;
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
| `append` (as built: `orm.array.concat` with one element) | `{ list }` | `array_cat(of, $1)` | `[...a, value]` | acts as empty: `[value]` |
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
  flag is a property of the plugin's definition; the IR node is
  unchanged, and the matcher reads the flag from the same mounted
  definition it takes the evaluator from, so its fold reads one flag at
  one place. The binding emits the plain Postgres function; no
  `CASE` guard. One consequence the build pins: derived-values.md pushes
  a derivation over a singular path inside the scalar's select, which is
  equivalent only for strict derivations. For a called-on-NULL
  derivation the builder still pushes inside, so a missing associated
  row gives NULL (the empty subquery) rather than `[value]`; that is the
  SQL a person writes, and the matcher, evaluating inside the scalar the
  same way, agrees. `Derivation.define` does not offer the flag, as it
  does not offer `check` today, so the exception stays inside this
  package.
- `remove(null)` removes every NULL element (Postgres compares with "is
  not distinct from", probe row 15), offered only when the element is
  nullable; `append(null)` likewise.
- **Types**: the output column is the input array column, so `append`
  on a `Literal` array accepts only the union's members. `append` and
  `concat` on an own column are never null (a NULL column acts as
  empty); through a singular path they are nullable (a missing row).
  `remove` is nullable exactly when its input is.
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
    names: g.pluck((m) => m.name, { order: [(m) => m.createdAt, "desc"] }), // NULL dates last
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
- **NULL placement** follows the ORM-wide rule. An entry over a value
  that can be NULL (a nullable column, a derived value) always carries
  `nulls` in the IR: `"last"` in both directions unless the person wrote
  `{ nulls: "first" }`. An entry over a column the model declares
  non-nullable carries none, whatever was written, because there is
  nothing to place. The value tie-break, ascending, follows the same
  rule. So the result is the same on every dialect and the matcher needs
  no dialect setting.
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
  over the aggregate. This also lets `having` use any derivation over
  any aggregate (for example a `startOf` over `max`), which the ORM
  could not express before.
- **Serving.** An aggregate preload's identity is (verb, picked column,
  scope set); for `pluck` it also holds the order entries and the
  distinct flag, at the runtime key, in the alias and in the type-level
  served overload, so a demand with one order never serves an access
  with another.

**IR.** `Aggregate.Verb` gains `"pluck"`; the kind table gives
`kindOf("pluck", k)` = `{ kind: "array", element: k }` (as built, one
builder writes the pair and `kindOf` does not know `pluck`). This is the
existing verb's name, not a new verb at the API: the IR needs a member for the aggregate form
because the whole-relation `pluck` is a projection, not an aggregate.
The pluck form of `GroupAggregate` and of `Scalar.select`:

```ts
| {
    readonly agg: "pluck";
    readonly operand: LocalOperand;
    readonly kind: "array";
    readonly element: Column.ScalarKind;                 // the plucked value's kind
    readonly order: readonly OrderEntry<LocalOperand>[]; // required; `nulls` absent only over a non-nullable column
    readonly distinct?: boolean;
  }
```

`OrderEntry<O>` is `Query.OrderEntry` made generic over its operand
(`StatementOperand` by default). The hasOne branch has already made that
change (its order for the first row is `OrderEntry<LocalOperand>`), so
this design uses the type and the matcher sort that branch adds.

`GroupHaving` becomes two forms over an aggregate leaf, the comparison
and the `predicate` form:

```ts
export type GroupHaving =
  | { readonly operand: Operand<{ readonly aggregate: GroupAggregate }>; readonly op: Op; readonly value: unknown }
  | { readonly predicate: Operand<{ readonly aggregate: GroupAggregate }> };
```

**Postgres SQL** (no cast: the result's type is the operand's array
type), here with nullable columns; over a non-nullable one the entry has
no `NULLS LAST`:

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
The rule, which follows "the intuitive behaviour wins" (*amended
2026-12-23: the adapter now supplies its database's text order to the
matcher, so nothing below is declined in memory any more; see
[text-ordering.md](../implemented/text-ordering.md)*):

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

### NULL placement: the ORM-wide rule, and what it costs `order()`

*Ruled 2026-12-23 (Patrick): `order()` does not take this rule. It keeps
leaving the placement of NULLs to the database, for the index cost
measured below and because released results would change. The rule stands
for `pluck` and for the row a hasOne picks.*

The rule (decided 2026-12-22):

- An entry over a value that can be NULL states its placement in the IR,
  and the default is last, ascending and descending. That covers a
  nullable column, a derived value, and a value reached through an
  association.
- An entry over an own column the model declares non-nullable carries no
  placement. If the database holds NULLs there anyway, those rows take
  the database's default place.

`pluck` follows it above, and the hasOne branch is applying it to the
row it picks. `order()` on a relation does not follow it yet: today it
takes the dialect's default (derived-values.md "NULL placement"), which
on Postgres puts NULLs first when descending and on MySQL and SQLite
first when ascending. Changing it alters the results of released
queries; it was Patrick's decision, and stays as it is (above).

**Why the non-nullable case is left out.** On Postgres 18.3 (PGlite,
50,000 rows, one ordinary index per column), `ORDER BY x DESC LIMIT 5`
reads the index backward, while `ORDER BY x DESC NULLS LAST LIMIT 5`
sorts the whole table, **also when `x` is declared `NOT NULL`**.
Ascending is unaffected, since last is Postgres' own ascending default.
Leaving the clause out where no NULL can occur returns the same rows and
keeps the index. On a nullable column the sort is the price of the rule,
and the cure is an index declared `(x DESC NULLS LAST)`.

**`last()` stays correct** if the builder writes the placement when the
entry is made: `invert` in `Relation.ts` flips a stated `"last"` to
`"first"`, and an entry with no placement has no NULLs to misplace.

`pluck` as an aggregate has no index to lose, since Postgres sorts the
values inside each aggregate; it follows the rule so there is one rule.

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
  and casts, a non-numeric element refused for `sum` and `avg`, text
  `min`/`max` reported unsupported to the matcher.
- `pluck` at each grain on both executors: zero rows `[]`, NULLs kept,
  order with ties, NULLs last by default in both directions and first
  when stated, no placement in the IR over a non-nullable column,
  `distinct` keeping one NULL, `distinct` with another order refused, `having` with `has`,
  `length` and `eq`, a handle's lazy `pluck` and its served demand
  agreeing, preload serving keyed on order and distinct, the scalar
  plugin's empty group, a text order reported unsupported to the matcher
  and served by the database, decode of an enum and a temporal element.
- Types: the element ref's operator block, a parent-column comparison
  accepted and a deeper one refused, `every` requiring a filter, the
  `pluck` result type at each grain (`readonly E[]`, never null),
  `distinct` with another order a compile error, the
  `arrayAggregates` gate.

## As built, slice 2 (2026-12-23)

Built as designed, on the merged polymorphic narrowing slices (e7137f9).

### The five unproven parts

1. **The element-existence arm: holds**, at every place a condition can
   sit: beside other conditions, inside an association's `some`, over an
   array reached through a singular association, over a derived array and
   over a plucked one. An outer column resolves to the row the arm sits
   in, and `filterAs` rewrites its table.
2. **`pluck` at each grain: holds**, with the same arrays on PGlite and in
   the matcher, through a join model too.
3. **`having` over an operand with an aggregate leaf: holds**, and the
   entries `having` took before changed shape to the same form.
4. **Called on NULL input through a singular association: holds.** A
   missing row gives NULL, a row whose array is NULL gives the list.
5. **A preload demand's identity with order and distinct: holds**, at run
   time and in the types.

Type-check cost, three alternating runs on e7137f9 and on the finished
slice: 4.6 s of check time before and 4.9 s after on average; 22.04
million type instantiations before and 23.00 million after (4.3 % more),
the slice's test files included.

### Where the build differs from the text above

- **`append` has no wire operation of its own.** It is
  `orm.array.concat` with a list of one. `array_append($1)` needs a
  parameter of the element's type, which the adapter does not know for an
  enum; a list is bound as array text, which Postgres reads as the
  column's own type.
- **`Aggregate.kindOf` does not know `pluck`.** It maps a kind to a kind,
  and `pluck`'s result is a pair, so its parameter is now the reducing
  verbs only and the one builder of the `pluck` form writes the pair. The
  value of an empty set has a function of its own (`Aggregate.empty`: 0,
  `[]` or NULL).
- **A handle's `pluck` is computed from loaded records** *(since
  2026-12-23; it always ran a query before, because only the database knew
  how it orders text)*. With the association loaded it returns the array
  itself, with no query, as `count()` and `sum()` do. The matcher computes
  it over the rows the records came from, with the order, `distinct` and
  decoding the database's answer goes through. A pick or an order over a
  derived value still runs the query, as no other verb serves one either.
- **What makes two demands the same** is the order as written (columns,
  directions, `nulls` with "last" filled in) and `distinct`, beside the
  verb, column and scopes. Two orders that would sort alike but are
  written differently are two demands. An order or a `distinct` whose
  value is known only at run time serves nothing in the types, so the
  access stays a promise. A demand with a derived pick or a derived order
  is refused: a derivation has no name to serve by.
- **`distinct` over anything but a plain column** (a derivation, a
  declared order) compiles to `array_agg` over a subquery that has
  already removed the duplicates. Postgres compares the aggregated
  expression and the `ORDER BY` expression as text with their parameters,
  and two placeholders of one value are not the same expression.
- **A whole relation's `distinct` must be ordered by the plucked value
  itself**, so a column with a declared order cannot be plucked distinct
  in that order there: `SELECT DISTINCT` has no place for the position.
  It is refused by name. Per record and per group it works.
- **Text follows the adapter's collation** *(since 2026-12-23,
  [text-ordering.md](../implemented/text-ordering.md))*: a `pluck`'s order,
  and the `min` and `max` of an array's text elements, or the collation the
  element column states (`Column.Array(Column.String.pipe(
  Column.collation("de-x-icu")))`). The first build refused these in memory
  (`picksByOrder`); that flag is gone. A definition that wants NULL inputs
  says `calledOnNull`, which `Derivation.define` does not offer.
- **`having` offers the array's own operators over a `pluck`, and no
  other derivation over an aggregate.** The IR, the adapter and the
  matcher take any (a `startOf` over `max` works in a hand-built
  statement); the refs do not have it. Ticketed.
- **`lower-scalar-aggregates` refuses an element filter that compares
  with a column of the row** when the array is the plugin's to compute:
  the plugin replaces the condition by a list of ids, computed before any
  row is known.
- **`translate-driver-dates` converts a plucked list in an annotation,
  not in a group row or a preload demand**, as with `min` and `max`; a
  `Date` left there fails to decode, it is not misread.

- **The client-side plugins follow the text rule too**: `lower-projection`
  and the others refuse the element `min` and `max` of text, instead of
  computing them by code point.

### Found on the way

Fixed, because this work reached them:

- **A distinct projection ordered by a selected expression that binds a
  parameter** failed on Postgres (slice 1's ticket). The adapter now
  orders by the selected expression's alias.
- **An order's direction and NULL placement reached the SQL text
  unchecked**, so a caller outside the types that passed a request's
  parameter there could inject SQL. The adapter now refuses any word but
  "asc", "desc", "first" and "last", for `order()` as for `pluck`.
- **NaN had no place in the matcher's order.** It is now equal to itself
  and greater than every number, as on Postgres.

Not fixed. It has a ticket in [gaps.md](../gaps.md) §4:

- The matcher's `min` and `max` of a text column over rows (per record,
  per group and from loaded records) compare by code point. *Fixed
  2026-12-23 by text-ordering.md.*

### The filter (decided 2026-12-23)

A feature must not be narrower than its neighbours, so `pluck` on a
plural association takes the filter `sum`, `avg`, `min` and `max` take:

```ts
m.things.pluck(pick, options?)
m.things.pluck(pick, filter, options?)

SomeModel.where((m) => m.things.pluck((t) => t.name, (t) => t.archived.eq(false)).has("intro"));
SomeModel.annotate((m) => ({
  recent: m.things.pluck((t) => t.name, Thing.scopes.recent, { order: [(t) => t.createdAt, "desc"] }),
}));
```

The filter is a scope expression or a builder callback, which may compare
with a column of the row. It stands where `sum`'s stands, and the options
stay last, as at the other grains. Options are a plain object, so the two
forms cannot be confused, and `undefined` in the filter's place means no
filter. Alternatives: a `where` option, a second spelling of what the
other verbs take as an argument; the filter after the options, which
gives one argument two positions within the family. The filter applies
wherever the ref does: `where`, `order`, `select` and annotations. A
handle, a preload demand and a group builder take none, for any verb;
there the scope chain or the relation filters.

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
      readonly kind: Column.ScalarKind; // the element kind
    };

export type Group = {
  ...
  readonly keys: readonly GroupKey[];
};
```

The key comes back under its positional alias `$g:<index>` like every
key and decodes through the element column (carried in process on the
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

The kind pair, the wire form (a JS array of element wire forms), the ref
surface and every IR shape are dialect-free, and the operators being a
plugin gives an emulation its place: a second set of bindings for the
same definitions, contributing `arrayColumns` on its dialect. The
evaluators are shared, because they are the definition of the semantics.
What it needs beyond a plugin is the same list as "What cannot leave
core": the adapter's binder writes an array parameter as JSON text there
instead of Postgres array text; the codec already accepts a parsed
array, and JSON text is told apart from Postgres array text by its first
character (`[` against `{`, since bounds-decorated Postgres text is
refused); and the adapter compiles the element arm, the `pluck`
aggregate and the `element` key over that dialect's JSON functions
(`json_each`, `JSON_TABLE`, `JSON_ARRAYAGG`). Because `pluck` aggregates
and element keys have their own flags, an emulation can ship storage and
predicates first.

## IR questions for Patrick

None open. Settled on 2026-12-22:

- The new condition form is named `predicate`; the containment filters
  use it, and json's `has` and `contains` move to it.
- An order entry over a column the model declares non-nullable carries no
  NULL placement; every other entry states it (see "NULL placement: the
  ORM-wide rule").
- `element` keeps all three positions: the field beside `kind:
  "array"`, the element-existence condition arm, and the fan-out group
  key.
- The kind is `"array"` with an `element` field.
- Accepted as designed: the element-existence arm with its closed inner
  type, `none` and `every` being `not` around it; `having` over an
  operand with an aggregate leaf; one order-entry type; grouping by
  element as a group-key arm; `agg: "pluck"` as an aggregate member.

## Decisions taken under Patrick's rules (2026-12-21, revised 2026-12-22)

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
- **Core names the operators but holds no definition of them**: the ref
  methods build nodes by wire name and the mounted plugin supplies the
  evaluator and the SQL. Alternative: definitions in core and only the
  bindings in the plugin, as json does.
- **`arrayAggregates` and `elementGroupKeys` stay the adapter's own
  flags**, because its own code compiles them. Alternative: the plugin
  contributes all three.
- **Grouping by element counts a row once per distinct element; empty
  and NULL arrays are in no group.** Alternatives: per occurrence; empty
  and NULL arrays under the NULL key.
- **The method is `element()`.** Alternatives: `each()` (beside
  `every()`), `unnest()` (SQL's word).
- **Whole-array grouping and `distinct` are offered.**
- **`length()` and the four filters are nullable only when their input
  is**, amending derived-values.md's "nullable always".
- **Decoded arrays are frozen.**

## Probes run (2026-12-21 and 2026-12-22)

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
- **Postgres, second round, 2026-12-22** (PGlite 0.5.4, Postgres 18.3,
  a scratch script, not kept). `array_cat(NULL, {1})` is `{1}` and
  `array_cat(NULL, {})` is `{}`; `array_agg(v ORDER BY k DESC NULLS
  LAST, v ASC NULLS LAST)` and `array_agg(DISTINCT v ORDER BY v DESC
  NULLS LAST)` run and place NULL last. Plans over 50,000 rows: `ORDER
  BY x DESC LIMIT 5` is a backward index scan and `ORDER BY x DESC NULLS
  LAST LIMIT 5` a full sort, for a nullable and for a `NOT NULL` column
  alike; both ascending forms use the index. With a generic plan, `tags
  @> $1` uses the GIN index and `(tags @> $1) = $2` scans the table.
  Index behaviour on MySQL and SQLite was not probed.
- **Types, second round, 2026-12-22** (a scratch program, fork compiler,
  not kept). The first round's checks pass again with the brand
  `orm/array`; the kind pair refuses an array without an element and an
  element on a scalar kind; `KindOf` alone does not tell an `Int32`
  array from an `Int64` one and the pair does; the `predicate` form sits
  in the condition union beside the operand arm; `Adapter.contributes`
  gives true for kysely on Postgres, false on SQLite and on an unnamed
  dialect, true on SQLite with `Adapter.Contributes`, true unregistered,
  false for an adapter without the flag. These mirror the real types and
  are not wired into them.
- **Types, first round** (a scratch
  kept). Mirroring `Column.ts`'s brand helpers: a kind brand on a
  readonly array plus an element phantom strips through `Untagged` to
  the plain element array, a literal union included; `KindOf` reads
  the array kind; the element type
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
- Not probed before the build: the matcher's mounted-definitions layer,
  and building nodes from signatures. Slice 1 built both first ("As
  built, slice 1").

## Sequencing

The build starts once the hasOne branch is merged into the main branch:
slice 2 uses its generic `OrderEntry<O>` and its matcher sort.

1. **Slice 1, built 2026-12-22** (crux-warden's milestone 7 needs it), in this order: the
   kind pair with its six silent sites, `ArrayText`, the codec, the
   driver parsers and the `translate-driver-dates` extension, the
   dialect-aware binder, `ColumnCompatible`, serialization, freezing,
   introspection; the `predicate` form through its seven functions, with
   json's two predicates moved onto it (testable before any array
   operator exists); the `definitions` facet, the matcher's mounted
   layer and the evaluator's input column; the arrays plugin with
   `Adapter.contributes`, the type gates and the isolated program; the
   signatures and the ref block; criteria narrowing.
2. **Slice 2, built 2026-12-23**, not waiting on computed writes: the element arm, the
   derived arrays with the called-on-NULL flag, element aggregates (both
   added to the plugin), `pluck` at the per-record and per-group grains
   on the hasOne branch's `OrderEntry<O>`, `having` over an aggregate
   operand in both forms, the text-order rule.
3. **Slice 3**: the `element` key arm, the bucket fan-out.
4. **Computed values in writes** (its own record) adds the atomic write
   of a derived array whenever it lands; nothing above waits on it.

Each slice ends with the package's `pnpm typecheck`, `pnpm test` and
lint, and an independent review of the slice's diff.
