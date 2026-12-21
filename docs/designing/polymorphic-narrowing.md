# Polymorphic narrowing: one model of a polymorphic member, in refs and in include trees (plan)

Status: DESIGN, not implemented. Date: 2026-12-21. Choices 1–3 ruled
by Patrick on 2026-12-21 (see "Rulings"); choices 4–8 open.

This record designs both halves together, as Patrick decided in 2026-12:
"built generically and working with every area it should". The two halves
are:

- **The query-ref half.** `r.template.is(BookableTemplate)` inside a
  `where`, `order`, `some`/`none`/`every` builder, annotation pick or
  projection pick returns the ref surface of a plain belongsTo to
  `BookableTemplate`. Patrick ruled this on 2026-10-27, recorded in
  [joins.md](../partially-implemented/joins.md) ("Refused inputs"), and
  deferred it until traits were built. Traits are built
  ([traits.md](../implemented/traits.md)).
- **The include-tree half.** `Preload.is(BookableTemplate, value)` gives
  one of the member's models the same include value a plain belongsTo to
  that model accepts: children, a scope, aggregate preloads, annotations.

Words used here. A polymorphic member's **models** are the classes it
declares (`Association.belongsTo.polymorphic([BookableTemplate, Service])`
has two). An **entry** is what `Preload.is(Model, value)` returns: one
model's include value inside the member's include value. An **arm** is one
model's record type in the union a loaded member has. The public API and
its docs use these words; "target" stays only where the code already uses
it internally (the IR node's `targets` field, `Association.PolyTarget`).

The first consumer is crux-warden's schedule endpoint (its design document
`2026-12-09-typescript-backend-design.md`, section "ORM changes"). A
bookable row (a class on the schedule) belongs polymorphically to its
template through the column pair `template_type`/`template_id`. The type
column holds Rails class names such as `Booking::BookableTemplate`. The
endpoint filters classes by their template's tags, sorts them by template
name and by template price, and loads each class's template with the
template's tags in one `includes`.

## Rulings (2026-12-21)

1. **Include-tree form: `Preload.is`.** Patrick found the bare keyed form
   (`{ [BookableTemplate.modelName]: … }`) ugly. Ruled: a helper named
   after `is`, whose result is that keyed plain data. Several models are
   an array of entries, the ORM's existing inline spelling of what chained
   includes merge. The keyed form stays valid data, documented only as
   what the helper returns and as the hand-written type form.
2. **A model with no entry loads whole.** Accepted, on the condition that
   merging is right; the merge tests under "Tests" are a requirement.
3. **The `outer` condition arm** for the type check inside a scalar
   subquery. Accepted as designed, knowing it adds an arm to
   `Query.Condition`.

## The cast

Examples use these models. They follow crux-warden's schema
(`bookables`, `bookable_templates`, `services`, `class_tag_links`,
`class_tags`).

```ts
class Bookable extends Model.define("Booking::Bookable", "bookables", {
  id: Column.Int64,
  ...Column.PolymorphicRef.columns.id(Column.Int64)(
    { templateType: "type", templateId: "id" },
    () => [BookableTemplate, Service],
  ),
  startAt: Column.PlainDateTime,
})
  .associations((Base) => class extends Base {
    template = Association.belongsTo.polymorphic([BookableTemplate, Service]);
  })
  .base() {}

class BookableTemplate extends Model.define("Booking::BookableTemplate", "bookable_templates", {
  id: Column.Int64,
  name: Column.String,
  priceCents: Column.Nullable(Column.Int32),
})
  .associations((Base) => class extends Base {
    // the has side riding a polymorphic inverse (pair layout): built today
    classTagLinks = Association.hasMany(ClassTagLink, { inverse: (l) => l.template });
  })
  .base() {}

class Service extends Model.define("Booking::Service", "services", { /* … */ }) {}

class ClassTagLink extends Model.define("Permissions::ClassTagLink", "class_tag_links", {
  id: Column.Int64,
  classTagId: Column.Int64.pipe(Column.foreignKey(() => ClassTag)),
  ...Column.PolymorphicRef.columns.nullable.id(Column.Int64)(
    { templateType: "type", templateId: "id" },
    () => [BookableTemplate, Service],
  ),
})
  .associations((Base) => class extends Base {
    classTag = Association.belongsTo(ClassTag);
    template = Association.belongsTo.polymorphic([BookableTemplate, Service]);
  })
  .base() {}
```

(Column details are abbreviated; the shapes that matter are the pair
layout on `bookables` and `class_tag_links`.)

## What exists today

- `WhereRefs` gives a polymorphic member the value
  `Orm.TypeError<"a polymorphic member spans several tables; filter per
  target model">` (src/model/Relation.ts, `AssociationWhereRef` and
  `PathRefs`). At run time `existsRef` and `stepLevels` throw by name.
- An include of a polymorphic member accepts only `{}`
  (`Record_.PolymorphicIncludeValue`). The include node
  (`Query.IncludeNode`, kind `polymorphicBelongsTo`) lists the models in
  its `targets` field with `type`, `model`, `table` and `idKind`, and
  nothing else. The lower-includes plugin reads each parent row's
  reference in JavaScript (`Polymorphic.read`, `Polymorphic.targetId`)
  and runs one `id IN (…)` select per model.
