# Polymorphic narrowing: one target of a polymorphic member, in refs and in include trees (plan)

Status: DESIGN, not implemented. Date: 2026-12-21. Revised the same day
after Patrick's rulings and a design review (see "Rulings"). Open: the
"IR questions for Patrick" at the end. Through paths and has sides over
polymorphic members have their own record,
[polymorphic-doors.md](polymorphic-doors.md).

This record designs both halves together, as Patrick decided in 2026-12:
"built generically and working with every area it should".

- **The query-ref half.** `r.template.is(BookableTemplate)` inside a
  `where`, `order`, `some`/`none`/`every` builder, annotation pick or
  projection pick returns the ref surface of a plain belongsTo to
  `BookableTemplate`. Patrick ruled this on 2026-10-27, recorded in
  [joins.md](../partially-implemented/joins.md) ("Refused inputs"), and
  deferred it until traits were built. Traits are built
  ([traits.md](../implemented/traits.md)). It works for every polymorphic
  column layout: the type/id column pair, the delimited column and the
  JSON column.
- **The include-tree half.** `Preload.is(BookableTemplate, value)` gives
  one of the member's targets the include value a plain belongsTo to that
  target accepts: children, a scope, aggregate preloads, annotations.
  The loaded member answers `row.template.is(BookableTemplate)`, loaded or
  not.

Words. A polymorphic member's **targets** are the classes it declares
(`Association.belongsTo.polymorphic([BookableTemplate, Service])` has two),
as the README says ("A polymorphic belongsTo enumerates its targets"). An
**entry** is what `Preload.is(Target, value)` returns: one target's
include value inside the member's include value. "Arm" keeps its existing
meaning only, one member of an IR union such as `Query.Condition`.

The first consumer is crux-warden's schedule endpoint (its design document
`2026-12-09-typescript-backend-design.md`, section "ORM changes"). A
bookable row (a class on the schedule) belongs polymorphically to its
template through the column pair `template_type`/`template_id`. The type
column holds Rails class names such as `Booking::BookableTemplate`. The
endpoint filters classes by their template's tags, sorts them by template
name and by template price, and loads each class's template with the
template's tags in one `includes`.

## Rulings (2026-12-21)

From Patrick, first batch:

1. **Include-tree form: `Preload.is`.** A helper named after `is`, whose
   result is plain keyed data; several targets are an array of entries,
   the ORM's existing inline spelling of what chained includes merge.
2. **A target with no entry loads whole**, on the condition that merging
   is right. The merge tests under "Tests" are a requirement.
3. **The `outer` condition arm** for the type check inside a scalar
   subquery is accepted, knowing it adds an arm to `Query.Condition`.

From Patrick, second batch (after the design review):

4. **A scoped entry follows the ORM's rule for scoped singular includes.**
   The bare member stays unloaded, and the scoped result is read through
   `row.template.is(Target).someScope()`. So `is` on the member (loaded or
   not) is required and is part of the include-tree slice.
5. **Only `Preload.is(...)` and `Preload.Is<...>` are accepted
   spellings.** The raw string-keyed object is not accepted input, as a
   value or as a type.
6. **Per-target include fields must be impossible for an adapter to
   ignore silently.** The mechanism is an IR question (below).
7. **Examples use `Model.modelName`**, never a model-name string literal.
8. **Serialization and traits are covered.**
9. **"Target" stays the ORM's word** for what an association points at.
   Patrick's objection was to the helper's name only.
10. **`is` in query refs is not refused on the JSON layout**, nor on the
    delimited layout. Both are designed here with matcher parity.
11. **Through doors over polymorphic members are designed properly**,
    here or in their own record. They are in their own record,
    [polymorphic-doors.md](polymorphic-doors.md), with the has side over a
    single-column layout, which uses the same routing.

Patrick's rules for deciding without him, applied throughout:
conventions consistent, intuitive and what developers are used to; where
the ORM's internal rule and the database disagree on something a
developer can call, the intuitive behaviour wins; a refusal only where it
would not restrict anyone in practice, and everything left out gets its
own entry in docs/gaps.md; names from the ORM's existing vocabulary; IR
designs I am not sure of go under "IR questions for Patrick".

## The cast

Examples use these models. They follow crux-warden's schema
(`bookables`, `bookable_templates`, `services`, `class_tag_links`,
`class_tags`), plus one model with a JSON-layout reference.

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
  .scope({ active: (q) => q.where({ hidden: false }) })
  .base() {}

class Service extends Model.define("Booking::Service", "services", { /* … */ })
  .scope({ active: (q) => q.where({ status: "active" }) })
  .base() {}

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

// a JSON-layout reference: subject_ref holds {"id": 7, "type": "Booking::Service"}
class Review extends Model.define("Review", "reviews", {
  id: Column.Int64,
  subjectRef: Column.PolymorphicRef.json(() => [BookableTemplate, Service]),
  stars: Column.Int16,
})
  .associations((Base) => class extends Base {
    subject = Association.belongsTo.polymorphic([BookableTemplate, Service]);
  })
  .base() {}
