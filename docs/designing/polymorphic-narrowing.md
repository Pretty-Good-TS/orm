# Polymorphic narrowing: one target of a polymorphic member, in refs and in include trees (plan)

Status: DESIGN, not implemented. Date: 2026-12-21.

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
- **The include-tree half.** An include of a polymorphic member can carry,
  for each target, the same include value a plain belongsTo to that target
  accepts: children, a scope, aggregate preloads, annotations.

The first consumer is crux-warden's schedule endpoint (its design document
`2026-12-09-typescript-backend-design.md`, section "ORM changes"). A
bookable row (a class on the schedule) belongs polymorphically to its
template through the column pair `template_type`/`template_id`. The type
column holds Rails class names such as `Booking::BookableTemplate`. The
endpoint filters classes by their template's tags, sorts them by template
name and by template price, and loads each class's template with the
template's tags in one `includes`.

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
  (`Query.IncludeNode`, kind `polymorphicBelongsTo`) lists the targets
  with `type`, `model`, `table` and `idKind`, and nothing else. The
  lower-includes plugin reads each parent row's reference in JavaScript
  (`Polymorphic.read`, `Polymorphic.targetId`) and runs one
  `id IN (…)` select per target.
- A loaded member is the union of the targets' record types. `Model.is`
  narrows the union. The unloaded handle has `ref`, a `{ type, id }`
  reader whose `type` narrows the arm.
- The has side riding a polymorphic inverse (`BookableTemplate.classTagLinks`
  above) filters, aggregates and loads under the pair layout. Its type
  predicate (`class_tag_links.template_type = 'Booking::BookableTemplate'`)
  sits on the TARGET table, so it is an ordinary inner condition.

The difference that drives this design: on the belongsTo side the type
column is on the OWNER's row (`bookables.template_type`), not on the
target's table.

## The API

### In query refs: `is`

A polymorphic member's ref surface has one method, `is(Target)`. Its
argument is one of the member's declared target classes. It returns
exactly the ref surface of `Association.belongsTo(Target)` on the same
model: `some`, `none`, `every`, the singular path refs (each target column
as a scalar, one level down, recursively), and the plural aggregates at
the end of a path.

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
- `none` holds for a row whose member names another target and for a row
  whose reference is null. `every(f)` is `none(not f)`, so it also holds
  for both (vacuous truth, as for a belongsTo with a null key).
- A path ref through the narrowed member is NULL for a row whose member
  names another target or is null, in every executor.
- A class that is not among the member's targets is refused at the
  argument: a type error, and a runtime refusal by name for untyped code.
- The pair layout gets `is`. The single-column layouts (delimited, json)
  are refused at `is` by name; see "Column layouts".
- `is` appears wherever a polymorphic member appears in a ref surface: the
  top level of `WhereRefs`, and a singular path (`b.foo.template.is(X)`,
  through `PathRefs`). (New: the path position is not in the ruling's
  text, and follows from "the ordinary single-target ref surface".)

### In include trees: per-target entries keyed by model name

The include value of a polymorphic member is an object whose keys are
target model names and whose values are what an include of a plain
belongsTo to that target accepts.

```ts
// load each class's template; a BookableTemplate also loads its tag links and their tags
Bookable.includes({
  template: { [BookableTemplate.modelName]: { classTagLinks: { classTag: {} } } },
});

// the same, with the name written out (identical value)
Bookable.includes({
  template: { "Booking::BookableTemplate": { classTagLinks: { classTag: {} } } },
});

// several targets in one include: one key per target
Bookable.includes({
  template: {
    [BookableTemplate.modelName]: { classTagLinks: {} },
    [Service.modelName]: Model.scoped(Service.scopes.active, { staffProfile: {} }),
  },
});

// a whole load, as today: no keys
Bookable.includes({ template: {} });
```

- **A target with no entry loads whole**, as every target does today. An
  entry only adds to its target: children, a scope, aggregate preloads,
  annotations. So `{}` keeps today's meaning, and two specs merge by the
  existing deep merge (`Preload.spec(Bookable, a, b)`): per-target entries
  merge per key, and an entry absorbs the absent entry.
