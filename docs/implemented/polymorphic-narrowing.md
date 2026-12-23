# Polymorphic narrowing: one target of a polymorphic member, in refs and in include trees

Status: BUILT. Slices 1 to 3 of "Build order" were built on 2026-12-22:
`is` in filters and scalars on the type/id column pair, and `Preload.is`
with `is` on the member. Slices 4 and 5 were built on 2026-12-23: `is` in
queries on the delimited and JSON layouts, and the type column narrowing
the member's type. The MySQL form of slice 4 has never run on a MySQL
server; only its text is tested. "What building changed" lists where the
built code differs from the design; the sections below are corrected to
match it.

Date: 2026-12-21. Revised the same day after Patrick's rulings and a
design review, and on 2026-12-22 after the Postgres measurement he asked
for (see "Rulings" and "Measurement").
Through paths and has sides over
polymorphic members have their own record,
[polymorphic-doors.md](../designing/polymorphic-doors.md).

This record designs both halves together, as Patrick decided in 2026-12:
"built generically and working with every area it should".

- **The query-ref half.** `r.template.is(BookableTemplate)` inside a
  `where`, `order`, `some`/`none`/`every` builder, annotation pick or
  projection pick returns the ref surface of a plain belongsTo to
  `BookableTemplate`. Patrick ruled this on 2026-10-27, recorded in
  [joins.md](../partially-implemented/joins.md) ("Refused inputs"), and
  deferred it until traits were built. Traits are built
  ([traits.md](traits.md)). It works for every polymorphic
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
    [polymorphic-doors.md](../designing/polymorphic-doors.md), with the has side over a
    single-column layout, which uses the same routing.

Patrick's rules for deciding without him, applied throughout:
conventions consistent, intuitive and what developers are used to; where
the ORM's internal rule and the database disagree on something a
developer can call, the intuitive behaviour wins; a refusal only where it
would not restrict anyone in practice, and everything left out gets its
own entry in docs/gaps.md; names from the ORM's existing vocabulary; IR
designs I am not sure of go under "IR questions for Patrick".

From Patrick, 2026-12-22: every IR question answered as designed, except
that building the reference was to be measured against parsing it first.

12. **`polymorphicTargetIncludes`** is the mechanism for ruling 6.
13. **The measurement decides between building and parsing.** It reversed
    the choice for `is`: single-column layouts now PARSE the stored
    reference into the target's id, strictly (see "Measurement"). The
    correlated `exists` he had accepted for single-column filters goes
    with it. Confirmed the same day: `is` parses in filters, orders and
   annotations, and the full-table filter cost stays a gaps.md entry.

From Patrick, 2026-12-22, after slices 1 to 3 were built; both keep what
was built:

