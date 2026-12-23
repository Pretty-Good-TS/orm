# Derived values: the operand tree

Status: **BUILT** in two slices (2026-10-10 and 2026-10-11): step zero
through adoption step 5, every position in the operand table, with PGlite
and matcher parity; the records are "As built, slice 1" and "As built,
slice 2" below. Date: 2026-08-01, rewritten 2026-10-09. What is held out
and where it now lives is listed under "Adoption". A dependency for
[custom-columns.md](custom-columns.md), now met. Narrowed
[json.md](json.md) grain 2, built in json slice 2. Advanced
the "Operator breadth" slice of [gaps.md](../gaps.md) §4. The matcher
consolidation that rode in the first cut lives in
[plugin-matcher.md](../designing/plugin-matcher.md), still a design.

*Rewritten 2026-10-09. The first cut kept the column name as a string
special case beside the new node, admitted a subquery as a derivation
input through a `Source` arm while refusing chaining, and described
evaluators over decoded values, which the 2026-10-09 wire-form seams
(custom-columns.md, "The seams, as built") had already made wrong. This
revision makes every value position a uniform operand, makes the operand
a tree of unary derivations, and pins the definition contract so the tree
composes by construction instead of by discipline. The first cut's
reasoning survives where it was right; the shape does not.*

The IR can name a column and it can name a subquery. That is the whole
vocabulary, and one absence explains a cluster of gaps that look
unrelated:

- json path predicates need a custom-condition workaround (json.md grain 2)
- ordering by a json path has no door at all
- grouping or aggregating by a json path is unreachable
- a literal union's declared order is unreachable, so
  `Column.Literal("urgent", "normal", "low")` sorts alphabetically
- grouping by month means grouping by a value the IR cannot name
- `min`/`max` over any derived value is refused
- a custom column whose sort key is a component of its storage cannot be
  ordered ([custom-columns.md](custom-columns.md))

Seven cases, one cause. This plan adds the missing node, and mounts core's
own derivations through the same extension point a third party would use.

The first cut also listed `Duration` magnitude off Postgres here. It is
not solved by this design: a portable magnitude expression over ISO text
does not exist, and the companion-column route needs a DDL layer this
library does not have. It stays where
[driver-dates.md](driver-dates.md) left it.

## What already exists (build on, don't rebuild)

- **Projection entries are already operand-shaped.** `projection.entries[].value`
  is `{ column } | { scalar }`, never a bare string. The condition and
  order positions are the odd ones out, and this design brings them in
  line rather than inventing a shape.
- **`OrderEntry` already has a non-column operand**, its `{ scalar }` arm,
  and `Condition` already has scalar-vs-value and scalar-vs-outer arms. The
  uniform operand absorbs those arms rather than adding beside them.
- **`Query.Condition` already has three tiers**: a closed `Op` set, an
  open `{ custom: name, args }` arm carrying its own `matches` for matcher
  parity, and the non-portable `{ native }` escape. A derivation definition
  mirrors the custom tier: a named definition carrying its evaluator, with
  an in-process symbol reference and a wire name for rehydration.
- **The plugin mechanism** is the mounting point: `Plugin.conditions`
  carries custom-condition bindings, an adapter composes its default set at
  construction, and the array form of the `plugins` option is append-only
  so defaults survive.
- **`Column.Kind`** is the dialect-agnostic type vocabulary. Core never
  names `bigint`; the adapter maps the kind as it does for a column.
- **The seams dispatch on the column and compare wire forms** (2026-10-09).
  The builders encode condition values at the door through
  `Column.encode`, rows arrive as wire forms, and the matcher orders by
  the column's kind through `Column.compare`, fed by its `columns` hook.
  A derivation node carries its own kind, so it slots into that model
  without a new hook.

## First principles

1. **The IR names operands. A column is the base case, not a special
   case.** Every position that accepts a column accepts an operand, and the
   column form is one member of that type like any other. A string special
   case would make every consumer branch twice: once on string-or-object,
   then on the object's arm.
2. **A derivation is a typed function between kinds.** It declares the
   kinds it accepts and the kind it yields, it reads and writes wire forms,
   and it never sees null. With those three rules a derivation cannot tell
   whether its input came from a row, a subquery, or another derivation,
   so composition is mechanical and tested once rather than per
   combination. The generality of the tree rests on these rules, which is
   why they are hard rules enforced by the framework, not guidance to
   evaluator authors.
