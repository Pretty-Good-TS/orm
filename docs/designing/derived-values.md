# Derived values: the operand tree (plan)

Status: DESIGN, not implemented. Date: 2026-08-01, rewritten 2026-10-09. A
dependency for [custom-columns.md](custom-columns.md). Narrows
[json.md](json.md) grain 2. Advances the "Operator breadth" slice of
[gaps.md](../gaps.md) §4. The matcher consolidation that rode in the first
cut now lives in [plugin-matcher.md](plugin-matcher.md).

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
   where unbound.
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
  /** Ordered; a derived key comes back under a synthesized alias. */
  readonly keys: readonly LocalOperand[];
};
```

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
export const at = Derivation.define("orm.json.at")<{
  readonly path: readonly (string | number)[];
  readonly kind: Column.Kind;
}>({
  input: ["json"],
  kind: (args) => args.kind,
  evaluate: (value, { path }) => walk(value, path),
});

export const among = Derivation.define("orm.list.among")<{
  readonly list: readonly (string | number | boolean)[];
}>({
  input: ["text", "int16", "int32", "int64", "boolean"],
  kind: "int32",
  evaluate: (value, { list }) => index(list, value),
});
```

The declarer is `define`, not `custom`: a condition is `custom` because
built-in conditions exist beside it, and every derivation is a definition.

Three rules, enforced by the framework rather than trusted to authors:

1. **Input kinds are declared and checked at construction.** The builder
   refuses a derivation whose `of` yields a kind outside `input`, naming
   both, so a kind-unsound tree never exists. The kind of `of` is known at
   every node: a column from its schema, a derived node from itself, a
   scalar from its declared select kind.
2. **Strict null.** The framework returns null for a null input without
   calling `evaluate`, matching SQL's strict functions. Evaluators never
   see null. An evaluator returns `undefined` for SQL UNKNOWN on a
   non-null input (an absent json path, a non-scalar hit, an `among`
   miss), and the framework carries that as null to the next node.
3. **Wire in, wire out.** `evaluate` receives the wire form of its input
   kind (json text, ISO text for a temporal kind, a number for a numeric
   kind) and returns the wire form of its output kind. Rows hold wire
   forms, scalars compute them, and other derivations return them, so the
   three sources are indistinguishable. `at` therefore parses json text
   and, for a temporal node, hands on the ISO text it finds there.

**`evaluate` is optional, and absence is opacity.** A plugin derivation
with no in-memory equivalent (`ts_rank`, a locale-aware `lower`) declares
no evaluator. The declarer's overloads mirror `Condition.custom`: without
`evaluate` the definition is opaque, a ref derived through it builds
opaque where-expressions (`WhereExpr & OpaqueWhereExpr`), so a scope using
one loses derived preload serving statically, and the matcher reports the
node unsupported so serving degrades to a lazy query. Opacity is a
property of conditions only, as today: order, group, and select positions
never serve from memory. Core's two derivations always carry evaluators,
and the three rules above apply whenever one is present.

With these, a derivation is a pure function from one kind to another and
the composition of two is a composition of functions. The testing
obligation is per derivation at the leaf plus one generic composition
suite for the machinery, not per derivation per position per source.

**The ref carries more than the wire does.** In process, a derived ref
also carries the output column schema (the `Column.Int32` an author
passed, or the field schema indexed from a validated struct) under a
symbol-keyed annex, the way a custom condition carries its definition
under `CustomCondition.ref`. The door needs it to encode comparison values
(`Column.encode` takes a column, and `Int64.number` and `Int64.bigint`
share a kind), and select, group, and min/max positions need it to decode
results. The wire carries `kind` only; the schema never leaves the
process.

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
return types of `count`, `sum`, and `avg` do not change. `numeric` columns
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

Two, shipped as ordinary definitions with no special treatment anywhere:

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

## The authoring surface

**`at` returns a ref, not a condition.** Every position already takes a
pick over refs, so one spelling works in all of them and nothing
downstream needs teaching:

```ts
SomeModel.where((r) => r.data.at("weight", Column.Int32).gt(3))
SomeModel.order((r) => r.data.at("weight", Column.Int32), "desc")
SomeModel.groupBy((r) => r.data.at("weight", Column.Int32)).aggregate(...)
SomeModel.select((r) => [r.id, r.data.at("weight", Column.Int32)])
```

- **A derived ref is a `ColumnRef<T | null>`** whose annex holds an operand
  instead of a column name. Nullable always: an absent path is NULL, so
  the honest type offers `isNull`. Numeric operators appear on it and the
  `unorderableSym` gate applies exactly as it does to an own column.
- **Chaining is the ref's own type.** `at(..., Column.Instant)` yields a
  temporal ref, and a temporal ref has `part` once that derivation exists.
  Derivation methods live in one `Operators<V>` block keyed by kind
  family, which `ColumnRef` and `ScalarRef` both intersect, so a new
  family is added in one place and the two ref kinds stay symmetric.
- **Family is preserved.** `ColumnRef.at` returns a `ColumnRef`,
  `ScalarRef.at` returns a `ScalarRef`. The existing `scalarSym` exclusion
  keeps subquery-rooted trees out of group keys and aggregate picks, which
  is now a per-position adoption choice rather than a structural need, and
  it is also what keeps a `LocalOperand` local: refs inside a scalar's
  pick are own-column refs by the same exclusion.
- **A derived ref is excluded from `RefOf`.** It carries a required
  `derivedSym`, and `RefOf<V>` takes the optional-`never` form, the same
  trick that keeps a `ScalarRef` out of own-column positions. So
  `r.x.gt(r.data.at(...))` does not compile, because the IR has no
  column-vs-column arm in one scope.

**The kind argument disappears for validated columns.**
`Column.Json(Schema.Struct({ weight: Column.Int32 }))` carries the field
schema at the path, so both the kind and the value type come from indexing
the struct:

```ts
r.data.at("weight")                 // validated base: derived
r.data.at("weight", Column.Int32)   // phantom or bare Json: declared
```

json.md deferred typed paths on recursion budget, and that concern was
arbitrary phantom `T`. Indexing a declared struct is not that, so validated
columns get typed paths cheaply while phantom ones keep the explicit form.
An explicit kind that disagrees with the struct's field is refused at the
call.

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
   adapter casts. A derived key comes back under a synthesized alias
   (`$g:<index>`, positional, the `$p:<index>` precedent including the
   Postgres 63-byte rule) and the client reshapes. The aggregate returns
   the derived value, not the row's column value, which is the honest
   semantics and the reason custom columns refuse `min`/`max` over a sort
   key.
4. **Scalars.** `LocalOperand` in `Scalar.select` (derivations through a
   singular association, aggregates over a derivation), then the scalar
   leaf under a derivation at statement level, then chaining on refs. The
   generic composition suite lands here.
5. **Projection entries and distinct.** Last, because the projection
   contract carries its own alias and shape rules.

Custom columns need step 2. json.md grain 2 needs step 1. `at` also needs
json.md grain 1 (the json kind and text wire form); `among` needs nothing
outside this design.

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
const plugin = Adapter.Plugin.derivations(
  Adapter.Derivations.binder<E>()(at, ({ path, kind }) => (of) =>
    sql`(${of} #>> ${path})::${sql.raw(cast(kind))}`),
);
```

`cast` is a closed table from `Column.Kind` to the dialect's type name, so
the only raw text is a known identifier, and the path binds as a
parameter.

### What belongs in a plugin

These derivations are admitted by the three-clause test recorded in
[plugins.md](../implemented/plugins.md) ("What belongs in a plugin"): path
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
([plugin-matcher.md](plugin-matcher.md)) with its own first consumers.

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

**The honest cost: availability moves from compile time to runtime.**
`SomeModel.order((r) => r.data.at("weight", Column.Int32))` compiles
against any adapter and throws loudly on one without the binding. A
consumer taking the `plugins` option's function form and dropping defaults
opts into that, which json.md already accepted as a stated responsibility
for predicates. **Interlock with
[typed-capabilities.md](typed-capabilities.md)**: tuple-typed plugin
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
  business.
- **Array element and length** wait on the array column type, its own gap.

## What this simplifies

json.md grain 2 narrows. `orm.json.at` stops being a custom condition and
becomes a core derivation used by an ordinary condition:

```ts
{ operand: { derived: { of: { column: "data" }, name: "orm.json.at",
                        args: { path: ["weight"], kind: "int32" }, kind: "int32" } },
  op: "gt", value: 3 }