14. **A created record's polymorphic member is a view that adds `is`**, so
    it is not the same object as the record passed in ("What building
    changed", item 9). This amends the 2026-10-21 ruling in
    [writes.md](writes.md) §3; plain belongsTo members are
    unchanged.
15. **An entry for one target does not load the other targets whole when
    another entry is scoped** ("What building changed", item 14). Merge
    test 4 stands, and merge test 6 is corrected to match it.

## What building changed (2026-12-22 and 2026-12-23)

Items 1 to 15 come from slices 1 to 3, items 16 to 25 from slices 4 and 5.

1. **Only the first step of a path carries the `outer` arm.** Its
   enclosing row is the query's own. At a polymorphic member further along
   (`e.bookable.template.is(T).name`) the type column belongs to the
   previous step's table, which is inside the subquery, so the condition
   is an ordinary one there.
2. **`row.template.is(T)` is not the same object as `row.template`.** It
   is its own view of the same record, the same object on every call,
   because it has the scope calls and `query` that the member lacks.
3. **A singular handle has no aggregate verbs**, so `is(T)` has none.
4. **The entry's mark holds the target names**
   (`[entriesKey]: ["Booking::Service"]`), not only a flag. With a flag, an
   entry of a class that is not a target passed the type check, because
   TypeScript does not apply its weak-type check to a type with a required
   key.
5. **`is` is typed as one overload per target**, not one generic method.
   Two include states of a generic method do not compare, so a loaded
   record would not serve a demand.
6. **`Preload.is(T, value)` does not take an array** as its value. Write an
   array of entries.
7. **`Preload.is(T, {})` sends no new IR field**, so it runs on every
   adapter, as `{}` does.
8. **The capability check is `Execute.assertCapabilities`**, and
   FakeAdapter declares `polymorphicTargetIncludes` itself because its
   default include walk is its own, not lower-includes.
9. **A member a write built has `is` too.** `Bookable.create({ template:
   service })` used to serve the passed object itself
   (`row.template === service`). It now serves a view over it, so that a
   function that asks for a loaded `template` accepts the created record.
   What `is(T)` returns there has the accepting type (each branch may be
   loaded or not), since the passed record may have branches loaded
   ([writes.md](writes.md) §3).
10. **`is` is reserved for annotations as well**, and association names are
    now checked against every reserved record member (`update`, `delete`,
    `include`, `toJSON`, `patch`, `is`).
11. **`Preload.is` and `row.template.is(T)` already work on the delimited
    and JSON layouts**, since loading reads the reference in JavaScript.
    `is` in query refs was refused there, by name, until slice 4.
12. **Nested writes were listed as left out, and are not.** Creating the
    target inline (`template: Service.values({…})`) and changing it
    (`Service.changes({…})`) were already built by writes.md. The
    docs/gaps.md entry is removed.
13. **`{}` is remembered in a merge.** A whole load asks for every target
    whole, so it absorbs the scope of any entry it is merged with, before
    or after, and the bare member stays loaded. The mark records it as
    `"*"`.
14. **An entry alone does not ask for the other targets whole once another
    entry scopes one of them.** Merge tests 4 and 6 disagreed here as first
    written: `Preload.is(BookableTemplate, {…})` merged with a scoped `Service`
    entry leaves the bare member unloaded (test 4), so the merged record
    does not satisfy a function that asked for the first entry alone,
    which test 6 required. Built as test 4 says; the compiler refuses the
    call, and adding `{}` to the merge makes it valid. Patrick kept this
    (ruling 15), and test 6 now states the exception.
15. **Type cost.** The loaded state is chosen by testing the include value
    against a pattern (`UnscopedEntries`). Reading the entries by index
    instead made equal record types stop being identical and added 37%
    instantiations.
16. **`some` on a single-column layout carries a second condition.** The
    parsed id is NULL for a row that names another target, so the semi-join
    alone is UNKNOWN there, and `Model.not(r.subject.is(T).some())` dropped
    the row. The type/id pair keeps it, because its type condition is
    plainly false. The added condition makes `some` false for such a row,
    so `not` gives the same rows on every layout. A row whose reference is
    NULL stays UNKNOWN, as on the pair. The correlated `exists` form is
    never UNKNOWN and needs nothing. Cost on PGlite with 200,000 rows,
    without and with the condition, in milliseconds: JSON 171 and 323 when
    few targets match, 313 and 465 when half match; delimited 201 and 384,
    353 and 536; the first 50 rows 0.8 and 0.9.
17. **The operand-to-operand `outer` arm is a third shape of the arm**,
    `{ operand, op, outer: { table, operand } }`, beside
    `{ outer, op, value }`.
18. **The reason for the JSON gate went away when `is` changed from
    building to parsing.** The parse compares no JSON text, so it gives the
    matcher's answer on a SQLite adapter without `canonicalJson` too. The
    gate is built as designed; lifting it later breaks nobody.
19. **A number id is held to ±(2^53 − 1) on the delimited layout too**, as
    the matcher's `Polymorphic.refValue` round trip does, and a bigint id to
    the int8 bounds.
20. **Only Postgres tests the uuid's spelling.** SQLite, MySQL and memory
    keep the id as text, in the spelling it was written in, so a lowercase
    test there would hide every row whose id is in uppercase. On Postgres
    a `uuid` column holds one spelling, so the queries still agree with
    the matcher.
21. **The MySQL form is not the round trip first written down.** A
    `CAST(… AS SIGNED)` of text that is not a number raises a warning, and
    an error in a write, so the form tests with `REGEXP_LIKE` before it
    casts, and uses `JSON_LENGTH(ref) = 2` for "no other key".
22. **SQLite tests `json_valid` first**, because its JSON functions fail on
    text that is not JSON.
23. **A `uuid` column without the declaration fails with
    `operator does not exist: text = uuid`** in a filter (the record had
    the two types the other way round).
24. **On an unloaded member, `is(ExcludedTarget)` keeps its ordinary
    type** when the type column excludes that target; it is `undefined` on a
    loaded member only. The unloaded `is` returns a handle at run time, so
    the type `undefined` would be false, and a narrowed record would no
    longer fit where the unnarrowed one is asked for. `Model.Serialized` is
    not narrowed by the type column.
25. **A write that names the member drops the old narrowing of its
    reference columns.** `row.update({ template: otherTarget })` kept the
    type column's old literal type, which was already wrong before slice 5
    and would now have made the member's type wrong as well.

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

## What existed before the build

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
  declaration ([json.md](json.md) "Equality by dialect",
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
| Not included | Unloaded handle (`await` gives the union) | Unloaded belongsTo handle: `await` runs one select when the stored reference names BookableTemplate, and gives `undefined` with no statement otherwise. Scope calls and `query` as on any singular handle. |
| `{}`, or entries none of which is scoped | The loaded union (a served view) | The served view of the BookableTemplate record with its entry's children, or `undefined`. It is a view of the same record as `row.template`, with its scope calls and `query`. |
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
names that would shadow record members (now `Reflect_.reservedMemberNames`);
`is` joins both lists, and association names get the same check. A target
class with its own method or getter named `is` is refused when the member
is resolved, since the member's `is` would hide it. A column,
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
- `is(Service)` on such a chain is still offered. It types as `undefined`
  on a loaded member and keeps its ordinary type on an unloaded one ("What
  building changed", item 24).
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
| `where` | `b.template.is(T).some/none/every(…)`; scalars through `b.template.is(T).col` compared with a value or an own column | Semi-join on every layout for `some`/`none`/`every`; correlated scalar for path columns and aggregates. |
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
| Writes | `updateAll`/`deleteAll` filters | Filters work (they are `where`). Creating or changing the target inline needs nothing new: `template: Service.values({…})` and `template: Service.changes({…})` name the target already. |
| Through paths and has sides | `Association.via(Link, (l) => [l.classTag, l.template.is(T)])`, `owner.stickers.some()` on a single-column layout | [polymorphic-doors.md](../designing/polymorphic-doors.md). |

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
    /** An ENCLOSING scope's operand compared with a literal; core emits
     * a column leaf here: `outer.table.column <op> value`. Core synthesizes it for the
     * type predicate of a narrowed polymorphic member inside a scalar or
     * an `exists` hop; valid wherever an `outerColumn` reference is.
     * Comparisons touching NULL are UNKNOWN; `isNull` is allowed. */
    readonly outer: { readonly table: string; readonly operand: LocalOperand };
    readonly op: Exclude<Op, "in" | "like">;
    readonly value: unknown;
  }
```

The `{ table, operand }` shape was accepted on 2026-12-22, so that this
arm and the operand-to-operand arm of
[polymorphic-doors.md](../designing/polymorphic-doors.md) use one shape for the key.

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
      { "outer": { "table": "bookables", "operand": { "column": "template_type" } }, "op": "eq", "value": "Booking::BookableTemplate" } ] } },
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

### Delimited and JSON layouts: parse the reference into the target's id

`is` reads the target's id out of the owner's stored reference and
compares it with the target's bare id column. The database then finds the
target row through its primary key. (The earlier revision built the
reference from the target's id and compared whole values; "Measurement"
says why that changed.)

The rule both records follow: **the derivation goes on the row the query
starts from, never on the row it looks up**, so the looked-up column is
bare and its ordinary index applies. `is` starts from the reference and
looks up the target, so it parses the reference. A has side or an entry
door starts from the target and looks up references, so it builds the
reference ([polymorphic-doors.md](../designing/polymorphic-doors.md),
`orm.polymorphic.ref`).

One core derivation does the parsing. It rides the existing `Derived`
operand (derived-values.md); it is not a new IR kind:

```ts
// wire name "orm.polymorphic.id", applied to the owner's reference column
{ "derived": {
    "of": { "column": "subject_ref" },
    "name": "orm.polymorphic.id",
    "args": { "layout": "json", "type": "Booking::Service", "idKind": "number" },
    // or { "layout": "delimited", "delimiter": ":", "type": …, "idKind": … }
    // plus "dbType": "uuid" when the target's id column declares it
    "kind": "int64" } }   // "text" for a string id
```

**The parse is strict.** It returns an id exactly when
`Polymorphic.refValue(ref, type, id)`, the function the ORM writes
references with, gives a value equal to the stored one. It returns NULL
for everything else: another target, NULL, `Owner:01`, a JSON id of the
wrong type, an extra JSON key. So "the parsed id equals the target's id"
and "the stored reference equals the built one" are the same condition,
and `is` agrees with the has side's queries, which build.

Core synthesizes the derivation; it is not public API. It is bound on all
three dialects (derived-values.md principle 3), because a JSON or
delimited reference is a core column layout on all three.

Positions:

- **`some`** is the belongsTo's uncorrelated semi-join with the parsed id
  as its operand, which is existing IR. The type check is inside the
  parse, so there is no separate type predicate.

  ```ts
  Review.where((r) => r.subject.is(Service).some((s) => s.active()));
  ```
  ```json
  { "operand": { "derived": { "of": { "column": "subject_ref" }, "name": "orm.polymorphic.id",
      "args": { "layout": "json", "type": "Booking::Service", "idKind": "number" }, "kind": "int64" } },
    "op": "in", "subquery": { "model": "Booking::Service", "table": "services", "select": "id",
      "conditions": [{ "operand": { "column": "status" }, "op": "eq", "value": "active" }] } }
  ```
  ```sql
  WHERE <parsed id of reviews.subject_ref> IN
        (SELECT id FROM services WHERE status = 'active' AND id IS NOT NULL)
    AND (<parsed id of reviews.subject_ref> IS NOT NULL OR subject_ref IS NULL)
  ```
  The IR above is the first half. The second half is false for a row that
  names another target, which `Model.not` needs ("What building changed",
  item 16):
  `{ and: [ <the semi-join>, { or: [ { not: <parsed id> isNull }, subject_ref isNull ] } ] }`.
- **`none`** (and `every`, which is `none` of the negated filter) spells
  out the null arm, as the pair layout does, because the parse is NULL for
  a row that names another target:
  `{ or: [ { <parsed id> isNull }, { not: <the semi-join above> } ] }`.
- **A filter that references the owner's columns** becomes the correlated
  `exists`, linked as the scalars are.
- **Scalars and path hops** link the target level by
  `target.id = <parsed id of the enclosing row's reference>`. The parsed
  side belongs to the enclosing scope, which the existing `outerColumn`
  arm cannot say (its outer side is a bare column). It uses the arm
  accepted in [polymorphic-doors.md](../designing/polymorphic-doors.md)
  (`{ operand, op, outer: { table, operand } }`), built here:

  ```json
  { "operand": { "column": "id" }, "op": "eq",
    "outer": { "table": "reviews", "operand": { "derived": { "of": { "column": "subject_ref" },
      "name": "orm.polymorphic.id", "args": { … }, "kind": "int64" } } } }
  ```
  ```sql
  (SELECT name FROM services WHERE services.id = <parsed id of reviews.subject_ref>)
  ```
- **Include entries** need nothing: include execution reads each
  reference in JavaScript and selects `id IN (…)` per target.

### The derivation's SQL, per dialect

`T` is the target's model name, `rest` the text after `T` and the
delimiter, `ref` the owner's column. Every form is a `CASE` whose tests
come before the cast, so a stored value never makes the cast fail.

| Dialect | Delimited layout, integer id | JSON layout, number id |
|---|---|---|
| Postgres | `starts_with(ref, T \|\| delimiter)`, `rest ~ '^(0\|-?[1-9][0-9]{0,15})$'`, then within ±(2^53 − 1), then `::bigint` | `ref->>'type' = T`, `jsonb_typeof(ref->'id') = 'number'`, then no other key (`ref - '{id,type}' = '{}'`), a whole number within ±(2^53 − 1), then `::bigint` |
| SQLite | prefix equal, `CAST(CAST(rest AS INTEGER) AS TEXT) = rest`, within ±(2^53 − 1) | `json_valid(ref)`, `json_extract(ref, '$.type') = T`, `json_type(ref, '$.id')` is `integer` or a whole `real`, `json_remove(ref, '$.id', '$.type') = '{}'`, within ±(2^53 − 1) |
| MySQL (never run on a server) | prefix equal under `utf8mb4_0900_bin`, `REGEXP_LIKE(rest, …, 'c')`, within ±(2^53 − 1), then `CAST(… AS SIGNED)` | the same tests with `JSON_TYPE` and `JSON_LENGTH(ref) = 2` |

- **bigint ids** may have 19 digits: on Postgres the text is compared with
  the int8 bounds as `numeric` before the cast. In JSON a bigint id is a
  decimal string, so the text tests apply to `ref->>'id'` after a check
  that it is a JSON string.
- **Text ids** are returned as text: the rest of the delimited value, or
  the JSON string.
- **uuid ids.** Postgres has no `uuid = text` operator, so the parse must
  return a uuid for a `uuid` column. The id column says so with
  `Column.dbType("uuid")`, which core passes as `args.dbType`; the binding
  checks for a canonical lowercase uuid and casts. A `uuid` column without
  the declaration fails with Postgres's own error
  (`operator does not exist: text = uuid`). The README says so.
- The binding casts to `bigint` for every integer width. Postgres's
  integer index operators work across widths, so an `int4` primary key is
  still used. A cast to `numeric` would lose the index.

### Matcher parity for the single-column layouts

The matcher evaluates the parse from its definition: it extracts the
candidate id, then returns it only if `Polymorphic.refValue(ref, type, id)`
equals the stored value through the layout column's kind (semantic JSON
equality, or byte equality for text).

| Stored reference | SQL and matcher |
|---|---|
| Written by the ORM | The id |
| Another target's reference, NULL, malformed text or JSON | NULL |
| JSON with keys in another order, or spaces | The id. (On SQLite the built form compares bytes and would not match.) |
| JSON id `7.0` for a number id | The id on Postgres (numeric). SQLite's `json_type` says `real`, so the binding accepts a whole `real`. |
| JSON id `"7"` for a number id, `7.5`, or an extra key | NULL |
| Delimited `Owner:01`, `Owner:+7`, `Owner:-0`, `Owner: 7` | NULL |

The strict parse and the built reference were compared on Postgres 18.4
for 33 stored values (16 JSON, 17 delimited; number ids) and agreed on
all. On SQLite, 26 values agreed except one JSON value with its keys in
another order, where the parse gives the matcher's answer and the built
form does not.

As built, the same 33 values and more (bigint, text and uuid ids, and the
bounds) run on PGlite and on SQLite (`node:sqlite`) and are compared with
the matcher value by value. Every query form (`some`, `none`, `every`, a
negated `some`, an order, an annotation, a `pluck` and an aggregate) is
compared the same way, on both databases. The MySQL binding has not been
run on a server; its SQL text is pinned.

Two JSON references nobody writes may read differently on SQLite: one with
the same key twice, and one whose number has more digits than a double
holds (`7.0000000000000000001`).

The one place a developer can see two answers is unchanged: the ORM's
READ path parses leniently, so `await sticker.subject` on `Owner:01`
loads Owner 1, while `is(Owner).some()` does not match it, and neither
does the has side. Only references the ORM never writes are affected.
Ticketed in docs/gaps.md.

### Measurement (2026-12-22): build against parse

Postgres 18.4 (a real server, not PGlite), default planner settings,
512 MB shared buffers, everything in memory, Apple M3 Max. `services`
(the target) has 100,000 rows with an `int4` primary key. `reviews` (the
referencing table) has 1,000,000 rows: 60% name a service, 30% name
another target, 10% are null. Median of three `EXPLAIN ANALYZE` runs
after one warm-up, in milliseconds; a run over 5 seconds was taken once,
and a query was cancelled at 60 seconds. "Pair" is the type/id column
layout doing the same work, for scale.

With primary keys only (no index on the reference):

| Query | Pair | JSON build | JSON parse | Text build | Text parse |
|---|---|---|---|---|---|
| (a1) filter, 10 services match, all reviews | 30 | 50 | 224 | 32 | 201 |
| (a2) filter, half the services match, all reviews | 128 | 461 | 1,553 | 222 | 872 |
| (a3) filter, half match, first 50 reviews | 1.3 | 283 | 0.9 | 120 | 1.0 |
| (a4) filter, half match, one author's 100 reviews | 0.6 | 29 | 0.6 | 21 | 0.7 |
| (b1) order one author's 100 reviews | 1.9 | 6,054 | 0.8 | 2,815 | 1.7 |
| (b2) order all reviews, first 50 | 1,597 | over 60,000 | 1,633 | over 60,000 | 1,729 |
| (c1) annotate the first 50 reviews | 0.2 | 2,419 | 0.2 | 464 | 0.3 |
| (c2) annotate one author's 100 reviews | 0.6 | 4,945 | 0.6 | 821 | 0.7 |
| (c3) annotate all reviews | 642 | over 60,000 | 1,331 | over 60,000 | 1,611 |

With an index added:

| Query | Plain index on the reference: JSON build / parse | the same: text build / parse | Expression index on `services`: JSON / text build | Expression index on `reviews`: JSON / text parse |
|---|---|---|---|---|
| a1 | 0.4 / 181 | 0.4 / 181 | 0.3 / 0.3 | 0.3 / 0.3 |
| a2 | 399 / 865 | 162 / 826 | 345 / 143 | 870 / 830 |
| a3 | 181 / 0.9 | 78 / 0.8 | 0.6 / 1.3 | 0.8 / 0.8 |
| a4 | 29 / 0.7 | 20 / 0.7 | 0.7 / 1.2 | 0.6 / 0.6 |
| b1 | 4,593 / 0.8 | 864 / 0.8 | 0.9 / 1.4 | 0.7 / 0.8 |
| b2 | over 60,000 / 1,579 | over 60,000 / 1,630 | 3,091 / 9,362 | 1,656 / 1,725 |
| c1 | 2,368 / 0.2 | 420 / 0.3 | 0.3 / 1.1 | 0.2 / 0.2 |
| c2 | 4,499 / 0.6 | 904 / 0.7 | 0.8 / 1.3 | 0.6 / 0.6 |
| c3 | over 60,000 / 1,168 | over 60,000 / 1,119 | 2,786 / 8,801 | 1,218 / 1,239 |

`none` over half the services (plain index present), pair / JSON build /
JSON parse / text build / text parse: all reviews 112 / 1,100 / 380 / 686
/ 971; first 50 reviews 8 / 2,760 / 8 / 413 / 8; one author 9 / 28 / 9 /
10 / 9.

Which index each form can use:

| Index | Build | Parse | Who creates it |
|---|---|---|---|
| Primary key of the target | Never: the id is inside an expression | Yes, in every scalar and in filters over few reviews | Exists already |
| Plain index on the reference | Yes, in filters, when few targets match | No | The developer; the has side's loads want it anyway |
| Expression index on the target, over the built reference | Text: yes. JSON: **impossible as designed**. Postgres refuses it ("functions in index expression must be marked IMMUTABLE") because `jsonb_build_object` is only STABLE. The JSON numbers above use a different spelling, a text concatenation cast to `jsonb`. | Not needed | The developer, by hand, once per target table, in exactly the SQL the adapter emits |
| Expression index on the reference, over the parsed id | Not needed | Yes, and it fixes a1 | The developer, by hand, once per target, in exactly the SQL the adapter emits (9 MB here) |

What decides it:

- **Order and annotation: parse, without doubt.** A scalar subquery runs
  once per row. Built, each run scans all 100,000 services, so the cost is
  reviews × services and a page of 50 takes 0.4 to 2.4 seconds. Parsed,
  each run is one primary-key lookup, as fast as the pair layout.
- **Filters: neither wins everywhere.** Parse wins when the query touches
  few reviews (a page, one author). Build wins when few services match and
  all reviews are searched with a plain index on the reference (a1: 0.4
  against 181), and is about two to five times faster on a2.
- **Filters parse too.** The page and the one-author query are the common
  shapes of a list screen; the filter keeps the pair layout's uncorrelated
  IR and needs no `correlatedSubqueries`; and `is` has one meaning in
  every position. The cost is a1 and a2: one pass over the referencing
  table, which grows with that table. The cure for a1 is the expression
  index, or loading the services first and including their reviews (the
  has side), which uses the plain index.
- **Sending both conditions** was measured. It fixes a1 (0.4) but breaks
  a3 (377 JSON, 289 text): the planner multiplies the two selectivities,
  expects about one row, and gives up the early stop at 50. Not chosen.

Because the strict parse and the built equality are the same condition,
switching filters back later changes speed, never results.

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
lower-includes contributes (so the kysely adapter has it; FakeAdapter,
whose default include walk is its own, declares it itself). `Execute.assertCapabilities` refuses, before any round trip, a
statement whose tree carries a per-target field when the adapter's
effective capabilities lack the flag. Core emits the fields only for a
target with an entry, so whole loads (`{}`) run on every adapter as
today. Why a flag and not a new node kind is IR question 1.

The same change fixes a defect found while designing this:
lower-includes' `attachLevel` sends every node kind it does not recognise
to `attachHas`, so an include node kind added later would be executed as
a has node, silently. It becomes an exhaustive switch that throws
`Adapter.Refusal` on an unknown kind.

Walkers that recurse into `children` (lower-includes' `assertTree`, the
condition-rewriting plugins, `Execute.assertCapabilities`) recurse into each
target's `children` and `conditions` too.

## SQL and execution, per position

| Position | Pair layout | Delimited and JSON layouts | Gate |
|---|---|---|---|
| `some`/`none`/`every`, uncorrelated filter | `type = 'T' AND fk IN (SELECT id …)`; lowerable client-side | `<parsed id> IN (SELECT id …)`, and for `some` the condition of item 16 in "What building changed"; lowerable client-side | None; JSON: `jsonEquality`. |
| Same, filter references the owner | `type = 'T' AND EXISTS (…)` | `EXISTS (…)` | `correlatedSubqueries` (as today); JSON also `jsonEquality`. |
| Path column, aggregate, order, annotation, pluck | Scalar with the `outer` arm (literal) | Scalar with the `outer` arm (parsed id) | `scalarSubqueries` (as today); JSON also `jsonEquality`. |
| Include entry | One select per target: `id IN (ids) AND <entry conditions>`, then that target's children | Same | `polymorphicTargetIncludes` when a per-target field is present; JSON-layout loads keep their existing `jsonEquality` gate. |

The kysely adapter compiles the literal `outer` arm as
`eb(eb.ref(`${table}.${column}`), op, value)`, the column being the arm's
operand leaf; the value is a model name,
so no column codec runs on it.

lower-scalar-aggregates needs no new refusal. Every scalar through a
narrowed member is a singular path or a multi-hop chain (a narrowed
member is singular, so an aggregate needs a plural step after it), and
the plugin already refuses both shapes by name. Its classifier counts the
`outer` arm, in both its forms, as correlation, so neither
reaches its single-level plan.

## The in-memory matcher

- The pair layout's semi-join forms are existing IR.
- The `outer` arm reads the column from the scope stack with the existing
  outer-reference lookup (the frame whose table is `outer.table`,
  innermost first) and compares it with the usual operator semantics
  (UNKNOWN on NULL). `Matcher.supports` treats it like an `outerColumn`
  arm: supported when the enclosing scalar or `exists` is.
- `orm.polymorphic.id` is evaluated from its definition, with
  `Polymorphic.refValue` as the test ("Matcher parity for the
  single-column layouts"). A node that arrives with arguments nobody
  built reads as NULL here, and the kysely binding refuses it by name, as
  for `orm.time.startOf`.
- Include entries run in FakeAdapter's own include walk and through
  lower-includes; the tests compare the two.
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
| A per-target include field on an adapter without `polymorphicTargetIncludes` | `Execute.assertCapabilities`, before any round trip | Ruling 6. |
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
   One exception (ruling 15): when the merge leaves an entry for another
   target scoped, the bare member is unloaded, so a component with no
   scoped entry of its own does not accept the merged record, and the
   compiler refuses the call. Its target is still served through
   `row.template.is(Target)`. Adding `{}` to the merge loads every target
   whole, and the component accepts the record again.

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
  correlated `exists`, the `outer` arm in both forms, the path hop, and
  the single-column semi-join, `none` and scalar with
  `orm.polymorphic.id`.
- **Plugins**: lower-includes per-target children, conditions, aggregates
  and annotations; its exhaustive switch refusing an unknown node kind;
  the `polymorphicTargetIncludes` refusal on an adapter without it;
  `filterAs` rewrites `outer.table`; flatten/forward/lower-scopes pass the
  `outer` arm through; lower-uncorrelated-subqueries splits the pair
  semi-join; lower-scalar-aggregates refuses narrowed scalars with its
  existing messages.
- **Parity on real SQL** (tests/integration/polymorphic-narrowing.test.ts
  for the pair, polymorphic-single-column.test.ts on PGlite and
  polymorphic-single-column-sqlite.test.ts on SQLite for the others): every
  runtime case above, comparing the database's rows with the matcher's, in
  particular NULL ordering, `none` over null halves, and each row of the
  single-column parity table. The derivation's MySQL binding gets
  compile-shape tests (the kysely compiler without a database). The strict parse is
  also compared with the built reference, value by value, and a `uuid` id
  is covered with and without its `Column.dbType`. An `EXPLAIN` test pins
  that a scalar through a single-column `is` searches the target's
  primary key.
- **Traits** (tests/runtime/traits.test.ts, tests/types/traits.test-d.ts):
  `is` and `Preload.is` on a host of a trait that declares a polymorphic
  member; the trait-scope cycle and its static form.
- **Rename** (tests/rename): renaming the class passed to `is(…)` and
  `Preload.is(…)`, the member, a child inside an entry, and a target
  column read through `is(T).name` each reach every use.

## Build order

All five are built: 1 to 3 on 2026-12-22, 4 and 5 on 2026-12-23.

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
4. **Refs, single-column layouts.** `orm.polymorphic.id` (three kysely
   bindings, the matcher, `args.dbType`); the semi-join and its `none`;
   the operand-to-operand `outer` arm and the scalar routing; the
   `jsonEquality` gate at the type and at run time.
5. **The type column narrows the member.**

Slices 1–3 are what crux-warden needs. Slice 4 is independent of 3.
Each slice ends with the package's typecheck, tests and lint, and the
docs updates below. [polymorphic-doors.md](../designing/polymorphic-doors.md) builds
after slice 4, whose derivation and arm it reuses.

## Docs to touch on build

README (the polymorphic section, `is` and `Preload.is`, the reserved
name, ordering), docs/gaps.md (close "Polymorphic members", keep the
entries listed under "Left out"), joins.md's ruling note, the ledger,
include-execution.md (the per-target plan and the exhaustive switch),
json.md (the JSON layout's `is` under the equality gate),
derived-values.md (the core derivation `orm.polymorphic.id`), and this
record's status header.

## Left out, each with an entry in docs/gaps.md

1. Reading one column from whichever target the member names
   (`order((b) => b.template.name)` across targets, `COALESCE` of one
   scalar per target).
2. Narrowing to the targets that apply a trait (`is(Taggable)`).
3. A single-column `is` filter over the whole referencing table reads
   every row: the plain index on the reference cannot serve it (a1 and a2
   in "Measurement").
4. Non-canonical single-column references: the read path parses them
   leniently, queries compare them exactly.
5. Criteria narrowing skips nullable literal columns (found here; it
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

Not verified: the scoped-entry states and `is` on the member (the sketch
did not model them), two different scopes for one target, and anything
at run time except the single-column SQL measured above. The measured
statements were written by hand; no adapter generated them.

## IR questions, answered 2026-12-22

1. **How per-target include fields are made impossible to ignore.**
   Accepted: the capability flag `polymorphicTargetIncludes`, contributed
   by lower-includes and checked by `Execute.assertCapabilities` before any
   round trip, plus lower-includes' switch made exhaustive. The rule for
   both records: a new union member needs no flag; a field that changes
   which rows load needs a flag.
2. **The single-column filter.** Accepted as a correlated `exists`, then
   made unnecessary by the answer to 3: with the parsed id as the operand
   the filter is the ordinary uncorrelated semi-join, and `Subquery.select`
   stays a column name.
3. **Building the reference or parsing it.** Accepted as built, subject to
   the measurement. The measurement reversed it for `is`: parse, strictly.
   Has sides and entry doors still build. The earlier objection to parsing
   was that it would follow the lenient read path and disagree with the
   built comparison; the strict parse does not.