3. **Portability is a property of what core ships, not of what the IR
   admits.** Core's own derivations must work on every supported dialect
   and be computable by the matcher from a row in hand. Derivations that
   fail either half are legitimate and belong to plugins, refused loudly
   where unbound. *(Upheld 2026-12-23: `startOf`, which only Postgres can
   compute, ships as a plugin; see "A calendar truncation, as a
   plugin".)*
4. **One mechanism, dogfooded.** Core's derivations ride the same
   definition-and-binding path a third party uses, mounted in the adapter's
   default plugin set. An extension point its own author does not use is an
   extension point that rots.
5. **Adoption is per position.** The IR admits the whole tree from day one.
   Which refs offer which derivation methods, and which positions the
   builder emits derived operands into, land in steps, each with its own
   semantics.
6. **The wire stays plain JSON.** No functions, no adapter-specific
   payloads. The native escape hatch remains the one deliberate exception
   and stays where it is.

## The operand

```ts
// query/Query.ts
export type Derived<O> = {
  readonly of: O;
  readonly name: string;      // wire identity, e.g. "orm.json.at"
  readonly args: unknown;     // as authored, plain JSON
  readonly kind: Column.Kind; // the kind this node yields
};

/** A tree of unary derivations over one leaf. */
export type Operand<Leaf> = Leaf | { readonly derived: Derived<Operand<Leaf>> };

/** Inside a subquery: a column of the subquery's own table, derived or not. */
export type LocalOperand = Operand<{ readonly column: string }>;

/** At statement level: a subquery is one more leaf. */
export type StatementOperand = Operand<
  { readonly column: string } | { readonly scalar: Scalar }
>;
```

The positions, after adoption:

```ts
export type Condition =
  | { readonly operand: StatementOperand; readonly op: Op; readonly value: unknown }
  | { readonly operand: StatementOperand; readonly op: "in"; readonly subquery: Subquery }
  | {
      readonly operand: StatementOperand;
      readonly op: Op;
      readonly outerColumn: string;
      readonly outerTable: string;
    }
  | { readonly exists: Exists }
  | { readonly native: unknown; readonly table: string }
  | { readonly custom: string; readonly args: unknown }
  | { readonly scope: ...; readonly model: string }
  | { readonly or: ... } | { readonly and: ... } | { readonly not: Condition };

export type OrderEntry = {
  readonly operand: StatementOperand;
  readonly direction: "asc" | "desc";
  /** Override of the dialect's default placement (see "NULL placement"). */
  readonly nulls?: "first" | "last";
};

export type Scalar = {
  readonly model: string;
  readonly table: string;
  readonly select:
    | { readonly operand: LocalOperand }
    | { readonly agg: "count"; readonly kind: "int64" }
    | {
        readonly agg: "max" | "min" | "sum" | "avg";
        readonly operand: LocalOperand;
        readonly kind: Column.Kind; // declared, see "Aggregate kinds"
      };
  readonly conditions: readonly Condition[];
};

export type GroupAggregate = {
  readonly agg: "count" | "sum" | "avg" | "min" | "max";
  readonly operand?: LocalOperand;
  readonly kind: Column.Kind;
};

export type Group = {
  ...
  /** Ordered; every key comes back under its positional alias `$g:<index>`. */
  readonly keys: readonly LocalOperand[];
};
```

`Scalar.select`'s aggregate form carries the same `kind` as
`GroupAggregate`; the two are one shape.

Projection entries keep their shape with `value: StatementOperand`.
`Update.changes` is untouched: computed writes are on the far side of
this design.

Five properties fall out of the shape, and they matter more than the
member list:

- **Unary-branching by construction.** Every derived node has exactly one
  child, `of`, and `args` are literals, so the tree is a chain of
  single-input functions over one leaf. `col * 2` is expressible,
  `col_a * col_b` is not, and neither is `coalesce(a, b)`. The slope
  toward an expression language is closed by the type rather than by
  policy. Crossing that line means a node with two children plus literal
  operands, per-operator kind rules, null semantics, and a parity matrix.
  That is a different project, and adding such a node would be a new arm
  under any shape, so this design neither helps nor hinders it.
- **Nested subqueries are unrepresentable.** `LocalOperand` has no scalar
  leaf, so a scalar's select cannot reach another scalar. The one-level
  correlated machinery is never exceeded, and no Lower rule has to say so.
  Two instantiations of one generic, not two types.
- **`kind` is on every node**, computed by the builder from the definition
  at construction and carried on the wire so a consumer without the
  definition (a server rehydrating JSON) still knows what the node yields.
  It is the one thing a derivation needs that a condition does not: a
  condition is always boolean; a derived value has a type, and the ref
  surface, the order gate, and the comparison operators are all typed off
  it.
- **The right-hand side is unchanged.** A condition compares an operand to
  a literal `value`, an outer column, or a subquery. Column against column
  in the same scope is not an arm today and does not become one here; the
  type level keeps a derived ref out of `RefOf` (below) so the builder
  cannot produce the shape.
- **Generic handling.** Every consumer compiles a derivation through its
  binding and evaluates it through the definition, by one fold over the
  tree (below), so a new derivation touches no consumer. One open arm
  rather than a closed set plus an open arm: exhaustiveness only pays when
  members need bespoke handling, and here they do not.

### Why the scalar leaf lives at statement level and not inside `of`

The first cut's `Source = { column } | { scalar }` put a subquery under a
derivation but refused a derivation under a derivation, which is the
wrong half of the generality: it admitted `among(count)`, which nothing
wants, and refused `part("month", at("ts"))`, which a reporting query
does. With `of: Operand<Leaf>` both compositions are the same mechanism.
The cases, and where each lands:

| Case | Tree |
| --- | --- |
| json path on an own column | `derived(of: column)` |
| json path through a singular association | `scalar(select: derived(of: column))` |
| sum of a json path across children | `scalar(agg: sum, operand: derived)` |
| month of the latest child timestamp | `derived(of: scalar(agg: max))` |
| month of a json-path timestamp | `derived(of: derived(of: column))` |
| declaration-order sort | `derived(of: column)` with `among` |

The second case is a derivation inside the subquery, on the target table
where the column and its kind live, which is also the SQL a person would
write. The fourth cannot be pushed inside, because `max(part(month, ts))`
is a different value from `part(month, max(ts))`, and it is why the
scalar leaf exists at statement level.

## The definition contract

```ts
export const at = Derivation.define("orm.json.at", Column.Json(Schema.Json))<{
  readonly path: readonly (string | number)[];
}>((text, { path }) => walk(text, path));

export const among = Derivation.define("orm.list.among", [
  Column.String,
  Column.Boolean,
  Column.Int16,
  Column.Int32,
  Column.Int64,
])<{ readonly list: readonly (string | number | boolean)[] }>(
  (value, { list }) => index(list, value),
).output(Column.Int32);

export const twice = Derivation.define("app.twice", [Column.Int32, Column.Int64])<{
  readonly by: number;
}>((value, { by }) => value * by).output(Column.Int64);
```

The declarer is `define`, not `custom`: a condition is `custom` because
built-in conditions exist beside it, and every derivation is a definition.
The shape reads top down as name and inputs, arguments and behavior,
result:

- **`define(name, input)<Args>(evaluate?)`.** `Args` is the one explicit
  type parameter, which is why the rest arrives in separate calls: an
  explicit type argument switches inference off for its whole call, so
  the input columns sit with the name and the output column in a call of
  its own. `input` is one column or a list of them, in the same
  vocabulary as `.output`, and `Defined.input` exposes those columns; the
  kind strings stay inside `Derived` and the IR. The evaluator's `value`
  is typed from the input list (`number` above), its third argument is
  the node's output column (`at`'s cast reads its kind; an output applied
  at the use is in neither the args nor the definition), and `evaluate`
  is optional (below). With no arguments, `Args` defaults to the empty
  record and the application takes none.
- **`.output(column)`, at the definition or at the use.** A derivation
  whose result kind is fixed applies it once in the definition
  (`among`); one whose result depends on the use (`at`, where the path
  decides) leaves it off, and the caller applies it:
  `at.output(Column.Int32)(r.data, { path: ["weight"] })`. One operation,
  two timings, the same applicable value either way; the output kind is
  read from that column and there is no separate kind argument. The
  types enforce it: a definition without an output is not applicable and
  offers only `.output`. `at.output(Column.Int32)` is an ordinary value a
  caller can keep.
- **The defined value is applicable**, the way a custom condition is:
  `twice(r.amount, { by: 2 })` returns a derived ref over `r.amount`.
  See "The authoring surface" for what it accepts and returns.

Three rules, enforced by the framework rather than trusted to authors:

1. **Input kinds are declared and checked at construction.** The builder
   refuses a derivation whose `of` yields a kind outside `input`, naming
   both, so a kind-unsound tree never exists. The kind of `of` is known at
   every node: a column from its schema, a derived node from itself, a
   scalar from its declared select kind (the aggregate table below). The
   same check holds at the type level: every column constructor brands its
   value type with its kind (`orm/int32`, the generalization of the json
   column's `orm/json` brand; `Column.KindOf<V>` reads it and
   `Column.Untagged` strips it at value doors as it strips tags), so
   `[Column.Int32, Column.Int64]` constrains the input ref to those two
   brands and a `Float64` ref fails to compile. The construction check
   covers refs the types cannot see (`any`, a rehydrated node). Record
   fields show the brand on hover, as tagged ids and json fields already
   do; nothing else does.
2. **Strict null.** The framework returns null for a null input without
   calling `evaluate`, matching SQL's strict functions. Evaluators never
   see null. An evaluator returns `undefined` for SQL UNKNOWN on a
   non-null input (an absent json path, a non-scalar hit, an `among`
   miss), and the framework carries that as null to the next node.
   *Update 2026-12-23: two definitions of the package's own, an array's
   `append` and `concat`, are called on a NULL input, as Postgres'
   functions are (`calledOnNull` on the definition; `Derivation.define`
   does not offer it). Through a singular association a missing row still
   gives NULL, because the derivation sits inside the scalar.*
