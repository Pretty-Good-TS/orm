# Implementation plan

Status: **implemented — 2026-07-04** (all phases; see "As built" at the end
for the deviations discovered during implementation). Companion to
`docs/inverse-associations.md`, which records the type-level constraints this
plan must not violate.

## Goals

1. ActiveRecord-like ergonomics (already good — preserve).
2. Full IDE intelligence — rename, autocomplete, find-references — across
   columns, associations, scopes, and include sites (already verified for
   associations; extend to everything new).
3. **Type-enforced preloads**: associations are `Promise`s by default; a
   record's type only shows resolved associations for what was actually
   included, so a serializer can demand specific preloads in its signature and
   reject under-loaded records at compile time.
4. **Runtime scope registry** with a tagging API, so tools (e.g. a query-builder
   UI) can enumerate and describe scopes.
5. **Isomorphic**: runs in browser and server; queries anything through an
   adapter (kysely first; HTTP, ElectricSQL/PGlite live queries, ORM-wrappers
   later). Model graphs are code-splittable: a build transform rewrites
   association targets into dynamic imports.
6. The library **never executes queries** — it builds a serializable query
   description and hands it to an adapter.
7. Modularize: break `Model.ts` into namespaced modules before it grows.

## Non-negotiable constraints (carry into every phase)

From `docs/inverse-associations.md` — violating any of these silently breaks
rename propagation or reintroduces TS7022:

- All mapped types in model plumbing stay **homomorphic** (`[K in keyof X]`);
  `as` remaps only to *filter*.
- Object-literal arguments keep the **concrete contextual intersection**
  (`arg: I & Shape<M>`, never bare `I`).
- Names that should rename are **property accesses or object-literal keys**,
  never strings.
- Inverses stay **belongsTo-only**; the selector projection's keys stay
  unfiltered.
- `Model.ts` (and any core module) never imports a model — runtime TDZ cycle.

New constraint from goal 6: **the query IR must be plain JSON-serializable
data** — no functions, no class references — or the HTTP adapter is
impossible.

## Architecture

```
model definition (classes)          query building                execution
┌──────────────────────┐   ┌───────────────────────────┐   ┌─────────────────┐
│ Model.define(...)    │   │ Relation<Inst,Scopes,I,N> │   │ Adapter         │
│  .scope(...).base()  │──▶│  accumulates a Query IR   │──▶│  kysely / http /│
│ + association members│   │  (plain data, no exec)    │   │  live / wrapped │
└──────────────────────┘   └───────────────────────────┘   └─────────────────┘
        ▲                             │                            │
        │ reflection                  ▼                            ▼
┌──────────────────────┐   ┌───────────────────────────┐   ┌─────────────────┐
│ Schema registry      │   │ Query IR (JSON data):     │   │ rows → Schema   │
│ name/table/columns/  │   │ table, conditions, order, │   │ decode →        │
│ associations/scopes  │   │ limit, includes, ...      │   │ RecordType      │
└──────────────────────┘   └───────────────────────────┘   └─────────────────┘
```

The Relation is the only query builder; statics on the model class are thin
entry points that create a Relation. Terminal methods (`first`, `all`, `count`,
…) finalize the IR and pass it to the adapter; the adapter returns raw rows;
the library decodes them (effect `Schema`) and materializes records.

### Module layout

```
src/
  index.ts                 public surface (Model + Adapter types, no model imports)
  Model.ts                 thin façade: define(), re-exports of the pieces below
  model/
    Association.ts         hasMany/hasOne/belongsTo, InverseTag, InverseNames, InverseOf
    Record.ts              RecordType, Includes, Preloaded, record materialization
    Relation.ts            Relation type + runtime IR accumulation
    Scope.ts               scope types, ScopeParams, Model.scope() tagging, registry
    Define.ts              define() chain, base(), ModelStatics, ModelClass
    Column.ts              column helpers (Model.Number/String/... → effect Schema)
    Reflect.ts             runtime metadata: associations(M), scopes(M), columns(M)
  query/
    Query.ts               the IR types (Select/Update/Delete, Condition, IncludeNode)
    Adapter.ts             Adapter interface + capability flags
    Matcher.ts             in-memory Condition evaluation — configurable evaluator registry
                           (subset serving; live queries later)
  adapters/
    kysely.ts              subpath export "@repo/orm/adapters/kysely"
  babel.ts                 association code-splitting transform (subpath "@repo/orm/babel")
```

Rules: `model/*` may import `query/*`; nothing in `src/` outside
`src/models/` (the demo/fixture models) imports a model; `adapters/*` are
separate entry points so the frontend bundle never pulls kysely. `_usage.ts`
becomes type-level test fixtures (see Testing).

## Workstreams

### Phase 0 — Modularization (mechanical, no behavior change)

Split `Model.ts` per the layout above. `Model` remains the single public
namespace (`Model.define`, `Model.hasMany`, …) — the split is internal.
Exit criteria: tsc output identical (same 0 errors in our files), rename-lab
still passes on the three site kinds, `_usage.ts` unchanged.