```

(Column details are abbreviated.)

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
  (`Polymorphic.read`, `Polymorphic.targetId`) and runs one `id IN (…)`
  select per target. `type` and `model` are both the target's model name
  (`resolveEntry` sets both from `Reflect_.of(cls).name`).
- A loaded member is a served view over the target's record (the
  `views` memo on the child record's state), and its type is the union of
  the targets' record types. `Model.is` narrows the union. The unloaded
  handle has `ref`, a `{ type, id }` reader whose `type` narrows the
  union.
- A scoped singular include (`User.includes({ profile: Profile.scopes.withBio })`)
  leaves the bare member unloaded and serves the scope call:
  `user.profile.withBio()` is the record or `undefined`
  (tests/runtime/preloads.test.ts "scoped singulars serve the record, or
  undefined when filtered out").
- The has side riding a polymorphic inverse (`BookableTemplate.classTagLinks`)
  filters, aggregates and loads under the pair layout. Its type predicate
  (`class_tag_links.template_type = 'Booking::BookableTemplate'`) sits on
  the child table, so it is an ordinary inner condition.
- The JSON layout's whole-value equality is semantic on Postgres (jsonb)
  and MySQL and byte-wise on SQLite, gated by the `jsonEquality`
  capability, which SQLite lights only with the `canonicalJson`
  declaration ([json.md](../implemented/json.md) "Equality by dialect",
  "The json-layout polymorphic reference joins the rule"). The ORM writes
  references in a canonical wire form (`Polymorphic.refValue`): delimited
  text `Type:id`, or canonical JSON text with a bigint id as its decimal
  string.

What drives this design: on the belongsTo side the reference is on the
OWNER's row (`bookables.template_type`, `reviews.subject_ref`), not on
the target's table.

## The API

### In query refs: `is`

A polymorphic member's ref surface has one method, `is(Target)`. Its
argument is one of the member's targets. It returns exactly the ref
surface of `Association.belongsTo(Target)` on the same owner: `some`,
`none`, `every`, the singular path refs (each target column as a scalar,
one level down, recursively), and the plural aggregates at the end of a
path.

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

// an annotation and a projection pick through the narrowed member
Bookable.annotate((b) => ({ templateName: b.template.is(BookableTemplate).name }));
Bookable.pluck((b) => b.template.is(BookableTemplate).name);

// an aggregate at the end of a narrowed path
Bookable.where((b) => b.template.is(BookableTemplate).classTagLinks.count().gte(2));

// the JSON layout: the same surface
Review.where((r) => r.subject.is(Service).some((s) => s.active()));
Review.order((r) => r.subject.is(Service).name);
```

Rules (from the 2026-10-27 ruling unless marked new):

- The narrowed ref is never a predicate by itself.
  `where((b) => b.template.is(BookableTemplate))` is a type error and a
  runtime refusal. `.some()` with no argument is "the template is a
  BookableTemplate (that exists)".
- `none` holds for a row whose member names another target and for a row
  whose reference is null. `every(f)` is `none(not f)`, so it also holds
  for both (vacuous truth, as for a belongsTo with a null key).
- A path column through the narrowed member is NULL for a row whose member
  names another target or is null, in every executor. An aggregate at the
  end of such a path is the empty-set value: `count` 0, every other verb
  NULL.
- A class that is not one of the member's targets is refused at the
  argument: a type error, and a runtime refusal by name for untyped code.
- (New) `is` appears wherever a polymorphic member appears in a ref
  surface: the top level of `WhereRefs`, and a singular path
  (`b.foo.template.is(X)`, through `PathRefs`).
- (New) Every layout gets `is`. Under the JSON layout it follows the JSON
  column's equality gate: on a dialect without `jsonEquality` (undeclared
  SQLite, and an unregistered program, as for every JSON comparison) the
  method returns `Orm.TypeError<...>`, and the run time refuses by name.
  The layout is visible to the type (the JSON preset's value type carries
  the JSON column brand; probed below).
- (New) The expression builder never narrows the chain's narrowing `N`,
  so `b.template.is(BookableTemplate).some()` filters but does not change
  the result's record type. The criteria form on the type column does
  (`Bookable.where({ templateType: BookableTemplate.modelName })`, see
  "The type column narrows the member").

### In include trees: `Preload.is`

`Preload.is(Target, value)` is one target's entry in a polymorphic
member's include value. `value` is anything an include of a plain
belongsTo to `Target` accepts. Several targets are an array of entries.

```ts
// one target: each class's template; a BookableTemplate also loads its tag links and their tags
Bookable.includes({
  template: Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } }),
});

// several targets: an array of entries, merged like chained includes
Bookable.includes({
  template: [
    Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } }),
    Preload.is(Service, { staffProfile: {} }),
  ],
});

// a whole load of every target, as today
Bookable.includes({ template: {} });

// a demand written as a type
type Row = Preload.Resolved<
  typeof Bookable,
  { template: Preload.Is<typeof BookableTemplate, { classTagLinks: {} }> }
>;
```

- **`Preload.is` and `Preload.Is` are the only spellings.** The helper
  returns plain data keyed by the target's model name and carries a brand
  (a symbol key, the way `Preload.spec` carries its model under
  `specKey`). An object written by hand with a model-name key has no
  brand: a type error, and a runtime refusal by name ("write
  `Preload.is(Target, value)`"). `Preload.Is<M, V>` is the type the helper
  returns, brand included, in the manner of `Model.Scoped` and `Model.Or`.
- **The key is the target's model name**, because the name is what the
  reference stores. The helper takes the class, so renaming the class
  reaches every call (probed below).
- **A target with no entry loads whole**, as every target does today.
  `{}` keeps today's meaning: every target whole.
- **What an entry accepts**: `{}`, a child tree, a scope expression,
  `Model.scoped(scope, children)`, `Preload.aggregate(...)` for the
  target's plural members inside the child tree, and
  `Preload.annotate(Target, pick)`. The helper checks the value with
  `Preload.spec`'s parameter shape (`V & Includes<Inst> & LinkIncludes<Inst, V>`),
  so a misspelt child is an error at the helper.
- **A class that is not one of the member's targets** is a type error at
  the member's value (`template: Preload.is(Profile, {})`), and a runtime
  refusal by name for untyped specs.
- **The member level keeps its refusals.** A scope, an aggregate marker,
  a child key or an annotation slot on the member itself
  (`template: Service.scopes.active`, `template: { classTagLinks: {} }`)
  stays a type error and a runtime refusal; the message points at
  `Preload.is`.
- **Merging is the existing merge, per target.** An array of entries,
  chained `includes`, `Preload.spec(Model, a, b)`, composed `Preload.fn`
  serializers and immutable `record.include` all merge entries by target:
  entries for different targets sit side by side; two entries for the same
  target merge by the rules of a plain singular include (children merge;
  a plain entry absorbs a scoped one, since the full set serves every
  subset; two scoped entries OR their scopes together, and identical
  scopes dedupe). `MergeIncludes` and the runtime `mergeIncludes` treat
  the brand like `specKey`: carried, never merged as a branch.

### Reading the member: `is` on the member, and scoped entries

The member answers `is(Target)` in every state. It returns what a plain
belongsTo member to `Target` would be in the same include state: the
record, `undefined`, an unloaded handle, or scope calls. It is
`| undefined` whenever loaded, because the row may name another target.

| Include state | `row.template` | `row.template.is(BookableTemplate)` |
|---|---|---|
| Not included | Unloaded handle (`await` gives the union) | Unloaded belongsTo handle: `await` runs one select when the stored reference names BookableTemplate, and gives `undefined` with no statement otherwise. Scope calls, aggregate verbs and `query` as on any singular handle. |
| `{}`, or entries none of which is scoped | The loaded union (a served view) | The served view of the BookableTemplate record with its entry's children, or `undefined`. On a BookableTemplate row it is the same object as `row.template`. |
| Any entry is scoped | Unloaded handle | For a target whose entry is not scoped (or which has no entry): loaded, as above. For a target whose entry is scoped: an unloaded handle whose scope call is served, `row.template.is(Service).active()`, the record or `undefined`, as for a scoped singular include. |

```ts
const rows = await Bookable.includes({
  template: [
    Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } }),
    Preload.is(Service, Model.scoped(Service.scopes.active, { staffProfile: {} })),
  ],
});
for (const row of rows) {
  const template = row.template.is(BookableTemplate); // loaded: record | undefined
  template?.classTagLinks;                               // loaded array
  const service = row.template.is(Service).active();     // served: record | undefined
  service?.staffProfile;                                 // loaded
  // row.template itself is unloaded: one entry is scoped, so a Service
  // that fails `active` was never loaded and the union cannot be served
}
```

Why the bare member is unloaded when an entry is scoped: a Service row
that fails the scope was not fetched, so the loaded union would have to
say `undefined` for a template that exists. The README calls that state
"structurally impossible" for scoped singulars, and the same rule holds
here.

`Model.is(row.template, BookableTemplate)` still narrows a loaded member
(probed). `row.template.is(BookableTemplate)` is the form that works in
every include state, so `Preload.fn` bodies written against the accepting
record type (`Preload.Resolved`) use it.

`is` becomes a reserved name: the member's view and handle answer it
before the target's own members. `Model.define` already refuses scope
names that would shadow handle members (`ReservedScopeName`) and column
names that would shadow record members (`reservedColumnNames`); `is` joins
both lists, and association names get the same check. A column,
association or scope named `is` is refused by name at definition. `is` is
an SQL keyword and an unusual member name, so this restricts nobody in
practice.

### The type column narrows the member

When the chain's narrowing `N` pins the type column (criteria form, a
`narrows` scope, `narrow()`), the member's record type keeps only the
pinned target. Decided under Patrick's rules (intuitive: it is what a
TypeScript developer expects from a discriminant), after a probe measured
its type cost at about 1% more instantiations.