- A loaded member is the union of the models' record types. `Model.is`
  narrows the union. The unloaded handle has `ref`, a `{ type, id }`
  reader whose `type` narrows the arm.
- The has side riding a polymorphic inverse (`BookableTemplate.classTagLinks`
  above) filters, aggregates and loads under the pair layout. Its type
  predicate (`class_tag_links.template_type = 'Booking::BookableTemplate'`)
  sits on the CHILD table, so it is an ordinary inner condition.

The difference that drives this design: on the belongsTo side the type
column is on the OWNER's row (`bookables.template_type`), not on the
referenced model's table.

## The API

### In query refs: `is`

A polymorphic member's ref surface has one method, `is(Model)`. Its
argument is one of the member's models. It returns exactly the ref
surface of `Association.belongsTo(Model)` on the same owner: `some`,
`none`, `every`, the singular path refs (each column of the model as a
scalar, one level down, recursively), and the plural aggregates at the
end of a path.

```ts
// filter: classes whose template is a BookableTemplate tagged with one of the tags
Bookable.where((b) =>
  b.template.is(BookableTemplate).some((t) =>
    t.classTagLinks.some((l) => l.classTagId.in(tagIds)),
  ),
);

// filter: classes whose template is a BookableTemplate with no tags
Bookable.where((b) => b.template.is(BookableTemplate).some((t) => t.classTagLinks.none()));

// order: by template name, then by template price
Bookable.order((b) => b.template.is(BookableTemplate).name)
  .order((b) => b.template.is(BookableTemplate).priceCents, "desc", { nulls: "last" });

// an annotation through the narrowed member
Bookable.annotate((b) => ({ templateName: b.template.is(BookableTemplate).name }));

// a projection pick through it
Bookable.pluck((b) => b.template.is(BookableTemplate).name);

// an aggregate at the end of a narrowed path
Bookable.where((b) => b.template.is(BookableTemplate).classTagLinks.count().gte(2));
```

Rules, all from the 2026-10-27 ruling unless marked new:

- The narrowed ref is never a predicate by itself.
  `where((b) => b.template.is(BookableTemplate))` is a type error and a
  runtime refusal. `.some()` with no argument is "the template is a
  BookableTemplate (that exists)".
- `none` holds for a row whose member names another model and for a row
  whose reference is null. `every(f)` is `none(not f)`, so it also holds
  for both (vacuous truth, as for a belongsTo with a null key).
- A path ref through the narrowed member is NULL for a row whose member
  names another model or is null, in every executor.
- A class that is not one of the member's models is refused at the
  argument: a type error, and a runtime refusal by name for untyped code.
- The pair layout gets `is`. The single-column layouts (delimited, json)
  are refused at `is` by name; see "Column layouts".
- `is` appears wherever a polymorphic member appears in a ref surface: the
  top level of `WhereRefs`, and a singular path (`b.foo.template.is(X)`,
  through `PathRefs`). (New: the path position is not in the ruling's
  text, and follows from "the ordinary single-target ref surface".)

### In include trees: `Preload.is`

`Preload.is(Model, value)` is one model's entry in a polymorphic member's
include value. `value` is anything an include of a plain belongsTo to
`Model` accepts. Several models are an array of entries.

```ts
// one model: each class's template; a BookableTemplate also loads its tag links and their tags
Bookable.includes({
  template: Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } }),
});

// several models: an array of entries, merged like chained includes
Bookable.includes({
  template: [
    Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } }),
    Preload.is(Service, Model.scoped(Service.scopes.active, { staffProfile: {} })),
  ],
});

// a whole load of every model, as today
Bookable.includes({ template: {} });
```

What `Preload.is` returns, and the type twin:

```ts
Preload.is(BookableTemplate, { classTagLinks: {} })
// returns the plain object { "Booking::BookableTemplate": { classTagLinks: {} } },
// typed with the literal key: Preload.Is<typeof BookableTemplate, { classTagLinks: {} }>

// a demand written as a type
type Row = Preload.Resolved<
  typeof Bookable,
  { template: Preload.Is<typeof BookableTemplate, { classTagLinks: {} }> }
>;
```

`Preload.Is<M, V>` is `{ readonly [K in M's modelName]: V }`, in the
manner of `Model.Scoped` and `Model.Or`. The keyed object
`{ "Booking::BookableTemplate": { classTagLinks: {} } }` is the same data
and is accepted wherever the helper's result is; it is documented only as
what the helper returns and as the type a demand can spell out.

- **The key is the model's name**, because the name is what the type
  column stores. The helper takes the class, so renaming the class
  reaches every `Preload.is(...)` call (checked with the language
  service, below).
- **A model with no entry loads whole**, as every model does today. An
  entry only adds to its model: children, a scope, aggregate preloads,
  annotations. `{}` keeps today's meaning.