Do this first so every later workstream lands in its final home instead of
inflating `Model.ts` further.

### Phase 1 — Query IR + Adapter interface

The IR (`query/Query.ts`), all plain data:

```ts
namespace Query {
  export type Select = {
    readonly type: "select";
    readonly model: string;            // model name, e.g. "User"
    readonly table: string;
    readonly conditions: readonly Condition[];
    readonly order: readonly { column: string; direction: "asc" | "desc" }[];
    readonly limit?: number;
    readonly offset?: number;
    readonly includes: readonly IncludeNode[];
  };
  export type Condition =
    | { readonly column: string; readonly op: Op; readonly value: unknown }
    | { readonly or: readonly Condition[] }
    | { readonly not: Condition };
  export type Op = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "in" | "like" | "isNull";
  export type IncludeNode = {
    readonly key: string;              // association member name
    readonly kind: "hasMany" | "hasOne" | "belongsTo";
    readonly table: string;
    readonly foreignKey: string;
    // Scoped preloads (Phase 3): the scope expression serializes into
    // conditions. Order/limit/offset are NOT preload concepts: ordering is
    // done in memory by the consumer (a scope's order clause doesn't apply
    // to preloads); per-parent limits would need window functions. `scope`
    // is the library's subset-identity key; adapters may ignore it.
    readonly scope: ScopeExpr | null;
    readonly conditions: readonly Condition[];
    readonly children: readonly IncludeNode[];
  };
  export type ScopeExpr =
    | { readonly name: string; readonly args: readonly unknown[] }
    | { readonly or: readonly ScopeExpr[] }
    | { readonly and: readonly ScopeExpr[] };
  export type Update = { readonly type: "update"; /* table, conditions, changes */ };
  export type Delete = { readonly type: "delete"; /* table, conditions */ };
}
```

The adapter (`query/Adapter.ts`):

```ts
interface Adapter {
  select(query: Query.Select): Promise<readonly Adapter.Row[]>;
  count(query: Query.Select): Promise<number>;
  update(query: Query.Update): Promise<number>;
  delete(query: Query.Delete): Promise<number>;
  /** Live queries (ElectricSQL/PGlite). Optional capability. */
  subscribe?(query: Query.Select, onRows: (rows: readonly Adapter.Row[]) => void): () => void;
  /** Transactions. Optional capability; `tx` is the same interface, scoped. */
  transaction?<T>(fn: (tx: Adapter) => Promise<T>): Promise<T>;
  /** Optional matcher overrides so in-memory evaluation matches this
      database's semantics (e.g. collation). See Matcher, Phase 3. */
  matcher?: Matcher.Extension;
}
```

Interface notes for the later adapters:

- **HTTP**: works because the IR is JSON — it just POSTs the IR. Nothing else
  needed now.
- **Live**: `subscribe` is the one extra capability; expose it only when the
  adapter has it (type-level feature-detection via an adapter generic later,
  not now).
- **ORM-wrapper**: needs declarative `includes` (yes) and plain-object rows
  (yes). No interface change needed.
- **Transactions & multi-tenancy**: both reduce to "everything is an
  adapter" — a tenant is an adapter instance the app constructs; a
  transaction is a scoped adapter handed out by `transaction`. The IR is
  untouched: it describes *what* to run, the executor decides *where*.
- Adapters receive **includes declaratively** and decide join vs. batched
  loads themselves; the library only fixes the returned row shape (nested vs
  flat+sidecar — the one open decision; resolve in Phase 2, start with
  nested).

`where` replaces the current placeholder predicate form. Two tiers, both
rename-safe:

```ts
// Criteria shorthand — AND of equalities. Object-literal keys against a
// homomorphic mapped type carry the mappedTypeOrigin link, so they rename.
User.where({ email: "a@b.c" })

// Expression builder for everything else — modeled on kysely's post-0.24
// design (expressions are self-contained VALUES; combinators are wrappers),
// which maps 1:1 onto the IR.
User.where((u) => u.age.gt(18))
User.where((u) => Model.or(u.email.like("%@a.com"), u.age.gt(65)))
```

Departures from kysely, both deliberate:

- **Column references are property accesses, not strings** (strings never
  rename). The callback parameter is a homomorphic column-ref projection
  (same mechanism as inverse selectors); operators are methods on the typed
  ref, giving per-column-type operator sets (`gt` on numbers/dates, `like` on
  strings, `isNull` when nullable) and avoiding kysely's huge callable-`eb`
  overload sets.
- **`Model.or(...)` is a variadic wrapper, never chainable** (kysely removed
  chainable `.orWhere()`: ambiguous grouping, where-state accumulating in the
  types — do not reintroduce it). The argument list is the explicit group;
  serializes to the n-ary `{ or: [...] }` node. Same for `Model.and`
  (variadic) and `Model.not` (unary). The same `Model.or`/`Model.and` also
  combine scope-reference expressions in preload specs (Phase 3): one rule in
  both domains. No circularity risk in the callback — its parameter covers
  the model's own heritage-clause columns, never sibling models.