```

through the existing op set, with parity from the shared evaluator instead
of a per-definition `matches`. Only `contains` and `hasKey` remain custom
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
- **Path unions over arbitrary phantom types.** json.md (revised
  2026-10-09) types phantom paths by variadic tuple indexing, bounded by
  arity; validated structs are indexed through their schema. Neither is
  template-literal recursion, which stays out.
- **`Duration` magnitude off Postgres.** See the opening section.

## Type probe (2026-10-09)

The ref shapes above were probed against the real `ColumnRef`,
`ScalarRef`, `RefOf`, `WhereRefs`, and the order and group floors without
touching src (`tests/types/__derived-probe.test-d.ts`, kept as the record
the way `__probe.test-d.ts` is). All of it holds: a shared `Operators<V>`
block intersected per column keeps the invariance anchor and both floors;
derived refs are nullable, typed off their output, chain through their
own family (`at(..., Instant).part("month")`), satisfy the order and group
floors, and are refused on the value side of a comparison through the
`derivedSym` exclusion; a scalar-rooted tree stays out of own-column
positions; opacity on an evaluator-less derivation reaches
`BuildOpaqueN`; nothing leaks `any`. A thirty-column instance type with
json and temporal members added no measurable time to the full typecheck.

## What remains a cost

Two things do not design away, and both are small. Type-check time grows a
little per derivation family, because the per-column conditional in
`WhereRefs` gains one arm per family. And a chained derivation produces
SQL no expression index matches, which is already true of one derivation;
custom-columns.md's generated-column recommendation is the answer when
indexing rather than ordering is the goal, and the docs should say so
where `at` is introduced.

## Sequencing & testing obligations

Step zero first, as its own reviewable change. The plugin API additions
come next, since everything else mounts through them. Adoption steps 1 and
2 are separately shippable; each later step is its own piece.

- **Step zero**: the full suite passes with only hand-built IR fixtures
  changed; the three operand arms replace five condition arms and no
  consumer branches on a string.
- **The definition contract**: a derivation over a column of the wrong
  kind is refused at construction naming both kinds; a null input never
  reaches `evaluate`; an evaluator's `undefined` becomes null for the next
  node; and one generic composition suite exercises a derivation over an
  own column, a singular-path scalar, an aggregate scalar, and another
  derivation, with each core derivation tested once at the leaf.
- **Aggregate kinds**: the table pinned per dialect against PGlite, and
  the scalar plugin's old comparison caveat deleted with a test showing
  why it no longer applies.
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
- **Group aliasing**: a derived key round-trips under `$g:<index>` and
  reshapes to the caller's pick shape.
- **NULL placement**: the dialect table pinned for all three, the matcher
  mirroring the registered dialect, and the `nulls` flag overriding it.
- **Plugin survival**: the seven plugins (`lower-projection`,
  `lower-scalar-aggregates`, `lower-scopes`, `forward-scopes`,
  `flatten-scopes`, `lower-uncorrelated-subqueries`,
  `translate-driver-dates`) each pass a statement carrying a derived
  operand through unchanged, or refuse it loudly. `translate-driver-dates`
  walks rows by column name and kind, so a derived temporal in a select or
  group position on a Date-minting driver falls through to core's loud
  refusal, which is the safe partial cure.
- **The cast difference** pinned as an expected divergence in where,
  order, and group positions.