- **Merging is the existing deep merge.** An array of entries, chained
  `includes`, `Preload.spec(Model, a, b)`, composed `Preload.fn`
  serializers and immutable `record.include` all merge entries by key:
  entries for different models sit side by side; two entries for the same
  model merge by the rules of a plain singular include (children merge; a
  plain entry absorbs a scoped one; two scoped entries OR their scopes
  together, identical scopes dedupe). The merge tests under "Tests" are
  required.
- **What an entry accepts**: `{}`, a child tree, a scope expression,
  `Model.scoped(scope, children)`, `Preload.aggregate(...)` for the
  model's plural members inside the child tree, and
  `Preload.annotate(Model, pick)`. The helper checks the value against
  `Model` with the same parameter shape as `Preload.spec`
  (`V & Includes<Inst> & LinkIncludes<Inst, V>`), so a misspelt child is
  an error at the helper.
- **A scoped entry filters**, as a scoped belongsTo include does: a row
  whose member names that model but fails the scope reads the member as
  absent (`undefined`), and the member's type gains `undefined` the same
  way a scoped belongsTo's does.
- **A class that is not one of the member's models** is a type error at
  the member's value (`template: Preload.is(Profile, {})`), and a runtime
  refusal by name for untyped specs.
- **The member level keeps its refusals.** A scope, an aggregate marker,
  a child key or an annotation slot on the member itself
  (`template: Service.scopes.active`, `template: { classTagLinks: {} }`)
  stays a type error and a runtime refusal; the refusal message now
  points at `Preload.is`.

### On records: the narrowed arm is loaded

A loaded polymorphic member stays the union of its models' record types.
Each arm carries its own model's entry: the arm of a model with an entry
is that model's record with the entry loaded, and the other arms are
whole records with nothing loaded.

```ts
const rows = await Bookable.includes({
  template: Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } }),
});
for (const row of rows) {
  if (Model.is(row.template, BookableTemplate)) {
    row.template.classTagLinks; // loaded: readonly array, no await
  }
}
```

`Model.is` already narrows the union and keeps the loaded children of the
matching arm (probed, below).

## Areas: how the narrowing appears in each

| Area | Form | Notes |
|---|---|---|
| `where` | `b.template.is(M).some/none/every(…)`, and scalars through `b.template.is(M).col` compared with a value or an own column | Semi-join for `some`/`none`/`every`; correlated scalar for path columns and aggregates. |
| `order` | `order((b) => b.template.is(M).col, dir, { nulls })` | Correlated scalar. Rows of another model or with a null reference sort as NULL. |
| `some`/`none`/`every` nested | `b.foo.some((f) => f.template.is(M).some(…))` | The type predicate sits at the level that owns the member. |
| Scalars and annotations | `Preload.annotate(Bookable, (b) => ({ n: b.template.is(M).name }))`, `Bookable.annotate(…)` | A scalar entry; NULL for rows of another model. |
| Projection | `select`/`pluck` picks through `is` | Path-pluck as for any singular path. |
| Aggregate preloads | Inside an entry: `{ template: Preload.is(M, { links: Preload.aggregate(Link, (p) => p.count()) }) }` | The aggregate node's `parentTable` is the model's table; lower-includes batches it per model. On the member itself: still refused (a scalar needs a single model, and a singular member has nothing to aggregate). |
| `Preload.spec` / `Preload.fn` / `Preload.Resolved` | The same entries, or `Preload.Is<…>` in a type | Demands read per arm: a record whose BookableTemplate arm has the children loaded serves a demand for them. |
| Immutable `include` | `record.include({ template: Preload.is(M, …) })`, `Bookable.include(records, spec)` | Same tree, same returned record type. |
| Lazy loading | `row.template.is(M)` on the unloaded handle | Returns the singular handle of a belongsTo to `M`: awaiting it runs one select when the stored reference names `M`, and resolves `undefined` with no statement otherwise. Scope calls, aggregate verbs and the native anchor follow the singular handle. Absent on a loaded member (narrow with `Model.is`). Slice 5; open choice 5. |
| Type column in `N` | `Bookable.where({ templateType: "Booking::BookableTemplate" })` | The chain's narrowing pins the type column; the member's record type then drops the other models' arms. Slice 4; open choice 4. |
| Grouping | `groupBy` picks | Unchanged: a group key is an own column (grouping is single-model). A path ref through `is` is refused by the same type rule that refuses every path ref there. Grouping by the type column works today. |
| Forwarded scopes | A scope body using `is` | Nothing special: a scope body is conditions, `is` builds conditions, and the forwarding plugins walk the new condition arm (below) like any leaf arm. |
| Through doors | `Association.via(Link, (l) => [l.classTag, l.template.is(BookableTemplate)])` | Slice 6; open choice 6; see "Through paths". |
| Writes | `updateAll`/`deleteAll` filters | Filters work (they are `where`). Nested write payloads through a narrowed member are not designed here; a polymorphic member's write slots are unchanged. |

## The IR

### `some`, `none`, `every`: no IR change

The type predicate reads the owner's row, so it is an ordinary condition
at the owner's level, ANDed beside the existing belongsTo semi-join. The
semi-join stays uncorrelated, so the lower-uncorrelated-subqueries plugin
still splits it into its own round trip.