```ts
const rows = await Bookable.where({ templateType: BookableTemplate.modelName })
  .includes({ template: Preload.is(BookableTemplate, { classTagLinks: {} }) });
rows[0]!.template.classTagLinks; // the member is the BookableTemplate record only
```

- An entry for a target the chain excludes is accepted and costs nothing:
  no row names that target, so lower-includes runs no select for it.
- `is(Service)` on such a chain is still offered and types as `undefined`.
- Criteria narrowing skips nullable literal columns today
  (`IsLiteralUnion` fails once `null` is in the type; probed with the
  nullable Note pair), so a nullable pair does not narrow. That is an
  existing gap of criteria narrowing, ticketed in docs/gaps.md; crux-warden's
  `template_type` is `NOT NULL`.
- Only the pair layout has a type column. A single-column reference is
  not a literal column, so `N` never holds it.

## Areas: how the narrowing appears in each

| Area | Form | Notes |
|---|---|---|
| `where` | `b.template.is(T).some/none/every(…)`; scalars through `b.template.is(T).col` compared with a value or an own column | Semi-join (pair layout) or correlated `exists` (single-column layouts) for `some`/`none`/`every`; correlated scalar for path columns and aggregates. |
| `order` | `order((b) => b.template.is(T).col, dir, { nulls })` | Correlated scalar. Rows of another target or with a null reference sort as NULL. |
| Nested `some`/`none`/`every` | `b.foo.some((f) => f.template.is(T).some(…))` | The routing sits at the level that owns the member. |
| Scalars, annotations | `Preload.annotate(Bookable, (b) => ({ n: b.template.is(T).name }))`, `Bookable.annotate(…)` | A scalar entry; NULL for rows of another target. |
| Projection | `select`/`pluck` picks through `is` | Path-pluck as for any singular path. |
| Aggregate preloads | Inside an entry: `Preload.is(T, { links: Preload.aggregate(Link, (p) => p.count()) })` | The aggregate node's `parentTable` is the target's table; lower-includes batches it per target. On the member itself: refused, because a singular member has nothing to aggregate. |
| `Preload.spec` / `Preload.fn` / `Preload.Resolved` | Entries, or `Preload.Is<…>` in a type | Demands read per target: a record whose BookableTemplate record has the children loaded serves a demand for them. |
| Immutable `include` | `record.include({ template: Preload.is(T, …) })`, `Bookable.include(records, spec)` | Same tree, same record type, same merge. |
| Lazy loading | `row.template.is(T)` | See "Reading the member". |
| The type column in `N` | `Bookable.where({ templateType: T.modelName })` | See "The type column narrows the member". |
| Serialization | `record.toJSON()`, `Model.Serialized<…>` | See "Serialization". |
| Traits | A trait that declares a polymorphic member, or whose hosts are targets | See "Traits". |
| Grouping | `groupBy` picks | Unchanged: a group key is an own column (grouping is single-model). A path ref through `is` is refused by the type rule that refuses every path ref there. Grouping by the type column works today. |
| Forwarded scopes | A scope body using `is` | Nothing special: a scope body is conditions, `is` builds conditions, and the forwarding plugins walk the `outer` arm like any leaf arm. |
| Writes | `updateAll`/`deleteAll` filters | Filters work (they are `where`). Nested write payloads through a narrowed member are left out (docs/gaps.md). |
| Through paths and has sides | `Association.via(Link, (l) => [l.classTag, l.template.is(T)])`, `owner.stickers.some()` on a single-column layout | [polymorphic-doors.md](polymorphic-doors.md). |

## The IR, by layout

### Pair layout, `some`/`none`/`every`: no IR change

The type predicate reads the owner's row, so it is an ordinary condition
at the owner's level, ANDed beside the existing belongsTo semi-join. The
semi-join stays uncorrelated, so lower-uncorrelated-subqueries still
splits it into its own round trip.