- **A target entry accepts what `includes({ x: … })` accepts for a
  singular belongsTo to that target**: `{}`, a child tree, a scope
  expression, `Model.scoped(scope, children)`, `Preload.aggregate(...)` for
  the target's plural members inside the child tree, and
  `Preload.annotate(Target, pick)`.
- **A scoped target entry filters**, as a scoped belongsTo include does: a
  row whose member names that target but fails the scope reads the member
  as absent (`undefined`), and the member's type gains `undefined` the
  same way a scoped belongsTo's does.
- **Keys are target model names, not class identifiers.** The name is
  what the type column stores, so it is the reference's identity. Writing
  the key as `[BookableTemplate.modelName]` keeps it attached to the class
  identifier for the language service (renaming the class renames the
  reference). A key that is not a target's name is a type error, and a
  runtime refusal by name for untyped specs. Checked by a type probe
  (below).
- **The member level keeps its refusals.** A scope, an aggregate marker or
  an annotation slot on the member itself (`template: Service.scopes.active`)
  stays a type error and a runtime refusal; the refusal message now
  points at per-target keys.

### On records: the narrowed arm is loaded

A loaded polymorphic member stays the union of the targets' record types.
Each arm now carries its own target's entry: the arm for a target with an
entry is that target's record with the entry loaded, and the other arms
are whole records with nothing loaded.

```ts
const rows = await Bookable.includes({
  template: { [BookableTemplate.modelName]: { classTagLinks: { classTag: {} } } },
});
for (const row of rows) {
  if (Model.is(row.template, BookableTemplate)) {
    row.template.classTagLinks; // loaded: readonly array, no await
  }
}
```

`Model.is` already narrows the union and keeps the loaded children of the
matching arm. A type probe checked this (below).

## Areas: how the narrowing appears in each

| Area | Form | Notes |
|---|---|---|
| `where` | `b.template.is(T).some/none/every(…)`, and scalars through `b.template.is(T).col` compared with a value or an own column | Semi-join for `some`/`none`/`every`; correlated scalar for path columns and aggregates. |
| `order` | `order((b) => b.template.is(T).col, dir, { nulls })` | Correlated scalar. Rows of another target or with a null reference sort as NULL. |
| `some`/`none`/`every` nested | `b.foo.some((f) => f.template.is(T).some(…))` | The type predicate sits at the level that owns the member. |
| Scalars and annotations | `Preload.annotate(Bookable, (b) => ({ n: b.template.is(T).name }))`, `Bookable.annotate(…)` | A scalar entry; NULL for rows of another target. |
| Projection | `select`/`pluck` picks through `is` | Path-pluck as for any singular path. |
| Aggregate preloads | Inside a target entry: `{ template: { [T.modelName]: { links: Preload.aggregate(Link, (p) => p.count()) } } }` | The aggregate node's `parentTable` is the target's table; lower-includes batches it per target. On the member itself: still refused (a scalar needs a single target, and a singular member has nothing to aggregate). |
| `Preload.spec` / `Preload.fn` / `Preload.Resolved` | The same per-target tree | Demands read per arm: a record whose BookableTemplate arm has the children loaded serves a demand for them. |
| Immutable `include` | `record.include({ template: { [T.modelName]: … } })`, `Bookable.include(records, spec)` | Same tree, same returned record type. |
| Lazy loading | `row.template.is(T)` on the unloaded handle | Returns the singular handle of a belongsTo to `T`: awaiting it runs one select when the stored reference names `T`, and resolves `undefined` with no statement otherwise. Scope calls, aggregate verbs and the native anchor follow the singular handle. Absent on a loaded member (narrow with `Model.is`). Slice 5; see "Choices for Patrick". |
| Type column in `N` | `Bookable.where({ templateType: "Booking::BookableTemplate" })` | The chain's narrowing pins the type column; the member's record type then drops the other targets' arms. Slice 4; see "Choices for Patrick". |
| Grouping | `groupBy` picks | Unchanged: a group key is an own column (grouping is single-model). A path ref through `is` is refused by the same type rule that refuses every path ref there. Grouping by the type column works today. |
| Forwarded scopes | A scope body using `is` | Nothing special: a scope body is conditions, `is` builds conditions, and the forwarding plugins walk the new condition arm (below) like any leaf arm. |
| Through doors | `Association.via(Link, (l) => [l.classTag, l.template.is(BookableTemplate)])` | Slice 6; see "Through paths". |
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