3. **Wire in, wire out.** `evaluate` receives the wire form of its input
   kind (json text, ISO text for a temporal kind, a number for a numeric
   kind) and returns the wire form of its output kind. Rows hold wire
   forms, scalars compute them, and other derivations return them, so the
   three sources are indistinguishable. `at` therefore parses json text
   and, for a temporal node, hands on the ISO text it finds there.

**`evaluate` is optional, and absence is opacity.** A plugin derivation
with no in-memory equivalent (`ts_rank`, a locale-aware `lower`) declares
no evaluator. The declarer's overloads mirror `Condition.custom`: without
`evaluate` the definition is opaque (`Defined<Args, Out, true>`), the
derived ref it produces carries the flag (`DerivedRef<V, Root, Opaque>`,
with the shared operator block taking it as a parameter and `ColumnRef`
passing `false`), so its comparisons are `WhereExpr & OpaqueWhereExpr`, a
scope using one loses derived preload serving statically, and the matcher
reports the node unsupported so serving degrades to a lazy query. Opacity is a
property of conditions only, as today: order, group, and select positions
never serve from memory. Core's two derivations always carry evaluators,
and the three rules above apply whenever one is present.

With these, a derivation is a pure function from one kind to another and
the composition of two is a composition of functions. The testing
obligation is per derivation at the leaf plus one generic composition
suite for the machinery, not per derivation per position per source.

**The node carries more than the wire does.** In process, a derived node
also carries its output column schema (the `.output` column, the one
passed at the call, or the field schema indexed from a validated struct)
under a symbol-keyed annex beside `Derived.ref`, read through
`Derived.outputOf(node)`. The application needs it to encode comparison
values (`Column.encode` takes a column, and `Int64.number` and
`Int64.bigint` share a kind), and every position that decodes a derived
value (a projection entry, a scalar select, a group key) reads it off the
operand it holds, with no schema threaded from the ref that built it. The
wire carries `kind` only; the schema never leaves the process, and a node
rehydrated from JSON has none (an HTTP adapter's concern, with no such
adapter yet).

**Core's definitions live in `query/Derived.ts`.** The built-in table a
rehydrated core node resolves through must be populated by the module the
matcher depends on, and `Derived` cannot import the public namespace
without a cycle. So `Derived` holds `among` and `at` as plain definition
objects and registers them, and `Derivation` wraps them into applicable
values. Declaring them through `Derivation.define` would read better and
reintroduce the import-order bug.

## Aggregate kinds

A derivation over an aggregate needs the aggregate's kind, and today that
kind is inferred from dialect behavior: Postgres returns `bigint` for
`sum(int4)` and `numeric` for `avg`, SQLite returns whatever the
arithmetic produced. Make it declared, the move the column vocabulary
already made. The builder sets `kind` on every aggregate node from one
core table, and the adapter casts the aggregate to that kind, so dialect
drift is normalized at the boundary rather than described in a footnote:

| Aggregate | Kind |
| --- | --- |
| `count` | `int64` |
| `min`, `max` | the operand's kind |
| `sum` of an integer kind | `int64` |
| `sum` of `float32`/`float64` | `float64` |
| `avg` of any of the above | `float64` |

The kind is the cast and the input-kind channel; results decode to a JS
number as they do today (the `Int64.number` reading of `int64`), so the
return types of `count`, `sum`, and `avg` do not change. The table lives
once, beside the IR (`Query.Aggregate.kindOf(agg, operandKind)`), and the
builder, the matcher, FakeAdapter, and the scalar plugin all read it. The
adapter casts where the dialect's natural result differs from the declared
kind: `count`, `sum`, and `avg` always, `min` and `max` never, since their
kind is the operand's own and a cast to it is noise at best and, for json
or a duration, a cast the dialect may not have. The `min`/`max` SQL stays
byte-identical. `numeric` columns
are not aggregable today (`NumericRef` excludes a string-typed column) and
stay out until a decimal representation exists (Column.ts, `Numeric`);
when it does, `sum` and `avg` of `numeric` yield `numeric` and decode
through it.

This also retires a caveat the scalar plugin carries today
(lower-scalar-aggregates.ts, "Comparison caveat"): with a declared kind,
both sides of a comparison are wire forms of that kind and the
raw-versus-decoded divergence it warns about cannot arise.

## One fold

Consumers do not branch on arms. Core defines one fold beside the type and
every consumer is an instance of it:

```ts
Query.Operand.fold(operand, {
  column: (name) => ...,
  scalar: (scalar) => ...,
  derived: (inner, node) => ..., // `inner` already folded
});
```

- The matcher evaluates with it: a column reads the row, a scalar calls
  its existing `scalar` hook, a derived node applies strict null and the
  definition's `evaluate`.
- `kindOf` and `walk` are instances of it.
- Lower uses it at statement entry to find scalars for the
  `scalarSubqueries` gate and to refuse any derivation without a mounted
  binding, naming the derivation and its path in the tree.
- The kysely adapter compiles with it: a column is a reference, a scalar
  is the existing subquery expression, a derived node is its binding
  applied to the compiled child.
- `lower-scalar-aggregates` folds with the scalar leaf resolved to the
  batched group value and compares the result. A scalar under a
  derivation rides the same fold, so the plugin's refusal list is
  unchanged by derivations.

## Core's derivations

Two, shipped as ordinary definitions with no special treatment anywhere
(their definition objects live in `query/Derived.ts` for the import-order
reason above; `Derivation.among` and `Json.at` are the applicable values):

- **`at`** lowers to `col #>> '{a,b}'` with the path bound as a parameter
  on Postgres, `col ->> '$.a.b'` on MySQL, and `json_extract(col, '$.a.b')`
  on SQLite, plus the cast the kind names from a closed table (never
  interpolated text). `->>` yields text everywhere, so an uncast path
  sorts 9 after 100. Array indexes take each dialect's own spelling.
- **`among`** lowers to `array_position`, `FIELD`, or a portable `CASE`. A
  miss is SQL NULL, matching `array_position` returning NULL.
- **Two, deliberately.** Shipping `at` alone would rebuild the criticism
  this plan answers, a json special case wearing a general name. `among`
  proves the vocabulary is a vocabulary and closes a live wrongness with
  nothing to do with json.

*Added 2026-12-23: core also has `orm.polymorphic.id`, which reads a
target's id out of a polymorphic reference stored in one column. Core
builds it for `member.is(Target)`; it is not public
([polymorphic-narrowing.md](polymorphic-narrowing.md)).*

## The authoring surface

**Applying a definition returns a ref, not a condition.** Every position
already takes a pick over refs, so one spelling works in all of them and
nothing downstream needs teaching:

```ts
SomeModel.where((r) => twice(r.amount, { by: 2 }).gt(3))
SomeModel.order((r) => twice(r.amount, { by: 2 }), "desc")
SomeModel.groupBy((r) => twice(r.amount, { by: 2 })).aggregate(...)
SomeModel.select((r) => [r.id, twice(r.amount, { by: 2 })])
SomeModel.where((r) => r.data.at("weight").gt(3))   // the json sugar, same machinery
```

- **The application accepts any ref whose kind is in `input`**: an own
  column, a derived ref, or an association scalar. Chaining is applying
  a definition to a derived ref, `twice(twice(r.amount, a), b)`; there is
  no per-family method block to maintain. `at` keeps its typed-path sugar
  on json refs and is one caller of the same machinery.