```ts
Bookable.where((b) => b.template.is(BookableTemplate).some((t) => t.name.like("Yoga%")));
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
beside it (`{ and: [typeEq, { exists: … }] }`).

`none` negates the pair with the null arms spelled out, as the belongsTo
`negate` does today:

```json
{ "or": [
  { "operand": { "column": "template_type" }, "op": "isNull", "value": null },
  { "operand": { "column": "template_id" }, "op": "isNull", "value": null },
  { "not": { "and": [ typeEq, idInSubquery ] } } ] }
```

A row whose type is `Booking::Service` makes `typeEq` false, so the `not`
arm is true. A row with a null half makes an `isNull` arm true. This
matches `Polymorphic.read`, which reads a pair with either half null as no
reference.

### Pair layout, scalars: the `outer` arm (accepted)

A scalar (a path column, an aggregate at the end of a path, an annotation
entry, an order entry) is a value, so the type predicate must sit inside
its subquery, comparing a column of an enclosing scope with a literal.
The IR had no arm for that, so this design adds one, accepted by Patrick
on 2026-12-21 knowing it adds an arm (not a new IR kind):

```ts
| {
    /** An ENCLOSING scope's column compared with a literal:
     * `outer.table.outer.column <op> value`. Core synthesizes it for the
     * type predicate of a narrowed polymorphic member inside a scalar or
     * an `exists` hop; valid wherever an `outerColumn` reference is.
     * Comparisons touching NULL are UNKNOWN; `isNull` is allowed. */
    readonly outer: { readonly table: string; readonly column: string };
    readonly op: Exclude<Op, "in" | "like">;
    readonly value: unknown;
  }
```

Its key is `outer`, not `outerColumn`, because consumers detect the
operand-vs-outer arm with `"outerColumn" in condition` and then read
`condition.operand`; a new key makes every exhaustive consumer fail to
compile until it handles the arm. As a new union member it needs no
capability flag: an executor that meets an arm it does not know throws
(the adapter contract), it never ignores it.

In the scalar builder (`stepLevels`), the narrowed member is one level, a
belongsTo level over the target's table whose `extra` conditions carry
the arm naming the previous level's table.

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

```sql
-- Bookable.where((b) => b.template.is(BookableTemplate).classTagLinks.count().gte(2))
WHERE (SELECT count(*) FROM class_tag_links
       WHERE class_tag_links.template_type = 'Booking::BookableTemplate'
         AND EXISTS (SELECT 1 FROM bookable_templates
                     WHERE class_tag_links.template_id = bookable_templates.id
                       AND bookable_templates.id = bookables.template_id
                       AND bookables.template_type = 'Booking::BookableTemplate')) >= 2
```

The first `template_type` line is the has side's existing inner type
predicate; the second is the `outer` arm, two scopes out, which
synthesized hops already do.

### Delimited and JSON layouts: build the reference, compare it whole

A single-column reference is compared the way the ORM already compares
it everywhere else: as a whole value against the reference the ORM would
write for (target, id). The has side batches by
`ref IN (Polymorphic.refValue(...))`, and the JSON column's equality is
whole-value equality under `jsonEquality`. So `is` builds that value from
the target row's id inside the query and compares it with the owner's
stored column. The type is inside the value, so there is no separate type
predicate, and nothing is split or cast.

One core derivation does the building. It rides the existing `Derived`
operand (derived-values.md); it is not a new IR kind or arm:

```ts
// wire name "orm.polymorphic.ref", applied to the target's id column
{ "derived": {
    "of": { "column": "id" },
    "name": "orm.polymorphic.ref",
    "args": { "layout": "json", "type": "Booking::Service", "idKind": "number" },
    // or { "layout": "delimited", "delimiter": ":", "type": …, "idKind": … }
    "kind": "json" } }   // "text" for the delimited layout