Runtime: relation methods stop being stubs and accumulate the IR. Execution
routing (designed for multi-tenant and transactions):

- **Resolution order**: explicit `User.on(adapter)` (entry point returning a
  bound relation) > per-model override > library default
  (`Orm.configure({ adapter })`); resolved lazily at execution time so model
  modules stay import-order-safe. All scoping is explicit argument passing —
  never AsyncLocalStorage (not isomorphic).
- **Transactions**: `Orm.transaction(async (tx) => { ... })` — sugar over the
  default adapter's `transaction` capability — with chains routed through it
  explicitly: `User.on(tx).where(...)`. Adapters without the capability
  (HTTP) fail descriptively at runtime; type-level capability detection via
  an adapter generic can come later.
- **Records capture their executor**: lazy loads and `record.include` route
  through the adapter the record was loaded from — a tenant-A record never
  lazy-loads from tenant B; a tx-loaded record reads consistently inside its
  transaction. Lazy-loading through a *completed* transaction throws a
  descriptive error rather than silently escaping the tx — one more reason
  preloads are the default posture. (Revisitable.)

Model metadata needed by the IR (name, table, columns are currently *dropped*
by `defineChain`; associations only exist on instances): `model/Reflect.ts`
instantiates each class once, lazily, and caches
`{ name, table, columns, associations, scopes }` — safe because member
initializers only capture thunks. belongsTo gets a `foreignKey` convention
(`<memberName>Id` → snake-cased column) with an options override.

**Association targets & code splitting.** Authored associations are always
static — `() => Booking` with a normal import; there is no hand-written
dynamic-import form. Code splitting is delivered exclusively by a **babel
syntax transform** (build-time, shipped with the package — Phase 5) that
rewrites the thunk to a literal dynamic import (literal so bundlers see the
split point) and removes the now-runtime-unused static import:

```ts
// authored:
import Booking from "./Booking.js";
bookings = Model.hasMany(() => Booking);

// emitted by the transform:
bookings = Model.hasMany(() => import("./Booking.js").then((m) => m.default));
```

One authored form means the typed surface never changes: association
signatures stay sync-thunk-only, types never see a `Promise`, and the
inference/rename invariants carry zero new risk. The **runtime** must accept
what the transform emits: thunks may return
`Class | Promise<Class> | Promise<{ default: Class }>`;
`resolveTarget(thunk)` awaits and unwraps `.default`, memoized per
association.

- Every site that needs a target class is already async (terminal methods,
  awaited associations, `record.include`) — run a **resolve pass** that
  walks the include spec and awaits all needed targets in parallel before IR
  construction, so IR building itself stays synchronous.
- Payoff: importing a model no longer pulls the transitive model graph into
  the bundle; a route that never touches `Booking` never downloads it. Spec
  sites that reference `Booking.scopes` keep a real static import (they're
  about to consume its data); type-only demands use `import type`, which
  costs nothing at runtime.

