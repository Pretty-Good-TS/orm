# @pretty-good/orm

An ActiveRecord-flavored, TypeScript-first ORM core that **never talks to a
database** — it builds serializable query descriptions and hands them to an
adapter (kysely, an HTTP endpoint, a live PGlite/ElectricSQL store, or another
ORM you're migrating off of). Isomorphic by construction: the same models run
on the server and in the browser.

## Pillars

1. **Definition & usage ergonomics.** Models are declared fluently and fully
   inferred — no codegen, no decorators, no hand-written per-model types.
2. **IDE intelligence everywhere.** Columns, associations, scopes, and include
   trees support autocomplete, **rename propagation**, and find-references.
   This is a deliberate fix for a classic ActiveRecord pain: renaming a scope
   or association and finding all its usages. Every name you'd want to refactor
   is an identifier the language service can track — never a string.
3. **N+1 queries are a type error.** Associations resolve lazily by default and
   are typed as `Promise`s; only what you `include` is typed as loaded. A
   serializer can *require* preloads in its signature.
4. **Execution is someone else's job.** Queries compile to plain JSON data and
   go to an adapter. Swap kysely for an HTTP adapter and the frontend queries
   the backend with the same model code.

## Installing

Prereleases are published under the `alpha` dist-tag:

```bash
pnpm add @pretty-good/orm@alpha record-tuple
pnpm add kysely                      # only for @pretty-good/orm/adapters/kysely
pnpm add -D @babel/core              # only for @pretty-good/orm/babel (association code splitting)
pnpm add -D @pretty-good/typescript@7.0.3-pg.1
```

The package is ESM only (`import`, never `require`). `record-tuple` is a
required peer dependency; `kysely` and `@babel/core` are optional ones.
Importing the package installs the `Temporal` global through its own
`temporal-polyfill` dependency.

**Type-checking needs the forked compiler.** `@pretty-good/typescript`
7.0.3-pg.1 is a fork of TypeScript 7 carrying the fix for TypeScript
#39752. Without it, one trait check is lost silently: two traits that
require the same member on one model no longer fail to compile, and the
model calls a missing method at run time (see
[traits](docs/implemented/traits.md), "Compiler constraint"). Both the fork
and `typescript` install a `tsc` command, so run the fork by its path:

```bash
node node_modules/@pretty-good/typescript/bin/tsc --noEmit
```

Upstream TypeScript 6 compiles code that uses the ORM, apart from that one
check. TypeScript 5.x has no `Temporal` types, so every Temporal column
type becomes `any` under `skipLibCheck` (and an error without it): use the
fork, or TypeScript 6 or later, for the packages that use the ORM.

## Status

| Area | State |
|---|---|
| Model definition (columns, scopes, statics, methods) | ✅ working |
| Associations with type-encoded inverses, rename-safe | ✅ working ([design record](docs/implemented/inverse-associations.md)) |
| Query IR + adapter interface | ✅ working ([plan](docs/implementation-plan.md)) |
| Kysely adapter (PGlite-tested) | ✅ working |
| Typed preloads (`includes` / `Preload.Resolved`), scoped + composable specs | ✅ working |
| Query narrowing from `where` | ✅ working |
| Scope registry + tagging | ✅ working |
| Association code splitting (babel transform) | ✅ working |
| Polymorphic associations (`belongsTo.polymorphic([...])` + a has-side `inverse`) | ✅ working |
| Many-to-many / `through` associations (explicit `Association.via` paths, multi-hop) | ✅ working |
| A `hasOne` that is the first row of many (a relation as the target) | ✅ working ([design record](docs/implemented/has-one-relation-target.md)) |
| Association existence filters (`some`/`none`, semi-join subqueries) | ✅ working |
| Correlated filters (child-vs-parent column comparisons, SQL `EXISTS`) | ✅ working |
| Writes: `create`/`update`/`delete`, nested payloads, generation, hooks, upserts | ✅ working ([design record](docs/implemented/writes.md)) |
| Row locks: `lock()` on a relation and a record | ✅ working ([design record](docs/implemented/row-locking.md)) |
| Traits: reusable bundles of columns, associations, scopes, generators, hooks, methods, statics and parameters, composable | ✅ working ([design record](docs/implemented/traits.md)) |
| HTTP / live / wrapper adapters | 🔭 later |
| Migrations, … | ❌ see [gap analysis](docs/gaps.md) |

## Defining models

A model is a class whose heritage clause carries the definition chain
(columns, associations, scopes) and whose body carries methods:

```ts
import { Model, Association, Column } from "@pretty-good/orm";
import CustomerProfile from "./CustomerProfile.js";
import PaymentMethod from "./PaymentMethod.js";

export default class User extends Model.define("User", "users", {
  id: Column.Number,
  email: Column.String,
  passwordDigest: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        customerProfiles = Association.hasMany(CustomerProfile, { inverse: (c) => c.user });
        paymentMethods = Association.hasMany(PaymentMethod, { inverse: (p) => p.user });
      },
  )
  .scope({ verified: (q) => q.where({ verified: true }) })
  .base() {
  // real `this`, statics and instance methods both:
  static findByEmail(email: string) {
    return this.where({ email }).first();
  }
}
```

### Why the definition has two halves

A model splits into the **chain** (`Model.define(...).associations(...).scope(...).base()`)
and the **class body**, and the line between them is principled, not stylistic:

> Anything that describes *this model's own query surface* goes in the chain:
> columns, associations, scopes. Methods and statics go in the body.

**Scopes live in the chain because they become statics.** `User.admins()` and
`User.scopes.admins` exist on the class itself. In JavaScript, the statics of
`class User extends base() {}` come from `base()`, which runs *before* the
class exists — a class can't grow new statics out of its own fields, and
TypeScript equally has no way to type "a static method for every field that
looks like a scope". So `.base()` needs the scope definitions in hand, and the
chain is what hands them over.

There's a subtler reason too. A scope's body receives the model's own
relation — `(q) => q.where(...)` — and the relation's type *includes the
scopes*. The chain resolves that chicken-and-egg step by step: each
`.scope({...})` is typed against the columns plus the scopes defined *before*
it (so later scopes can chain earlier ones), and `.base()` closes the loop
with the final set. A flat class body has no "before" — every member sees
every member — so each scope's type would depend on itself, which inference
can't resolve without hand-written annotations.

**Associations live in the chain, inside a class expression.** They point
at other models, and a reference to another model evaluated eagerly in the
heritage would force that model's type mid-definition and go circular. A
class expression keeps the laziness of a class body: its fields' *names*
are known immediately while their types and values resolve lazily, which is
what lets `paymentMethods = Association.hasMany(PaymentMethod, { inverse: (p) => p.user })`
reference another class (mutually, or before its declaration) with zero
annotations. The chain position is what gives scopes the visibility: a
`.scope` after `.associations` can filter through a member
(`q.where((u) => u.paymentMethods.some((p) => p.status.eq("ok")))`), which
no body member could offer, since the body comes after every scope. The
step is the one home: an association in the body is refused at first
reflection, and a method or field in the step is refused the same way.

| | describes | shows up on | so it lives in |
|---|---|---|---|
| columns, associations & scopes | this model's own query surface | class statics, relations and records | the chain — must exist before the class does |
| hooks | the write lifecycle | every write, in chain order, a trait's blocks where its `.with` sits | the chain (`.hooks` blocks) |
| methods & statics | behavior over records | records and the class | the body |

The full design record — including everything that breaks if you move either
one — is in [docs/implemented/inverse-associations.md](docs/implemented/inverse-associations.md)
and, for the step, [docs/implemented/traits.md](docs/implemented/traits.md).

Inverses are declared on the **has side**, and they are required: a
`hasMany` or `hasOne` names the belongsTo (or polymorphic belongsTo) on the
child that points back, as a property selector, not a string, so it renames
with the member and autocompletes as you type. The key has one home, the
belongsTo: it binds to `<member>Id` by name, or to a picked column
(`{ foreignKey: () => this.someColumn }`, tagged with `Column.foreignKey`).

```ts
export default class CustomerProfile extends Model.define(
  "CustomerProfile",
  "customer_profiles",
  { userId: Column.Int32.pipe(Column.foreignKey(() => User)) }
)
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(User);
        bookings = Association.hasMany(Booking, { inverse: (b) => b.customerProfile });
      },
  )
  .base() {}
```

Selecting a member that isn't a belongsTo or polymorphic belongsTo is an
immediate type error at the definition (`invalidInverse: "email"`), and a
named member that does not point back at this model is refused by name at
reflection. Nothing is guessed: no has-side picker, no `<owner>_id`
convention, no "the column tagged with the owner". Mutual and chained
references across model files just work: no annotations, no registry
file, no `ReturnType` tricks. Why classes, and why one side only: see
[docs/implemented/inverse-associations.md](docs/implemented/inverse-associations.md).

Association targets are **the class itself** — no thunk wrapper. Field
initializers only run at (lazy) instantiation, so direct references are safe
in every mutual and forward-declaration topology. (The one thing direct
references can't survive is *module-scope* reflection inside a circular
import; if you hit that, the error explains itself — move the call out of
module scope.)

Code splitting is **automatic**: you always write static imports, and a
build-time babel transform rewrites association targets into thunked dynamic
imports (`Association.hasMany(() => import("./Booking.js").then((m) => m.default))`)
— importing a model doesn't pull its whole association graph into the chunk.
Types, inverses, and preloads are unaffected; the target class loads when a
query actually needs it. That emitted thunk is a build artifact, not an
authored form — the runtime accepts exactly what the transform emits, and
the typed surface is the direct class; thunks are never hand-written.
(A `hasOne` target written as a relation, `Association.hasOne(Branch.order(...), ...)`,
is split too: the model's import and the call chain are emitted apart,
and the chain is applied to the imported model when the member is used.)
The transform only touches calls whose receiver is one of the ORM's own
imports — the `Association` binding — (configurable via the plugin's
`{ modules }` option), so same-named methods on other libraries are never
rewritten.

### Columns: schemas plus metadata

A column **is** an [effect Schema](https://effect.website) — the record's
property type is the schema's decoded `Type`, and the database column name is
the snake_cased property name unless the column states its own with
`Column.name(...)` (below). `Column` provides the common constructors
(`Column.Number`, `Column.String`, `Column.Boolean`, `Column.Literal(...)`,
`Column.Nullable(...)`), but any effect schema works; hydration decodes rows
through it.

Time is [Temporal](https://tc39.es/proposal-temporal/docs/), not JS `Date` —
one constructor per database column type, so the model type says what the
column stores: `Column.Instant` (`timestamptz` — an absolute point in time),
`Column.PlainDateTime` (`timestamp` — a wall-clock datetime), `Column.PlainDate`
(`date`), `Column.PlainTime` (`time`). Decoding accepts whatever the driver
hands back (a JS `Date`, database text, or a Temporal value); SQL adapters
bind Temporal condition values as canonical ISO text. Importing the library
installs the `Temporal` global (via `temporal-polyfill` — the dependency and
the install go away when the minimum Node version reaches 26); code just
uses `Temporal`, exactly as it will once it is native.

Two mappings contradict what the SQL names suggest — deliberately, because
the names lie:

- **`timestamptz` is an `Instant`, not a `ZonedDateTime`.** Postgres's
  "with time zone" means input/output *conversion*, not storage: the offset
  you write is normalized away and a bare UTC instant is stored; reads
  render in the *session's* `TimeZone`. Decoding to `ZonedDateTime` would
  stamp every value with a zone the database never stored.
- **`timestamp` is a `PlainDateTime`, not an `Instant`.** Without a zone it
  has no instant identity — the same value is a different absolute time in
  every zone. Reading it as an instant silently assumes UTC, which is
  exactly the class of bug Temporal makes unrepresentable. If the column
  *means* an absolute time, make it `timestamptz`.

There is no `Column.ZonedDateTime` because no standard SQL type stores
instant + zone. Persist one as two columns — `Column.Instant` plus a
`Column.String` zone name — and rebuild at the edge:
`record.at.toZonedDateTimeISO(record.tz)`.

Beyond the value schema, columns carry declarative **metadata** through
pipe-able combinators. They stack, and they are identity at the type level —
an annotated column types exactly like the bare schema:

```ts
class SomeModel extends Model.define("SomeModel", "some_models", {
  id: Column.Number.pipe(Column.primaryKey, Column.generated),
  kind: Column.Literal("a", "b").pipe(Column.defaultTo("a")),
  externalRef: Column.String.pipe(Column.dbType("uuid")),
  deletedAt: Column.Nullable(Column.Instant),
}).base() {}
```

- `Column.primaryKey` — marks the identity column. **Gated**: the runtime
  currently fixes identity to the `id` property (the query IR's
  include/anchor contract keys rows by the `id` column), so marking any
  other property — or two — fails loudly at the definition instead of being
  silently ignored. Honoring arbitrary primary keys is future work behind
  this gate.
- `Column.generated` — a database-generated column (serial ids, computed
  columns). Carried for tooling; nothing consumes it yet (it will shape
  insert payload types when writes land).
- `Column.defaultTo(value)` — the database-side default, as data.
- `Column.dbType("uuid")` — the physical column type where the schema alone
  is ambiguous. Free-form: it is DDL tooling's vocabulary, not the ORM's.
- `Column.name("address_line_1")` — the stored column name, where the
  snake_case rule does not produce it (`addressLine1` becomes `address_line1`
  under the rule). The property keeps its name on the record, in criteria,
  payloads and `toJSON`; every statement, row read, foreign key, polymorphic
  layout and `Model.cols` entry uses the stored name, and the kysely schema
  seam checks the table for it. The name must be a string literal. Two
  properties that map to one column are refused when the model is first
  reflected.
- `Column.meta({ ... })` — your own metadata, in whatever shape you declared
  as `Registry["columnMeta"]` (see [Registering the adapter
  type](#registering-the-adapter-type)). Carried, never read by the ORM;
  piping twice merges the two bags.

Metadata rides the schema's own annotations, so a column never stops being a
plain Schema. Apply combinators **outermost** — after `Nullable(...)` —
because annotations are read from the top schema node. Your bag rides one
reserved key rather than the annotation set at large: the ORM never reports
effect's own vocabulary (brands, titles, JSON Schema hints) as something you
declared.

Everything declared is introspectable, mirroring `Model.scopes(...)`. The
ORM's own vocabulary sits flat; yours sits under `meta`:

```ts
Model.columns(SomeModel);
// [{ name: "id", column: "id", kind: "int32", primaryKey: true, generated: true },
//  { name: "kind", column: "kind", kind: "text", default: "a",
//    meta: { label: "Kind" } },
//  { name: "retiredAt", column: "retired_at", kind: "instant", nullable: true }, ...]
```

`nullable: true` marks a column declared with `Column.Nullable` (it holds
SQL NULL); a NOT NULL column has no `nullable` key. A schema-drift check
compares it with `information_schema.columns.is_nullable`.

#### Array columns

`Column.Array(element)` declares a Postgres array column (`text[]`, an enum
array, `timestamptz[]`). The element is any scalar column, a literal union
or your own column included. `Column.Nullable` on the element allows null
elements; on the array, a NULL column. The two are independent.

```ts
class Template extends Model.define("Template", "templates", {
  id: Column.Int32.pipe(Column.primaryKey),
  methods: Column.Array(Column.Literal("card", "cash", "credits")),
  tags: Column.Array(Column.String).pipe(Column.defaultTo([])),
}).base() {}

template.methods; // readonly ("card" | "cash" | "credits")[], frozen

Template.where({ tags: ["a", "b"] });                          // the whole array, in order
Template.where((t) => t.methods.has("card"));
Template.where((t) => t.methods.contains(["card", "cash"]));    // holds both
Template.where((t) => t.methods.containedBy(["card", "cash"])); // holds nothing else
Template.where((t) => t.methods.overlaps(["card", "credits"])); // holds either
Template.where((t) => t.tags.length().gte(2));
Template.order((t) => t.tags.at(0));                            // zero-based; at(-1) is the last
Booking.where((b) => b.template.methods.has("card"));           // through a belongsTo or hasOne
Template.select((t) => [t.id, Column.Array.has(t.tags, { value: "urgent" })]); // as a boolean value

// Conditions on the elements. A NULL array counts as empty.
Template.where((t) => t.tags.some((tag) => tag.like("urgent%")));
Template.where((t) => t.methods.every((m) => m.neq("credits"))); // true for an empty array
Template.where((t) => t.tags.none());                           // has no elements

// A changed copy, as a value: the stored array stays as it is
Template.select((t) => [t.id, t.tags.append("new")]);           // also concat([...]), remove("x")
Template.where((t) => t.tags.remove("draft").length().gte(1));

// Aggregates of the elements: min, max, and sum and avg of numbers
Template.order((t) => t.tags.max());
```

`has` and `some` differ on a NULL array: `not has("a")` leaves its row
out, and `none((tag) => tag.eq("a"))` keeps it.

A null needle and ordering by a whole array are compile errors, and arrays
of arrays or of json are refused at the declaration (use `Column.Json`).
The operators are a plugin that the kysely adapter mounts by default on
Postgres. On MySQL and SQLite they are a type error once the adapter is
registered, and are refused by name at run time. An adapter that sends queries elsewhere
mounts `arrays()` from `@pretty-good/orm/plugins/arrays`, so that loaded
records can serve preloads filtered by an array operator.

`Time.startOf` truncates an instant to the start of its hour, day, week,
month or year in a time zone, for example to group rows by day:

```ts
import { Time } from "@pretty-good/orm/plugins/time";

Order.groupBy((o) => Time.startOf(o.placedAt, { unit: "day", timeZone: "America/Chicago" }));
```

It is a plugin with the same rules: mounted by default on Postgres, and a
type error on MySQL and SQLite. An adapter that sends queries elsewhere
mounts `time()` from the same module.

An adapter of your own that declares its capabilities as literal types also
says what such a plugin adds, or these calls stay type errors: register
`YourAdapter & Adapter.Contributes<{ arrayColumns: true; timeDerivations:
true }>`.

node-postgres 8 parses some array types into JavaScript values that lose
information: `numeric[]` into numbers, the timestamp and date arrays into
`Date`, `interval[]` into objects. Have it return their text, which the
column reads:

```ts
import { types } from "pg";

// numeric[], timestamp[], date[], timestamptz[], interval[]
for (const oid of [1231, 1115, 1182, 1185, 1187]) types.setTypeParser(oid, (text) => text);
```

Note the import shape: everything is a named export —
`import { Model, Association, Column, Preload, Condition } from "@pretty-good/orm"`.
`Model` carries behavior (defining, querying, combinators); the definition
vocabularies `Column`, `Association`, `Preload` (specs, `fn`, aggregate
demands, `Resolved`), and `Condition` (authoring beyond the criteria
grammar — `custom` and `native`) are their own namespaces, not forwarded
through it.

### Polymorphic associations

A polymorphic belongsTo enumerates its targets — the type level needs the
union, and each target stays an independent code-split point. The columns
declare the storage layout; the `Column.PolymorphicRef.columns` spread
emits a discriminator and an id column under the property keys you name
(`{ subjectType: "type", subjectId: "id" }`, one of each role), which the
member binds by convention (`<member>Type` / `<member>Id`) or through
`{ type, id }` pickers, and which rename like any column. The id column
is tagged with every target (the list form, `Column.foreignKey(() =>
[User, PaymentMethod])`), so `user.id` flows into it while its own value
(a `User.id` or a `PaymentMethod.id`) is refused by `User.find`.
Polymorphic columns are always these presets: a plain literal type
column, or an id column missing a target's tag, is refused by name.

```ts
export default class Note extends Model.define("Note", "notes", {
  id: Column.Int32,
  ...Column.PolymorphicRef.columns.nullable({ subjectType: "type", subjectId: "id" }, () => [User, PaymentMethod]),
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
      },
  )
  .base() {}
```

The has side names the polymorphic member as its `inverse`, exactly as it
names a belongsTo, so it renames and autocompletes:

```ts
class User extends Model.define(...)
  .associations(
    (Base) =>
      class extends Base {
        notes = Association.hasMany(Note, { inverse: (n) => n.subject });
      },
  )
  .base() {}
```

A has side riding a polymorphic inverse is single-target, so scopes, scoped
preloads, children, and serving all behave normally; the type filter
(`subject_type = 'User'`) rides along as an ordinary condition. The
polymorphic member itself types as the **union** of its targets' record types,
and `{ subject: {} }` loads every target whole.

`is(Target)` picks one target. In a query it gives what a plain belongsTo to
that target gives, and `Preload.is(Target, value)` does the same for an
include:

```ts
Note.where((n) => n.subject.is(User).some((u) => u.email.like("%@x.com")));
Note.order((n) => n.subject.is(User).email);   // notes about anything else sort as NULL

const notes = await Note.includes({
  subject: [
    Preload.is(User, { paymentMethods: {} }),
    Preload.is(PaymentMethod, PaymentMethod.scopes.cards),
  ],
}).all();
for (const note of notes) {
  note.subject.is(User)?.paymentMethods;     // loaded; undefined when the note is about something else
  note.subject.is(PaymentMethod).cards();    // loaded: the record or undefined
}
```

- A target with no entry loads whole, and entries for the same target merge
  as chained includes do.
- When an entry is scoped, `note.subject` itself stays unloaded, as after a
  scoped include of any singular member. `note.subject.is(Target)` works in
  every state.
- `none` also holds for a note about another target and for one with no
  subject. A bare `n.subject.is(User)` is not a condition: `.some()` is.
- `is` works on every storage layout below. On a one-column layout, a query
  reads the target's id out of the stored reference. A filter over a whole
  table therefore reads every row; a page, an order or an annotation finds
  each target by its primary key.
- On a one-column layout, a target whose id column is a Postgres `uuid`
  must say so: `id: Column.String.pipe(Column.dbType("uuid"))`. Without it,
  Postgres answers `operator does not exist: text = uuid`.
- Filtering on the type column narrows the member's type, when that column
  is not nullable: after `where({ subjectType: User.modelName })`,
  `note.subject` is a `User` record.
- No column, association, scope or annotation may be named `is`.

You can also narrow a loaded value with `Model.is(note.subject, User)`;
plain `instanceof` offers the model's columns on the true branch but cannot
shrink the else branch (record types are structural transforms, not
class-derived). The unloaded handle reads the stored reference with no
statement: `note.subject.ref` is `{ type: "User", id } | { type:
"PaymentMethod", id } | undefined`, the id typed as that target's id, so
`ref.type === "User"` narrows `ref.id`.

**Storage layouts.** The (type, id) reference can be stored three ways,
declared by the columns (a picker names them when the convention does not
fit; `Orm.configure({ polymorphic: { delimiter } })` sets the delimited
default):

```ts
...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [User, PaymentMethod])
// subject_type = 'User', subject_id = 1        — the two-column layout
subjectRef: Column.PolymorphicRef.delimited(() => [User, PaymentMethod])
// subject_ref = 'User:1'                        — one opaque text column
subjectRef: Column.PolymorphicRef.json(() => [User, PaymentMethod])
// subject_ref = '{"type": "User", "id": 1}'     — one jsonb column
subject = Association.belongsTo.polymorphic([User, PaymentMethod], { ref: () => this.subjectRef })
```

Single-column layouts bind `<member>Ref` by convention and are atomic,
no half-null pairs. Delimited refs split on the FIRST delimiter (ids may
contain it), so a target whose model name contains the delimiter (a Rails
class name such as `Booking::BookableTemplate` under `:`) is refused when
the owner model is first reflected, or when a code-split target resolves;
declare another delimiter or use the columns or json layout, which store
the name whole. Delimited refs carry ids as text; the ORM restores each id to its target's
native type before comparing, so a numeric-id and a string-id target can
share one branch. JSON refs keep the id's JSON type and compare
**semantically** — key order never matters — matching Postgres jsonb `=`;
the in-memory matcher applies the same definition, so preload serving and
SQL always agree. Two columns remain the default because they're what plain
SQL handles best: native id types, indexable type-only filters, ordinary
composite indexes.

### Many-to-many: `through` associations

A collection reached across other tables is declared as an **explicit
path** — one `Association.via` hop per join table, naming the hop's model and its
two *doors* (belongsTo members), in walking order:

```ts
class User extends Model.define(...)
  .associations(
    (Base) =>
      class extends Base {
        memberships = Association.hasMany(Membership, { inverse: (m) => m.user });
        organizations = Association.hasMany(Organization, {
          through: Association.via(Membership, (m) => [m.user, m.organization]),
        });
        primaryOrganization = Association.hasOne(Organization, {
          through: Association.via(Membership, (m) => [m.user, m.organization]),
        });
      },
  )
  .base() {}

class Membership extends Model.define("Membership", "memberships", {
  id: Column.Number,
  userId: Column.Number,
  organizationId: Column.Number,
  role: Column.Literal("owner", "member"),
})
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(User);
        organization = Association.belongsTo(Organization);
      },
  )
  .base() {}
```

The first door faces the owner, the second faces the target — the tuple
reads as walking through the join table. Doors are property selectors, so
they autocomplete and co-rename with the belongsTo declarations; foreign
keys derive from the picked members (their own `foreignKey` overrides
apply), so the declaration holds zero raw column strings.

**Why the path is always explicit** (no `through: Membership` shorthand
that infers the doors, no ActiveRecord-style `source` defaulting): an
inferred hop means "use the belongsTo on Membership that targets
Organization" — a claim about the *shape of another file*, and one that
only holds until that file changes for its own reasons. The failure is
action at a distance: `User.organizations` works today; months later
Membership gains a second reference for its own needs —

```ts
class Membership extends Model.define(...)
  .associations((Base) => class extends Base {
    organization = Association.belongsTo(Organization, ...);
    billingOrganization = Association.belongsTo(Organization);  // new, unrelated
  })
  .base() {}
```

— and with no edit anywhere near it, `User.organizations` either stops
working (an "ambiguous hop" error surfacing at query time, far from the
edit that caused it) or, under a name-convention fallback, quietly starts
routing through the wrong column. "This model has exactly one field of
that type" is not an assumption another model may soundly build on.
Spelling both doors keeps an association's meaning **local to its own
declaration**: the only edits that can change what `organizations` loads
are edits to that line — or renaming a door member, which the language
service co-renames (and the compiler rejects loudly if missed). It also
means a self-referential join table (`friendships`, two belongsTo to the
same class) needs no special disambiguation form; it's just the same
declaration:

```ts
class Person extends Model.define(...)
  .associations(
    (Base) =>
      class extends Base {
        friends = Association.hasMany(Person, {
          through: Association.via(Friendship, (f) => [f.person, f.friend]),
        });
      },
  )
  .base() {}
```

The checker verifies each door is a belongsTo and that the path reaches
the target; the one thing it cannot catch is swapping the two doors of a
self-join hop (both target the same class — only the walking order carries
the intent).

**Multi-hop paths** chain vias through a shared class — consecutive hops'
facing doors must target the same model (checked at the declaration), whose
table the semi-join steps across without ever querying it:

```ts
class User extends Model.define(...)
  .associations(
    (Base) =>
      class extends Base {
        features = Association.hasMany(Feature, {
          through: [
            Association.via(Membership, (m) => [m.user, m.organization]),
            Association.via(OrganizationFeature, (of) => [of.organization, of.feature]),
          ],
        });
      },
  )
  .base() {}
```

Hops are plain values — build a path once and reuse it across declarations.

The hop models are **real model classes** — there is no model-less
`has_and_belongs_to_many` form (every IR node names a model so remote
adapters can decode; a three-line join model is the price, and it's where
the join table's own columns like `role` live when you need them).

Through handles carry the target's full surface — scope calls
(`user.organizations.pro()`), scoped preloads, nested children, subset
serving — because the machinery is the target's, not the path's. Preloads
compile to **ordinary nested include nodes** (a hasMany per hop table plus
a belongsTo through each shared class), so every adapter batches them with
what it already has; nothing new enters the IR. Two deliberate differences
from ActiveRecord:

- **Distinct by target id.** Loads fetch `id IN (nested hop subqueries)` —
  one semi-join statement on adapters that compile subqueries inline, split
  innermost-first into one round trip per hop by the lower-uncorrelated-subqueries plugin
  otherwise (see the existence-filters section) — which returns each target
  once either way, and preload extraction dedupes to agree: duplicate join
  rows never duplicate targets (AR returns duplicates unless you say
  `distinct`).
- **The native `.query` anchor gets inline subqueries.** Through handles
  anchor like every other handle — `user.organizations.query.update` is a
  native builder on the *target's* table with the semi-join pre-applied as
  an `id IN (…)` condition. A native builder executes later, in the app's
  hands — outside statement dispatch, so no plugin can split the subquery
  into round trips for it. Accepting the full condition IR inline is part
  of `query`'s contract: an adapter whose native surface can't compile a
  subquery must not expose one. The anchor's *type* speaks only the
  target's table; the hop tables ride inside the condition.

`hasOne { through }` is the singular form: the first target reached through
the path, `| undefined` like any hasOne.

### An ordered `hasMany`

`Association.hasMany` takes a model class, or a **relation** on it:

```ts
posts = Association.hasMany(Post.order((p) => p.position), { inverse: (p) => p.writer });
published = Association.hasMany(Post.published().order((p) => p.publishedAt, "desc"), {
  inverse: (p) => p.writer,
});
drafts = Association.hasMany(Post.where({ status: "draft" }), { inverse: (p) => p.writer });
```

The relation's scope calls and `where` calls say which of the parent's
rows belong to the member. Its `order` is the order of the member's
array wherever the array comes from: an include, a lazy load, a scope
call on the member, and the record a write returns. `id` ascending is
added as the last entry, and an entry over a nullable column puts NULLs
last unless it says otherwise.

- An include is still one statement per member: the child statement is
  ordered and the rows are grouped by parent as they arrive. It gates on
  the `orderedIncludes` capability, which the `lower-includes` plugin
  declares.
- A text order is the database's: in memory the adapter's collation is
  used (see "Text ordering").
- Filters and aggregates through the member (`w.published.some()`,
  `w.published.count()`) use its conditions; the order plays no part.
- A write through the member fills the relation's plain-value
  conditions: `writer.drafts.create({ title })` inserts a draft. Nothing
  is written from the order: where a new row sits is decided by its
  column values.
- The target takes scope calls, `where` and `order` over its own columns.
  `limit`, `offset` and `through` are refused.

Design record:
[docs/implemented/ordered-has-many.md](docs/implemented/ordered-has-many.md).

### A `hasOne` that is the first row of many

`Association.hasOne` takes a model class, or a **relation** on it. Given a
model class, the parent is expected to have at most one row. To take one
row of many, give a relation with an `order`:

```ts
primaryBranch = Association.hasOne(Branch.order((b) => b.id), {
  inverse: (b) => b.organization,
});
draftVersion = Association.hasOne(
  Version.drafts().order((v) => v.createdAt, "desc"),
  { inverse: (v) => v.template },
);
```

The relation's scope calls and `where` calls say which of the parent's
rows belong to the member. Its `order` calls make the member the
**first** of those rows. `id` ascending is added as the last order entry,
so two rows that tie are always taken the same way. An order entry
written without a NULL placement puts NULLs last, on every dialect.

A relation with **no** `order` is an ordinary `hasOne` over the rows it
selects: at most one row is expected, and it takes writes. A write through it
fills the relation's plain-value conditions, as
`Model.where({...}).create(...)` does.

A first-row member reads like any `hasOne`:

```ts
const organizations = await Organization.includes({ primaryBranch: {} }).all();
organizations[0].primaryBranch?.city;              // loaded: one statement for every parent

const draft = await template.draftVersion;         // lazy: one ordered select, limit 1

Template.where((t) => t.draftVersion.body.eq("x")) // the first row's column
  .order((t) => t.draftVersion.createdAt);
Template.where((t) => t.draftVersion.some((v) => v.rank.gte(5))); // the first row passes the filter
Organization.where((o) => o.primaryBranch.rooms.count().gte(2));   // a path continues from the first row

await template.lowestRanked.drafts();              // the first row, if it is in the scope
```

- The preload is one statement per member, whatever the number of
  parents. On Postgres and MySQL it is a lateral join that reads one row
  per parent through an index on (parent key, order columns, id); on
  SQLite a window function numbers each parent's rows and the first is
  kept. It gates on the `firstRowPerGroup` capability.
- In `where`, `order`, `annotate` and `pluck` the member is a subquery
  with `ORDER BY … LIMIT 1`. It gates on `firstRowSubqueries`. The
  kysely adapter declares both on every dialect. The lazy load is an
  ordinary select and needs neither.
- The in-memory matcher takes the same row, for a text order too: it
  compares text as the adapter's database does (see "Text ordering").
- The target takes scope calls, `where` and `order` over its own columns.
  `includes` and `annotate` there are compile errors; `limit`, `offset`,
  `.on(adapter)` and an order over an association value are refused by
  name at first reflection.
- A first-row member takes **no writes**: no nested payload slot and no
  `.create`, in the types and at runtime. A row written through it would
  be the member only if it also sorted first. Write through the
  `hasMany` over the same table. It has no native `.query` anchor
  either.
- A relation target cannot be combined with `through`.

Design record:
[docs/implemented/has-one-relation-target.md](docs/implemented/has-one-relation-target.md).

## Querying

Model statics are entry points into a chainable `Relation`; scopes become
calls on both the class and the relation:

```ts
const user = await User.verified().where({ email: "a@b.c" }).first();
const count = await User.verified().count();
```

`where` takes criteria objects (keys autocomplete and rename with the column
definitions) for equality, and an expression builder for everything else.
Column references are property accesses — never strings — so they rename too,
and each column's type determines its available operators. `or`/`and`/`not`
are wrappers, not chainable methods, so grouping is always explicit:

```ts
User.where({ email: "a@b.c" });
User.where((u) => u.id.in([1, 2, 3]));
User.where((u) => Model.or(u.email.like("%@a.com"), u.age.gt(65)));
```

Criteria equality on a literal-union column also **narrows the result type** —
`PaymentMethod.where({ kind: "card" })` yields records typed `kind: "card"`,
so a function can require already-filtered records in its signature (the same
idea as required preloads, applied to column values). Narrowing is
deliberately conservative: string columns, expression-builder predicates, and
`or` branches never narrow automatically (`.narrow<{ ... }>()` is the explicit
escape hatch), and **scopes are opaque by default** — a scope's internal
`where`s never leak into callers' types. A scope opts in with
`Model.scope(fn, { narrows: true })`, which passes through whatever the body
implies, or with an explicit shape (`narrows: { status: "open" }`) checked
against the body at the definition site — so a body edit that stops implying
the contract is an error at the scope, not a surprise at the call sites.

### Batches: walking a large table

`all()` loads every matching row at once. To walk a large table, ask for it
in batches:

```ts
for await (const batch of SomeModel.scope1().includes({ ... }).batches({ size: 500 })) {
  for (const record of batch) { ... }
}
```

Each batch is an array of records typed exactly as the elements of `all()`
on the same relation, so includes, annotations and narrowing carry through.
The rows come in `id` order, and each batch is one ordinary select (`id >`
the last id seen, limited to `size`), so it needs nothing from the adapter.
Leaving the loop early runs no further statement.

- `size` is required. There is no per-record variant: loop over the batch.
- A relation that already carries an `order`, a `limit` or an `offset` is
  refused, since the `id` order is what pages.
- Each batch is its own statement. Outside a transaction, rows written
  between two batches may or may not be seen, and a row whose `id` sorts
  before the last one seen is not. A transaction alone does not change
  that: at the usual default isolation level every statement still sees
  the rows committed before it. A walk over one snapshot needs a stricter
  isolation level, which is set on the driver or the database, since
  `Orm.transaction` takes no options yet.
- The value is also an Effect `Stream` of batches
  (`SomeModel.batches({ size: 500 }).pipe(Stream.runForEach(...))`), lazy in
  both views like every other read.

### Filtering by associations: `some` / `none` / `every`

Association members appear in the expression builder too, carrying
**existence filters** — "users WHERE there EXISTS a matching payment
method":

```ts
User.where((u) => u.paymentMethods.some());                      // any at all
User.where((u) => u.paymentMethods.some(PaymentMethod.scopes.ok)); // scope refs
User.where((u) => u.paymentMethods.none((pm) => pm.chargesCount.gt(5)));
User.where((u) => u.organizations.some(Organization.scopes.pro)); // through: nested hops
```

The filter argument is target-space: a scope expression (including
`Model.or`/`and` compositions — the same currency as scoped preloads) or a
nested builder over the target's columns and associations (nesting
recurses). Everything renames: the association is a property access on the
refs projection, the scope is a scope ref.

For `none`, a belongsTo with a NULL foreign key counts as *none* — "no
associated row" plainly includes the unreferenced ones, so the compiled
condition carries an explicit `IS NULL` arm rather than inheriting SQL's
`NOT IN` three-valued surprise. A polymorphic member spans several tables, so
pick one target first (`n.subject.is(User).some(...)`). One shape is excluded:
`as`-declared associations under a *single-column* polymorphic layout
(their ref values are computed, not a raw column; the refusal is an
explanatory error).

In the IR these compile to an **uncorrelated semi-join subquery** —
`id IN (SELECT user_id FROM payment_methods WHERE …)`, one nested subquery
per hop for through associations — which stays plain JSON and composes
everywhere conditions travel: scopes, `relation.filter` into hand-written
kysely queries, `count`, `updateAll`/`deleteAll`. Adapters that compile
subqueries inline (the kysely adapter does) execute it as one statement; an
adapter that can't mounts the **lower-uncorrelated-subqueries plugin**
(`import { lowering } from "@pretty-good/orm/lower-uncorrelated-subqueries"` → `plugins: [lowerUncorrelatedSubqueries()]`),
statement middleware that runs the inner select as its own round trip and
splices the values in as a literal `in` list before the statement reaches
the adapter. Same rows either way; mounting only trades round trips for
SQL. One typing caveat: *scope bodies*
are typed over columns only (the definition chain runs before the class
body exists — the same constraint that keeps associations in the body), so
an existence filter inside a scope definition types its refs parameter
explicitly; query-site builders are fully typed.

**Correlated filters** work too: the inner builder may close over the
*enclosing* builder's refs, and comparison operators accept a column ref of
the same value type —

```ts
// payment methods with a charge exceeding their own charges_count
PaymentMethod.where((pm) => pm.charges.some((c) => c.amount.gt(pm.chargesCount)));
// through associations: the outer ref skips the join level
Student.where((s) => s.courses.some((c) => c.level.lte(s.grade)));
```

These compile to SQL `EXISTS` with column-vs-column predicates (`filterAs`
follows outer references to the alias), and — unlike the uncorrelated form
— **cannot be split client-side**: their truth varies per outer row, so no
splitting plugin can exist for them. That is exactly what capability flags
are for: an adapter that doesn't declare `correlatedSubqueries` (kysely
does) makes core refuse the query up front, before any round trip, with an
error naming the capability — uncorrelated queries on the same adapter are
unaffected. Comparisons
touching NULL are SQL UNKNOWN everywhere — `.eq(null)` in a builder
normalizes to the IR's dedicated `isNull` op at build time, and executors
apply no eq-null rewrite of their own. Bounds, all
refused with explanatory errors at `.where`: correlation reaches exactly
one level out; two columns of the *same* builder can't be compared (no IR
form yet); and a self-referential chain (the outer table appearing again
inside the subquery) is rejected because the IR carries no aliases to
disambiguate — use the native anchor there. Design record:
[docs/implemented/correlated-subqueries.md](docs/implemented/correlated-subqueries.md).

**`every`** completes the family — no associated row fails the filter
(Prisma's semantics: vacuous truth for empty sets and NULL foreign keys,
NULL data never witnesses against it). It is sugar over `none` with the
filter negated, so it runs everywhere `some` does:

```ts
PaymentMethod.where((pm) => pm.charges.every((c) => c.amount.gte(50)));
User.where((u) => u.organizations.every(Organization.scopes.pro));
```

### Association scalars: aggregates and paths in `where` / `order`

Beyond existence, association members carry **values**: a plural member
exposes the aggregate family (a per-row scalar subquery over the target),
and a singular member exposes the target's columns, chaining through
further associations — no `joins` verb, ever:

```ts
// aggregate filters, against values or the builder's OWN columns
PaymentMethod.where((pm) => pm.charges.count().gte(2));
PaymentMethod.where((pm) => pm.charges.sum((c) => c.amount).gt(pm.chargesCount));
User.where((u) => u.organizations.count(Organization.scopes.pro).eq(1));

// singular paths: the target's columns, one proxy level down
User.where((u) => u.profile.bio.isNotNull());
Charge.where((c) => c.paymentMethod.user.email.eq("a@x.com"));

// ordering by association values — same refs, no new verb
PaymentMethod.order((pm) => pm.charges.count(), "desc");
User.order((u) => u.profile.bio);

// the target's values as an array, with an array column's operators
PaymentMethod.where((pm) => pm.charges.pluck((c) => c.amount).has(500));
PaymentMethod.annotate((pm) => ({
  latest: pm.charges.pluck((c) => c.id, { order: [(c) => c.amount, "desc"] }),
  amounts: pm.charges.pluck((c) => c.amount, { distinct: true }),
  // a filter goes second, as in sum(pick, filter), and the options last
  large: pm.charges.pluck((c) => c.id, (c) => c.amount.gte(500), { order: [(c) => c.amount] }),
}));
```

`pluck` keeps nulls and gives an empty array for no rows, never null.
Without an `order` the list is sorted by its values, nulls last. It needs
Postgres. In a grouping, `g.pluck(pick, options)` lists each group's
values and can be tested in `having`. The driver returns these lists as
arrays, so with node-postgres 8 a `numeric` or a date and time column
needs the parsers named under [Array columns](#array-columns), even when
no table has an array column.

SQL's semantics hold in every executor: over an empty set `count()` is 0
and `sum`/`avg`/`min`/`max` are NULL (a NULL scalar fails every
comparison — probe it with `isNull()`); a singular path's value is NULL
when any hop misses, and **more than one row under a singular path is a
loud error** everywhere, never an arbitrary pick (a `hasOne` whose target
is an ordered relation is the exception by design: it reads its first row). Through aggregates are
distinct by target by construction — the aggregate runs over target rows
reached through `EXISTS`, so join-row fan-out never multiplies. A plural
member's *columns* stay a type error (which thing's value?), aggregates
compose with `some`-style filters, and self-referential paths refuse
toward the native anchor like every shadowing chain. Scalars gate on the
`scalarSubqueries` capability (kysely declares it); their value varies
per outer row, so no client-side plan exists. Design:
[docs/implemented/scalar.md](docs/implemented/scalar.md).

Nothing executes inside the library. The relation accumulates a plain-data
query description; terminal methods (`first`, `all`, `count`, …) pass it to
the configured adapter and decode the returned rows through the model's column
schema.

## Preloads: N+1 as a type error

By default every association is typed as a `Promise` — touching it costs a
query, and the type says so. `includes` on a relation preloads a tree of
associations in adapter-optimized batches, and *only those* members become
resolved in the returned record's type:

```ts
const user = await User.includes({
  customerProfiles: { bookings: {} },
}).first();

user.customerProfiles[0].bookings.length; // ✓ loaded, synchronous
await user.paymentMethods;                // still lazy: one more query
```

An include branch can also be **scoped**. Preload specs are pure data — no
callbacks: reference scopes through the `scopes` static on the target model,
and compose unions with `Model.or`. Loadedness attaches to the exact path you
preloaded: a scoped preload marks *that scope's subset* as loaded, never the
bare association:

```ts
// One spec constant, shared by the query and the serializer demand. Build it
// with `Preload.spec`: that validates the tree, links its keys to the
// association declarations for rename, and brands it with the model so the
// demand type derives from the spec alone.
const withBookings = Preload.spec(User, {
  customerProfiles: {
    bookings: Model.scoped(
      Model.or(Booking.scopes.upcoming, Booking.scopes.overdue),
      { bookable: {} },
    ),
  },
});

const user = await User.includes(withBookings).first();

const profile = user.customerProfiles[0];
profile.bookings.upcoming(); // ✓ loaded — the union was fetched once
profile.bookings.overdue();  // ✓ loaded — filtered from the same union
await profile.bookings;      // still lazy — the full set was never loaded

function serializeUser(user: Preload.Resolved<typeof withBookings>) { ... }
```

ActiveRecord reaches this only through a separately defined scoped
association (`has_many :recent_posts, -> { recent }`), and its
conditions-on-eager-load variant silently makes `user.posts` mean "some
posts". Here that lie is structurally impossible: a subset can't satisfy a
serializer that demands the full set. Subsets are identified by scope *name*
— filters that define preloadable subsets are named scopes, one more reason
scopes are first-class (and renaming a scope updates every preload spec that
references it).

The other direction *does* work: a record loaded with a broader set (the full
set, a wider `or`, or a subset of the demanded AND-chain) satisfies a narrower
demand, provided the demanded branch's nested includes were loaded too — the
remaining scope conditions are evaluated in memory against the loaded rows. The
in-memory matcher is configurable — adapters ship their database's comparison
semantics, and apps can register evaluators for custom condition kinds — and
it speaks SQL's three-valued logic, so a scope like
`Model.not(n.tag.eq("x"))` selects the same rows whether it runs in SQL or
against loaded rows (NULLs excluded both ways). If a scope uses something
with no registered evaluator, serving it from a preload fails with a
descriptive runtime error rather than wrong data. Scope args must be literals
for loadedness typing to engage: a dynamic (union-typed) arg types as lazy at
access sites, and a `Preload.Resolved` containing one is rejected outright.

A preloaded array is in the order its member declares, and in no
particular order when the member declares none. An order comes from the
member's declaration only (`Association.hasMany(Post.order(...), ...)`,
see "An ordered `hasMany`"): scope bodies are conditions, so a scope adds
no order to a preload.

The payoff is at function boundaries. `Model.RecordType<Inst, Tree>` (and
`Preload.Resolved<typeof M, Tree>`, the same type derived from a spec)
names "a record with at least these associations loaded"; any record
loaded further is accepted too. What a query returns is the stricter
`Model.RecordType.Strict<Inst, Tree>`, exactly that tree and nothing more,
which you only spell for a pin or a parameter that refuses extra preloads:

```ts
function serializeUser(
  user: Preload.Resolved<typeof User, { customerProfiles: { bookings: {} } }>
) { ... }

serializeUser(await User.first());
// ❌ type error: customerProfiles is lazy (an EffectPromise), not loaded

serializeUser(await User.includes({ customerProfiles: { bookings: {} } }).first());
// ✓

serializeUser(
  await User.includes({ customerProfiles: { bookings: {} }, paymentMethods: {} }).first()
);
// ✓ over-preloading is fine — the accepting form takes either state
```

A loaded association is the plain value (`R[]`, `R | undefined`); an
unloaded one is a lazy `Orm.EffectPromise` of it. The two forms differ only
in the members the tree does not serve:

| | a served member | a member the tree does not serve |
|---|---|---|
| `Model.RecordType.Strict<Inst, Tree>` (what a query returns) | `R[]` | `Orm.EffectPromise<R[], Orm.ReadError, never>`, lazy |
| `Model.RecordType<Inst, Tree>` (what a parameter accepts) | `R[]` | `R[]` or that `EffectPromise`, a union |

(A singular association reads `R | undefined` in place of `R[]`.)

That union is what makes the last case work: code that demands less accepts
records that loaded more. `await record.assoc` reads the value in every form,
since awaiting a value that is not a promise returns it.

#### Holding a record in Effect code

`yield*` needs an Effect, so it compiles on a `Strict` record's lazy member
and not on the accepting form's union. Effect code that holds a record by a
type you wrote, such as a service, a parameter or a field, has two ways to
load a member the tree does not serve:

- Type the holder `Model.RecordType.Strict<Inst, Tree>` when it always holds a
  query's result with exactly that tree. `yield* record.assoc` then works
  directly.
- Keep the accepting `Model.RecordType<Inst, Tree>` when it may hold a record
  loaded further, and lift the member with `Association.load`, which
  returns the loaded value as is and runs the lazy one:

```ts
// a service holding the record a middleware loaded with no associations
class CurrentOrganization extends Context.Service<
  CurrentOrganization,
  Model.RecordType.Strict<Organization>
>()("api/CurrentOrganization") {}

const organization = yield* CurrentOrganization;
const taxSettings = yield* organization.taxSettings; // Strict: lazy, yieldable

// a helper taking any Organization record, loaded or not
const taxSettingsOf = (organization: Model.RecordType<Organization>) =>
  Association.load(organization.taxSettings); // Effect<TaxSettings | undefined>
```

### Preloading after the fact: `record.include` and `SomeModel.include`

A record you already hold can load more. `record.include(spec)` returns a new
record with the receiver's branches plus the new ones, in one round trip, and
leaves the receiver as its type says. For a list, ask the model:

```ts
const record2 = await record.include({ children: true });

const loaded = await SomeModel.include(records, { children: true });
const kept = await SomeModel.include.keepColumns(records, { children: true });
```

`SomeModel.include(records, spec)` gives what `record.include(spec)` would
give for each record, in the same order, without a round trip per record. A
list that came from one query costs one statement. Records with different
loaded states, or from different adapters, cost one statement per group, and
no record gains a branch from another one's state. An empty list runs
nothing.

- The plain surface refetches each record's columns and drops query
  narrowing. `keepColumns` keeps each record's own column values and their
  narrowing, except the columns associations route on, which always follow
  the fetched row.
- The include type is read once, from the list's element type. A list that
  mixes loaded states is typed by the accepting form
  (`Model.RecordType<SomeModel>[]`).
- A record of another model, a record with no `id`, and a row that no longer
  exists are refused by name.
- `SomeModel.includes(spec)`, with an s, is the relation builder.

### Composing preload demands

The recommended pattern: **every function that consumes records carries its
preload spec with it** — `Preload.fn(spec, body)` bundles the two into
one value — and callers compose specs by reference; a caller never needs to
know what its callees demand, only *that* they demand:

```ts
// card.ts — owns its demand
export const card = Preload.fn(
  Preload.spec(User, { profile: {} }),
  (user) => ({ bio: user.profile?.bio ?? null }),
);

// page.ts — composes the callee's spec without knowing its contents
import { card } from "./card.js";

export const page = Preload.fn(
  Preload.spec(
    User,
    { paymentMethods: { charges: {} } },
    card.preloadSpec,
  ),
  (user) => ({
    card: card(user), // ✓ page's spec ⊇ card's — no extra plumbing
    totals: user.paymentMethods.map((m) => m.charges.length),
  }),
);

// route.ts — one query loads everything the whole tree demands
const user = (await User.includes(page.preloadSpec).first())!;
page(user);
```

`Preload.fn` types the body's record argument by the spec (so every call
site is checked against the demand) and attaches the spec to the function
as `.preloadSpec`. The unbundled form — a spec constant plus a plain
function taking `Preload.Resolved<typeof spec>` — works identically
when the extra flexibility is wanted. One placement rule: these values
live **beside** their model at module level (e.g. a `serializers/`
sibling), never as class members — a member initializer that names its own
class (`Preload.spec(User, ...)` inside `User`'s body) is a TS7022
inference cycle the compiler rejects, because validating the tree against
the model's associations resolves the class's members while they are still
being inferred.

Given several specs, `Preload.spec` **deep-merges** them — merging is
additive everywhere: overlapping branches merge their children (the query
still fetches each branch once), a plain entry absorbs a scoped one (the
full set serves every subset), and two *scoped* entries for the same
association **OR together** — the union loads once and serves both
components, exactly as if you had written `Model.or` yourself. Identical
branches dedupe, so diamond composition (two callees sharing a sub-spec) is
free. Merging is monotone, so a composed spec always satisfies every
component spec's demand. When a callee's spec changes, its callers' queries
pick the change up through composition; nothing else needs editing. The same
merge runs everywhere include trees combine: chained `.includes(...)` calls
and after-the-fact `record.include(...)` OR scoped branches the same way.

Include-tree keys are the association identifiers themselves — renaming an
association updates every `includes({...})` call and every `Preload.spec`
constant. (`satisfies Model.Includes<User>` on a bare literal still works and
rename-links the same way; `Preload.spec` supersedes it because it also
brands the spec with its model.) Demands can also be hand-written as type
literals (with the `Model.Scoped`/`Model.Or` type twins) via the two-argument
form `Preload.Resolved<typeof User, { ... }>`; those typecheck the same but
sit outside the rename group — after a rename they fail loudly at the demand
site rather than updating in place, one more reason the shared-spec idiom is
the recommended one.

### Aggregate preloads

Plural association handles carry the aggregate verbs — `count()`,
`sum(pick)`, `avg(pick)`, `min(pick)`, `max(pick)`, `pluck(pick, options)`
— with SQL's semantics (empty set: `count` 0, `pluck` an empty array,
everything else `null`). Unpreloaded they cost one
aggregate statement each; the classic N+1 (a count per row of a list) is
cured by demanding the aggregate in the include tree. A demand is written
**exactly like its access site** — the same scope chain, the same verb:

```ts
const users = await User.includes({
  paymentMethods: Preload.aggregate(PaymentMethod, (p) => [
    p.count(),
    p.cards().sum((pm) => pm.chargesCount),
  ]),
}).all();

users[0].paymentMethods.count().value;        // sync — typed only when served
await users[0].paymentMethods.count();        // same value, same expression
users[0].paymentMethods.cards()
  .sum((pm) => pm.chargesCount).value;        // the scoped demand
users[0].paymentMethods.busy().count();       // Promise<number> — stays lazy
```

Adapters batch each aggregate as a correlated scalar over the parent rows —
one round trip per demand, at any include depth, through associations
included (counts and sums are distinct-by-target by construction; join-row
fan-out cannot multiply them). A served demand types as
`Model.Aggregate.Loaded<T>` — `await` yields the bare value exactly like
the lazy path, and `.value` is the sync door that exists only when the type
can prove the demand was loaded. The proof is exact identity: verb, picked
column (by property name, so renames propagate), the chain's scope set, and
for `pluck` its `order` and `distinct`.
Loading the *records* serves every aggregate on that chain too — the fold
runs in memory over the loaded rows. `pluck` too: it orders text as the
database does (see "Text ordering"). A `pluck` that picks or orders by a
derived value still runs a query.

The builder is anchored to the target model (the callback is fully typed —
scope names, scope args, and picks all check against `PaymentMethod`), and
its grammar is the guarantee: scope calls chain, verbs terminate, so a
demand can't be misread as loading rows and an OR-scoped aggregate (which
no access chain could ever read back) is unwritable rather than refused.
`Model.scoped(expr, …)` correspondingly always means **rows** — scoping an
aggregate happens only inside its own chain.