```ts
Bookable.where((b) =>
  b.template.is(BookableTemplate).some((t) => t.name.like("Yoga%")),
);
```
```json
{ "and": [
  { "operand": { "column": "template_type" }, "op": "eq", "value": "Booking::BookableTemplate" },
  { "operand": { "column": "template_id" }, "op": "in", "subquery": {
      "model": "Booking::BookableTemplate", "table": "bookable_templates", "select": "id",
      "conditions": [{ "operand": { "column": "name" }, "op": "like", "value": "Yoga%" }] } } ] }
```
```sql
WHERE bookables.template_type = 'Booking::BookableTemplate'
  AND bookables.template_id IN (SELECT id FROM bookable_templates
                                WHERE name LIKE 'Yoga%' AND id IS NOT NULL)
```

When the inner filter references the owner's columns, the semi-join
becomes the belongsTo's correlated `exists`, and the type predicate stays
beside it at the owner's level (`{ and: [typeEq, { exists: … }] }`).

`none` negates the pair with the null arms spelled out, the way the
belongsTo `negate` does today:

```json
{ "or": [
  { "operand": { "column": "template_type" }, "op": "isNull", "value": null },
  { "operand": { "column": "template_id" }, "op": "isNull", "value": null },
  { "not": { "and": [ typeEq, idInSubquery ] } } ] }
```

A row with type `Booking::Service` makes `typeEq` false, so the `not`
arm is true. A row with a null half makes an `isNull` arm true. This
matches `Polymorphic.read`, which reads a pair with either half null as
no reference.

### Scalars: one new condition arm (accepted 2026-12-21)

A scalar (a path column, an aggregate at the end of a path, an annotation
entry, an order entry) is a value, not a predicate, so the type predicate
cannot sit beside it at the owner's level. It must be inside the scalar's
subquery, and it compares a column of an ENCLOSING scope with a literal.
The IR has no arm for that today: the `outerColumn`/`outerTable` arm
compares an inner operand with an outer column. So this design adds one
`Query.Condition` arm. Patrick accepted it on 2026-12-21 knowing it adds
an arm (the 2026-10-27 ruling's "no new IR kind" still holds: it is not a
new kind).

```ts
| {
    /** An ENCLOSING scope's column compared with a literal:
     * `outer.table.outer.column <op> value`. Core synthesizes it for the
     * type predicate of a narrowed polymorphic member inside a scalar or
     * an `exists` hop; it is valid wherever an `outerColumn` reference is
     * (inside an `exists` or a scalar, naming a scope one or more levels
     * out). Comparisons touching NULL are UNKNOWN; `isNull` is allowed. */
    readonly outer: { readonly table: string; readonly column: string };
    readonly op: Exclude<Op, "in" | "like">;
    readonly value: unknown;
  }
```

It has its own key (`outer`), not `outerColumn`, because existing
consumers detect the operand-vs-outer arm with `"outerColumn" in
condition` and then read `condition.operand`; reusing the key would
misroute them silently. A new key makes every exhaustive consumer fail to
compile until it handles the arm (the precedent of the `composite` arm).

In the scalar builder (`stepLevels` in src/model/Relation.ts), the
narrowed member is one level: a belongsTo level over the model's table,
whose `extra` conditions carry the arm naming the previous level's table.
That covers a narrowed member at the root and in the middle of a path,
and the same levels serve `exists` hops.

```ts
Bookable.order((b) => b.template.is(BookableTemplate).name);
```
```json
{ "operand": { "scalar": {
    "model": "Booking::BookableTemplate", "table": "bookable_templates",
    "select": { "operand": { "column": "name" } },
    "conditions": [
      { "operand": { "column": "id" }, "op": "eq", "outerColumn": "template_id", "outerTable": "bookables" },
      { "outer": { "table": "bookables", "column": "template_type" }, "op": "eq", "value": "Booking::BookableTemplate" } ] } },
  "direction": "asc" }
```
```sql
ORDER BY (SELECT name FROM bookable_templates
          WHERE bookable_templates.id = bookables.template_id
            AND bookables.template_type = 'Booking::BookableTemplate') ASC
```

A path that continues past the narrowed member puts the arm in the hop:

```ts
Bookable.where((b) => b.template.is(BookableTemplate).classTagLinks.count().gte(2));
```
```sql
WHERE (SELECT count(*) FROM class_tag_links
       WHERE class_tag_links.template_type = 'Booking::BookableTemplate'
         AND EXISTS (SELECT 1 FROM bookable_templates
                     WHERE class_tag_links.template_id = bookable_templates.id
                       AND bookable_templates.id = bookables.template_id
                       AND bookables.template_type = 'Booking::BookableTemplate')) >= 2
```

The first `template_type` line is the has side's existing inner type
predicate (on `class_tag_links`); the second is the new arm (on
`bookables`, two scopes out, which synthesized hops already do).

### Include trees: per-model fields on the polymorphic node

Each element of the polymorphic node's `targets` field (the existing
internal name) gains the record node's optional fields. Absent fields
mean a whole load, as today, so an existing wire value is unchanged.

