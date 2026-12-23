# Polymorphic doors: has sides and through paths over polymorphic members (plan)

Status: DESIGN, not implemented. Date: 2026-12-21. Split from
[polymorphic-narrowing.md](../partially-implemented/polymorphic-narrowing.md) at Patrick's request
that through doors be designed properly. Builds after that record's slice
4, whose derivation (`orm.polymorphic.id`) and `outer` arm it reuses.
Revised 2026-12-22: Patrick accepted both IR answers, and the Postgres
measurement in that record changed how single-column exit doors are
queried.

## What this covers

A polymorphic belongsTo is the "door" of three other association shapes,
and each needs routing that knows the reference's layout:

1. **A has side whose inverse is a polymorphic member**
   (`Owner.stickers = hasMany(Sticker, { inverse: (s) => s.subject })`).
   Built today for the type/id column pair. Refused today for the
   delimited and JSON layouts in filters, aggregates and order (docs/gaps.md
   §4: "ref values are computed — no semi-join over a raw column"); its
   includes already work (`IncludeNode.via`).
2. **A through path whose ENTRY door is a polymorphic member**: the hop's
   member points back at the class the hop is entered from. Rails:
   `has_many :class_tags, through: :class_tag_links` where the link
   `belongs_to :template, polymorphic: true` and the owner declares
   `has_many :class_tag_links, as: :template`.
3. **A through path whose EXIT door is a polymorphic member, narrowed to
   one target**. Rails: `has_many :bookable_templates, through:
   :class_tag_links, source: :template, source_type: 'Booking::BookableTemplate'`.

Today a door must be a plain belongsTo (`Association.DoorNames`,
`Reflect_.throughHops` "is not a plain belongsTo"), so cases 2 and 3 are
refused at the declaration.

crux-warden needs case 2: each schedule class's template's tags are
`BookableTemplate has_many :class_tags, through: :class_tag_links`.
Until this record is built it loads them by nesting
`Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } })`.

## The cast

From [polymorphic-narrowing.md](../partially-implemented/polymorphic-narrowing.md): `Bookable`,
`BookableTemplate`, `Service`, `ClassTagLink` (pair layout
`template_type`/`template_id`, plus `classTag`), `ClassTag`. Plus the
single-column fixtures of tests/helpers/polymorphic.ts: `Sticker`
(delimited `subject_ref`, targets `Owner` and `Widget`) and `Badge`
(JSON `subject_ref`).

## The API

The has side is unchanged. Through doors may now be polymorphic members:

```ts
class BookableTemplate extends Model.define(/* … */)
  .associations((Base) => class extends Base {
    classTagLinks = Association.hasMany(ClassTagLink, { inverse: (l) => l.template });
    // entry door: the link's polymorphic member pointing back at this model
    classTags = Association.hasMany(ClassTag, {
      through: Association.via(ClassTagLink, (l) => [l.template, l.classTag]),
    });
  })
  .base() {}

class ClassTag extends Model.define(/* … */)
  .associations((Base) => class extends Base {
    classTagLinks = Association.hasMany(ClassTagLink, { inverse: (l) => l.classTag });
    // exit door: the link's polymorphic member, narrowed to one target
    bookableTemplates = Association.hasMany(BookableTemplate, {
      through: Association.via(ClassTagLink, (l) => [l.classTag, l.template.is(BookableTemplate)]),
    });
    services = Association.hasMany(Service, {
      through: Association.via(ClassTagLink, (l) => [l.classTag, l.template.is(Service)]),
    });
  })
  .base() {}
```

Door rules:

- **An entry door may be a polymorphic member, unnarrowed.** The class it
  faces (the owner for the first hop, the shared node for a later hop)
  must be one of the member's targets. That class's model name is the
  door's type value. Writing `.is(X)` on an entry door is a type error
  ("an entry door's target is the class it faces"), so there is one
  spelling.