To load records *and* aggregates for one association in a single literal,
the value takes an array — the inline spelling of what chained
`.includes(...)` calls merge (record branches OR together, aggregate
demands accumulate as a set; identical demands dedupe):

```ts
await User.includes({
  paymentMethods: [
    Model.scoped(PaymentMethod.scopes.cards, {}),  // rows: the cards
    Preload.aggregate(PaymentMethod, (p) =>
      p.byKind("bank").count(),                    // one number
    ),
  ],
}).first();
```

## Scopes are values, not method sugar

Unlike ActiveRecord — where a scope is a thin wrapper over a class method and
invisible at runtime — scopes here are enumerable data. Tag the ones that
outside tooling (say, a query-builder UI) should see:

```ts
.scope({
  recent: (q) => q.where({ ... }),   // plain, works the same, unlisted
  byEmail: Model.scope((q) => (email: string) => q.where({ email }), {
    meta: { title: "By email", expose: true },
  }),
})
```

```ts
Model.scopes(SomeModel);
// → [{ name: "byEmail", params: 1, meta: { title: "By email", expose: true } }, ...]
```

What goes in `meta` is entirely yours — the shape is whatever you declared as
`Registry["scopeMeta"]` (see [Registering the adapter
type](#registering-the-adapter-type)), and the ORM reads no key of it. The
one word it does speak beside `meta` is `narrows` (the result-type opt-in
above), which is why the options object is closed: a stray top-level key is a
compile error rather than data that silently goes nowhere.

Every model also exposes its scopes as referenceable values —
`SomeModel.scopes.byEmail` — used by scoped preloads and by any tooling that
wants a typed handle on a scope (`scopes` is a reserved static name). Tagging
changes nothing at the type level — `SomeModel.byEmail("a@b.c")` infers its
arguments from the scope definition either way.

### Scopes composing scopes: the block rule

A scope body can call other scopes on `q` — with one rule that is easy to
trip over, so it's worth stating precisely: **`q` carries the scopes of
*earlier* `.scope({...})` blocks, not the block being defined.** To build a
scope on top of another, put it in a later block:

```ts
class Order extends Model.define("Order", "orders", { ... })
  .scope({
    paid: Model.scope((q) => q.where({ state: "paid" }), { narrows: true }),
  })
  .scope({
    // typed: q has the previous block's scopes; narrowing flows through
    paidRecent: (q) => q.paid().where((o) => o.createdAt.gte(cutoff)),
  })
  .base() {}
```

Calling a *same-block* sibling is a type error — and it isn't an arbitrary
limitation to work around: TypeScript infers the block's type from the same
object literal the reference lives in, and every body is context-sensitive
(its `q` parameter is contextually typed), so no self-referential encoding
survives with precise types (`ThisType` resolves siblings to their loose
constraint — probed, recorded in the plan doc). At **runtime** the reference
would actually resolve — every relation gets all of the model's scopes,
whatever block declared them — which makes this the sharpest edge of the
define chain: a same-block call behind an `as any` runs fine and silently
forfeits typing and narrowing. Chain a block instead; the block order *is*
the dependency order, stated where the checker can verify it.

Composed scopes stay honest everywhere else: narrowing accumulates through
the chained call (`paidRecent` implies `paid`'s `narrows`), and for preload
serving each scope remains its own atomic identity — no subset relationship
is assumed between `paidRecent` and `paid` (correctly: the broader set was
never loaded).

## Writes

Every write is an `Orm.EffectPromise` like every read: `await` it, or
`yield*` it inside an Effect program and get typed failures. Records are
immutable values. `update` returns a new record built from the row the
database handed back, and the receiver stays what it was.

```ts
const user = await User.create({ email: "a@x.com", role: "admin" });
const renamed = await user.update({ email: "b@x.com" });   // a new record; `user` is unchanged
await renamed.delete();

await User.where({ role: "member" }).updateAll({ role: "admin" });   // a count, no hooks
await User.insertAll(rows, { onConflict: "skip" });                   // a count, rows already present skipped
```

A relation's equalities are the defaults of a `create` through it, so
`User.admins().create({ email })` fills `role: "admin"` and the type
makes `role` optional there. `create` takes one payload or an array (one
statement, the records back in order).

### Payloads

`Model.Values<User>` is what `create` takes and `Model.Changes<User>`
what `update` takes, both derived from the column block. A column is
required on create unless it is nullable, database-generated
(`Column.generated`), app-generated (`Column.generate`, which
`Column.createdAt` and `Column.updatedAt` are), or defaulted
(`Column.defaultTo`). Database-generated and `Column.immutable` columns
are absent from `Changes`. An unknown key, a wrong type and a mismatched
id tag are compile errors; a value that fails its column schema is
`Orm.ValidationFailed` in the error channel, with the issue's path.

Payload literals narrow the returned record (`create({ role: "admin" })`
reads `role: "admin"`), folded with what a before-hook's patch may still
change.

### Nested payloads

An association member is a key in the payload. A slot takes one of three
values, each with one meaning: a **record** of the target points the
association at that row (writing the key on whichever side holds it); a
**plain object** (or `Target.values({...})`, which a polymorphic member
needs to name its class) inserts the row first; `Target.changes({...})`
patches the row the member currently reaches, on `update` only.

```ts
const charge = await Charge.create({ amount: 7, paymentMethod: pm });            // charge.paymentMethod === pm
const user = await User.create({
  email: "n@x.com",
  role: "member",
  profile: { bio: "hello" },                                                      // inserted after the user, key injected
  paymentMethods: [{ kind: "card", status: "ok", chargesCount: 0 }, existingPm],  // inserts and records, the full set
});
user.profile.bio;            // loaded: the returned record is loaded as far as the payload built
await charge.update({ paymentMethod: PaymentMethod.changes({ status: "expired" }) });
```

Inline belongsTo members build first, then the row, then the has-side
members with the key injected, all in one transaction. A has-side record
is re-parented through its own update pipeline; one already pointing at
the receiver is not written. Either way the child comes back as a new
record carrying the parent as its loaded inverse (`user.profile.user` is
`user`'s row, never a lazy load), as does every child a write builds.
Plural slots exist on create only; `handle.create` appends later:

```ts
const card = await user.paymentMethods.ok().create({ kind: "card", chargesCount: 0 });  // user_id injected; `ok` declares `narrows`, so status is filled and optional
const profile = await user.profile.create({ bio: "new" });                                // an unloaded hasOne handle creates
await user.paymentMethods.cards().updateAll({ status: "expired" });                       // the bulk verbs route the same way (through handles too)
```

A required reference must be supplied exactly once, as the member or as
its key column, and the type says so by name.

### Generation and hooks

`Column.generate(make)` fills a column the payload leaves out, on create
and with `{ onUpdate: true }` on every update; `Column.createdAt` and
`Column.updatedAt` are the presets (over Effect's `Clock`, so
`TestClock` drives them). A generator that needs the rest of the row is
a chain step, `.generate({ slug: (draft) => slugify(draft.title) })`,
with `Model.generate(fn, options)` for the options form and a `q` that
can query the model with the scopes of earlier blocks.

Hooks are blocks on the chain, with free error and requirement types,
running inside the write's transaction; blocks run in chain order, and
a trait's block runs where its `.with` sits:

```ts
class Ticket extends Model.define("Ticket", "tickets", { ... })
  .hooks({
    beforeCreate: (draft) => draft.patch({ status: "pending" }),   // a patch wins over the payload
    beforeUpdate: (draft, { previous, changes }) => {
      if (previous.status === "closed" && changes.status === "open") return Effect.fail(new Reopened());
    },
    validate: (draft, { changes }) => ...,         // create and update alike
    afterCreate: (record, { tx }) => ...,          // the created record, over the transaction
    afterCommit: (record, { previous, changes }) => ...,  // after the commit, outside the transaction
  })
  .base() {}
```

Before-hooks receive the draft and return a patch, nothing, or an Effect
of either; after-hooks receive the written record. A failing hook rolls
the write back; `afterCommit` runs after the commit (the enclosing
transaction's, when the write joined one). Hooks reach the write's
terminal types: an Effect hook's failure shows up in `create`'s error
type. Promise hooks work too and contribute nothing to the types (a
rejection is a defect); inside them, write `Other.on(tx).create(...)` to
stay in the transaction. Bulk verbs never run hooks.

### Presence, upserts, errors

A belongsTo handle is present over a non-nullable key and `| undefined`
over a nullable one; `Association.hasOne.required(Profile, { inverse: (p) => p.user })` declares a
child that must exist (optional by default); the payload types follow
(a required member or key must be supplied, an optional one accepts
`null`). A required member that finds no row fails as decode drift.

```ts
await Account.upsert({ id: 1, email: "a@x.com", name: "A" });                             // conflict on the primary key
await Account.upsert({ email: "a@x.com", name: "A" }, { conflict: (c) => [c.email], update: (c) => [c.name] });
await Account.findOrCreateBy({ email: "a@x.com" }, { name: "A" });                        // select, insert-skip, select
```

Conflict targets are a dialect capability: Postgres and SQLite take one
(and default to the primary key), MySQL refuses it at the type level and
conflicts on any unique key. `update` picks which supplied columns the
conflict branch writes; `upsert` runs no hooks. The record it returns
narrows by the columns written on both branches (the target and the
update set); a supplied column outside them may be the existing row's
and reads as declared.

Core adds two errors: `Orm.ValidationFailed` (a payload failing its
schemas, or raised from `validate`) and `Orm.StaleRecord` (an `update` or
`delete` that affected no row, including a `Column.lockVersion`
mismatch, or a nested `changes` with nothing to reach). A write of more
than one statement, or with any hook, runs in a transaction: joined when
the adapter is one, opened otherwise, refused up front on an adapter
without `begin`.

## Traits

A trait is a reusable bundle of model behavior: the columns it requires,
associations, scopes, generators, hooks, methods and statics, with
parameters a host supplies at `.with`. It is declared with the same
chain as a model and applied by `.with`; everything it declares is
typed on the host like the host's own.

```ts
class SoftDelete extends Model.trait({ deletedAt: Column.Nullable(Column.Instant) })
  .scope({
    active: (q) => q.where({ deletedAt: null }),
    deleted: (q) => q.where((r) => r.deletedAt.isNotNull()),
  })
  .base() {
  isDeleted() {
    return this.deletedAt !== null;
  }
  restore() {
    return Model.record<SoftDelete>(this).update({ deletedAt: null });
  }
  static restoreAll() {
    return this.deleted().updateAll({ deletedAt: null });
  }
}

class Post extends Model.define("Post", "posts", {
  id: Column.Int32.pipe(Column.generated),
  title: Column.String,
  ...SoftDelete.columns,
})
  .with(SoftDelete)
  .base() {}

await Post.active().all();           // the trait's scope, on the host
const post = (await Post.find(1))!;
post.isDeleted();                     // the trait's method, on the record
await Post.restoreAll();              // the trait's static, over the host
```

A host declares every column the trait requires with the same
constructor (`...SoftDelete.columns` spreads them); a missing or drifted
column is a type error at `.with`. A trait's `.associations` step and
`.hooks` blocks apply like the host's own, in chain order. Parameters
are declared with `.params<P>(defaults)` and supplied by the host as
`.with(T, (host) => ({ ... }))`; the trait reads them as the trailing
argument of its scope, generator and hook bodies, or as `super.params`
in its body. Two traits naming one member, scope, static or generator
collide: `.with` returns a pending value whose
`.override((t) => [t.member, t.scopes.name])` lists what the later trait
wins, each override compiler-checked. A host scope or generator over a
trait's is marked `Model.scope(body, { override: true })` or
`Model.generate(fn, { override: true })`. A generator piped on a trait's
column (`Column.generate`) is stored on the column, so `...T.columns`
copies it into the host's column; it is not the trait's generator and
collides with nothing at `.with`. A column's generator is declared in one
place: a `.generate` entry for a column that pipes its own is refused. A trait composes others with
its own `.with`. The design record, with everything the build settled:
[docs/implemented/traits.md](docs/implemented/traits.md).

## Adapters

Configure one adapter per app (or bind one per chain with `.on(adapter)`)
and the same model code runs anywhere:

```ts
import { KyselyAdapter } from "@pretty-good/orm/adapters/kysely";

Orm.configure({ adapter: new KyselyAdapter(db) }); // server
// Orm.configure({ adapter: new HttpAdapter("/api/query") });   // browser, later
// Orm.configure({ adapter: new PGliteLiveAdapter(electric) }); // local-first, later
```

An adapter implements a small interface over the query IR —
`select` / `count` / `update` / `delete`, plus optional `subscribe` (live
queries) and `transaction` capabilities. Because the IR is plain JSON, an
HTTP adapter is just `POST`ing it; a wrapper adapter around an existing ORM
enables incremental adoption. The contract: execute every condition kind
you receive or **throw** — never skip one. An adapter that can't compile
uncorrelated subqueries inline composes the cure in instead of implementing
it: `plugins: [lowerUncorrelatedSubqueries()]` (from `@pretty-good/orm/lower-uncorrelated-subqueries`) mounts statement
middleware that core drives around every statement — the general seam
(`Adapter.Plugin`) for machinery shared across adapter families, from
client-side plans to tracing.

Scoping beyond the configured default is always **explicit** — no ambient
context, so the same code runs in the browser. A transaction is just a scoped
adapter, and a tenant is just an adapter instance:

```ts
await Orm.transaction(async (tx) => {
  const user = await User.on(tx).find(1);
  await Booking.on(tx).where({ userId: user.id }).updateAll({ ... });
});

User.on(tenants.get(tenantId)).where({ ... }); // multi-tenant
```

Records remember the adapter they were loaded through, so lazy loads and
`record.include` stay on the same tenant or transaction. A nested
`transaction` joins the current one (the Rails default): the callback runs
against the same scoped adapter, and completion is tied to the outermost
transaction.

`lock()` holds rows until the transaction ends (`SELECT ... FOR UPDATE`), so
nobody else changes them between your read and your write:

```ts
await Orm.transaction(async (tx) => {
  const account = (await Account.on(tx).lock().find(id))!;
  await account.update({ balance: account.balance - 10 });

  // a record you already have, loaded before or inside the transaction:
  // reads its row again, locked
  const fresh = await user.on(tx).lock();

  // a job queue: take ten rows nobody else holds
  const jobs = await Job.on(tx).where({ state: "ready" }).limit(10).lock({ skipLocked: true }).all();
});
```

- `record.on(tx)` is the same record over the transaction, with nothing loaded,
  so `user.on(tx).update(...)` runs inside it too. A record otherwise loads and
  writes over the adapter it was loaded with. In Effect code `user.lock()` alone
  finds the transaction it runs in; use the record it returns from there on.
- Options: `skipLocked: true` leaves out rows another transaction holds,
  `noWait: true` fails instead of waiting, and `mode` is `"update"` (the
  default), `"share"`, `"noKeyUpdate"` or `"keyShare"`.
- Only the rows the read returns are held, not those of an include. (MySQL also
  locks every index entry it scans to find them, so index the columns a locked
  read filters by.) Outside a
  transaction, and on verbs that return no rows (`count`, `sum`, `distinct`),
  `lock()` is refused.
- On SQLite the read runs without a lock: SQLite has no row locks and lets one
  transaction write at a time, so a competing write fails instead of being
  lost. Design record, with the limit of that:
  [docs/implemented/row-locking.md](docs/implemented/row-locking.md).

Work that must not happen unless the transaction commits (enqueueing a job,
sending a message) is queued on the transaction:

```ts
await Orm.transaction(async (tx) => {
  const record = await SomeModel.on(tx).create({ ... });
  tx.afterCommit((adapter) => enqueue(record.id));
});

// the Effect form reads the transaction from the ambient adapter
Orm.transaction(
  Effect.gen(function* () {
    const record = yield* SomeModel.create({ ... });
    yield* Orm.afterCommit(Effect.sync(() => enqueue(record.id)));
  }),
);
```

Queued entries run after the outermost commit, in the order they were queued
(the `afterCommit` hooks of the models written share the queue), and a
rollback discards them. Only the `tx` of a transaction has `afterCommit`. The
registered adapter does not.

- The callback receives the adapter the transaction was opened over, and the
  Effect form runs with that adapter as `Orm.Adapter`. Records from inside
  the transaction stay bound to it: read their columns freely, but load them
  again over that adapter before a lazy load or a write
  (`SomeModel.on(adapter).find(record.id)`).
- The callback may return a plain value or a promise. An effect given to
  `Orm.afterCommit` must handle its own failures (`Effect<A, never, R>`),
  like a finalizer. Wrap a promise-returning function in `Effect.promise`,
  not `Effect.sync`, so it is awaited.
- An entry that throws or rejects cannot undo the commit. It fails the
  transaction's own result after the fact, and the later entries still run.
- Outside a transaction both forms are refused and nothing runs. Run the
  work directly instead.

### Text ordering

Wherever the ORM orders or compares text in memory (the first row of a
`hasOne`, `min` and `max` over loaded rows, a scope with a range
condition served from a preload), it uses the database's comparison. The
adapter owns it:

- **Postgres**: the adapter reads the database's collation with one query
  before its first statement. `C`, `POSIX` and `C.UTF-8` are code-point
  order; a language collation (`en_US.UTF-8`, an ICU locale) is
  `Intl.Collator` for that language.
- **MySQL**: read the same way. The default, `utf8mb4_0900_ai_ci`, ignores
  case and accents, in order **and in equality**: `where({ email:
  "A@x.com" })` evaluated in memory finds `a@x.com`, as MySQL does.
- **SQLite**: `BINARY`, code-point order.

State it when the default is not right:

```ts
// for the whole adapter: a collation by the database's name, or a comparison
new KyselyAdapter(db, { dialect: "postgres", collation: "C" });

// for one column that has a collation of its own
title: Column.String.pipe(Column.collation("de-x-icu")),
slug: Column.String.pipe(Column.collation({ compare: (a, b) => … })),
```

`Column.collation` says what the database column has; it writes no DDL
and adds no `COLLATE` to a statement. Known limit: an operating-system
collation can order rare characters differently from `Intl.Collator`;
state the comparison for a column where that matters. Design record:
[docs/implemented/text-ordering.md](docs/implemented/text-ordering.md).

### Registering the adapter type

The `Adapter` interface is deliberately IR-shaped — but your app knows its
concrete adapter. Register that type once by declaration merging (the same
pattern as redux's `DefaultRootState`), and everything the library hands back
carries it, with no generics threading:

```ts
// once, in the app (e.g. next to Orm.configure)
declare module "@pretty-good/orm" {
  interface Registry {
    adapter: KyselyAdapter<Database>; // your kysely-codegen schema
  }
}
```

Now `Orm.adapter()` returns `KyselyAdapter<Database>` — its `db` is your fully
typed `Kysely<Database>` — and the `tx` inside `Orm.transaction` does too (the
transaction guard wraps only the query surface and prototype-delegates the
rest, so the concrete type is honest, not aspirational). `Orm.configure`
checks the promise where it is made: configuring an adapter that doesn't match
the registration is a type error. Unregistered, everything falls back to plain
`Adapter`.

Without a codegen schema, derive it from the list of models:

```ts
import { KyselyAdapter } from "@pretty-good/orm/adapters/kysely";

const models = [Organization, TaxSettings] as const;
interface Database extends KyselyAdapter.Database<typeof models, { int64: string }> {}
// a row, as Kysely spells it: Selectable<Database["organizations"]>

declare module "@pretty-good/orm" {
  interface Registry {
    adapter: KyselyAdapter<Database, "postgres">;
  }
}
```

**Write `interface ... extends`, not `type Database = ...`.** With the alias
the compiler reports a circularity (TS2456, TS2506 or TS7022, on the alias and on
models) as soon as a model has a scope written as an expression and an
association to a model that points back. Such a scope reads the registered
adapter while its own class is still being resolved; TypeScript resolves an
alias at that moment, and an interface's members only when they are read.

Each table is a Kysely table interface: each column under its stored name
(the name `Model.cols` qualifies), typed by its kind's wire form: text for
text, numeric, json and the temporal kinds, numbers for the integer and
float kinds, `boolean`, `number | bigint | string` for `int64`, and an array of
the element's form for an array column. `null` is added for a
`Column.Nullable` column, and Kysely's `Generated<T>` goes around a column the
database fills (`Column.generated`, `Column.defaultTo`), so a native insert may
leave it out. A column the app generates (`Column.generate`,
`Column.createdAt`) stays required there: its generator runs only through the
ORM. Name the forms your driver reads where they differ (node-postgres reads
`int8` as text). Models that share a table merge their columns into it.

`KyselyAdapter.Table<typeof Organization>` is one table, for an interface you
write yourself:

```ts
interface Database {
  organizations: KyselyAdapter.Table<typeof Organization, { int64: string }>;
  audit_log: { id: string; entry: string }; // a table with no model
}
```

With the default wire forms, or overrides the seam accepts (`int64` as
`string`), the derived schema passes the model ↔ schema seam: it is the
seam's own vocabulary, and the seam reads the `Selectable` row.

With a derived schema, a `Condition.native` predicate in a model's own `.scope`
that uses the expression builder must write its return type:
`(eb): Expression<SqlBool> => eb("role", "=", "a")` (both types are kysely's).
TypeScript would otherwise work the type out from the body, and so from the
columns of the model that is still being defined (TS2506). A raw SQL
predicate, ``(_eb, sql) => sql<SqlBool>`...` ``, needs nothing.

The same channel carries the shapes of your own metadata — the bags the ORM
attaches to scopes and columns and never reads a key of:

```ts
declare module "@pretty-good/orm" {
  interface Registry {
    scopeMeta: { title?: string; expose?: boolean };
    columnMeta: { label?: string; expose?: boolean };
  }
}
```

Declared, the definition site is checked (a typo is an unknown key) and
`Model.scopes(...)` / `Model.columns(...)` read back typed. Undeclared, both
bags stay open — metadata works from the start, just `unknown` on read. The
ORM ships no fields of its own here: what belongs in your query-builder UI or
admin screens is yours to name.

### Why forward the real builder

Most ORMs grow a query language of their own, and it always ends the same
way: the dialect covers most of SQL, the rest — window functions, CTEs,
`on conflict`, lateral joins — arrives years later or never, and the escape
hatch is a raw SQL string the types can't see. You adopted the ORM for its
models, and it quietly committed you to its opinion of every query you'll
ever write.

We'd rather not compete. Excellent typed query builders already exist, and
kysely in particular covers roughly all of SQL — reimplementing it behind a
narrower API would be strictly worse. This library is deliberately not a
query language; it exists for the layer builders don't do: model definitions
that infer and rename, associations, scopes as values, preloads where N+1 is
a type error. Where that layer ends, the ORM hands you the actual builder —
typed through the registry, anchored at your tables, and composable with
your scopes — rather than a wrapper that would forever trail it. Committing
to this ORM commits you to its models, not to its idea of SQL.

### Composing scopes into kysely queries

The ORM covers the common paths; kysely covers the rest. A relation's
`.filter` bridges them: it compiles the accumulated WHERE — scope calls,
`where` clauses — into an expression for a hand-written query, and
`Model.cols` supplies the column references, so the whole composition stays
in model space:

```ts
const { db } = Orm.adapter();

const rows = await db
  .selectFrom(User.table)
  .innerJoin(PaymentMethod.table, PaymentMethod.cols.userId, User.cols.id)
  .where(User.admins().filter)
  .where(PaymentMethod.byKind("card").filter)
  .select([User.cols.email, PaymentMethod.cols.status])
  .execute();
```

Zero raw strings: `PaymentMethod.cols.userId` evaluates to
`"payment_methods.user_id"` (typed as that literal, so kysely checks it like
any column string), but it is a *property access* — it autocompletes in model
space and co-renames with the column definition, where a hand-written
`"payment_methods.user_id"` would silently go stale. The scope's meaning
stays defined in one place — the model — and the SQL around it is
unconstrained. Filter columns come out qualified (`users.role`), so joins
never turn ambiguous, and the expression is typed against the registered
`Database`: composing a `User` filter into a query that doesn't have `users`
in scope is a type error (relations carry their table name as a type-level
literal). A filter is rows-only by design — includes, order, and limit on
the relation don't travel through it. (`adapter.filter(relation)` is the
same predicate when you're holding an adapter rather than a relation —
inside `Orm.transaction`, both forms work identically, since filters are
pure and execute nothing.)

When a query binds the table under another name — aliased joins, self-joins,
CTEs — the alias becomes the parameter: `Model.alias` produces the aliased
occurrence and `.filterAs` the matching predicate:

```ts
const card = PaymentMethod.alias("card");
const bank = PaymentMethod.alias("bank");
const combos = await db
  .selectFrom(card.from) // "payment_methods as card"
  .innerJoin(bank.from, bank.cols.userId, card.cols.userId)
  .where(PaymentMethod.byKind("card").filterAs("card"))
  .where(PaymentMethod.byKind("bank").filterAs("bank"))
  .select([card.cols.id, bank.cols.id])
  .execute();
```

A wrong alias — or the same alias bound to a *different* table — is a type
error. (Known boundary: a same-table alias whose projection is narrower than
the model row, e.g. a CTE selecting a subset of columns, is accepted by TS —
method bivariance on the builder callback; a filter condition touching an
unselected column then fails at SQL time, loudly.)

The model ↔ schema seam is verified at every filter site: each model column
must exist on the DB table (through a type-level twin of the snake_case
mapping, or under the name `Column.name` stated) with a compatible type (compared via kysely's `Selectable`, so
codegen wrappers like `Generated<...>` compare by their read type) — if the
model and your schema drift apart, the filter refuses to compile instead of
failing in SQL. The `.query` anchors don't carry this check (they hand you a
DB-space builder that kysely checks itself); the filter surfaces do, because
their conditions travel from model space.

### `Model.query`: the native surface, anchored at the model

For statements the portable API doesn't speak, every model exposes the
adapter's own builder API pre-anchored at its table. There is no
statement-neutral builder in SQL — the statement kind picks the entry point —
so the anchor forks by verb (an `UPDATE` is still a query; only the noun
`User.query` stays neutral):

```ts
await User.query.update.set({ role: "member" }).where("users.id", "=", 1).execute();
await User.query.insert.values({ ... }).execute();
await User.query.delete.where(...).execute();

const stats = await User.query.select
  .where(Orm.adapter().filter(User.admins()))  // ORM scope, native SQL around it
  .select((eb) => eb.fn.countAll().as("n"))
  .executeTakeFirst();
```

The shape is the adapter's, typed through the [Registry](#registering-the-adapter-type)
(unregistered, `Model.query` is an explanatory error type; an adapter without
a native surface — an HTTP adapter, say — refuses at runtime). Each access
mints a fresh single-use builder. Resolution is the configured default,
which means it is **ambient**: inside `Orm.transaction`, anchor off the
transaction instead, or the statement escapes it:

```ts
await Orm.transaction(async (tx) => {
  await tx.query(User).update.set({ ... }).where(...).execute();
});
```

`.query` also lives on **relations**, with the relation's WHERE pre-applied —
the way to drop to the native builder off a composed scope:

```ts
await User.admins().query.update.set({ role: "member" }).execute();

const emails = await PaymentMethod.byKind("card").ok().query.select
  .innerJoin("users", "users.id", "payment_methods.user_id")
  .select("users.email")
  .execute();
```

The scoped anchor has no `insert` (a row filter cannot scope one — use
`Model.query.insert`), and only the WHERE travels: includes, order, and limit
stay behind, exactly like `filter`. Columns come pre-qualified, so native
joins compose cleanly. And because it resolves the **relation's** adapter,
`User.on(tx).admins().query` stays inside the transaction — no ambient
footgun on this form.

**Association handles** carry the anchor too — the association's routing
(foreign key, or the polymorphic type filter of an `as`-declared side) plus
any chained scope calls, pre-applied:

```ts
const user = await User.find(1);

await user.paymentMethods.cards().query.update   // this user's cards only
  .set({ status: "expired" })
  .execute();

await note.author.query.select /* … */           // belongsTo: users.id = note.author_id
```

Handles anchor through the **record's own executor**, so a record loaded
inside a transaction anchors on that transaction automatically. A loaded
handle exposes the identical anchor (always fresh database builders — the
surface never flips with preload state). Polymorphic `belongsTo` members
have no single table to anchor and expose no `query`; pick a target first,
`note.subject.is(User).query`. On a loaded
singular handle, `.query` shadows a target column literally named `query` —
the same regime as `then`/`catch`/`finally`; the column stays reachable on
the awaited record.

### `Condition.native`: forwarded native predicates

`.query` replaces the whole statement; sometimes only one **condition** needs
the escape hatch, inside an otherwise portable query. `Condition.native` forwards
a predicate written against the registered adapter's own builder — the mirror
image of `relation.filter`, which exports model predicates *into* native
queries:

```ts
class Post extends Model.define("Post", "posts", { ... })
  .scope({
    byFts: (q) => (needle: string) =>
      q.where(Condition.native("posts", (_eb, sql) =>
        sql<SqlBool>`search_vector @@ plainto_tsquery(${needle})`)),
    controversial: (q) =>
      q.where(Condition.native("posts", (eb) =>
        eb("downvotes", ">", eb.ref("upvotes")))),
  })
  .base() { ... }

await Post.byFts("orm").limit(10).all();          // rides a portable query
await User.where((u) => Model.or(u.role.eq("admin"), someNative));
```

The callback's type comes from the adapter's `queryTypes` entry for the named
table — the kysely adapter hands it an expression builder plus its `sql`
template tag (interpolations become bound parameters). **Raw SQL is the
adapter's concept, not the IR's**: it enters through the adapter that can
host it, so it exists exactly when your database speaks SQL, and an app on a
different adapter never sees a dialect it can't run. The table is named
explicitly (a scope body cannot reference its own model class — the
definition chain precedes it) and checked twice: against the relation's table
at `where` by the types, and again at runtime where combinators have erased
the type-level link. Like `.query`, the callback lives in DB space
(snake_case), on the unchecked side of the model ↔ schema seam.

What a native predicate costs — it is **opaque** and **non-portable**, and
nothing pretends otherwise:

- Adapters that can't execute it refuse the whole query up front (the
  `nativeConditions` capability gates; FakeAdapter and any HTTP-style adapter
  don't declare it), before any round trip.
- The in-memory matcher reports it unsupported: preload serving of *derived*
  subsets quietly degrades to a lazy database query (never a crash, never an
  in-memory approximation), while **exact-match** scoped preloads still serve
  — they serve by scope identity, not by evaluation.

Anything used more than once should graduate to a **custom condition**.

### `Condition.custom`: named, portable custom conditions

A custom condition is a named predicate with its own args type — declared
once, usable anywhere a condition goes, and distributable as a package. The
declaration is the dialect-independent half and imports only the ORM:

```ts
export const withinRadius = Condition.custom("geo.withinRadius")<{
  lat: number; lng: number; km: number;
}>({
  matches: (row, { lat, lng, km }) =>
    haversine(row.lat, row.lng, lat, lng) <= km,
});

Store.where(withinRadius({ lat: 37.7, lng: -122.4, km: 5 }));
```

`matches` is the condition's in-memory semantics (three-valued, like every
matcher evaluator: `undefined` is SQL UNKNOWN; its `row` is in DB space).
It travels WITH the definition, so nothing registers anywhere: derived
preload serving, FakeAdapter tests, subset filtering all just work. Omit it
and the condition is opaque — derived serving degrades to a lazy query,
exactly like a native predicate.

The dialect-bound half — the compiler — mounts on the adapter as a
**plugin** carrying bindings (a package ships it as an adapter subpath,
e.g. `geo-conditions/kysely`):

```ts
const geo = {
  name: "geo-conditions",
  conditions: [
    KyselyAdapter.Condition.custom(withinRadius, ({ lat, lng, km }) => (eb, sql) =>
      sql<SqlBool>`earth_distance(ll_to_earth(${lat}, ${lng}),
                                  ll_to_earth(lat, lng)) < ${km * 1000}`),
  ],
};

new KyselyAdapter<Database>(db, { plugins: [geo] });
```

A binding is curried — args in, one of the adapter's **native predicates**
out (the same shape a `Condition.native` callback has): a custom condition
is a named, portable layer over the anonymous escape hatch. Bindings ride
the same `plugins` entry as statement middleware — one mount list for
everything an adapter composes in — and the whole adapter side is
inherited machinery: `KyselyAdapter extends Adapter.Base`, which owns the
`plugins` option (consumer plugins wrap outermost, around the
implementation's default set), mount-time collision refusal, and
resolution — an adapter author writes one `extends` clause and one static
line (`Adapter.Conditions.binder<ItsPredicate>()`) and gets identical
semantics.

On the wire the condition is plain JSON — `{ custom: "geo.withinRadius",
args: { … } }` — so it stays portable; in-process the value carries its
definition under a JSON-invisible symbol, which is how the matcher finds
`matches` and how adapters look bindings up by identity. An adapter without
a mounted binding refuses the condition loudly, and two different
definitions meeting under one wire name are refused at mount — prefix wire
names with your package name. Design record:
[docs/implemented/native-escape-hatch.md](docs/implemented/native-escape-hatch.md).

## Development notes

- The type-level plumbing obeys strict invariants (homomorphic mapped types,
  contextual intersections, no string keys, has-side-only inverses). They are
  easy to break silently — **read
  [docs/implemented/inverse-associations.md](docs/implemented/inverse-associations.md) before touching
  `src/model/`**, and run the rename regression checks, not just `tsc`.
- Core modules must never import a model (runtime import-cycle TDZ).
- Row locks between two connections need a Postgres server, which the suite
  does without. Run that test with a scratch database:
  `ORM_TEST_POSTGRES_URL=postgres://user@localhost/scratch pnpm test row-locking-postgres`.
- The test program registers the **kysely adapter as the reference
  implementation** (`tests/helpers/registry.ts` augments the Registry with
  `KyselyAdapter<TestDatabase>` program-wide), so type tests assert the real
  typed surface everywhere. Keep `TestDatabase` in sync with
  `tests/helpers/models.ts`. Runtime tests still *execute* against the
  recording FakeAdapter — `.on(adapter)` takes any adapter, and ambient
  configuration goes through `configureAdapter(...)`, the one deliberate
  opt-out of the configure-registry check. The negative spaces compile as
  their own tsc programs (`tests/registry/unregistered` — pre-registration
  error types; `tests/registry/fixture` — a narrow schema for absent-table
  gating and seam rejections).
- `pnpm test` runs everything: runtime unit tests against a recording fake
  adapter, matcher tests, type fixtures (positive and negative, via vitest's
  typecheck mode), the rename-regression lab (real language-service
  `findRenameLocations` over fixtures — the guardrail tsc can't provide),
  kysely + PGlite integration (in-process Postgres), and babel-transform
  fixtures. `pnpm typecheck` and `pnpm build` cover the rest.
- Plan, phase details, and as-built implementation notes:
  [docs/implementation-plan.md](docs/implementation-plan.md).