```

Core synthesizes it; it is not public API. Unlike `orm.json.at` it is
bound on all three dialects (derived-values.md principle 3), because a
JSON or delimited reference is a core column layout on all three.

Positions:

- **`some`/`none`/`every`** use the belongsTo's correlated `exists`,
  with the routing equality between the built reference (derived from the
  inner target id) and the owner's column:

  ```ts
  Review.where((r) => r.subject.is(Service).some((s) => s.active()));
  ```
  ```json
  { "exists": { "model": "Booking::Service", "table": "services", "conditions": [
      { "operand": { "derived": { "of": { "column": "id" }, "name": "orm.polymorphic.ref",
          "args": { "layout": "json", "type": "Booking::Service", "idKind": "number" }, "kind": "json" } },
        "op": "eq", "outerColumn": "subject_ref", "outerTable": "reviews" },
      { "operand": { "column": "status" }, "op": "eq", "value": "active" } ] } }
  ```
  ```sql
  WHERE EXISTS (SELECT 1 FROM services
                WHERE jsonb_build_object('id', services.id, 'type', 'Booking::Service') = reviews.subject_ref
                  AND services.status = 'active')
  ```

  `none` is `{ not: exists }`, which is two-valued, so a null reference
  satisfies it with no null arm. The uncorrelated semi-join is not used
  here because `Subquery.select` is a column name and cannot project the
  built reference; see IR question 2.
- **Scalars and path hops** use the same routing equality as the level's
  link: `(SELECT name FROM services WHERE <built ref of services.id> = reviews.subject_ref)`.
  The derivation is on the inner target id and the owner's column is the
  outer column, which the existing `outerColumn` arm expresses. No `outer`
  arm is needed.
- **Include entries** need nothing: include execution reads each
  reference in JavaScript and selects `id IN (…)` per target.

### The derivation's SQL, per dialect

`T` is the target's model name as a bound parameter, `id` the target's
id column.

| Dialect | JSON layout | Delimited layout |
|---|---|---|
| Postgres | `jsonb_build_object('id', id, 'type', T)`; a bigint id kind uses `id::text` | `T \|\| delimiter \|\| id::text` |
| MySQL | `JSON_OBJECT('id', id, 'type', T)`; bigint `CAST(id AS CHAR)` | `CONVERT(CONCAT(T, delimiter, id) USING utf8mb4) COLLATE utf8mb4_0900_bin` |
| SQLite (`canonicalJson` declared) | `json_object('id', id, 'type', T)`; bigint `CAST(id AS TEXT)` | `T \|\| delimiter \|\| CAST(id AS TEXT)` |

Why each piece:

- The JSON form writes `id` before `type`, which is the canonical key
  order (`Json.canonical` sorts keys), so SQLite's byte comparison sees
  exactly the text the ORM writes. Postgres and MySQL compare JSON
  semantically, so key order and number spelling do not matter there.
- A bigint id is a decimal string inside the reference
  (`Polymorphic.refValue`), so it is built as text.
- MySQL's default collation compares text case-insensitively and
  `'Booking::Service:7'` would equal `'booking::service:7'`; the matcher
  and the other dialects compare bytes. The explicit binary collation
  makes MySQL compare bytes too. (The has side's include batch compares
  literal references and keeps the column's collation; that existing
  divergence is ticketed from [polymorphic-doors.md](polymorphic-doors.md).)
- Integer ids render as their decimal text on all three dialects (`1`,
  `-5`, `9007199254740993`), which is what `String(id)` gives.

### Matcher parity for the single-column layouts

The matcher evaluates the derivation with the function the ORM writes
references with, `Polymorphic.refValue(ref, type, id)`, and compares
through the layout column's kind: semantic JSON equality for the JSON
layout (the `columns` hook already parses the implicit column as kind
`"json"`), byte equality for delimited text. Cases:

| Stored reference | SQL | Matcher |
|---|---|---|
| Written by the ORM | Equal for its target and id | Equal |
| Another target's reference | Not equal | Not equal |
| NULL | UNKNOWN (no match; `none` holds) | Same |
| JSON with keys in another order, or spaces | Equal on Postgres and MySQL; not equal on byte-wise SQLite, whose `canonicalJson` declaration is the developer's promise that this does not occur | Equal (semantic) |
| JSON id `1.0` for a number id | Equal (numeric) | Equal (`JSON.parse` gives 1) |
| JSON id `"1"` for a number id | Not equal | Not equal |
| Delimited `Owner:01`, or malformed text | Not equal | Not equal |

The one place a developer can see two answers: the ORM's READ path parses
leniently. `await sticker.subject` on `Owner:01` loads Owner 1
(`Polymorphic.targetId` accepts integer text), while
`is(Owner).some()` does not match it. The same split exists today between
the read path and the has side's batch. Both happen only for references
the ORM never writes. Making them agree means either making the read path
refuse non-canonical references, which would refuse data that loads
today, or making queries parse, which needs a cast per dialect with
regular-expression guards for each id kind. Neither is in this record;
the divergence is ticketed in docs/gaps.md.

### Include trees: per-target fields on the polymorphic node

Each element of the polymorphic node's `targets` gains the record node's
fields:

```ts
readonly targets: readonly {
  readonly type: string;
  readonly model: string;
  readonly table: string;
  readonly idKind?: "number" | "bigint" | "string";
  // new, present only when the target has an entry
  readonly scope?: ScopeExpr | null;
  readonly conditions?: readonly Condition[];
  readonly children?: readonly IncludeNode[];
  readonly annotations?: Annotations;
}[];
```

An adapter that runs include trees itself and ignores these fields would
return unfiltered rows without children. Patrick ruled that this must be
impossible. Chosen: a capability flag, `polymorphicTargetIncludes`, which
lower-includes contributes (so the kysely adapter and FakeAdapter have
it). `Lower.assertCapabilities` refuses, before any round trip, a
statement whose tree carries a per-target field when the adapter's
effective capabilities lack the flag. Core emits the fields only for a
target with an entry, so whole loads (`{}`) run on every adapter as
today. Why a flag and not a new node kind is IR question 1.

The same change fixes a defect found while designing this:
lower-includes' `attachLevel` sends every node kind it does not recognise
to `attachHas`, so an include node kind added later would be executed as
a has node, silently. It becomes an exhaustive switch that throws
`Adapter.Refusal` on an unknown kind.

Walkers that recurse into `children` (`assertParentTables`, the
condition-rewriting plugins, `Lower.assertCapabilities`) recurse into each
target's `children` and `conditions` too.

## SQL and execution, per position

| Position | Pair layout | Delimited and JSON layouts | Gate |
|---|---|---|---|
| `some`/`none`/`every`, uncorrelated filter | `type = 'T' AND fk IN (SELECT id …)`; lowerable client-side | `EXISTS (… built ref = owner.col …)` | Pair: none. Single-column: `correlatedSubqueries`; JSON also `jsonEquality`. |
| Same, filter references the owner | `type = 'T' AND EXISTS (…)` | `EXISTS (…)` | `correlatedSubqueries` (as today); JSON also `jsonEquality`. |
| Path column, aggregate, order, annotation, pluck | Scalar with the `outer` arm | Scalar with the built-ref routing | `scalarSubqueries` (as today); JSON also `jsonEquality`. |
| Include entry | One select per target: `id IN (ids) AND <entry conditions>`, then that target's children | Same | `polymorphicTargetIncludes` when a per-target field is present; JSON-layout loads keep their existing `jsonEquality` gate. |

The kysely adapter compiles the `outer` arm as
`eb(eb.ref(`${table}.${column}`), op, value)`; the value is a model name,
so no column codec runs on it.

lower-scalar-aggregates needs no new refusal. Every scalar through a
narrowed member is a singular path or a multi-hop chain (a narrowed
member is singular, so an aggregate needs a plural step after it), and
the plugin already refuses both shapes by name. Its classifier counts the
`outer` arm and a derived routing operand as correlation, so neither
reaches its single-level plan.

## The in-memory matcher

- The pair layout's semi-join forms are existing IR.
- The `outer` arm reads the column from the scope stack with the existing
  outer-reference lookup (the frame whose table is `outer.table`,
  innermost first) and compares it with the usual operator semantics
  (UNKNOWN on NULL). `Matcher.supports` treats it like an `outerColumn`
  arm: supported when the enclosing scalar or `exists` is.
- `orm.polymorphic.ref` is evaluated by `Polymorphic.refValue`; the
  comparison goes through the layout column's kind ("Matcher parity for
  the single-column layouts").
- Include entries run through lower-includes on FakeAdapter, so they need
  no matcher change.
- Parity is checked case by case on PGlite (Postgres), and the JSON and
  delimited cases also run against the SQLite and MySQL bindings where the
  suite has them (see "Tests").

## Ordering semantics

An order entry through `is` is a scalar that is NULL for a row whose
member names another target, whose reference is null, or whose
referenced row is missing. Those rows sort where NULLs sort: the `nulls`
option when given, otherwise the dialect default (Postgres: last
ascending, first descending), which the matcher mirrors
(`Adapter.nullsFirst`).

This differs from Rails' `joins('INNER JOIN bookable_templates …')`,
which DROPS rows of another target. An ORM `order` never removes rows, so
they are kept and sorted as NULL. crux-warden's schedule restricts to
BookableTemplate classes first (its `classes` scope), so its output is
unchanged. A caller who wants Rails' result adds
`.where((b) => b.template.is(BookableTemplate).some())`.

Sorting one list by "the template's name, whichever target it is" needs a
value read from every target (`COALESCE` of one scalar per target). It is
left out, with its own entry in docs/gaps.md; the native anchor covers it
meanwhile.

## Serialization

`record.toJSON()` and `Model.Serialized<Inst, I>` follow the include
state of the bare member, the same rule as every association
(src/model/Serialize.ts `Loaded`):

- Member loaded (`{}`, or entries none of which is scoped): the member
  serializes as the target's record, each target with its own entry's
  children. `Serialize.OfTargets<T>` becomes per target,
  `Record<InstanceType<T>, EntryChildren<IV, T>>`, `| null` when the
  member is optional, as today.
- Any entry scoped: the member is unloaded, so its key is absent from
  the JSON, as for a scoped singular include.
- The runtime walk serializes the served view's record with the entry's
  tree, which is the tree the view carries.

## Traits

- **A trait that declares a polymorphic member** (the `likeable` member
  in tests/types/traits.test-d.ts) gets `is`, `Preload.is` and the
  per-target record types on every host: they read the member's targets
  from the host's instance type, as every association type does.
- **A trait scope that uses `is`.** A scope in the trait's chain that
  reads a member whose targets name the trait's own hosts runs into the
  inference cycle traits.md records for `Taggable` (the join model's
  heritage names the hosts). The existing answer applies: write it as a
  static with an annotated return type. A type test pins both the working
  chain form (targets that do not name the hosts) and the static form.
- **Hosts as targets.** `Tagging.taggable` is polymorphic over the hosts
  of `Taggable`, so `Tagging.includes({ taggable: Preload.is(Book, {…}) })`
  works as for any target.
- **Narrowing to "targets that apply trait X"** (`is(Taggable)`) is not
  designed: `is` takes one declared target. Left out, with its own entry
  in docs/gaps.md.

## Record types

- `Includes<Inst>`: a polymorphic member's value is `{}`, an entries
  object, or a non-empty array of entries objects. The entries object is
  `{ readonly [N in TargetNames]?: SingleIncludeValue<TargetNamed<N>, false> }`,
  plus the brand as a required symbol key, plus today's member-level
  refusals as optional `never` symbol keys (scope brand, `Model.scoped`
  marker, aggregate marker, annotation slot). The old string index
  signature (`[key: string]: never`) goes; a key that is not a target's
  name fails the excess-property check on a literal and the weak-type
  check on a helper result.
- `Preload.is`: two overloads, both returning `Preload.Is<M, V>`. The
  child-tree overload takes `V & Includes<Inst> & LinkIncludes<Inst, V>`
  (which refuses an unknown child and keeps rename linking); the other
  takes a scope expression or a `Model.scoped(…)` value
  (`SingleIncludeValue<Inst, false>`), whose children `Model.scoped`
  already checks.
- `PolymorphicHandle`: normalizes the value (`NormalizeValue` folds an
  array), then:
  - loaded union when the value has no scoped entry: per target
    `RecordType<InstanceType<T>, EntryChildren<IV, T>, {}, L>` and the
    `is` method;
  - otherwise the unloaded form (`PolyLazy`, with `ref` and `is`).
  `is<C>` returns `SingularHandle<C, EntryOf<IV, C>, false, L>`, the type
  a plain belongsTo to `C` with that entry would have, which already
  carries the scope-call sub-handles and `| undefined`.
- The type-column narrowing filters the targets by `N[typeColumn]` before
  the above (probed).
- `Preload.Resolved` and `Preload.fn` read the same types, so a record
  loaded with more than the demand still serves it (probed).
- The type column is not a discriminant of one record value: TypeScript
  cannot narrow `row.template` by testing `row.templateType` without
  making the whole record a union over targets, which would multiply
  across every polymorphic member of a model. The chain-level narrowing
  above covers the common case.

## What is refused, by name

Every refusal is a type error where the type can see the input, and a
runtime refusal by name for untyped code.

| Input | Where | Why it restricts nobody, or its gap entry |
|---|---|---|
| `is(X)` / `Preload.is(X, …)` where X is not a target | Type error (at the argument, or at the member's value); runtime | X can never be referenced by the member. |
| A narrowed ref used as a predicate | Type error; runtime | `.some()` is the bare "is a T" test. |
| A hand-written model-name-keyed object | Type error (no brand); runtime | Ruling 5; `Preload.is` says the same thing. |
| A misspelt child inside `Preload.is(T, …)` | Type error at the helper | As for `Preload.spec`. |
| A scope, aggregate marker, child key or annotation slot on the member itself | Type error; runtime (as today) | The entry is the place for it. |
| `is` on the JSON layout without `jsonEquality` | Type error (`Orm.TypeError`); runtime | The JSON column's existing gate; the cure is `canonicalJson` or the delimited layout. |
| A column, association or scope named `is` | Definition error | `is` is the member's method; an SQL keyword, unusual as a member name. |
| A per-target include field on an adapter without `polymorphicTargetIncludes` | `Lower.assertCapabilities`, before any round trip | Ruling 6. |
| A single-column `is` filter on an adapter without `correlatedSubqueries` | `Lower.assertCapabilities` | Gap entry (IR question 2 would lift it). |
| `is(T)` where T is the owner's own model, in a correlated position | Runtime: the existing shadow refusal (no aliases in the IR) | Existing gap ("Correlation limits"). |
| A path ref through `is` in a `groupBy` pick | Type error | As for every path ref (grouping is single-model). |

## Tests

### Merge tests (required by the 2026-12-21 ruling)

Each case asserts the loaded record at run time (FakeAdapter and PGlite)
and the record type (type tests): which targets' records are loaded, with
which children, whether the bare member is loaded, and what
`row.template.is(T)` and its scope calls serve.

1. **An entry merged with no entry**: `{}` with
   `Preload.is(BookableTemplate, { classTagLinks: {} })`, in both orders.
   Result: the bare member is loaded; BookableTemplate's record has
   `classTagLinks`; Service's record is whole.
2. **Two entries for the same target with different children**:
   `Preload.is(BookableTemplate, { classTagLinks: {} })` with
   `Preload.is(BookableTemplate, { organization: {} })` (an association
   the test fixture adds), and nested: `{ classTagLinks: {} }` with
   `{ classTagLinks: { classTag: {} } }`. Result: every child loaded on
   BookableTemplate's record.
3. **Scoped entries for the same target.**
   - Two different scopes: the scopes OR together, as two scoped includes
     of a plain singular association do (`MergeScopedPair` at the type
     level, `mergeIncludes` at run time). The bare member is unloaded;
     `row.template.is(Service).active()` and
     `row.template.is(Service).bookable()` (a second scope the test
     fixture adds) are both served (the union was
     loaded once and each scope call filters it in memory, as for plain
     scoped includes), each with the children of its own entry and those
     merged under the OR.
   - Identical scopes dedupe.
   - A scoped entry with a plain entry: the plain entry absorbs the scope
     (the full set serves every subset), so no entry is scoped and the
     bare member is loaded.
4. **Entries for different targets**: `Preload.is(BookableTemplate, …)`
   with `Preload.is(Service, …)`. Result: each target's record with its
   own children; with one of them scoped, the bare member is unloaded and
   the other target is still served through `is`.
5. **Each of 1–4 through every merge door**: an array of entries in one
   `includes` value; chained `.includes(…).includes(…)`;
   `Preload.spec(Bookable, a, b)`; serializers composed with `Preload.fn`
   (one serializer's spec folded into another's by reference,
   `Preload.spec(Bookable, {…}, inner.preloadSpec)`); immutable
   `record.include(…)` on a record already loaded with one entry; and the
   list door `Bookable.include(records, spec)`.
6. **Monotone**: for every merge above, a record loaded with the merge is
   accepted by each component's `Preload.Resolved` type and each
   component's `Preload.fn` (type tests), and serves each component's
   reads without a statement (runtime tests, counting adapter calls).

### Other tests

- **Type tests**, `tests/types/polymorphic-narrowing.test-d.ts`: `is`
  accepts each target and refuses another class; the returned surface
  equals a belongsTo's; the bare narrowed ref is not a `WhereExpr`; `is`
  on the JSON layout returns `Orm.TypeError` under an isolated SQLite
  registration without `canonicalJson` (the tests/registry pattern) and
  works with it; `Preload.is` keeps the literal key, checks the value,
  and is refused at the member for a non-target; a hand-written keyed
  object is refused; the member's state per the "Reading the member"
  table, including `is(T).scope()` on scoped entries; the type-column
  narrowing on a non-nullable pair; `Preload.Is` demands;
  `Model.Serialized` per target and with a scoped entry; the reserved
  name `is`; `(b: any) =>` bodies degrade without spurious errors. The
  existing pins in tests/types/polymorphic.test-d.ts that refuse children
  change to refusing them at the member level only.
- **Runtime, in memory** (FakeAdapter), `tests/runtime/polymorphic-narrowing.test.ts`:
  on the Note fixture (pair layout) and on Sticker and Badge
  (tests/helpers/polymorphic.ts: delimited and JSON layouts, string and
  bigint ids): rows of each target, null references, one null half
  (pair), and the non-canonical references of the parity table;
  `some`/`none`/`every`; order with and without `nulls`; annotate, pluck
  and aggregates through `is`; every include state of the "Reading the
  member" table; `toJSON`; every refusal above, by message.
- **IR snapshots** (tests/helpers/ir.ts): the pair semi-join, `none`,
  correlated `exists`, the `outer` arm, the path hop, and the
  single-column `exists` and scalar with `orm.polymorphic.ref`.
- **Plugins**: lower-includes per-target children, conditions, aggregates
  and annotations; its exhaustive switch refusing an unknown node kind;
  the `polymorphicTargetIncludes` refusal on an adapter without it;
  `filterAs` rewrites `outer.table`; flatten/forward/lower-scopes pass the
  `outer` arm through; lower-uncorrelated-subqueries splits the pair
  semi-join; lower-scalar-aggregates refuses narrowed scalars with its
  existing messages.
- **Parity on real SQL** (tests/integration/kysely.test.ts, PGlite): every
  runtime case above, comparing PGlite's rows with the matcher's, in
  particular NULL ordering, `none` over null halves, and each row of the
  single-column parity table. The derivation's SQLite and MySQL bindings
  get compile-shape tests (tests/runtime, the kysely compiler without a
  database), as the other per-dialect bindings do.
- **Traits** (tests/runtime/traits.test.ts, tests/types/traits.test-d.ts):
  `is` and `Preload.is` on a host of a trait that declares a polymorphic
  member; the trait-scope cycle and its static form.
- **Rename** (tests/rename): renaming the class passed to `is(…)` and
  `Preload.is(…)`, the member, a child inside an entry, and a target
  column read through `is(T).name` each reach every use.

## Build order

1. **Refs, pair layout, filters.** `is` on `WhereRefs` for
   `some`/`none`/`every`, its refusals. No IR change. crux-warden's tag
   filter and template filter.
2. **Refs, pair layout, scalars.** The `outer` arm in the IR, kysely, the
   matcher, `Condition` walkers and every plugin; `stepLevels` for a
   narrowed level; `is` in `PathRefs`; order, annotations, projection and
   aggregates through it. crux-warden's sorts.
3. **Include trees and reading the member.** `Preload.is`/`Preload.Is`
   with the brand; `Includes` entries; the per-target IR fields and the
   `polymorphicTargetIncludes` flag; lower-includes per-target execution
   and its exhaustive switch; `is` on the member (view and handle) and the
   scoped-entry states; the reserved name; record materialization;
   serialization; the merge tests; immutable `include`. crux-warden's
   template-with-tags load.
4. **Refs, single-column layouts.** `orm.polymorphic.ref` (three kysely
   bindings, the matcher); the correlated `exists` and scalar routing;
   the `jsonEquality` gate at the type and at run time.
5. **The type column narrows the member.**

Slices 1–3 are what crux-warden needs. Slice 4 is independent of 3.
Each slice ends with the package's typecheck, tests and lint, and the
docs updates below. [polymorphic-doors.md](polymorphic-doors.md) builds
after slice 4, whose derivation it reuses.

## Docs to touch on build

README (the polymorphic section, `is` and `Preload.is`, the reserved
name, ordering), docs/gaps.md (close "Polymorphic members", keep the
entries listed under "Left out"), joins.md's ruling note, the ledger,
include-execution.md (the per-target plan and the exhaustive switch),
json.md (the JSON layout's `is` under the equality gate),
derived-values.md (the core derivation `orm.polymorphic.ref`), and this
record's status header.

## Left out, each with an entry in docs/gaps.md

1. Reading one column from whichever target the member names
   (`order((b) => b.template.name)` across targets, `COALESCE` of one
   scalar per target).
2. Nested write payloads through a narrowed member (creating the
   template inline with the bookable).
3. Narrowing to the targets that apply a trait (`is(Taggable)`).
4. Single-column `is` filters on adapters without `correlatedSubqueries`
   (IR question 2's alternative would lift it).
5. Non-canonical single-column references: the read path parses them
   leniently, queries compare them exactly.
6. Criteria narrowing skips nullable literal columns (found here; it
   limits the type-column narrowing on nullable pairs).

## Type probes

All compiled with the fork compiler (`@pretty-good/typescript`) in a
scratch folder, not committed.

**First probe**, against this branch's sources: a computed
`[User.modelName]` key keeps the literal `"User"`; a mapped type over the
targets' names refuses a misspelt key and checks each entry against its
target; `Model.is` narrows a loaded union to the record with its
children.

**Second probe**, against a scratch copy of `src/` patched with a sketch
of `Preload.is`/`Preload.Is`, per-target `Includes` and per-target loaded
types, on the Note fixture. 0 errors, every `@ts-expect-error` used: the
literal key; a wrong child refused at the helper (only with
`Preload.spec`'s parameter shape, hence two overloads); a non-target
refused at the member; member-level scopes and child keys refused; an
array of entries typing as their merge in `includes` and in
`Preload.spec`; same-target children merging, also through chained
`includes`; a scoped entry merged with a plain one and two chained scoped
entries; `Preload.spec(Note, a, b)`; `Preload.fn` monotone over the merge
and refusing the unserved demands; hand-written `Preload.Resolved` with
`Preload.Is`; `record.include`; `Model.is`. Rename through the language
service (as tests/rename drives it) on a two-file fixture: renaming the
class reaches every `Preload.is(Class, …)`; renaming the member reaches
every key, array form included; renaming a child reaches it inside its
own target's entries only.

**Third probe** (revision), on the same patched copy:

- The layout is visible to the type:
  `Column.KindOf<Badge["subjectRef"]>` is `"json"` and
  `Column.KindOf<Sticker["subjectRef"]>` is `"text"`.
- The type-column narrowing, sketched as a filter of the targets by
  `N[`${member}Type`]`: on a model with a non-nullable pair,
  `Pin.where({ subjectType: User.modelName })` makes the loaded member and
  the awaited lazy member the User record (`.email` reads with no
  `Model.is`), and the control without the criteria stays a union. On the
  nullable Note pair it does not narrow, because `N` never holds a
  nullable literal column. Cost on this program: 6,047,233 → 6,103,097
  instantiations (+0.9%), check time unchanged (1.19 s → 1.20 s).

Not probed: the scoped-entry states and `is` on the member (the sketch
did not model them), two different scopes for one target, and anything
at run time, including every SQL statement in this record.

## IR questions for Patrick

1. **How per-target include fields are made impossible to ignore.**
   Chosen: a capability flag, `polymorphicTargetIncludes`, contributed by
   lower-includes and checked by `Lower.assertCapabilities` before any
   round trip, plus lower-includes' switch made exhaustive. Reason: a flag
   is the only one of the three mechanisms that is loud against an
   executor already deployed. An older executor ignores an unknown field
   (so a required discriminant field does nothing for it), and the
   current lower-includes executes an unknown node kind as a has node (so
   a new node kind would be misread silently by any executor built before
   this change). Alternative: a new node kind whose targets are full
   record nodes (`targets: { type, idKind?, node: RecordNode }[]`), with
   the flag anyway; a cleaner shape, at the cost of a second polymorphic
   node kind beside the existing one. This also settles the cross-record
   rule the review asked for: a new union member needs no flag; a field
   that changes which rows load needs a flag.
2. **The single-column filter: correlated `exists`, or a projected
   subquery.** Chosen: the correlated `exists` above, which needs no IR
   change (the built reference rides the existing `Derived` operand and
   `outerColumn` arm) and fails loudly on an older executor (it lacks the
   derivation's binding). Its cost: it needs `correlatedSubqueries`, so an
   adapter that can only run uncorrelated subqueries (and lowers them
   client-side) cannot run it. Alternative: let `Subquery.select` be an
   operand (`select: string | { operand: LocalOperand }`), so the filter
   is `owner.subject_ref IN (SELECT <built ref of id> FROM services …)`,
   uncorrelated and lowerable on every adapter. That widens a field every
   executor reads, so it needs its own flag (an older matcher would read
   the object as a column name and match nothing), and lower-uncorrelated-subqueries
   must run the inner select as a projection.
3. **Building the reference or parsing it.** Chosen: build the reference
   from the target id (`orm.polymorphic.ref`) and compare whole values, so
   parity is the JSON and text equality the ORM already defines. Alternative:
   a derivation that parses the stored reference into an id
   (`orm.polymorphic.id`), which would make queries agree with the lenient
   read path but needs a guarded cast per dialect and id kind (regular
   expressions mirroring `Polymorphic.targetId`'s grammar, overflow guards
   for int32 ids, JSON type checks), with its own parity cases.
   [polymorphic-doors.md](polymorphic-doors.md) has a position where the
   built reference cannot be used without a further IR change; its IR
   question 1 weighs the parse derivation there.