```ts
readonly targets: readonly {
  readonly type: string;
  readonly model: string;
  readonly table: string;
  readonly idKind?: "number" | "bigint" | "string";
  // new, each optional
  readonly scope?: ScopeExpr | null;
  readonly conditions?: readonly Condition[];
  readonly children?: readonly IncludeNode[];
  readonly annotations?: Annotations;
}[];
```

Walkers that recurse into `children` (`assertParentTables` in
lower-includes, the condition-rewriting plugins, `Lower.assertCapabilities`)
recurse into each element's `children` and `conditions` too.

## SQL and execution, per position

| Position | Shape | Executes where |
|---|---|---|
| `some`/`none`/`every`, inner filter uncorrelated | `type = 'M' AND fk IN (SELECT id …)` | Every adapter; lowerable client-side. |
| Same, inner filter references the owner | `type = 'M' AND EXISTS (…)` | Gated by `correlatedSubqueries`, as today. |
| Path column, aggregate, order, annotation, pluck | Scalar with the `outer` arm | Gated by `scalarSubqueries`, as today. |
| Include entry | One select per model: `id IN (ids) AND <entry conditions>`, then that model's children by the reference plan | lower-includes; the record layer materializes. |

The kysely adapter compiles the `outer` arm as
`eb(eb.ref(`${table}.${column}`), op, value)`. Its value is a model name
string, so no column codec runs on it.

## The in-memory matcher

- The semi-join forms are existing IR, so FakeAdapter and derived serving
  evaluate them as they do today.
- The `outer` arm reads the column from the scope stack with the existing
  outer-reference lookup (the frame whose table is `outer.table`,
  innermost first) and compares it with the operator semantics every
  other arm uses (UNKNOWN on NULL). `Matcher.supports` treats it like an
  `outerColumn` arm: supported when the enclosing scalar or `exists` is.
- Include entries: FakeAdapter runs include trees through lower-includes,
  so it gets per-model children with no matcher change.
- Every new form either has matcher behaviour equal to the SQL above or
  is refused by name (list below). Parity is checked case by case in the
  PGlite suite (see "Tests").

## Column layouts

| Layout | Refs (`is`) | `Preload.is` entries |
|---|---|---|
| Two columns (`template_type`, `template_id`) | Built: the type predicate is a plain column comparison and the id is a plain column. | Built. |
| Delimited (`'Booking::Service:12'`) | Refused at `is` by name. | Built. |
| JSON (`{"type": …, "id": …}`) | Refused at `is` by name. | Built. |

Why the refs refuse the single-column layouts. docs/gaps.md §4 records
that associations riding a single-column `Column.PolymorphicRef` preset
are refused for semi-joins because "ref values are computed — no
semi-join over a raw column". That refusal is about the has side (an
owner's `stickers.some(…)` where the sticker stores `'Owner:1'`): the join
value is the computed text `'Owner:' || owners.id`, which the IR cannot
express. The belongsTo side has the same problem in the other direction:
the type is the text before the first delimiter, or the json key `type`,
and the id has to be cut out and cast to the model's id kind (text to
`int8`, a json number or a json string to `int8`). The IR has no operand
for either, and the matcher would have to reproduce each dialect's text
and cast rules exactly. So the refusal still stands, and it now covers
`is` too. A later design could lift the json layout with the existing
`orm.json.at` derivation plus an id-kind cast, and the delimited layout
with a split derivation; each would need its own matcher parity.

Why include entries work for every layout: include execution never puts
the reference into SQL. lower-includes reads each parent row's reference
in JavaScript (`Polymorphic.read`, then `Polymorphic.targetId` with the
model's `idKind`) and selects `id IN (…)` per model. An entry only adds
conditions and children to that per-model select.

The delimited layout's separate problem (a model name containing the
delimiter, such as `Booking::BookableTemplate` with `:`) is the
"delimiter guard" change in crux-warden's list, not this record.

## Ordering semantics

An order entry through `is` is a scalar that is NULL for a row whose
member names another model, whose reference is null, or whose referenced
row is missing. Those rows sort where NULLs sort: the `nulls` option when
given, otherwise the dialect default (Postgres: last ascending, first
descending), which the matcher mirrors (`Adapter.nullsFirst`).

This differs from Rails' `joins('INNER JOIN bookable_templates …')`,
which DROPS rows of another model. Here they are kept and sorted as
NULL. crux-warden's schedule restricts to BookableTemplate classes first
(its `classes` scope), so its output is unchanged. A caller who wants
Rails' behaviour adds the filter: `.where((b) => b.template.is(M).some())`.

Sorting one list by "the template's name, whichever model it is" needs
`coalesce` over two scalars, which the IR cannot express (scalar-vs-scalar
is an open question in joins.md). It is not built; the native anchor
covers it.

## Record types