- **A derived ref is the column operator block over `T | null`.**
  *(Amended 2026-12-22: a core signature may say its result is NULL only
  when its input is. The array operators `has`, `contains`,
  `containedBy`, `overlaps` and `length` do, as Postgres does. This is a
  fact about types; the IR and the evaluation do not change.)*
  Otherwise nullable always: an absent path and a null input are NULL, so the honest
  type offers `isNull`. Comparison, `like`, and the order gate follow the
  output kind exactly as they do for an own column; equality on a json
  output is gated by the dialect like a json column.
- **Two roots, one type per root.** A column or derived input yields a
  column-rooted ref, accepted everywhere an own column is accepted except
  as a comparison value. A scalar input yields a scalar-rooted ref carrying
  `scalarSym` too, so `where`, `order`, and projection accept it and group
  keys and aggregate picks refuse it structurally, the rule that already
  keeps scalars out of those positions. The scalar-rooted type is one type
  whichever IR shape the runtime chose (below); the type says what the
  value is rooted in, not how it was spelled.
- **A derived ref is excluded from `RefOf`.** It carries a required
  `derivedSym`, and `RefOf<V>` takes the optional-`never` form, the same
  trick that keeps a `ScalarRef` out of own-column positions. So
  `r.x.gt(twice(r.y, ...))` does not compile, because the IR has no
  column-vs-column arm in one scope.
- **Outer references follow the input.** A column ref refuses a same-scope
  column as a comparison value and accepts one from the enclosing builder;
  a scalar ref accepts its own builder's columns (`count > threshold`). A
  derived ref inherits its input's classifier, so
  `twice(r.charges.count()).gt(r.threshold)` keeps the scalar rule and
  `twice(r.amount).gt(r.other)` keeps the column refusal.