### Scalars: one new condition arm

A scalar (a path column, an aggregate at the end of a path, an annotation
entry, an order entry) is a value, not a predicate, so the type predicate
cannot sit beside it at the owner's level. It must be inside the scalar's
subquery, and it compares a column of an ENCLOSING scope with a literal.
The IR has no arm for that today: the `outerColumn`/`outerTable` arm
compares an inner operand with an outer column. So this design adds one
`Query.Condition` arm:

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
narrowed member is one level: a belongsTo level over the target table,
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

### Include trees: per-target fields on the polymorphic node

Each entry of the polymorphic node's `targets` gains the record node's
optional fields. Absent fields mean a whole load, as today, so an existing
wire value is unchanged.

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
recurse into each target's `children` and `conditions` too.

## SQL and execution, per position

| Position | Shape | Executes where |
|---|---|---|
| `some`/`none`/`every`, inner filter uncorrelated | `type = 'T' AND fk IN (SELECT id …)` | Every adapter; lowerable client-side. |
| Same, inner filter references the owner | `type = 'T' AND EXISTS (…)` | Gated by `correlatedSubqueries`, as today. |
| Path column, aggregate, order, annotation, pluck | Scalar with the `outer` arm | Gated by `scalarSubqueries`, as today. |
| Include target entry | One select per target: `id IN (ids) AND <entry conditions>`, then that target's children by the reference plan | lower-includes; the record layer materializes. |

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
- Include target entries: FakeAdapter runs include trees through
  lower-includes, so it gets per-target children with no matcher change.
- Every new form either has matcher behaviour equal to the SQL above or
  is refused by name (list below). Parity is checked case by case in the
  PGlite suite (see "Tests").

## Column layouts

| Layout | Refs (`is`) | Include target entries |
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
and the id has to be cut out and cast to the target's id kind (text to
`int8`, a json number or a json string to `int8`). The IR has no operand
for either, and the matcher would have to reproduce each dialect's text
and cast rules exactly. So the refusal still stands, and it now covers
`is` too. A later design could lift the json layout with the existing
`orm.json.at` derivation plus an id-kind cast, and the delimited layout
with a split derivation; each would need its own matcher parity.

Why include entries work for every layout: include execution never puts
the reference into SQL. lower-includes reads each parent row's reference
in JavaScript (`Polymorphic.read`, then `Polymorphic.targetId` with the
target's `idKind`) and selects `id IN (…)` per target. A target entry
only adds conditions and children to that per-target select.

The delimited layout's separate problem (a model name containing the
delimiter, such as `Booking::BookableTemplate` with `:`) is the
"delimiter guard" change in crux-warden's list, not this record.

## Ordering semantics

An order entry through `is` is a scalar that is NULL for a row whose
member names another target, whose reference is null, or whose target row
is missing. Those rows sort where NULLs sort: the `nulls` option when
given, otherwise the dialect default (Postgres: last ascending, first
descending), which the matcher mirrors (`Adapter.nullsFirst`).

This differs from Rails' `joins('INNER JOIN bookable_templates …')`,
which DROPS rows of another target. Here they are kept and sorted as
NULL. crux-warden's schedule restricts to BookableTemplate classes first
(its `classes` scope), so its output is unchanged. A caller who wants
Rails' behaviour adds the filter: `.where((b) => b.template.is(T).some())`.

Sorting one list by "the template's name, whichever target it is" needs
`coalesce` over two scalars, which the IR cannot express (scalar-vs-scalar
is an open question in joins.md). It is not built; the native anchor
covers it.

## Record types

- `Includes<Inst>`: the polymorphic arm becomes
  `{ readonly [N in TargetNames]?: IncludeValue<TargetNamed<N>, false> }`
  plus today's member-level refusals (scope brand, `Model.scoped`
  marker, aggregate marker, annotation slot). Keys come from the
  targets' `modelName` statics.