- **An exit door that is a polymorphic member must be narrowed** with
  `.is(Target)`, naming the class the path continues to (the next hop's
  shared node, or the association's target for the last hop). An
  unnarrowed polymorphic exit door is a type error ("a polymorphic exit
  door names one target: `.is(Target)`"). `.is` takes one of the member's
  targets, as in query refs.
- **Plain belongsTo doors are unchanged.**
- **The path checker** (`Association.ValidPath`) compares a narrowed exit
  door by its narrowed class, and checks an unnarrowed entry door by
  membership: the class it faces must be one of its targets. The first
  hop's entry door faces the owner, which the field initializer cannot
  name in a type, so that check stays at reflection, as it is today for
  plain doors.
- `hasOne` through paths take the same doors.

## Routing per door

Reflection resolves each door to one routing, replacing today's single
foreign key per door (`ThroughHop.inFk`/`outFk`, an internal type):

```ts
type DoorRouting =
  | { readonly kind: "column"; readonly fk: string }            // plain belongsTo
  | { readonly kind: "pair";                                     // polymorphic, two columns
      readonly idColumn: string; readonly typeColumn: string; readonly type: string }
  | { readonly kind: "single";                                   // polymorphic, delimited or JSON
      readonly ref: Extract<Query.PolymorphicRef, { column: string }>;
      readonly type: string; readonly idKind: "number" | "bigint" | "string" };
```

`type` is the faced class's model name for an entry door, and the
narrowed class's for an exit door. A has side over a polymorphic inverse
is the same routing with the owner as the faced class (today's
`Reflect_.polymorphicRouting`, which this generalizes).

What a routing contributes, for a hop row `h` and the class row `c` it
links to:

| Routing | Link | Extra on the hop |
|---|---|---|
| `column` | `h.fk = c.id` | none |
| `pair` | `h.idColumn = c.id` | `h.typeColumn = type`, an ordinary condition on the hop's own column |
| `single` | starting from `c`: `h.ref = <built reference of c.id>`; starting from `h`: `c.id = <parsed id of h.ref>` | none: the type is inside the value |

The two `single` links are the same condition: the parse is strict, so it
gives an id exactly when the built reference equals the stored one. Which
is used depends on the direction, so that the looked-up column is always
bare and its index applies (../partially-implemented/polymorphic-narrowing.md, "Measurement"). The
enclosing scope's operand carries the derivation:

- `orm.polymorphic.ref`, applied to the target's id, BUILDS the
  reference. It serves has sides and entry doors.
- `orm.polymorphic.id`, applied to the reference column, PARSES it
  (../partially-implemented/polymorphic-narrowing.md). It serves exit doors, except in a scalar,
  where the target is the outermost row of the subquery and the hop is
  looked up, so the link builds.

Measured on Postgres 18.4 with 1,000,000 referencing rows and a plain
index on the reference: counting a has side for 50 targets took 0.3 ms
(JSON) and 0.7 ms (delimited) built, all by index, and 0.2 ms on the pair
layout. Parsing in that direction took 2,318 ms for 5 targets, because
the plain index cannot serve it.

### `orm.polymorphic.ref`, per dialect

`T` is the target's model name, `id` the target's id column.

| Dialect | JSON layout | Delimited layout |
|---|---|---|
| Postgres | `jsonb_build_object('id', id, 'type', T)`; a bigint id kind uses `id::text` | `T \|\| delimiter \|\| id::text` |
| MySQL | `JSON_OBJECT('id', id, 'type', T)`; bigint `CAST(id AS CHAR)` | `CONVERT(CONCAT(T, delimiter, id) USING utf8mb4) COLLATE utf8mb4_0900_bin` |
| SQLite (`canonicalJson` declared) | `json_object('id', id, 'type', T)`; bigint `CAST(id AS TEXT)` | `T \|\| delimiter \|\| CAST(id AS TEXT)` |

- The JSON form writes `id` before `type`, the canonical key order
  (`Json.canonical` sorts keys), so SQLite's byte comparison sees exactly
  the text the ORM writes. Postgres and MySQL compare JSON by value.
- A bigint id is a decimal string inside the reference
  (`Polymorphic.refValue`), so it is built as text.
- MySQL's default collation ignores case; the explicit binary collation
  makes it compare bytes, as the matcher does.

## Positions, SQL and IR

### Filters, uncorrelated (`some`, `none`, `every`), and lazy loads

Today's through filter is a chain of uncorrelated subqueries, one per hop:
`owner.id IN (SELECT inFk FROM hop WHERE outFk IN (SELECT id FROM target WHERE …))`.
A lazy load of a through member uses the same chain with the owner's id
as a literal. Per door:

- **Entry, `pair`**: the hop subquery selects `idColumn` and adds the type
  condition. Existing IR.

  ```sql
  -- BookableTemplate.where((t) => t.classTags.some((g) => g.name.eq("Yoga")))
  WHERE bookable_templates.id IN (
    SELECT template_id FROM class_tag_links
    WHERE template_type = 'Booking::BookableTemplate'
      AND class_tag_id IN (SELECT id FROM class_tags WHERE name = 'Yoga'))
  ```
- **Entry, `single`**: the faced side's operand is the built reference of
  its id, and the hop subquery selects the reference column. A statement
  operand (and an operand inside a subquery) may be derived, so this is
  existing IR, uncorrelated, and lowerable client-side.

  ```sql
  -- Owner.where((o) => o.stickers.some()), the has side, delimited
  WHERE ('Owner' || ':' || owners.id::text) IN (SELECT subject_ref FROM stickers
                                                WHERE subject_ref IS NOT NULL)
  ```
  This lifts today's has-side refusal for filters on both single-column
  layouts. A lazy load uses the literal reference built client-side by
  `Polymorphic.refValue`, as the has side's include batch does today.
- **Exit, `pair`**: the hop subquery adds the type condition and keeps
  `idColumn IN (SELECT id FROM target …)`. Existing IR.
- **Exit, `single`**: the hop subquery's condition is
  `<parsed id of h.ref> IN (SELECT id FROM target …)`. Existing IR,
  uncorrelated, and lowerable client-side. (The earlier revision needed a
  correlated `exists` here.)
- **A shared node between two polymorphic doors.** Today a middle node's
  table is never queried: the chain goes `hop1.outFk IN (SELECT inFk FROM hop2 …)`.
  A `single` exit door keeps that: its parsed id is the node's id. When
  the next hop's entry door is `single`, the node becomes one level of
  the chain, so that the reference is built from the node's own id
  (`hop1.outFk IN (SELECT id FROM node WHERE <built ref of node.id> IN (SELECT ref FROM hop2 …))`).
  With `column` and `pair` doors the chain stays as it is.

`none` and `every` negate the chain as they do today.

### Filters that reference the owner, and scalars

Correlated filters (`exists` per hop, owner outermost) and scalars
(count, `sum`/`avg`/`min`/`max`, order through the path, annotations,
aggregate preloads; terminal table outermost, hops as `exists` inside) are
built from levels (`stepLevels`), each linked to its neighbour by one
equality. Per routing:

- `column`: as today.
- `pair`: the link is the id column equality; the type condition is an
  `extra` on the hop level, on the hop's own column. Existing IR.
- `single`: the inner side of the link is a bare column and the enclosing
  side carries the derivation, through the accepted arm
  `{ operand, op, outer: { table, operand } }`:
  - when the class row is the enclosing scope and the hop is inner
    (every `single` entry door and has side, in a correlated filter or a
    scalar, and a `single` exit door in a scalar):
    `h.ref = <built reference of c.id>`.
  - when the hop is the enclosing scope and the class row is inner (a
    `single` exit door in a correlated filter):
    `c.id = <parsed id of h.ref>`.

### Includes

Through includes compile to nested record nodes today: a `hasMany` over
the hop by the entry key, then a `belongsTo` to the next class by the exit
key, and so on, with the scope and children on the innermost node. Per
door:

- **Entry, `pair`**: the hop `hasMany` has `foreignKey: idColumn` and the
  condition `typeColumn = type`, the node the has side over a pair-layout
  inverse emits today.
- **Entry, `single`**: the hop `hasMany` carries `via: { ref, type }`,
  the node the has side over a single-column inverse emits today.
- **Exit, `pair`**: the hop node gains the condition `typeColumn = type`,
  so only hop rows naming the narrowed target load, and the inner node is
  a `belongsTo` by `idColumn`.
- **Exit, `single`**: the inner node is a `polymorphicBelongsTo` node
  listing only the narrowed target. Hop rows that name another target load
  too (no column predicate can select them without the target's id) and
  read as no exit row, which the path extraction already skips. The scope
  and children of the include ride that target as the per-target fields of
  [polymorphic-narrowing.md](../partially-implemented/polymorphic-narrowing.md), under its
  `polymorphicTargetIncludes` flag. One record-layer rule changes: a
  reference to a type that is one of the member's declared targets but not
  listed on the node reads as absent; only a type that is not a declared
  target is still a decode failure.

No new IR is needed for includes beyond the narrowing record's per-target
fields.

### Writes

A through member has no join row to insert, so it has no `create` and no
nested write slot today; that is unchanged. A has side over a
single-column inverse keeps its existing writes (the parent injects the
reference value).

## Layouts and gates

| Routing | Uncorrelated filters, lazy loads | Correlated filters, scalars | Includes |
|---|---|---|---|
| `pair` | Existing IR | Existing IR | Existing IR |
| `single` entry or has side | Existing IR (derived outer operand) | The operand-to-operand `outer` arm | Existing IR (`via`) |
| `single` exit | Existing IR (parsed id in a semi-join) | The operand-to-operand `outer` arm | Per-target fields (`polymorphicTargetIncludes`) |

The JSON layout's built-reference equality is whole-value JSON equality,
so every JSON-layout door in a query position follows the `jsonEquality`
gate, as every JSON comparison does: a type error where the registered
dialect lacks it (the `DoorNames` value for a JSON-layout member reads the
registry, as the JSON column's equality methods do), and a runtime refusal
by name. JSON-layout includes keep their existing gate.

## Matcher parity

- `pair`: ordinary column conditions.
- `single`: the built reference is evaluated by `Polymorphic.refValue`
  and compared through the layout column's kind; the parsed id is defined
  by that same comparison. So the parity table of
  [polymorphic-narrowing.md](../partially-implemented/polymorphic-narrowing.md) ("Matcher parity
  for the single-column layouts") holds in every position. One exception:
  on SQLite the built JSON form compares bytes, so a reference stored
  with its keys in another order does not match, which the
  `canonicalJson` declaration promises does not occur.
- MySQL: the derivation's output carries a binary collation, so a built
  reference compares byte for byte, as in the matcher. The has side's
  include batch compares literal references (`ref IN ('Owner:1', …)`) and
  keeps the column's collation, which on MySQL's default collation is
  case-insensitive: an existing divergence, ticketed in docs/gaps.md.

## Types and runtime of the declaration

- `Association.DoorNames<J>` maps a polymorphic member to a door that
  carries its targets and offers `is<C extends Targets>(c: C)` returning a
  narrowed door. A door carries its kind as a phantom (plain, polymorphic
  entry, narrowed exit) so the path checker applies the rules above, and
  the refusals are value-position messages, as `DoorNames` does today for
  a non-belongsTo pick (the inverse-associations invariant: keys stay
  unfiltered, kind enforcement lives in the values).
- At run time, `Association.via` runs the selector against a door proxy
  that returns door tokens (`{ name }`, and `{ name, target }` after
  `.is`) instead of bare names. `Via` gains the narrowed class as a target
  thunk on the exit side.
- The babel code-splitting transform rewrites association targets to
  dynamic imports; it must rewrite the class in `.is(Class)` inside a
  `via` selector the same way (src/babel.ts), with a transform test.
- Rename: doors stay property accesses and the narrowed class is an
  identifier, so both rename (tests/rename gains the cases).

## What is refused, by name

| Input | Where | Why it restricts nobody, or its gap entry |
|---|---|---|
| `.is(X)` on an entry door | Type error; reflection for untyped code | One spelling: the faced class decides the type value. |
| An unnarrowed polymorphic exit door | Type error; reflection | The path must name the class it continues to. |
| `.is(X)` where X is not one of the member's targets | Type error; reflection | X can never be referenced. |
| The faced class is not one of an entry door's targets | Type error for later hops; reflection for the first hop (as today for plain doors) | The door can never point back at it. |
| A JSON-layout door in a query position without `jsonEquality` | Type error; runtime | The JSON equality gate; cure `canonicalJson` or the delimited layout. |
| The owner's table reappearing in the chain, in a correlated position | Runtime: the existing shadow refusal | Existing gap ("Correlation limits"). |

## Tests

- **Types** (tests/types/through.test-d.ts, tests/types/polymorphic-doors.test-d.ts):
  both door kinds accepted; each refusal above as a value-position
  message; the path checker across two hops with a polymorphic door at
  each position; the JSON gate under an isolated SQLite registration;
  `(l: any) =>` selectors degrade.
- **Runtime** (FakeAdapter), per routing (`column`, `pair`, `single`
  delimited, `single` JSON with string and bigint ids): `some`/`none`/`every`,
  correlated filters, `count` and the other aggregates, order through the
  path, annotations, aggregate preloads, includes with scope and
  children, lazy loads and handle aggregates; hop rows naming another
  target; dangling references; distinct-by-target collections when two hop
  rows name one target; the has side over single-column inverses in every
  position (the lifted refusal); every refusal by message.
- **IR snapshots** for each position and routing.
- **Parity on PGlite** for every runtime case, compared with the matcher;
  compile-shape tests for the SQLite and MySQL bindings.
- **Babel**: the `.is(Class)` rewrite.
- **Rename**: the door member, the narrowed class, the hop model.

## Build order

1. **Declarations and the pair layout everywhere.** `DoorNames`, `.is`
   on doors, the path checker, door tokens, `Via`'s exit target, the babel
   rule, `DoorRouting` in reflection; every position for `pair` doors (no
   IR change). crux-warden's `BookableTemplate.classTags`.
2. **Single-column, uncorrelated and includes.** `orm.polymorphic.ref`
   (three kysely bindings, the matcher); the has side's filters
   over single-column inverses (lifting the gaps.md refusal for filters),
   `single` entry and exit doors in filters and lazy loads, shared nodes
   as levels, includes with the narrowed exit node and the record-layer
   rule.
3. **Single-column, correlated and scalar positions.** The
   operand-to-operand `outer` arm (built in the narrowing record's slice
   4); the has side's aggregates, order and aggregate preloads over
   single-column inverses; `single` doors in scalars.

## Left out, each with an entry in docs/gaps.md

1. The has side's include batch on MySQL compares delimited references
   with the column's collation (case-insensitive by default).
2. Through members still have no `create` (existing; unchanged).

## IR questions, answered 2026-12-22

1. **A correlation whose outer side is derived.** Accepted: one new
   condition arm, an inner operand compared with an operand of an
   enclosing scope,
   `{ operand: LocalOperand, op, outer: { table, operand: LocalOperand } }`.
   The literal arm takes the same `outer` shape. The existing
   `outerColumn` arm stays; it is the bare-column case, and folding it in
   is a separate refactor across every plugin. The measurement supports
   this answer: the built form uses the plain index on the reference,
   where parsing the inner column cannot.
2. **Over-fetching under a narrowed single-column exit door's include.**
   Accepted: hop rows naming other targets are fetched and dropped. Since
   `orm.polymorphic.id` now exists, "the parsed id is not null" would
   select only the wanted rows without a third derivation. Not adopted
   here, because Patrick accepted the over-fetch; it is a change to
   propose when the slice is built.
