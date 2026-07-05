# @repo/orm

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

## Status

| Area | State |
|---|---|
| Model definition (columns, scopes, statics, methods) | ✅ working |
| Associations with type-encoded inverses, rename-safe | ✅ working ([design record](docs/inverse-associations.md)) |
| Query IR + adapter interface | ✅ working ([plan](docs/implementation-plan.md)) |
| Kysely adapter (PGlite-tested) | ✅ working |
| Typed preloads (`includes` / `Preloaded`), scoped preloads | ✅ working |
| Query narrowing from `where` | ✅ working |
| Scope registry + tagging | ✅ working |
| Association code splitting (babel transform) | ✅ working |
| HTTP / live / wrapper adapters | 🔭 later |

## Defining models

A model is a class whose heritage clause carries the definition chain and whose
members declare associations:

```ts
import Model from "@repo/orm";
import CustomerProfile from "./CustomerProfile.js";
import PaymentMethod from "./PaymentMethod.js";

export default class User extends Model.define("User", "users", {
  id: Model.Number,
  email: Model.String,
  passwordDigest: Model.String,
})
  .scope({ verified: (q) => q.where({ verified: true }) })
  .base() {
  customerProfiles = Model.hasMany(() => CustomerProfile);
  paymentMethods = Model.hasMany(() => PaymentMethod);

  // real `this`, statics and instance methods both:
  static findByEmail(email: string) {
    return this.where({ email }).first();
  }
}
```

Inverses are declared on the **belongsTo side**, as property selectors — not
strings — so they rename with the association and autocomplete as you type:

```ts
export default class CustomerProfile extends Model.define(
  "CustomerProfile",
  "customer_profiles",
  {}
).base() {
  user = Model.belongsTo(() => User, { inverse: (u) => u.customerProfiles });
  bookings = Model.hasMany(() => Booking);
}
```

Selecting a member that isn't a has-side association is an immediate type error
at the definition (`invalidInverse: "email"`). Mutual and chained references
across model files just work — no annotations, no registry file, no
`ReturnType` tricks. Why classes, and why belongsTo-only: see
[docs/inverse-associations.md](docs/inverse-associations.md).

Code splitting is **automatic**: you always write static imports, and a
build-time babel transform rewrites association targets into dynamic imports
— importing a model doesn't pull its whole association graph into the chunk.
Types, inverses, and preloads are unaffected; the target class loads when a
query actually needs it. The transform only touches calls on the ORM's own
`Model` import (configurable via the plugin's `{ modules }` option), so
same-named methods on other libraries are never rewritten.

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
// One spec constant, shared by the query and the serializer demand. The
// `satisfies` is what links the literal's keys to the association
// declarations for rename — always write it on shared spec constants.
const withBookings = {
  customerProfiles: {
    bookings: Model.scoped(
      Model.or(Booking.scopes.upcoming, Booking.scopes.overdue),
      { bookable: {} },
    ),
  },
} satisfies Model.Includes<User>;

const user = await User.includes(withBookings).first();

const profile = user.customerProfiles[0];
profile.bookings.upcoming(); // ✓ loaded — the union was fetched once
profile.bookings.overdue();  // ✓ loaded — filtered from the same union
await profile.bookings;      // still lazy — the full set was never loaded

function serializeUser(
  user: Model.Preloaded<typeof User, typeof withBookings>,
) { ... }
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
access sites, and a `Preloaded` demand containing one is rejected outright.

Preloads carry **no ordering guarantee** — ordering doesn't change which rows
a subset contains, and a loaded array can always be sorted in memory, so a
scope's `order` clause applies to normal queries but not to preloads.

The payoff is at function boundaries. `Model.Preloaded<M, Tree>` names "a
record with these associations loaded":

```ts
function serializeUser(
  user: Model.Preloaded<typeof User, { customerProfiles: { bookings: {} } }>
) { ... }

serializeUser(await User.first());
// ❌ type error: customerProfiles is Promise<...>, not loaded

serializeUser(await User.includes({ customerProfiles: { bookings: {} } }).first());
// ✓

serializeUser(
  await User.includes({ customerProfiles: { bookings: {} }, paymentMethods: {} }).first()
);
// ✓ over-preloading is fine — loaded members are subtypes of lazy ones
```

Preloaded members are typed `Loaded & Promise<Loaded>`, which is what makes
that last case work: code that demands less accepts records that loaded more,
and preload-agnostic code can still `await record.assoc` uniformly.

Include-tree keys are the association identifiers themselves — renaming an
association updates every `includes({...})` call and every shared spec
constant (that's the `satisfies Model.Includes<...>` idiom above). Demands can
also be hand-written as type literals (with the `Model.Scoped`/`Model.Or` type
twins); those typecheck the same but sit outside the rename group — after a
rename they fail loudly at the demand site rather than updating in place, one
more reason the shared-spec idiom is the recommended one.

## Scopes are values, not method sugar

Unlike ActiveRecord — where a scope is a thin wrapper over a class method and
invisible at runtime — scopes here are enumerable data. Tag the ones that
outside tooling (say, a query-builder UI) should see:

```ts
.scope({
  recent: (q) => q.where({ ... }),   // plain, works the same, unlisted
  byEmail: Model.scope((q) => (email: string) => q.where({ email }), {
    title: "By email",
    expose: true,
  }),
})
```

```ts
Model.scopes(User);
// → [{ name: "byEmail", params: 1, meta: { title: "By email", expose: true } }, ...]
```

Every model also exposes its scopes as referenceable values —
`User.scopes.byEmail` — used by scoped preloads and by any tooling that wants
a typed handle on a scope (`scopes` is a reserved static name). Tagging
changes nothing at the type level — `User.byEmail("a@b.c")` infers its
arguments from the scope definition either way.

## Adapters

Configure one adapter (per app, or per model) and the same model code runs
anywhere:

```ts
import { KyselyAdapter } from "@repo/orm/adapters/kysely";

Orm.configure({ adapter: new KyselyAdapter(db) }); // server
// Orm.configure({ adapter: new HttpAdapter("/api/query") });   // browser, later
// Orm.configure({ adapter: new PGliteLiveAdapter(electric) }); // local-first, later
```

An adapter implements a small interface over the query IR —
`select` / `count` / `update` / `delete`, plus optional `subscribe` (live
queries) and `transaction` capabilities. Because the IR is plain JSON, an
HTTP adapter is just `POST`ing it; a wrapper adapter around an existing ORM
enables incremental adoption.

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

## Development notes

- The type-level plumbing obeys strict invariants (homomorphic mapped types,
  contextual intersections, no string keys, belongsTo-only inverses). They are
  easy to break silently — **read
  [docs/inverse-associations.md](docs/inverse-associations.md) before touching
  `src/model/`**, and run the rename regression checks, not just `tsc`.
- Core modules must never import a model (runtime import-cycle TDZ).
- `pnpm test` runs everything: runtime unit tests against a recording fake
  adapter, matcher tests, type fixtures (positive and negative, via vitest's
  typecheck mode), the rename-regression lab (real language-service
  `findRenameLocations` over fixtures — the guardrail tsc can't provide),
  kysely + PGlite integration (in-process Postgres), and babel-transform
  fixtures. `pnpm typecheck` and `pnpm build` cover the rest.
- Plan, phase details, and as-built implementation notes:
  [docs/implementation-plan.md](docs/implementation-plan.md).