- **Applying to a singular path pushes inside.** A scalar whose select is
  a bare column (a singular association's column) has at most one row, so
  a derivation over it is the same value inside the select
  (`scalar(select: derived(of: column))`) or outside
  (`derived(of: scalar)`): one row gives `f(v)` both ways, no row gives an
  empty subquery inside and `f(NULL)` outside, which strict null makes
  NULL too, and two rows raise either way. The equivalence rests on rule
  2; a non-strict binding (`coalesce(of, 0)`) would differ here, and it
  already diverges from the matcher in every position. The builder emits
  the inside form because it is the SQL a person would write and the
  select then carries the output kind directly, so decoding and kind
  lookups never look through a wrapper. A derivation over an aggregate
  scalar wraps outside, since `max(f(x))` and `f(max(x))` differ. Both
  yield the scalar-rooted ref.
- **Aggregate preloads refuse a derived pick; record handles never serve
  one.** Serving identity is (verb, column name, scope set) at both the
  runtime key and the served-overload phantom; an operand needs a
  canonical identity of its own before it can be served, which is
  aggregate-preloads.md's question. `Preload.aggregate` refuses a derived
  pick naming the position, because its served overload is a type-level
  promise it could not keep; a record handle verb with a derived pick
  skips the serving lookup and runs the lazy query. The relation's
  `sum`/`avg`/`min`/`max`, the plural aggregate picks, group keys, and
  the buckets form (`groupBy(...).all()`, which evaluates a derived key
  over each loaded record's wire row through the matcher, as derived
  preload serving does) all accept one. *(Update 2026-10-14: the buckets
  form now rides the annotation arm, so the database computes every
  derived key beside each row and an opaque derivation is no longer
  refused by core;
  [annotations.md](../implemented/annotations.md), built 2026-10-14.)*

**The output column disappears on the json sugar.**
`Column.Json(Schema.Struct({ weight: Schema.Number }))` carries the field
schema at the path, so both the value type and the wire kind come from
walking the schema (a json number reads as float64, a string as text, a
boolean as boolean, a codec leaf as its decoded type); a database cast
on top is the plain application with an output column:

```ts
r.data.at("weight")                                    // the schema's leaf: float64
r.blob.at("weight")                                    // Column.Json(Schema.Json): text
at.output(Column.Int32)(r.data, { path: ["weight"] })  // the plain application: a cast
```

Every json column has a schema (json.md, revised 2026-10-10: the phantom
and bare forms are gone), so typed paths are always schema indexing. A
struct supplies the key union and the output column schema; the freeform
`Schema.Json` supplies neither, so its paths are untyped and the output
schema is explicit. An explicit kind that disagrees with the struct's
field is refused at the call.

**`among` is a column declaration, not a query spelling.** Declaration
order is only sometimes meaningful, so it is opt-in, and the natural place
is the column:

```ts
status: Column.Literal("urgent", "normal", "low").pipe(Column.declarationOrder),
```

A declaration is a claim about the value's order, so every order-shaped
surface honors it or refuses for a stated reason:

- `order((r) => r.status)` lowers to `among(status)`.
- `status.gt("normal")` lowers to `among(status) > 1`, the value side
  becoming the literal's index at the door. Leaving `gt`/`lt` as text
  comparison on a column whose author declared an order would be silent
  wrongness.
- `min`/`max` are refused: `MIN(array_position(...))` returns an index, not
  the literal, and reconstructing the row's value is a different query
  shape. The same honest rule custom-columns.md applies to path sort keys.
- `eq`, `in`, and group keys are by value and unchanged.

The matcher needs no change for any of this: it follows the IR, and the IR
carries the derivation. `Column.compare` stays keyed by kind. The name
says which order it is, which `Column.ordered` would not.

## Adoption

**Step zero: the uniform operand, with no behavior change.** Every
position that holds a column name as a string holds `{ column }` instead,
the scalar condition arms fold into the operand arms, and each consumer
grows its operand function with the two leaf cases. Roughly sixty sites:

| File | Sites |
| --- | --- |
| model/Relation.ts | 14 |
| query/Matcher.ts | 13 |
| adapters/kysely.ts | 11 |
| tests/helpers/FakeAdapter.ts | 11 |
| plugins (scalar-aggregates, uncorrelated-subqueries, projection), Polymorphic, Record | 10 |

Every existing test passes unchanged except hand-built IR fixtures, and
the diff is reviewable as plumbing. The wire is internal today (no HTTP
adapter exists), so this is the cheapest moment there will be. After step
zero the derived arm is one case in each consumer's fold.

Then, each position keeping its own accepted subset, ordered by payoff and
by how much each teaches before the next:

1. **`Condition`, over own columns.** The fold, the definition contract,
   `at` and `among`, Lower's binding check. Largest payoff, widest consumer
   surface, proves the compile and evaluate paths first.
2. **`OrderEntry`.** Same operands, plus the `nulls` flag and the dialect
   placement rule (below). Custom columns need this step.
3. **`Group.keys` and `GroupAggregate`.** Grouping by a derivation and
   `sum`/`min`/`max` over one, with declared aggregate kinds and the
   adapter casts. Every key comes back under its positional alias
   (`$g:<index>`, the `$p:<index>` rule including the Postgres 63-byte
   limit), bare columns included: one addressing rule rather than two in
   one row, and a derived key over a column that is also a bare key cannot
   collide. The client reshape reads by index; a derived key decodes
   through the output column on its node. The aggregate returns the
   derived value, not the row's column value, which is the honest
   semantics and the reason custom columns refuse `min`/`max` over a sort
   key. Positional keys reach `translate-driver-dates`, which finds a
   key's kind by its column name today and must map the alias back to the
   key operand instead.
4. **Scalars.** `LocalOperand` in `Scalar.select` (derivations through a
   singular association, aggregates over a derivation), then the scalar
   leaf under a derivation at statement level. The generic composition
   suite lands here. The scalar plugin folds a derivation over an
   aggregate by evaluating the chain over the group row (the scalar leaf
   swapped for the group's value column, `Query.Operand.replaceLeaf`)
   through one shared seam, "evaluate an operand over a fetched row
   through the adapter's matcher", which refuses an opaque derivation by
   name before any round trip; `lower-projection` uses the same seam for
   a column-rooted derived entry and keeps its scalar refusal.
5. **Projection entries and distinct.** Last, because the projection
   contract carries its own alias and shape rules.

Custom columns need step 2. json.md grain 2 needs step 1. `at` also needs
json.md grain 1 (the json kind and text wire form); `among` needs nothing
outside this design.

**All built.** Step zero, the plugin API, steps 1 and 2, and `among`
landed in slice 1 (2026-10-10); `at` landed in json slice 2 on that
surface; steps 3, 4, and 5 and the applicable definition landed in slice
2 (2026-10-11). Nothing in this design is scheduled. What remains is held
out by name, and each piece belongs to another design:

- **Aggregate preloads over a derived pick** are refused: serving
  identity is a column name, and an operand identity for serving is an
  aggregate-preloads question. Record handle verbs with a derived pick
  run lazily instead.
- **The buckets form with an opaque derivation** was refused until the
  annotation arm in [annotations.md](../implemented/annotations.md)
  (built 2026-10-14); it now keys in the database like the group form.
- **The type-level `min`/`max` refusal** for declaration-ordered columns
  is runtime only; it rides the sort-key brand in
  [custom-columns.md](custom-columns.md), which treats
  `Column.sortKey` and `Column.declarationOrder` as one channel.
- **json subtree extraction** (`at` yielding a json value) is a json
  follow-up ([json.md](json.md)).
- **`Plugin.matcher`** is its own design,
  [plugin-matcher.md](../designing/plugin-matcher.md).

New derivations (the list under "Derivations worth considering next") are
definitions plus bindings on the surface that exists, not adoption steps.

## The plugin API this requires

Mounting core's own derivations is what proves the extension point, and it
needs three additions:

- **`Plugin.derivations`**, a facet beside `Plugin.conditions`.
- **`Adapter.Derivations.binder<E>()`**, beside
  `Adapter.Conditions.binder<P>()` and standalone for the same reason:
  statics cannot see class type parameters.
- **A second type parameter on the adapter contract.** `Adapter.Base<P>`
  names the adapter's native predicate, which is what a condition compiler
  returns (`(args) => P`). A derivation compiler has a different shape,
  `(args) => (of: E) => E`, so the adapter must also name its expression
  form. In kysely a predicate is `Expression<SqlBool>` and a value is
  `Expression<T>`, so `P` is a subtype of `E` but not equal to it.

  Three ways to reconcile, and the choice is (b):

  - (a) Widen the single parameter to the expression form and let
    predicates be the boolean case. Smallest surface, but the binder stops
    pinning condition compilers to a boolean return, which is a silent
    widening.
  - (b) `Base<P, E = P>` and `Plugin<P = any, E = P>`. Existing adapters
    change nothing, the boolean pin survives, and the adapter that binds
    derivations is exactly the one that says what its expression type is.
    Additive in the same way widening a refusal is.
  - (c) Leave `Base<P>` alone and type the new facet loosely. Least
    disruption, but it types the new facet less than the old one.

```ts
const plugin = {
  name: "orm.json",
  derivations: [
    KyselyAdapter.Derivation.define(at, ({ path }, kind) => (of) => (eb, sql) =>
      sql`(${of(eb, sql)} #>> ${path})::${sql.raw(cast(kind))}`),
  ],
};
```

`cast` is a closed table from `Column.Kind` to the dialect's type name, so
the only raw text is a known identifier, and the path binds as a
parameter. A binding's compile receives the node's output kind beside the
args, since an output applied at the use is not in the args.

### What belongs in a plugin

These derivations are admitted by the three-clause test recorded in
[plugins.md](plugins.md) ("What belongs in a plugin"): path
emission is a translation rather than a semantic core, a missing binding
is refused by name rather than failing silently, and another adapter would
bind the same derivation differently.

The test lives there rather than here because it outlives this design and
gets asked every time an extension point looks tempting. Two consequences
of it are worked through in this thread's other docs: outbound value
encoding stays in core, at the door, on clause 2
([custom-columns.md](custom-columns.md) has the three failure modes), and
Temporal comparison stays in core on clause 1.

### What this design needs from `Plugin.matcher`

One thing: a by-name evaluator table for derivations, the twin of
`conditions.custom`, so a third-party derivation rehydrated from JSON can
be evaluated on the receiving side. The facet itself, and the folding of
the adapter's separate `matcher` option into it, is its own design
([plugin-matcher.md](../designing/plugin-matcher.md)) with its own first consumers.

## Refusal, and where availability lives

There is **no capability flag**. An unmounted binding is refused at
statement entry, naming the derivation and its path, which is more precise
than a category flag and is the contract custom conditions already use.

**The matcher needs no mounting in process.** Definitions carry their own
`evaluate`, which the matcher follows through the symbol reference the
node carries, exactly as `Condition.custom` definitions carry `matches`.
So only emission is plugin-dependent, and derived preload serving survives
a dropped binding.

**Rehydrated nodes resolve by name.** A node that crossed a JSON boundary
carries no reference. Core's two derivations resolve from a built-in table
with no configuration; a third-party derivation resolves through the
`Plugin.matcher` evaluator table or is reported unsupported, so serving
degrades to a lazy query, the custom-condition rule.
*(Amended 2026-12-22: a definition mounted on the adapter, through a
binding or through `Plugin.definitions`, is found by wire name too, so
mounting the plugin is enough. The order is the app's matcher
configuration, the adapter's `matcher` extension, the definition on the
node, the mounted definitions, core's table. An evaluator also receives
the input column as a fourth argument, `undefined` when it is unknown.)*

**The honest cost: availability moves from compile time to runtime.**
`SomeModel.order((r) => r.data.at("weight"))` compiles
against any adapter and throws loudly on one without the binding. A
consumer taking the `plugins` option's function form and dropping defaults
opts into that, which json.md already accepted as a stated responsibility
for predicates. **Interlock with
[typed-capabilities.md](../designing/typed-capabilities.md)**: tuple-typed plugin
contributions are exactly what would put this back at the type level, and
this design makes that one more valuable than it was.

## NULL placement

Derived values are NULL far more often than columns: an absent path, an
`among` miss, a null source. Where NULLs sort by default differs by
dialect: Postgres puts them last ascending and first descending, MySQL and
SQLite the opposite. The matcher and FakeAdapter hardcode Postgres today,
which is a footnote while ordered columns are rarely null and a wrong
answer once a sorted list of priorities starts with the unknowns.

The rule: **the default placement is the declared dialect's, and the
matcher mirrors it.** The adapter's `dialect` option is already a
required, typed declaration (driver-dates.md), so a dialect-to-placement
table reaches the matcher the way kinds already do, and in-memory ordering
agrees with SQL on every dialect without the author doing anything. The
`nulls` flag on `OrderEntry` is an override on top, landing in step 2.

*Confirmed 2026-12-23 (Patrick): `order()` keeps this rule. A
NULLs-last default for the whole ORM was considered and rejected, because
on Postgres `DESC NULLS LAST` cannot use an ordinary index and because it
would change released results. Two places do put NULLs last by themselves,
since one stated result matters more there than an index: the lists
`pluck` builds, and the row a hasOne association picks.*

## Dialect notes

Path extraction exists on all three with three spellings. The cast
diverges in failure mode rather than behavior: Postgres evaluates the cast
for every scanned row, so one row holding non-numeric text at the path
raises for the whole statement, in where, order, and group positions
alike, while the matcher yields UNKNOWN for that row alone; SQLite's
dynamic typing yields 0 and misorders silently. Pin both as known
differences rather than bugs.

## Derivations worth considering next

Demand-driven, since each costs three emissions, one evaluator, declared
input kinds, and a leaf parity test:

- **Temporal part extraction** is the strongest candidate, since grouping
  by month is the canonical reporting query. `EXTRACT` is portable (pg,
  mysql, `strftime` on sqlite) and Temporal makes the matcher exact. It
  carries one refusal that has to be designed in: `EXTRACT(MONTH FROM ts)`
  on a `timestamptz` reads the session time zone, so the same row buckets
  differently depending on connection state. Extraction is exact on
  `plainDateTime`, `plainDate`, and `plainTime`; on `instant` it requires a
  declared zone (`r.occurredAt.part("month", { zone: "America/New_York" })`)
  or it is refused, which is the rule the temporal column vocabulary
  already enforces. Its `input` is the four temporal kinds, which is what
  lets it chain off `at(..., Column.Instant)` and off `max(createdAt)`.
- **`abs`, `floor`, `ceil`** are exact everywhere. **`round` is not**:
  Postgres rounds half away from zero, JS rounds half toward positive
  infinity, so `round(-0.5)` disagrees.
- **`length`** needs `char_length` on MySQL, and JS counts UTF-16 code
  units where Postgres counts codepoints, so it diverges on astral
  characters. Admissible with a documented caveat, in the same family as
  the collation gap.
- **`substring`, `trim`** are portable with 1-based indexing normalized.
  Low demand; wait for it.
- **`lower`/`upper` stay out of core**: SQL `lower()` is locale-dependent
  where JS `toLowerCase` is Unicode-default, so it fails principle 3. As a
  plugin derivation it is perfectly reasonable, with an evaluator that
  documents the divergence or with none, in which case it is opaque.
- **`date_trunc`, `unaccent`, `similarity`, `ts_rank`** are the shape
  plugins exist for: genuinely wanted, genuinely not portable, not core's
  business. *`date_trunc` over an instant is built, as a plugin: see "A
  calendar truncation, as a plugin".*
- **Array element and length** wait on the array column type, its own gap.
  *Built 2026-12-22, as a plugin too
  ([array-columns.md](../partially-implemented/array-columns.md)).*

## What this simplifies

json.md grain 2 narrows. `orm.json.at` stops being a custom condition and
becomes a core derivation used by an ordinary condition:

```ts
{ operand: { derived: { of: { column: "data" }, name: "orm.json.at",
                        args: { path: ["weight"], kind: "int32" }, kind: "int32" } },
  op: "gt", value: 3 }
```

through the existing op set, with parity from the shared evaluator instead
of a per-definition `matches`. Only `contains` and `has` remain custom
conditions, which is correct: `@>` and `?` carry Postgres-specific quirks
worth pinning in a definition. Route 3 stays the plan for those two and
gets exercised on the cases that need it.

The scalar condition arms disappear into the operand arms, and the first
cut's note that `scalar` was "deliberately not accepted" in conditions
goes with them: those arms already existed, and the uniform operand has
nothing to hold out.

## Deliberately not doing

- **Binary operators and literal operands.** Closed structurally: one
  child per node, `args` are literals. Arithmetic across columns,
  `coalesce`, and concatenation are all on the far side, and so are
  computed writes (`SET x = x + 1`), which need them.
- **A native operand arm.** `Condition.native` exists for predicates; a
  non-portable raw expression in operand position would be unsupported by
  the matcher and is deferred until something wants it. The native query
  surface already handles whole queries.
- **Column against column in one scope.** Not an arm today; derived refs
  are kept out of `RefOf` so it cannot be spelled.
- **Nested subqueries.** Unrepresentable by `LocalOperand`.
- **Arrays as an IR primitive.** The two array-shaped wants are unrelated:
  a literal list as an argument is `among`'s `list`, and Postgres array
  columns are a column type with their own gaps.md entry.
- **Path unions over arbitrary phantom types.** Moot since json.md
  (revised 2026-10-10) dropped the phantom form: every json column has a
  schema to index. Template-literal recursion stays out.
- **`Duration` magnitude off Postgres.** See the opening section.

## Type probe (2026-10-09)

The ref shapes above were probed against the real `ColumnRef`,
`ScalarRef`, `RefOf`, `WhereRefs`, and the order and group floors without
touching src, in a scratch type test that was deleted once it had
answered (the real pins land with the types). All of it holds: a shared `Operators<V>`
block intersected per column keeps the invariance anchor and both floors;
derived refs are nullable, typed off their output, chain through their
own family (`at(..., Instant).part("month")`), satisfy the order and group
floors, and are refused on the value side of a comparison through the
`derivedSym` exclusion; a scalar-rooted tree stays out of own-column
positions; opacity on an evaluator-less derivation reaches
`BuildOpaqueN`; nothing leaks `any`. A thirty-column instance type with
json and temporal members added no measurable time to the full typecheck.

## As built, slice 1 (2026-10-10)

Step zero, the derivation contract, the adapter binding facet, `among`,
`Column.declarationOrder`, and dialect NULL placement. Not yet: `at` and
everything json (waits on json.md grain 1), derived group keys and their
alias, declared aggregate kinds, scalar leaves under derivations in the
builders, chaining methods on refs, and the type-level `min`/`max`
refusal for declared-order columns (runtime refusal only; the brand is
custom-columns.md's second cut).

- The IR: `Query.Operand<Leaf>`, `LocalOperand`, `StatementOperand`,
  `Derived<O>`; three operand condition arms; `OrderEntry.nulls`;
  `Group.keys` still column names. Helpers: `Query.Operand.fold`, `leaf`,
  `columnName`, `hasScalar`, `mapColumn`, `mapScalar`.
- The contract: `Derivation.define(name)<Args>({ input, kind, evaluate? })`
  (`define`, not `custom`: no built-in derivations exist beside it);
  `Derived.node` checks the input kind at construction; `Derived.evaluate`
  owns strict null and carries UNKNOWN as null. `Matcher.Extension.derivations`
  is the by-name override table; core's definitions resolve from
  `Derived.builtins` after a JSON round trip. The declared type is
  `Derivation.Defined<Args, Opaque>`, the `Condition.Custom` shape: the
  output kind is a runtime fact of the definition, because an explicit
  `<Args>` leaves nothing for TypeScript to infer a kind parameter from,
  and a derived ref's static type comes from the column schema named at
  the use site anyway (the annex above).
- The facet: `Plugin.derivations`, `Adapter.Derivations.binder<E>()`,
  `Adapter.Base<P, E = P>` with `derivedExpression`; kysely's
  `NativeExpression` and `KyselyAdapter.Derivation.define`; `among` bound
  in `coreDerivations(dialect)` as the default set (`array_position - 1`
  on Postgres, a CASE elsewhere).
- `Column.declarationOrder`: `order()` and `gt`/`gte`/`lt`/`lte` lower
  through `among` (value side to its index at the door; a value outside
  the list and a column-vs-column comparison are refused), `min`/`max`
  refused at runtime at every pick site, `eq`/`neq`/`in`/`like`/criteria
  and group keys by value. `Column.Literal` now records `literals` in
  `Column.info`; `declarationOrder` refuses non-literal columns and
  integer literal unions (no declared kind).
- NULL placement: `Adapter.Dialect` and `Adapter.nullsFirst(dialect,
  direction)`; FakeAdapter takes a `dialect` option (default postgres);
  `order(pick, direction, { nulls })` overrides, and `invert` flips the
  flag. Kysely spells NULLS FIRST/LAST through the `sql` tag (kysely 0.29
  has order-by modifiers for it, but the peer floor is 0.27).

json.md slice 2 (2026-10-11) built `at` on this contract: the first
derived ref on the builder surface (`DerivedRef<V>` over a shared
`RefOperators<V>` block, `derivedSym`, the `order` picks accepting it and
every other pick excluding it until steps 3 to 5), and the kysely
adapter's first kind-to-type table (`postgresTypes`). The static
`Model.order` gained the `nulls` option it had missed here.

## As built, slice 2 (2026-10-11)

Applying definitions, aggregate kinds and casts, positional group keys,
derived group keys and aggregates, scalar selects through paths and
aggregates over derivations, derived-over-aggregate comparisons, projection
entries, the two plugin cures, and the matcher's column context. Not yet:
json subtree extraction, the type-level `min`/`max` refusal for
declaration-ordered columns, aggregate preloads over a derived pick
(refused by name), `Plugin.matcher`.

- **The evaluator receives the output column** as its third argument and
  the binding's compile the output kind as its second: an output applied
  at the use is in neither the args nor the definition, `at`'s cast needs
  it on both sides, and an adapter's vocabulary is kinds where an
  author's is columns.
- **Kind brands on every column's value type** (`orm/<kind>`, read by
  `Column.KindOf<V>`, which distributes over unions) give the application
  its compile-time input check. `Untagged` strips them at every value
  door as it strips tags; `ids()` strips the kind brand only (the new
  `Column.Unkinded`), so an id stays an id. `min`/`max` results and the
  `narrows` declaration strip through `Untagged` (a max of a tagged id
  loses its tag, which nothing pinned). Revised 2026-10-12 (json.md
  "json is json"): a column constructor is refused inside a json schema,
  so nothing under a json value is branded and `DeepUntagged` is gone;
  `at` reads the schema's leaf at both levels and takes no column.
  Record fields show the brand and nothing else does; `IsJson` asks
  `"json" extends KindOf<V>`, since `KindOf` of a plain value is `never`.
- **The application reads the kind off a phantom**, `refKind`, carried by
  every ref family (every operator and the value anchor take the untagged
  type, so nothing else could see the brand). It is `ColumnRef`'s third
  and `DerivedRef`'s fourth type parameter, widened to `any` where a ref
  is matched by base type (`RefOf`, the numeric and ordered pick floors),
  so an int32 ref still compares against an int64 one. `RootOf<any>` is
  `"column"`. The min/max pick floor is a structural shape with one
  anchor: a union of the two ref aliases gave inference two candidates
  and fell back to the constraint.
- **`Json.at` is a pending definition**; the typed-path sugar is its
  typed application over the column's schema (no column argument, the
  leaf decides the kind), and `Json.at.output(Column.Int32)(r.data, {
  path })` is the plain one, a cast. `Derivation.pending(definition)` is how core wraps a
  definition object from `query/Derived.ts`. `Json.at` is built on first
  access: Derivation.ts reaches Json.ts through Relation.ts, so a
  top-level call ran before `Derivation` had evaluated whenever that
  module was the entry. The canonical-text helpers moved to a leaf,
  `query/JsonText.ts`, so Column.ts never loads the model layer.
- **Refs carry their kind, schema, and outer-reference classifier under
  symbols** (`refKindSym`, `refSchemaSym`, `outerRefSym`), which is what
  lets an application inherit its input's root and rules without
  re-deriving them. A declaration-ordered column (own, or through a
  singular path) carries `positionalSym`, the operand `order()` sorts by;
  the path form pushes `among` inside the select, and `declaredPathSym`'s
  refusal is gone.
- **`Column.ofKind`** names the canonical column per kind, used where only
  a kind is known: aggregate results, rehydrated nodes, the matcher's
  context. **Numeric kinds compare by the number their wire form
  denotes** (`Column.numberOf`: a number, a bigint, or numeric text) in
  `Column.compare` and the matcher's equality, because node-postgres
  renders int8 as text and `Int64.number` already decodes it; a numeric
  kind's non-numeric text compares UNKNOWN.
- **Aggregate casts** (`count`, `sum`, `avg`; never `min`/`max`) are
  emitted through a per-dialect type table; PGlite returns numbers for
  int8 and float8 after the cast. Kysely groups by output position
  (`GROUP BY 1, 2`): repeating a derived key's expression binds its
  parameters again, and Postgres matches grouping expressions
  structurally, placeholders included. An aggregate alias in the `$g:`
  namespace is refused; a key's column name is a free alias now.
- **One pick resolver**, `aggregablePick`, serves group aggregates, plural
  scalars, whole-relation verbs, preloads, and handles: a column with its
  property, or a column-rooted derivation with its output schema; a
  scalar-rooted derived ref is refused by name.
- **The buckets form** (`groupBy(...).all()`) keys a derived entry by
  evaluating it over each loaded record's wire row through the matcher
  (`Lower.operandOver`), the path derived preload serving already takes;
  an opaque derivation is refused by name before any row loads
  (`Lower.assertEvaluable`). *(Superseded 2026-10-14: it rides the
  annotation arm, every derived key, not only opaque ones; the key is
  computed by the database beside each row and read back by position.
  [annotations.md](../implemented/annotations.md).)*
- **Record handle verbs with a derived pick are never served**: they skip
  the serving lookup and run the lazy query. Only `Preload.aggregate`
  refuses a derived pick, because its served overload is a type-level
  promise keyed on a column name.
- **The scalar plugin** folds a derivation over the group value through
  `Lower.operandOver` with the scalar leaf replaced by the group row's
  `value`; its comparison context is the matcher's `operandColumn` of the
  whole operand (the derivation's output column, else the aggregate's
  declared kind), and an absent group folds over SQL's empty-set value
  (count 0, else NULL) before the chain applies. `normalizeAgg` is gone.
  `lower-projection` evaluates column-rooted derived entries the same
  way and keeps the scalar refusal. The seam reuses one matcher per
  adapter (`Lower.matcherOf`, keyed on the adapter's extension object),
  and `Column.ofKind` hands out one canonical column per kind, since both
  are asked per row.
- **The review pass** also fixed `Decimal.compare` mis-ordering zero,
  `jsonFieldAt` typing a multi-member union as its first member (refused
  now: the caller names the output column), `jsonNullAsNull` dropping the
  wrapper's own annotations, translate-driver-dates dropping a derived
  zoneless key silently (it now converts, or refuses, like a column key),
  and the by-name json special case in kysely's qualifier, replaced by the
  `columns` facet every custom condition may declare.

## A calendar truncation, as a plugin (2026-12-23)

`Time.startOf(ref, { unit, timeZone })` is the instant at which the hour,
day, week, month or year containing an instant begins in a time zone. Use
it to bucket rows by day in a customer's zone:

```ts
import { Time } from "@pretty-good/orm/plugins/time";

Order.groupBy((o) => Time.startOf(o.placedAt, { unit: "day", timeZone: "America/Chicago" }));
```

**It is a plugin, not a core derivation** (Patrick's ruling, 2026-12-23).
Only Postgres has a `date_trunc` that takes a zone, so principle 3 keeps
it out of core. It ships the way the array operators do:

- **`@pretty-good/orm/plugins/time`** holds the definition
  (`orm.time.startOf`), its evaluator, and `time()`, which mounts them with
  no SQL on an adapter that compiles nothing itself.
- **`postgresTime()`**, from `@pretty-good/orm/adapters/kysely`, adds the
  binding, `date_trunc(unit, value, zone)`, and the `timeDerivations`
  capability. The kysely adapter mounts it by default on Postgres.
- **The types follow the registered adapter.** Without the capability the
  call returns an `Orm.TypeError` that names the fix, so using it in a
  query is a compile error (`CanUse<"timeDerivations">`, the check the
  array operators use). With no adapter registered it is available. At run
  time an adapter without the binding refuses it by name.

**The zone** is `"UTC"` or an IANA `Area/Location` name. A UTC offset is
refused because Postgres reads `+05:00` with the opposite sign. A bare
abbreviation is refused because Postgres reads some (`CET`) as a fixed
offset, where Temporal observes daylight saving. Arguments are checked when
the node is built. In a node that crossed a JSON boundary, bad arguments
are UNKNOWN in the matcher and an `Adapter.Refusal` in the binding.

**Days on which the clocks change** follow Postgres. A local midnight that
does not occur moves forward by the gap, and one that occurs twice is the
later instant. An hour is truncated at the offset the instant has. A week
starts on Monday. The integration suite compares the matcher with PGlite
over five units and five zones.

**Known limit.** The matcher's zone rules come from `temporal-polyfill`. A
review found them wrong for years in which a zone changed its clocks more
than twice (Africa/Cairo 2010, America/Argentina/San_Luis 2008), so a value
computed in memory can differ from Postgres there.

## What remains a cost

Two things do not design away, and both are small. Type-check time grows a
little per derivation family, because the per-column conditional in
`WhereRefs` gains one arm per family. And a chained derivation produces
SQL no expression index matches, which is already true of one derivation;
custom-columns.md's generated-column recommendation is the answer when
indexing rather than ordering is the goal, and the docs should say so
where `at` is introduced.

## Sequencing & testing obligations

*Met: every obligation below is pinned in `tests/runtime/derivation.test.ts`,
`tests/runtime/derived-positions.test.ts`, the derivation type tests, and
the PGlite twins in `tests/integration/kysely.test.ts`.*

Step zero first, as its own reviewable change. The plugin API additions
come next, since everything else mounts through them. Adoption steps 1 and
2 are separately shippable; each later step is its own piece.

- **Step zero**: the full suite passes with only hand-built IR fixtures
  changed; the three operand arms replace five condition arms and no
  consumer branches on a string.
- **The definition contract**: a derivation over a column of the wrong
  kind is refused at construction naming both kinds; a null input never
  reaches `evaluate`; an evaluator's `undefined` becomes null for the next
  node; and one generic composition suite exercises a test derivation
  (`twice`, and `twice` chained) in every position: where, order, group
  key, group aggregate, having, scalar select through a path, aggregate
  over a derivation, derived over an aggregate scalar, projection,
  distinct. Each core derivation is tested once at the leaf plus its
  position-specific pins (`among` through a path, `at` as a group key
  under the json gate), never as a derivations-times-positions matrix.
- **The application's types**: the input ref constrained by the listed
  columns, `evaluate`'s value typed from them, `.output` required before
  the value is applicable, at the definition or at the use,
  an argument-less definition applied with one argument, the derived ref
  out of `RefOf`, the scalar-rooted ref out of group and aggregate picks,
  the aggregate-preload and handle picks refusing a derived ref.
- **Aggregate kinds**: the table pinned per dialect against PGlite
  (`count`, `sum`, `avg` cast; `min`, `max` SQL unchanged), the `int64`
  result pinned through the `Int64.number` decode on PGlite rather than
  the `Number(raw)` shim that hides what the driver hands back for `int8`,
  and the scalar plugin's old comparison caveat deleted with a test
  showing both sides are wire forms of the declared kind.
- **The plugin API, proven by core's own use**: `Plugin.derivations`
  mounting, the `Base<P, E>` generalization compiling against an adapter
  that binds nothing (defaults intact), and the mount-time collision
  refusal for two different definitions under one wire name, matching the
  condition rule.
- **Unmounted-binding refusal**: a derivation reaching an adapter with no
  binding fails at statement entry naming the derivation and its path, in
  a condition, in an order entry, nested inside a scalar, and nested under
  another derivation.
- **Emission parity per derivation at the leaf, matcher against PGlite**:
  `at` over object and array paths, absent paths, non-scalar hits, each
  kind; `among` with a hit, a miss, and a null column.
- **Matcher without mounting**: every parity case above re-run through the
  matcher alone (in-process reference), and again through a JSON round
  trip (by-name table), since derived preload serving must survive a
  dropped binding.
- **Opacity**: a definition without `evaluate` yields refs whose
  comparisons are `OpaqueWhereExpr`, a scope using one carries
  `Scope.OpaqueN`, and the matcher's `supports` reports the node
  unsupported so serving degrades to a lazy query.
- **`declarationOrder`**: `order`, `gt`/`lt` on both engines agree with
  declaration order; `min`/`max` refused at the type level; `eq`/`in`/group
  unchanged.
- **Group aliasing**: every key round-trips under `$g:<index>`, reshapes
  to the bare, tuple, and object pick shapes, and a derived key decodes
  through the output column on its node.
- **The matcher's operator context** hands overrides the column
  (`{ column?: Column.Any }`) rather than a kind string, the same
  vocabulary as the rest of the authoring surface; an app override reads
  the kind through `Column.info` and pins it.
- **NULL placement**: the dialect table pinned for all three, the matcher
  mirroring the registered dialect, and the `nulls` flag overriding it.
- **Plugin survival**: the seven plugins (`lower-projection`,
  `lower-scalar-aggregates`, `lower-scopes`, `forward-scopes`,
  `flatten-scopes`, `lower-uncorrelated-subqueries`,
  `translate-driver-dates`) each pass a statement carrying a derived
  operand through unchanged, or refuse it loudly. `translate-driver-dates`
  walks group keys through their positional aliases (bare keys by column
  name, derived keys by the node's kind); a derived temporal in a select
  or projection position on a Date-minting driver falls through to core's
  loud refusal, which is the safe partial cure.
- **The cast difference** pinned as an expected divergence in where,
  order, and group positions.