Exit criteria: `User.where({...}).first()` produces a correct `Query.Select`
against a recording fake adapter; `User.on(other).first()` routes to the
explicit adapter over the default; a promise-thunk association (the
transform's output shape) resolves and queries identically to a static one;
type fixtures show column autocomplete and rename inside `where` literals.

### Phase 2 — Kysely adapter

`adapters/kysely.ts`: takes a `Kysely<DB>` instance, translates the IR.
Includes: implement as batched loads first (one query per include level,
`where in` on foreign keys — mirrors ActiveRecord's `preload`), joins later if
ever needed. Rows decoded through each model's effect `Schema` (this is where
`columns` finally does runtime work).

`transaction` implemented over kysely's own `transaction()` — the scoped
adapter wraps the transactional `Kysely` instance.

Test rig: kysely + PGlite dialect, in-process — this doubles as the
isomorphism proof (no Node-only APIs in core; the same test suite should run
under a browser-ish runtime eventually).

Exit criteria: round-trip integration tests — define models, insert via raw
kysely, query via the ORM, records decode with correct types; transaction
tests cover commit, rollback, `User.on(tx)` routing, and a tx-loaded record
refusing lazy loads after completion.

### Phase 3 — Typed preloads (the N+1 enforcement)

The core type change: `RecordType` gains an include-tree parameter.

```ts
// Homomorphic over Inst (invariant preserved); the conditional on K extends
// keyof I picks resolved vs lazy per member.
export type RecordType<Inst, I extends Includes<Inst> = {}> = {
  [K in keyof Inst]: Inst[K] extends { kind: "hasMany"; target: () => infer T extends Class }
    ? K extends keyof I
      ? RecordType<InstanceType<T>, NonNullable<I[K]>>[] &
          Promise<RecordType<InstanceType<T>, NonNullable<I[K]>>[]>
      : Promise<RecordType<InstanceType<T>>[]>
    : /* hasOne/belongsTo analogous, singular */ Inst[K];
} & { include: ...; };
```

Preloaded members are typed `Resolved & Promise<Resolved>`, not `Resolved`
alone. The intersection makes a more-preloaded record a *subtype* of a
less-preloaded one — a serializer demanding
`Preloaded<User, { customerProfiles: {} }>` must accept a record that also
loaded `paymentMethods`, which resolved-only types would reject — and lets
preload-agnostic code `await record.assoc` uniformly. Runtime must keep the
type honest: materialization attaches `then/catch/finally` to preloaded
values (thenable arrays/objects) — a bare array satisfies `await` but not an
explicit `.then()`.

Public surface:

```ts
// On the relation — the primary path; the adapter sees the include tree and
// avoids N+1 wholesale:
Relation<Inst, Scopes, I, N>.includes<I2 extends Includes<Inst>>(
  tree: I2 & Includes<Inst>            // intersection: rename invariant
): Relation<Inst, Scopes, I & I2, N>;
// terminal methods return Promise<RecordType<Inst, I>>

// On a record — after-the-fact, one adapter round trip; becomes async:
record.include<I2>(tree: I2 & Includes<Inst>): Promise<RecordType<Inst, I & I2>>;

// The serializer-facing alias:
export type Preloaded<M extends Class, I extends Includes<InstanceType<M>>> =
  RecordType<InstanceType<M>, I>;
```

Record-level `include` becomes async (today's synchronous version is a
type-level stub). Include-tree accumulation uses `I & I2` (intersection
deep-merges object trees adequately; revisit only on a real mismatch).

#### Scoped preloads (subset semantics)

Preloading through a scope marks **that scope's subset** as loaded — never
the bare association. Loadedness attaches to the exact access path that was
preloaded: a subset-loaded record does **not** satisfy
`Preloaded<User, { posts: {} }>` — a serializer that wants the subset demands
the subset.

The spec is **pure data — no callbacks anywhere in preloads**. Scopes are
referenced through a reserved `scopes` static on every model class (branded
ref objects, one per scope, homomorphic over the `.scope({...})` definition —
refs rename with the scope, and find-references on a scope surfaces its
preload sites). Refs compose into a small expression algebra:

- `Booking.scopes.upcoming` — a ref; apply args by calling it:
  `PaymentMethod.scopes.byKind("card")`.
- `Model.or(...)` / `Model.and(...)` — the same variadic combinators as in
  `where`, here over scope expressions (`not` is excluded). Their return
  types are the capitalized type twins `Model.Or<[...]>` / `Model.And<[...]>`,
  so a value spec's `typeof` is a valid demand.
- `Model.scoped(expr, children)` attaches a nested include tree to a scoped
  branch — at the type level it is `{ [Model.scoped]: Expr } & Children`. A
  bare expression is the shorthand when there are no children.

```ts
// One spec constant, shared by the query and the serializer demand:
const withBookings = {
  customerProfiles: {
    bookings: Model.scoped(
      Model.or(Booking.scopes.upcoming, Booking.scopes.overdue),
      { bookable: {} },
    ),
  },
};

const user = await User.includes(withBookings).first();

const profile = user.customerProfiles[0];
profile.bookings.upcoming();             // ✓ loaded — union, matcher-filtered
profile.bookings.overdue();              // ✓ loaded — same union
profile.bookings.upcoming()[0].bookable; // ✓ children came along
await profile.bookings;                  // still lazy — full set never loaded

function serializeUser(user: Model.Preloaded<typeof User, typeof withBookings>) {}
```

Mechanics:

- Association members become **lazy handles**: `Promise<fullSet>` (awaiting
  still queries the full set) intersected with a scope-call surface. A scope
  call returns `Promise<subset>` normally; when the preload can serve it
  (subset-match rule below), it returns the loaded subset instead.
- Scoped singular associations (`hasOne`/`belongsTo` through a scope) type as
  `| undefined` — a filter can make them absent, and the type says so.
- The include-tree branch records `{ expr, tree, narrow }`: the scope
  expression (ref names + args as literal types), nested include tree,
  narrowing overlay. **Scope identity is the scope's name**, carried by the
  branded ref — names are type-level identities; raw predicates are not.
- **Subset-match rule**: normalize the branch's expression to or-of-and-sets
  (DNF — mechanical over the combinator tuples). An access path — always a
  plain AND-chain of scope calls — is loaded iff **some or-branch's and-set
  is a subset of the requested set** (names + literal args); the requested
  chain's conditions are then evaluated in memory (matcher below). A
  full-set preload is the empty expression, so it serves every subset
  demand. Soundness: rows satisfying any or-branch are in the loaded union;
  requesting *fewer* scopes than a branch = a larger set than was loaded —
  correctly stays `Promise`.
- An or-composed preload fetches the **union in one query** (the IR `or` node
  is n-ary); every component access path is served from it by the matcher.
- Scope args participate via literal types (`byKind("card")` matches
  `byKind("card")`); a non-literal arg at the access site types as lazy —
  sound, it re-queries.
- `Preloaded<M, Tree>` demands are written in the **same tree language**.
  The recommended idiom is sharing the spec constant
  (`Preloaded<typeof User, typeof withBookings>`); hand-written demands use
  the type twins
  (`{ [Model.scoped]: Model.Or<[typeof Booking.scopes.upcoming, ...]>; bookable: {} }`).
  Association keys stay pure — scopes never appear as tree keys, so no
  collision rule is needed.
- Record-level `record.include({...})` accepts the same data spec.
- Runtime: the handle is a thenable proxy; the only thing materialized at
  load time is the branch's **union row set**, stored keyed by the branch's
  scope expression (structural arg equality); refs and combinator nodes are
  inert data serialized into the `IncludeNode`.
- Served access paths are **computed lazily on first use, then memoized** per
  requested chain (names + structural args) — don't precompute (the servable
  set is unbounded once scopes take args). Exact-match access returns the
  stored rows directly with no matcher involved, so even a scope with
  in-memory-unevaluable conditions serves its own exact path; derived paths
  matcher-filter the stored rows by the requested chain's *full* conditions
  (the subset check only guarantees containment). Memoization gives identity
  stability (`bookings.upcoming() === bookings.upcoming()`) and avoids
  repeated O(n) filtering.