- `Includes<Inst>`: the polymorphic member's value becomes the entries
  object `{ readonly [N in ModelNames]?: SingleIncludeValue<ModelNamed<N>, false> }`
  plus today's member-level refusals as optional `never` symbol keys
  (scope brand, `Model.scoped` marker, aggregate marker, annotation
  slot), or a non-empty array of those objects. The names come from the
  models' `modelName` statics. The old string index signature
  (`[key: string]: never`) goes: unknown keys are refused by the excess
  property check on a literal and by the weak-type check on a helper
  result (an object whose only key is not one of the names).
- `Preload.is`: two overloads, both returning `Preload.Is<M, V>`. The
  child-tree overload takes `value: V & Includes<Inst> & LinkIncludes<Inst, V>`
  (the `Preload.spec` parameter shape, which refuses unknown children and
  keeps rename linking); the second takes a scope expression or
  `Model.scoped(…)` value (`SingleIncludeValue<Inst, false>`), whose
  children `Model.scoped` already checks.
- `PolymorphicHandle`/`PolyLoaded`: the loaded member normalizes its
  value (`NormalizeValue`, so an array folds to its merge), and each arm
  reads its model's entry, `RecordType<InstanceType<M>, EntryOf<IV, M>, {}, L>`,
  where `EntryOf` is the entry's children (a scoped entry's children
  through `ChildrenOfValue`) or `{}`. A scoped entry adds `undefined` to
  the member as a scoped belongsTo does.
- `Preload.Resolved` and `Preload.fn` read the same arms, so a record
  loaded with more than the demand still serves it.
- The type column is not a discriminant of the record. TypeScript cannot
  narrow one property (`row.template`) by testing another
  (`row.templateType === "…"`) unless the whole record is a union over
  models, which would multiply across every polymorphic member of a
  model and change every record-accepting type. `Model.is(row.template, M)`
  is the narrowing. The chain-level form (slice 4, open choice 4) gets
  most of the value without it: when the query pins the type column, the
  member's type has one arm.

## What is refused, by name

| Input | Where refused | Message names |
|---|---|---|
| `is(X)` where X is not one of the member's models | Type error; runtime throw | The member, the owner model, X's name, the models' names. |
| `is(M)` on a delimited or json layout | Runtime throw (the layout is not in the type) | The member, the layout, and "load it through includes with `Preload.is`, or filter per model". |
| A narrowed ref used as a predicate | Type error; runtime throw | "`.some()` is the bare 'is an M' test". |
| `Preload.is(X, …)` where X is not one of the member's models | Type error at the member's value; runtime throw for untyped specs | The member, X's name, the models' names. |
| A misspelt child inside `Preload.is(M, …)` | Type error at the helper | As for `Preload.spec`. |
| A scope, aggregate marker, child key or annotation slot on the member itself | Type error; runtime throw (as today) | Points at `Preload.is`. |
| `is(M)` where `M` is the owner's own model, in a correlated position | Runtime throw: the existing shadow refusal (the IR has no aliases) | As today. |
| The `outer` arm reaching lower-scalar-aggregates (adapters without `scalarSubqueries`) | `Adapter.Refusal` | The plugin name and "a narrowed polymorphic scalar". Handling it later (apply the predicate to the outer rows when splicing values) is a small extension. |
| A path ref through `is` in a `groupBy` pick | Type error | As for every path ref. |

## Through paths (slice 6)

crux-warden's "template's tags" is a through path whose doors are
polymorphic: Rails declares `BookableTemplate has_many :class_tags,
through: :class_tag_links` (the entry door `class_tag_links.template` is
the polymorphic member pointing back at the owner) and
`ClassTag has_many :bookable_templates, through: :class_tag_links,
source_type: 'Booking::BookableTemplate'` (the exit door is the
polymorphic member, narrowed). Today a door must be a plain belongsTo
(`Association.DoorNames`). Both cases are routing with a type predicate
on the hop table, pair layout only:

```ts
// entry door: the hop's polymorphic member points back at the owner;
// the predicate is the owner's own model name (the has-side rule)
classTags = Association.hasMany(ClassTag, {
  through: Association.via(ClassTagLink, (l) => [l.template, l.classTag]),
});
// exit door: the hop's polymorphic member, narrowed with is
bookableTemplates = Association.hasMany(BookableTemplate, {
  through: Association.via(ClassTagLink, (l) => [l.classTag, l.template.is(BookableTemplate)]),
});
```

Until slice 6, crux-warden loads tags as
`{ template: Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } }) }`
and filters with `t.classTagLinks.some((l) => l.classTagId.in(ids))`,
both built today on the has side.

## Tests

### Merge tests (required by the 2026-12-21 ruling)

Each case asserts the loaded record (runtime, FakeAdapter and PGlite) and
the record type (type tests): which arms are loaded, with which children,
and which rows the member reads as absent.

1. **An entry merged with no entry**: `{}` with
   `Preload.is(BookableTemplate, { classTagLinks: {} })`, in both orders.
   Result: the BookableTemplate arm has `classTagLinks`; the Service arm
   is whole.
2. **Two entries for the same model with different children**:
   `Preload.is(BookableTemplate, { classTagLinks: {} })` with
   `Preload.is(BookableTemplate, { organization: {} })` (an association
   the test fixture adds; the cast above declares only `classTagLinks`),
   and nested: `{ classTagLinks: {} }` with
   `{ classTagLinks: { classTag: {} } }`. Result: every child loaded on
   the BookableTemplate arm.