- `PolymorphicHandle`/`PolyLoaded`: each arm reads its target's entry,
  `RecordType<InstanceType<T>, EntryOf<IV, NameOf<T>>, {}, L>`, where
  `EntryOf` is the entry or `{}`. A scoped entry adds `undefined` to the
  member as a scoped belongsTo does.
- `Preload.Resolved` and `Preload.fn` read the same arms, so a record
  loaded with more than the demand still serves it.
- The type column is not a discriminant of the record. TypeScript cannot
  narrow one property (`row.template`) by testing another
  (`row.templateType === "…"`) unless the whole record is a union over
  targets, which would multiply across every polymorphic member of a
  model and change every record-accepting type. `Model.is(row.template, T)`
  is the narrowing. The chain-level form (slice 4) gets most of the value
  without it: when the query pins the type column, the member's type has
  one arm.

## What is refused, by name

| Input | Where refused | Message names |
|---|---|---|
| `is(X)` where X is not a target | Type error; runtime throw | The member, the owner model, X's name, the target names. |
| `is(T)` on a delimited or json layout | Runtime throw (the layout is not in the type) | The member, the layout, and "load it through includes, or filter per target model". |
| A narrowed ref used as a predicate | Type error; runtime throw | "`.some()` is the bare 'is a T' test". |
| A target key that names no target (untyped specs) | Type error; runtime throw | The key, the member, the target names. |
| A scope, aggregate marker or annotation slot on the member itself | Type error; runtime throw (as today) | Points at per-target keys. |
| `is(T)` where `T` is the owner's own model, in a correlated position | Runtime throw: the existing shadow refusal (the IR has no aliases) | As today. |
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
`{ template: { [BookableTemplate.modelName]: { classTagLinks: { classTag: {} } } } }`
and filters with `t.classTagLinks.some((l) => l.classTagId.in(ids))`,
both built today on the has side.

## Tests

- **Type tests**, `tests/types/polymorphic-narrowing.test-d.ts`: `is`
  accepts each target and refuses a non-target; the returned surface
  equals a belongsTo's (`some`, path columns typed `V | null`, plural
  aggregates); the bare narrowed ref is not a `WhereExpr`; include keys
  are restricted to target names and each entry is checked against its
  target; the loaded arm is narrowed by `Model.is` with its children
  loaded and the other arms whole; `Preload.spec` merge and
  `Preload.Resolved`/`Preload.fn` demands per arm; a scoped entry adds
  `undefined`; `(b: any) =>` bodies degrade without spurious errors. The
  existing pins in tests/types/polymorphic.test-d.ts that refuse children
  change to refusing children at the member level only.
- **Runtime, in memory** (FakeAdapter), `tests/runtime/polymorphic-narrowing.test.ts`,
  on the Note fixture (pair layout, targets User and PaymentMethod) plus
  rows of each target, rows with a null reference and rows with one null
  half: `some`/`none`/`every` including the other-target and null rows;
  order ascending and descending with and without `nulls`; annotate,
  pluck and aggregates through `is`; includes with one target entry,
  two entries, a scoped entry, an entry with an aggregate preload and one
  with an annotation, and no entry; immutable `include` and the list
  door; every refusal in the table above, by message.
- **IR snapshots** (tests/helpers/ir.ts): the semi-join, `none`,
  correlated `exists`, scalar and path-hop shapes shown above.
- **Single-column layouts** (tests/helpers/polymorphic.ts, Sticker and
  Badge): `is` refused by name; include target entries load children
  under both layouts, including the bigint-as-text json id (BigBadge).
- **Plugins**: lower-includes per-target children and aggregates;
  `filterAs` rewrites `outer.table`; flatten/forward/lower-scopes pass the
  arm through; lower-uncorrelated-subqueries still splits the narrowed
  semi-join; lower-scalar-aggregates refuses the arm by name.
- **Parity on real SQL** (tests/integration/kysely.test.ts, PGlite): each
  runtime case above, comparing the PGlite rows with the matcher's, in
  particular NULL ordering and `none` over null halves.
- **Rename** (tests/rename): renaming the class passed to `is(...)`, the
  class in a `[X.modelName]` key, the member `template`, and a target
  column read through `is(T).name` each reach every use.