- Scope calls return **sub-handles** accumulating the AND-chain, each
  independently served-or-lazy by the subset-match conditional. Served values
  are thenable arrays typed `Loaded & Promise<Loaded>` — the same
  intersection as plain preloads, for the same reasons.
- **In-memory matcher** (`query/Matcher.ts`): evaluates IR `Condition`s
  against already-loaded records to serve narrower demands from a broader
  preload. **Built as a configurable evaluator registry** — one evaluator per
  condition kind/op — so support for new condition kinds and semantics can be
  added without touching the core. Resolution layers, later wins:
  1. built-in defaults: the closed IR op set, Postgres-flavored semantics
     (case-sensitive `like`, etc.);
  2. the adapter's optional `matcher` extension — an adapter ships its
     database's semantics (e.g. case-insensitive `like` for MySQL), closing
     the collation-divergence gap between in-memory and SQL results;
  3. app-level `Orm.configure({ matcher: { ops: { ... } } })` for custom ops
     and future condition kinds (raw-SQL escape hatches, db functions).

  A condition kind with **no registered evaluator throws a descriptive
  runtime error naming the registration hook** — the types stay deliberately
  optimistic (evaluability is runtime data; per-scope declarations via
  `Model.scope` meta are a possible later addition). Increment-friendly:
  exact-match (no matcher) is a working first cut; subset-match lands with
  the matcher, which is also the seed of live-query support later.

What preload specs can express: **scope expressions + nesting, nothing
else.**

- **`where`: excluded.** A raw predicate has no type-level identity to
  re-state at the access site (criteria would need literal-preserving
  inference plus structural matching; expression-builder predicates could
  never participate). Filters that define preloadable subsets must be named
  scopes. A criteria-only `where` variant can come later if it earns its
  complexity.
- **`order`: excluded — ordering is not a preload concept.** Preloads carry
  no order guarantee: `IncludeNode` has no order field, and a scope's order
  clause is not applied when the scope is used in a preload (it still applies
  in normal relation use). Ordering never changes membership — consumers sort
  loaded arrays in memory.
- **Nesting: in**, via `Model.scoped(expr, children)`; children hang off the
  subset's element type.

Type-machinery notes: with no callbacks, the accumulated `I` *is* the literal
tree — refs and combinator nodes are inert branded data, so there is no
`Includes → Relation` type cycle, no contextual-callback inference, and
nothing anywhere near a heritage clause. The genuinely new type-level work is
DNF normalization of the expression tuples and the branch-subset check —
bounded, mechanical, and covered by fixtures.

Accepted limitation:

- **One scoped entry per association per relation chain** — a second scoped
  include of the same key is a type error, not a silent merge; the fix is
  composing the union in one entry (`Model.or(a, b)`), which is also the
  better query (one union fetch, every component path served by the matcher).

Verification for this phase is mostly **type fixtures**, positive and negative:

- serializer accepts exactly-preloaded and over-preloaded records;
- rejects an un-preloaded record and a shallow preload where deep was required
  (`{ customerProfiles: {} }` vs required `{ customerProfiles: { bookings: {} } }`);
- rename of an association co-updates `includes()` trees and `Preloaded<...>`
  literals (extend rename-lab);
- recursion depth: self-referential and cyclic include trees
  (`bookable → bookings → bookable → …`) still typecheck at the depths
  `_usage.ts` already exercises;
- scoped preloads: `profile.bookings.upcoming()` is loaded while bare
  `profile.bookings` stays `Promise`; an or-preload serves every component
  access path; a serializer demanding the full set (`{ bookings: {} }`)
  rejects a subset-loaded record; one demanding the scoped subset accepts
  it, and also accepts a full-set-loaded record (subset-match rule — served
  through the matcher); the shared-spec idiom
  (`Preloaded<typeof User, typeof spec>`) round-trips; scoped singulars
  include `| undefined`; a non-literal access arg types as lazy; a second
  scoped entry for the same key is a type error (compose with `Model.or`);
  renaming a scope co-updates its refs in preload specs (rename-lab).