3. **Two entries for the same model with different scopes**: the scopes
   OR together, as two scoped includes of a plain association do
   (`MergeScopedPair` at the type level, `mergeIncludes` at runtime): the
   member is loaded for a row whose model satisfies either scope, and the
   children of both entries are loaded. Identical scopes dedupe. Also: a
   scoped entry with a plain entry for the same model — the plain entry
   absorbs the scope (the full set serves every subset), so no row reads
   as absent because of the scope.
4. **Entries for different models**: `Preload.is(BookableTemplate, …)`
   with `Preload.is(Service, …)`. Result: each arm with its own children.
5. **Each of 1–4 through every merge door**:
   - an array of entries in one `includes` value;
   - chained `.includes(…).includes(…)`;
   - `Preload.spec(Bookable, a, b)`;
   - serializers composed with `Preload.fn` (one serializer's spec folded
     into another's by reference, `Preload.spec(Bookable, {…}, inner.preloadSpec)`);
   - immutable `record.include(…)` on a record already loaded with one
     entry, and the list door `Bookable.include(records, spec)`.
6. **Monotone**: for every merged spec above, a record loaded with the
   merge is accepted by each component's `Preload.Resolved` type and by
   each component's `Preload.fn` (type tests), and the runtime serves each
   component's reads without a statement (runtime tests).

### Other tests

- **Type tests**, `tests/types/polymorphic-narrowing.test-d.ts`: `is`
  accepts each of the member's models and refuses another class; the
  returned surface equals a belongsTo's (`some`, path columns typed
  `V | null`, plural aggregates); the bare narrowed ref is not a
  `WhereExpr`; `Preload.is` keeps the literal key, checks the value
  against the model, and is refused at the member for a class that is not
  one of its models; the loaded arm is narrowed by `Model.is` with its
  children loaded and the other arms whole; `Preload.Is<…>` and the raw
  keyed form as hand-written demands; a scoped entry adds `undefined`;
  `(b: any) =>` bodies degrade without spurious errors. The existing pins
  in tests/types/polymorphic.test-d.ts that refuse children change to
  refusing children at the member level only.
- **Runtime, in memory** (FakeAdapter), `tests/runtime/polymorphic-narrowing.test.ts`,
  on the Note fixture (pair layout, models User and PaymentMethod) plus
  rows of each model, rows with a null reference and rows with one null
  half: `some`/`none`/`every` including the other-model and null rows;
  order ascending and descending with and without `nulls`; annotate,
  pluck and aggregates through `is`; includes with one entry, two entries,
  a scoped entry, an entry with an aggregate preload and one with an
  annotation, and no entry; every refusal in the table above, by message.
- **IR snapshots** (tests/helpers/ir.ts): the semi-join, `none`,
  correlated `exists`, scalar and path-hop shapes shown above.
- **Single-column layouts** (tests/helpers/polymorphic.ts, Sticker and
  Badge): `is` refused by name; `Preload.is` entries load children under
  both layouts, including the bigint-as-text json id (BigBadge).
- **Plugins**: lower-includes per-model children and aggregates;
  `filterAs` rewrites `outer.table`; flatten/forward/lower-scopes pass the
  arm through; lower-uncorrelated-subqueries still splits the narrowed
  semi-join; lower-scalar-aggregates refuses the arm by name.
- **Parity on real SQL** (tests/integration/kysely.test.ts, PGlite): each
  runtime case above, comparing the PGlite rows with the matcher's, in
  particular NULL ordering and `none` over null halves.
- **Rename** (tests/rename): renaming the class passed to `is(...)` and
  to `Preload.is(...)`, the member `template`, a child inside an entry,
  and a model column read through `is(M).name` each reach every use.

## Build order

1. **Refs, semi-joins.** `is` on `WhereRefs` (type and runtime) for
   `some`/`none`/`every`, the refusals, the single-column refusal. No IR
   change. Enough for crux-warden's tag filter and template filter.
2. **Refs, scalars.** The `outer` condition arm in the IR, kysely, the
   matcher, `Condition` walkers and every plugin; `stepLevels` for a
   narrowed level; `is` in `PathRefs`; order, annotations, projection and
   aggregates through it. Enough for crux-warden's sorts.
3. **Include trees.** `Preload.is` and `Preload.Is`; `Includes`
   per-model entries; the IR's per-model fields; reflection
   (`resolveEntry`) resolving each entry against its model; lower-includes
   per-model conditions, annotations and children; record materialization
   per arm; the merge tests; immutable `include`. Enough for crux-warden's
   template-with-tags load.
4. **Type column in `N` narrows the member** (if Patrick agrees, open
   choice 4).
5. **`is` on the unloaded handle** (if Patrick agrees, open choice 5).
6. **Through doors over polymorphic members** (if Patrick agrees to keep
   them in this record, open choice 6).

Slices 1–3 are independent enough to review separately; slice 2 is the
only one that changes the IR's condition union. Each slice ends with the
package's typecheck, tests and lint, and the docs updates below.