## Build order

1. **Refs, semi-joins.** `is` on `WhereRefs` (type and runtime) for
   `some`/`none`/`every`, the refusals, the single-column refusal. No IR
   change. Enough for crux-warden's tag filter and template filter.
2. **Refs, scalars.** The `outer` condition arm in the IR, kysely, the
   matcher, `Condition` walkers and every plugin; `stepLevels` for a
   narrowed level; `is` in `PathRefs`; order, annotations, projection and
   aggregates through it. Enough for crux-warden's sorts.
3. **Include trees.** `Includes` per-target entries; the IR target
   fields; reflection (`resolveEntry`) resolving each entry against its
   target; lower-includes per-target conditions, annotations and
   children; record materialization per arm; `Preload` merge and demands;
   immutable `include`. Enough for crux-warden's template-with-tags load.
4. **Type column in `N` narrows the member** (if Patrick agrees).
5. **`is` on the unloaded handle** (if Patrick agrees).
6. **Through doors over polymorphic members** (if Patrick agrees to keep
   them in this record).

Slices 1–3 are independent enough to review separately; slice 2 is the
only one that changes the IR's condition union. Each slice ends with the
package's typecheck, tests and lint, and the docs updates below.

## Docs to touch on build

README (the polymorphic section, includes, ordering), docs/gaps.md §4
("Polymorphic members"), joins.md's ruling note (point here), the ledger,
include-execution.md (the per-target plan), and this record's status
header.

## Type probe

A probe in a scratch folder (not committed) compiled with the fork
compiler against this branch's sources and the test fixtures (Note, User,
PaymentMethod), with 0 errors and every `@ts-expect-error` used:

- `{ [User.modelName]: { paymentMethods: {} } }` keeps the literal key
  `"User"`, and a misspelt key is refused by a mapped type over the
  targets' names.
- A per-target mapped type over `Record_.Includes` of each target accepts
  `{ User: { paymentMethods: {} }, PaymentMethod: {} }` and refuses
  `{ PaymentMethod: { paymentMethods: {} } }`.
- On `RecordType<User, { paymentMethods: {} }> | RecordType<PaymentMethod, {}>`,
  `Model.is(x, User)` narrows to the User arm with `paymentMethods`
  assignable to `readonly unknown[]`; the control (User arm without the
  child) is not.

Not probed: `is` on the ref surface (its type is a method returning the
existing `AssociationWhereRef<Association.BelongsTo<C>>`), and the
language service's rename through a computed `[X.modelName]` key. Both
are checked at build by the tests above.

## Choices for Patrick

1. **Include-tree form.** Chosen: per-target entries keyed by the
   target's model name (`{ [BookableTemplate.modelName]: { … } }`), plain
   data that merges with the existing deep merge and can be written in a
   `Preload.Resolved` type by hand. Alternative: a helper that takes the
   class, `Preload.target(BookableTemplate, { … })`, closer in look to
   `is` but not writable as a type and needing its own merge rule.
2. **A target with no entry.** Chosen: it loads whole, as today.
   Alternative: listing any target means only listed targets load, and
   the others stay unloaded handles; that saves selects but makes the
   member's type part-loaded.
3. **Where the type predicate goes in a scalar.** Chosen: one new
   condition arm, an enclosing scope's column compared with a literal
   (`outer`), inside the scalar's subquery. Alternative: a `when` field on
   `Scalar` compiled as `CASE WHEN bookables.template_type = 'T' THEN
   (SELECT …) END`; it adds no condition arm but does not reach `exists`
   hops in the middle of a path. The 2026-10-27 ruling said "no new IR
   kind"; this adds no new kind, but it is a new arm, so it is listed.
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
   include trees itself on an older version ignores target children. The
   builder confirms the record layer fails by name when a demanded child
   key is missing from a row, and makes it do so if it does not.
   Alternative: a capability flag for narrowed polymorphics, which an
   older adapter would lack, so core refuses before any round trip.
8. **Single-column layouts.** Chosen: refs refused at `is`, include
   entries built for every layout. Alternative: refuse include entries on
   single-column layouts too, so both halves have the same reach.