Risk: `RecordType` becomes self-referentially generic; TS handles this via
deferred instantiation, but watch for instantiation-depth errors on deep trees
and for checker slowdown — keep the conditional per-member and lazy, never
pre-compute a resolved map (that would also break homomorphism).

#### Query narrowing (same phase — same Relation type surgery)

`Relation` gains a narrowing accumulator alongside the include tree:
`Relation<Inst, Scopes, I, N>`; each qualifying `where` returns
`Relation<..., N & N2>`. Sound because top-level `where` calls always AND and
`or` exists only inside wrappers: every top-level predicate is an invariant
of the result set, so narrowings compose by plain intersection (chainable
or-state is what made this intractable for kysely).

Rules:

- **Automatic narrowing only from the criteria shorthand** — equality, and
  `in` with literal values — and only where the column type is a union of
  literals. `where({ kind: "card" })` on `"card" | "bank"` narrows;
  `where({ email: "a@b.c" })` on `string` widens during inference and narrows
  nothing. That cutoff is also the soundness line: DB string equality
  (collations, case-insensitivity) doesn't match TS equality; literal-union
  columns do.
- **The expression builder never narrows automatically.**
  `.narrow<{ deletedAt: null }>()` is the explicit, subtype-checked escape
  hatch (kysely's `$narrowType` precedent) covering `isNotNull` and friends.
- **`Model.or` branches contribute nothing to `N`.** A union of branch
  narrowings would wreck the flat intersection accumulator (and the hovers).
- **Scopes are opaque by default; `narrows` opts a scope into narrowing** —
  otherwise an inline `where({ status: "open" })` would type better than the
  equivalent scope. Two forms:

  ```ts
  // Pass-through: callers get whatever the body infers. Convenient;
  // accepts that a body edit can change callers' types.
  open: Model.scope((q) => q.where({ status: "open" }), { narrows: true }),

  // Declared: an explicit contract, checked at the definition site — the
  // body must imply it (N_body extends N_decl; narrowing more than declared
  // is fine, less is an error). A body edit that stops implying it errors
  // at the scope; loosening the declaration is a visible breaking change.
  open: Model.scope((q) => q.where({ status: "open" }), {
    narrows: { status: "open" },
  }),
  ```

  Start with `true`, tighten to the declared shape once callers rely on the
  narrowing. Expression-builder bodies satisfy either form via `.narrow()`
  (one trust boundary). Mechanics: declared `narrows` keys are object-literal
  keys against the column map (contextual intersection — invariant #2), so
  they rename; the narrowing rides on the scope function as a symbol-keyed
  type member (like scope meta) so `ScopeParams` inference is untouched; the
  scope-call map returns `Relation<..., N_body>` for `true`,
  `Relation<..., N_decl>` for a declared shape, and the unnarrowed relation
  otherwise.
- **Result typing is a homomorphic overlay**, not a bare intersection —
  `{ [K in keyof Inst]: K extends keyof N ? Inst[K] & N[K] : Inst[K] }` —
  preserving the homomorphism invariant (rename) and keeping hovers readable.
- **Write paths ignore `N`.** `updateAll` (and any future assignment typing)
  accepts the full column types; the filter constrains reads, not writes.

Type fixtures for narrowing: `PaymentMethod.where({ kind: "card" })` records
type `kind` as `"card"` (downstream switch needs no re-check); a function
demanding `{ status: "open" }` records rejects an unfiltered relation's
records (the serializer story, applied to columns); a plain scope wrapping
that same `where` does **not** narrow its callers; `narrows: true` passes the
body's inferred narrowing through; a declared `narrows` shape the body doesn't
imply is an error at the definition (negative fixture).

### Phase 4 — Scope registry + tagging

Scopes are already real runtime values — `defineChain` has the map; this
phase exposes and enriches it.

Tagging API — a plain function stays valid; a tagged scope wraps it without
changing its type-level shape (so `ScopeParams` inference is untouched):

```ts
.scope({
  recent: (q) => q.where({ ... }),                       // plain, unlisted
  byEmail: Model.scope((q) => (email: string) => q.where({ email }), {
    title: "By email",
    description: "Filter to a single account",
    expose: true,                                        // visible to UIs
  }),
})
```

`Model.scope(fn, meta)` returns the function with metadata attached under a
symbol (type: `fn & { [scopeMeta]: Meta }` — an intersection, not a wrapper
object, so heritage inference and `ScopeParams` are unchanged). Meta is
open-ended (`title`, `description`, `expose`, plus a free-form extension slot)
— the query-builder UI will define what it needs; the ORM just carries it.
The same options object carries `narrows` (Phase 3); that one is type-bearing
— surfaced through the scope-call map — while the rest of meta stays
runtime-only.

Runtime enumeration: Phase 3 reserves the `scopes` static (branded refs for
preload specs — one documented reserved name on the class surface). The refs
are the registry's natural typed face — tagging meta rides on the ref — and
the `Model.scopes(User)` reflection helper enumerates the same objects for
data-driven tooling:

```ts
Model.scopes(User)
// → [{ name: "byEmail", params: 1, meta: { title, description, expose } },
//    { name: "recent",  params: 0, meta: undefined }]
```

Invoking a scope from data (the UI case — the name arrives as a runtime
string, e.g. from a saved query) needs no dedicated API: scope calls are real
statics, so `User[name](...args)` already works at runtime. The only guards
bare bracket access lacks are a cast (TS won't index a class type by
`string`; it lives at the JSON boundary) and a restriction to actual scopes
(unrestricted dispatch would let saved-query data invoke `"deleteAll"`) —
both collapse into a membership check against the `scopes` static:
`name in User.scopes`, then invoke.

Exit criteria: enumeration returns tagged metadata; tagged and plain scopes
are indistinguishable at the type level (rename + autocomplete on scope names
still work; scope calls still chain).

### Phase 5 — Packaging & isomorphism hardening

- Subpath exports: `"."` (core), `"./adapters/kysely"`, and `"./babel"` (the
  association code-splitting transform, Phase 1); core has zero Node-only
  imports (verify with a bundler check or `publint`/`arethetypeswrong`).
- `kysely` becomes an optional peer dependency.
- Decide the package's real name (currently `@repo/orm`).
- README kept current (written now, updated per phase).

## Testing & regression strategy

- **Type fixtures** (`src/_usage.ts` → `tests/types/*.ts`): positive fixtures
  compile; negative fixtures assert specific diagnostics (wrong-kind inverse,
  under-preloaded serializer arg, bad scope args). A tiny runner over
  `tsc --noEmit` per fixture, or `expect-type`-style assertions.
- **Rename regression**: promote the session rename-lab script
  (`findRenameLocations` driven programmatically) into `tests/rename/` and run
  it in CI over the three site kinds (declaration ↔ inverse selector ↔ include
  literal) plus, as phases land, `where` keys, scope names, and scope refs in
  preload specs. This is the guardrail for the invariants — tsc alone cannot
  catch rename breakage, and TS 7's native language service may change
  behavior.
- **Runtime**: unit tests for IR building against a recording fake adapter;
  matcher unit tests (each default op, registered custom
  evaluators/overrides winning per the resolution layers, and the descriptive
  error for unregistered condition kinds); integration tests via kysely +
  PGlite.
- **Transform**: fixture in/out tests for the babel plugin — association
  thunks rewritten to literal dynamic imports, the static import removed,
  non-association imports and other thunks untouched.

## Open decisions

- ~~Row shape returned by adapters for includes~~ — **decided: nested.**
  Rows come back with loaded associations under the IncludeNode's `key` (an
  array for hasMany, a row or null for singulars). Validated against real
  kysely/PGlite output in Phase 2; the batched-load implementation nests
  naturally and materialization consumes it recursively.

## Phase order and why

0 (modularize) unblocks everything and is pure motion. 1 (IR + adapter
interface) before 2 (kysely) so the interface is designed against four adapter
shapes but validated against one. 3 (typed preloads) after 1–2 because
`includes()` needs a real execution path to be honest, and its type work is
independent of adapter internals. 4 (scopes) is independent after 0 — can run
parallel to 2/3. 5 is finishing work.

## As built — deviations and additions discovered during implementation

Everything above landed as specified. Where reality pushed back:

- **Record-level loadedness is decided by a `serves` phantom, not the
  scope-call surface.** Relating two record types compares the handles'
  generic scope-call signatures with their args left *abstract*, so the
  `Served` conditional inside their return types can never settle — loadedness
  was invisible to demand checking. Each handle carries an optional
  contravariant phantom `(demand: D) => void` with `D = unknown` for a
  full-set load (serves every demand), `never` for unloaded (serves none),
  and for a scoped load the branch's **serving space**: its DNF encoded as a
  union of branch objects keyed by scope name. Plain assignability then
  computes the full subset-match rule — union membership is "every demanded
  or-branch finds a loaded or-branch", object width subtyping is "the loaded
  and-set ⊆ the demanded set" — so record-level `Preloaded` demands accept
  exactly what the runtime can serve (an `or(a, b)` load satisfies a
  `scoped(a)` demand; a deeper `and` demand is served by a contained branch).
  Args compare invariantly (`(x: A) => A`; non-literal args encode as `never`
  — that branch serves no record-level demand, matching the access-site
  rule), and a duplicated scope name in one and-set intersects to an
  unsatisfiable entry. Branch **children** ride in a second, covariant
  phantom (`RecordType<T, Children>`) — the contravariant parameter points
  the wrong way for them — so a demand's nested tree must actually be loaded:
  a full-set load without the demanded branch's children is rejected.
  Mismatches on either phantom fail fast — see the next point.
- **The typed scope-call chain depth is capped (at 8).** Chains accumulate a
  growing tuple, making the handle type space infinitely deep. A comparison
  that trips TypeScript's recursion limiter is *assumed true and cached*,
  which silently broke the subset-vs-full-set rule for later, unrelated
  checks (found via an order-dependent type-fixture failure). Finite types
  make every comparison decidable; the runtime supports longer chains.
- **hasOne surfaces are `| undefined` in every loadedness state.** A
  loaded-and-absent hasOne is `undefined`, and over-preloaded records must
  stay assignable to laxer demands, so the lazy handle types admit undefined
  too (a lazy handle is never actually undefined at runtime — conservative).
  belongsTo bare handles are never undefined.
- **Shared spec constants need `satisfies Model.Includes<M>`** — that is what
  links a free-floating literal's keys to the association declarations for
  rename (verified by the rename lab). Hand-written type-literal demands
  (`Model.Scoped`/`Model.Or`/`Model.And` type twins) typecheck identically
  but are not part of the rename group in TS 6; a stale demand key violates
  the `Includes` constraint, so the failure is loud, never silent.
- **`Model.Scoped<E, C>` is the hand-written twin of `Model.scoped(e, c)`** —
  a function value cannot also be a computed type key, so the planned
  `{ [Model.scoped]: Expr }` spelling became a named alias.
- **Includes-merge upgrade rule**: merging a plain (full-set) include over a
  scoped one for the same key keeps the full set and folds the scoped entry's
  children in (a full set serves every subset); scoped-over-scoped stays a
  type error and a descriptive runtime error.
- **Core no longer imports `src/utils/`** — the ORM defines its own `Class`
  type (`src/model/Class.ts`); `src/utils` is a vendored playground library
  excluded from the compile surface (tsconfig `include`/`exclude`).
- **kysely-pglite was dropped** (incompatible with kysely 0.29); the test rig
  uses a ~50-line local PGlite dialect (`tests/helpers/PGliteDialect.ts`) —
  kysely ships every Postgres piece except the driver.
- **`Orm` lives at `src/Orm.ts`** (configure / default adapter / guarded
  `transaction`), exported alongside `Model` from the package root. `kysely`
  and `@babel/core` are optional peer dependencies.

### Review fixes (adversarial multi-agent review, 2026-07-05)

A six-dimension review with per-finding adversarial verification confirmed 18
distinct defects; all are fixed, each with a regression test. The semantic
decisions they forced:

- **`IsLiteral` is non-distributive.** A union of literals (`"card" | "bank"`,
  `boolean`) is a dynamic value; the old distributive check typed
  same-union-on-both-sides scope args as served. Union-typed args now type as
  lazy everywhere, and **`Model.Preloaded` rejects demands containing
  non-literal scope args wholesale** (a `never`-poisoned demand entry would
  otherwise be accepted vacuously by any same-named source).
- **`record.include` merges monotonically.** The new spec merges with every
  branch already in the preload store (same `mergeIncludes` as the relation,
  same `NoRescope` type guard) and merged branches are refetched — the
  `I & I2` type contract means loadedness may only grow.
- **Scope calls shadow same-named Array/record members** on served handles —
  the surface must not flip with preload state. Scope-name lookup is
  own-property only (`Object.hasOwn`), unknown-target optimism excludes
  object-protocol names, and lazy handles fall through to `Object.prototype`
  (so `String(handle)`, `hasOwnProperty`, inspection behave).
- **Has-side foreign keys verify the inverse points back at the owner** —
  inverse member names alone are ambiguous across models; an unverifiable
  (code-split, still in flight) candidate is used only when it is the sole
  name match.
- **The matcher speaks SQL three-valued logic** (UNKNOWN = `undefined` from
  op evaluators; `not`/`and`/`or` propagate it), so served-from-preload and
  re-queried paths select identical rows — including `not(eq)` over NULLs and
  `in` lists containing NULL. One definition closes the remaining gap:
  **`eq`/`neq` with a null condition value mean IS (NOT) NULL** — the
  expression builder normalizes `.eq(null)` at build time and adapters compile
  it the same way.
- **Scope-arg equality and serving-memo keys use a stable structural
  serializer**, not `JSON.stringify` (which dropped undefined-valued keys and
  equated null with undefined).
- **Scope names colliding with built-in statics/relation methods or the
  thenable protocol are rejected** at the definition, type-level and runtime
  (`ReservedScopeName`).
- **Explicitly-undefined criteria values contribute no filter** (optional
  request params); `find(...ids)` with an empty spread resolves `[]` without
  querying.
- **`count()` honors `limit`/`offset`** — count the page, not the table
  (kysely uses a bounded subquery; `Select.limit` semantics documented for
  all adapters).
- **Nested transactions JOIN the current one** (the Rails default): the
  guarded tx always exposes `transaction`, hands the callback the same
  guarded adapter, and completion is tied to the OUTER transaction; the
  KyselyAdapter joins likewise when already transactional.
- **The babel transform fires only when the receiver is the ORM's own
  import** (`options.modules`, default `["@repo/orm"]`) — other libraries'
  `.hasMany(...)` calls are untouched. It also handles namespace-import
  targets (`() => Models.Booking`) and string-named exports (computed member
  access) instead of crashing.
- **Core isomorphism is now enforced by a test** that walks the import graph
  from `src/index.ts` (only `effect` may appear); the unused `@effect/schema`
  dependency was dropped.