## Docs to touch on build

README (the polymorphic section, includes with `Preload.is`, ordering),
docs/gaps.md §4 ("Polymorphic members"), joins.md's ruling note (point
here), the ledger, include-execution.md (the per-model plan), and this
record's status header.

## Type probes

Two probes, in a scratch folder (not committed), compiled with the fork
compiler (`@pretty-good/typescript`).

**First probe (2026-12-21, before the rulings)**, against this branch's
sources: a computed `[User.modelName]` key keeps the literal `"User"`; a
mapped type over the models' names refuses a misspelt key and checks each
entry against its model; `Model.is(x, User)` on
`RecordType<User, { paymentMethods: {} }> | RecordType<PaymentMethod, {}>`
narrows to the User arm with `paymentMethods` loaded, and the control arm
without the child is not loaded.

**Second probe (2026-12-21, for the rulings)**, against a scratch copy of
`src/` patched with a sketch of this design (`Preload.is`/`Preload.Is`,
the per-model `Includes` value, per-arm `PolyLoaded`), on the Note fixture
(models User and PaymentMethod). 0 errors, every `@ts-expect-error` used.
What compiled:

- `Preload.is(User, { paymentMethods: {} })` has exactly the key `"User"`.
- `Preload.is(PaymentMethod, { paymentMethods: {} })` and
  `Preload.is(User, { paymentMethodz: {} })` are errors at the helper,
  once the helper takes the `Preload.spec` parameter shape (a first
  signature, `V & SingleIncludeValue<…>`, accepted the wrong child; that
  is why the design has two overloads).
- `Note.includes({ subject: Preload.is(Profile, {}) })` is an error at
  the member (Profile is not one of its models); member-level scopes and
  child keys stay errors.
- An array of entries in `includes` types as their merge (both arms
  loaded with their children), under the door's existing `const` tuple
  handling; so does an array inside `Preload.spec`. Two entries for the
  same model with different children load both; the same through chained
  `.includes`.
- A scoped entry (`Preload.is(User, Model.scoped(User.scopes.admins, …))`)
  loads its children on the arm; a scoped entry merged with a plain entry,
  and two chained scoped entries, load the children of both.
- `Preload.spec(Note, a, b)` with an entry in each; `Preload.fn` over
  `a`, `b`, the merge and the array spec: the merged record is accepted by
  every component's function (monotone); a record loaded with `a` alone is
  refused by `b`'s and by the array spec's; a whole load is refused by
  `a`'s.
- `Preload.Resolved` written by hand with `Preload.Is<typeof User, …>`
  and with the raw keyed form both accept the merged record.
- Immutable `record.include({ subject: Preload.is(User, …) })` returns a
  record `a`'s function accepts.
- `Model.is` on the loaded member narrows to the arm with its entry's
  children loaded.

**Rename**, through the language service as tests/rename drives it
(`findRenameLocations`, the `typescript` package), over a two-file
fixture shaped like the cast (Bookable, Template, Service, Link):
renaming the class `Template` reaches every `Preload.is(Template, …)`;
renaming the member `Bookable.template` reaches every `template:` key in
`includes` and `Preload.spec`, including the array form; renaming
`Template.links` reaches the child key inside each `Preload.is(Template, …)`
entry and not the one inside `Preload.is(Service, …)`.

Not probed: two entries for the same model with two DIFFERENT scopes (the
fixture has one literal-argument scope; the type-level OR is the existing
`MergeScopedPair`); a scoped entry adding `undefined` to the member (the
sketch did not model it); `is` on the ref surface; anything at runtime.

## Choices for Patrick (open)

Choices 1–3 are ruled (see "Rulings"). These remain, numbered as first
listed:

4. **The type column narrows the member through `N`** (slice 4). Chosen:
   yes; `Bookable.where({ templateType: "Booking::BookableTemplate" })`
   makes `row.template` type as the BookableTemplate record only, so the
   serializer needs no `Model.is`. Alternative: leave the member a union
   and always narrow with `Model.is`.
5. **`is` on the unloaded handle** (slice 5). Chosen: build it, so
   `await row.template.is(BookableTemplate)` runs no statement for a
   Service row. Alternative: do not build it; callers read
   `row.template.ref.type` and await the whole member.
6. **Through doors over polymorphic members** (slice 6). Chosen: keep the
   design in this record and build it last. Alternative: a separate
   record; crux-warden ships without it by nesting `classTagLinks`.
7. **No new adapter capability.** Chosen: none; the semi-joins are
   existing IR, the scalar arm sits behind `scalarSubqueries`, and include
   entries are executed by lower-includes. The risk: an adapter that runs
   include trees itself on an older version ignores per-model children.
   The builder confirms the record layer fails by name when a demanded
   child key is missing from a row, and makes it do so if it does not.
   Alternative: a capability flag for narrowed polymorphics, which an
   older adapter would lack, so core refuses before any round trip.
8. **Single-column layouts.** Chosen: refs refused at `is`, `Preload.is`
   entries built for every layout. Alternative: refuse entries on
   single-column layouts too, so both halves have the same reach.
