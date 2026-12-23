# Implementation plan

Status: **implemented — 2026-07-04** (all phases; see "As built" at the end
for the deviations discovered during implementation). Companion to
`docs/implemented/inverse-associations.md`, which records the type-level constraints this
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

From `docs/implemented/inverse-associations.md` — violating any of these silently breaks
rename propagation or reintroduces TS7022:

- All mapped types in model plumbing stay **homomorphic** (`[K in keyof X]`);
  `as` remaps only to _filter_.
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
    kysely.ts              subpath export "@pretty-good/orm/adapters/kysely"
  babel.ts                 association code-splitting transform (subpath "@pretty-good/orm/babel")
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
    readonly model: string; // model name, e.g. "User"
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
  export type Op =
    | "eq"
    | "neq"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "in"
    | "like"
    | "isNull";
  export type IncludeNode = {
    readonly key: string; // association member name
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
  export type Update = {
    readonly type: "update" /* table, conditions, changes */;
  };
  export type Delete = { readonly type: "delete" /* table, conditions */ };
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
  subscribe?(
    query: Query.Select,
    onRows: (rows: readonly Adapter.Row[]) => void
  ): () => void;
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
  untouched: it describes _what_ to run, the executor decides _where_.
- Adapters receive **includes declaratively** and decide join vs. batched
  loads themselves; the library only fixes the returned row shape (nested vs
  flat+sidecar — the one open decision; resolve in Phase 2, start with
  nested).

`where` replaces the current placeholder predicate form. Two tiers, both
rename-safe:

```ts
// Criteria shorthand — AND of equalities. Object-literal keys against a
// homomorphic mapped type carry the mappedTypeOrigin link, so they rename.
User.where({ email: "a@b.c" });

// Expression builder for everything else — modeled on kysely's post-0.24
// design (expressions are self-contained VALUES; combinators are wrappers),
// which maps 1:1 onto the IR.
User.where((u) => u.age.gt(18));
User.where((u) => Model.or(u.email.like("%@a.com"), u.age.gt(65)));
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
  transaction. Lazy-loading through a _completed_ transaction throws a
  descriptive error rather than silently escaping the tx — one more reason
  preloads are the default posture. (Revisitable.)

Model metadata needed by the IR (name, table, columns are currently _dropped_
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
alone. The intersection makes a more-preloaded record a _subtype_ of a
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
      { bookable: {} }
    ),
  },
};

const user = await User.includes(withBookings).first();

const profile = user.customerProfiles[0];
profile.bookings.upcoming(); // ✓ loaded — union, matcher-filtered
profile.bookings.overdue(); // ✓ loaded — same union
profile.bookings.upcoming()[0].bookable; // ✓ children came along
await profile.bookings; // still lazy — full set never loaded

function serializeUser(
  user: Model.Preloaded<typeof User, typeof withBookings>
) {}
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
  requesting _fewer_ scopes than a branch = a larger set than was loaded —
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
  matcher-filter the stored rows by the requested chain's _full_ conditions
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

Type-machinery notes: with no callbacks, the accumulated `I` _is_ the literal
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

> **As built (revised 2026-07-29).** The example fields here were only ever
> examples, so core stopped shipping them: the options object is CLOSED around
> the one word core speaks (`narrows`), and the app's metadata rides a nested
> `meta` bag whose shape it declares once as `Registry["scopeMeta"]`
> (`Orm.ScopeMeta`, the same declaration-merge channel as the adapter and
> settings) — open when undeclared. `Model.scopes` correspondingly reports
> `{ name, params, narrows?, meta? }`, and columns gained the twin channel
> (`Column.meta({ ... })` / `Registry["columnMeta"]`, read back through
> `Column.info` — the renamed reader, since `Column.meta` is now the writer).

Runtime enumeration: Phase 3 reserves the `scopes` static (branded refs for
preload specs — one documented reserved name on the class surface). The refs
are the registry's natural typed face — tagging meta rides on the ref — and
the `Model.scopes(User)` reflection helper enumerates the same objects for
data-driven tooling:

```ts
Model.scopes(User);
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
- Decide the package's real name (currently `@pretty-good/orm`).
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
  generic scope-call signatures with their args left _abstract_, so the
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
  that trips TypeScript's recursion limiter is _assumed true and cached_,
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
  lazy everywhere, and **`Model.Preload.Resolved` rejects demands containing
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
  import** (`options.modules`, default `["@pretty-good/orm"]`) — other libraries'
  `.hasMany(...)` calls are untouched. It also handles namespace-import
  targets (`() => Models.Booking`) and string-named exports (computed member
  access) instead of crashing.
- **Core isomorphism is now enforced by a test** that walks the import graph
  from `src/index.ts` (only `effect` may appear); the unused `@effect/schema`
  dependency was dropped.

### Polymorphic associations (2026-07-05)

Rails-style polymorphic belongsTo plus `as`-declared has sides, designed
against the existing invariants (property-access names, plain-JSON IR,
serves-phantom loadedness).

*(Update 2026-10-13: the authored door is
`Association.belongsTo.polymorphic([User, PaymentMethod])`, the layout is
declared by the columns (`Column.PolymorphicRef` presets and the `columns`
spread), and the `layout`/`typeColumn`/`column` options are gone; see
docs/implemented/renamable-references.md. The paragraphs below are the
original design.)*

**Declaration.** `subject = Model.belongsTo([() => User, () => PaymentMethod])`
— an overload on `belongsTo` taking an ARRAY of thunks (descriptor kind
`"polymorphicBelongsTo"`). Targets are enumerated, never an open set: the
type level needs the union, the runtime needs the type-value → class mapping
without a global registry, and the babel transform rewrites each thunk in the
array independently (each target its own split point). Conventions: member
`subject` → columns `subject_type` (stores the target's MODEL NAME) and
`subject_id`; overrides `{ typeColumn, foreignKey }`. No `inverse` option —
the has side points here with `as`, so nothing resolves backwards, and the
one-hop selector-termination rule stays intact.

**Has side.** `notes = Model.hasMany(() => Note, { as: (n) => n.subject })` —
a property-access selector (rename/autocomplete like inverses) that must land
on a polymorphic belongsTo member (`PolymorphicNames` projection errors at
the definition otherwise; runtime throws lazily via `Reflect_.asMember`).
An `as` association stays single-target: FK = the poly member's id column,
plus a `subject_type = '<OwnerModel>'` filter that rides `conditions` in the
IR — scopes, scoped preloads, children, and matcher serving all work
unchanged. Two owners sharing an id stay separate by the type filter.

**IR.** `IncludeNode` is now a union; the polymorphic variant carries
`typeColumn`, the parent-side `foreignKey`, and `targets: [{type, model,
table}]` — still plain JSON. Adapters fan out one id-lookup per target table
over the parent rows whose type column names it (kysely + FakeAdapter).

**Types.** The member types as the UNION of its targets' record types.
The loaded handle distributes into a TOP-LEVEL union (`R<A> & Promise<All> &
ServesPhantom<unknown> | R<B> & ...`), not a union inside an intersection —
narrowing can only drop top-level constituents. Includes value for a poly
member is `PolymorphicIncludeValue` (only `{}` is assignable): scopes and
children are per-model, so branches load whole or not at all (also enforced
at runtime for dynamic specs). No scope-call surface on the handle.
(Superseded 2026-12-22: `Preload.is(Target, value)` gives one target its
children and scope, [polymorphic-narrowing.md](implemented/polymorphic-narrowing.md).)

**Narrowing.** `Model.is(record, User)` is the precise guard (user-defined
predicates filter unions by the SUBTYPE relation, which works). Plain
`instanceof` narrowing uses the class-DERIVATION relation, which structural
record types always fail — TS intersects on the true branch and cannot
shrink the else branch. A declared `[Symbol.hasInstance](v): v is
Column.Props<Columns>` on ModelStatics makes the true-branch intersection
offer the model's columns cleanly (the bare columns shape, because the
subtype filter also rejects method-ful record types — `RecordType<Props>`
as the predicate made narrowing worse, not better).

**Lazy loads** read `subject_type`/`subject_id` off the raw row; a null pair
resolves `undefined` without querying; an unknown type value throws naming
the declared targets. Preload materialization picks the row's class from the
parent row's type column the same way.

### Polymorphic storage layouts (2026-07-05)

The (type, id) reference supports three storage layouts, selected per member
(`Model.belongsTo([...], { layout, ... })`) or globally
(`Orm.configure({ polymorphic: { layout, delimiter } })`; member wins, then
global, then the two-column default). Options are a discriminated union —
column overrides must name the layout they belong to, so a member relying on
the global default can't silently pin a different one.

- **columns** (default): `<member>_type` + `<member>_id`; overrides
  `typeColumn`/`foreignKey`. Best plain-SQL ergonomics; the has-side type
  filter is an ordinary condition.
- **delimited**: one text column (default `<member>_ref`) holding
  `"User:1"`. Split on the FIRST delimiter (ids may contain it; type values
  are model names and never do); default delimiter ":" (globally
  configurable). Ids travel as TEXT — every consumer restores the native id
  type via the target's `idKind` (probed through the id column's schema and
  carried per target in the IR) before comparing, so FakeAdapter/matcher
  comparisons agree with Postgres' parameter coercion, and a numeric-id and
  string-id target can share a branch.
- **json**: one jsonb column holding `{"type": "User", "id": 1}` (string
  accepted too — plain `json` columns come back as text). Ids keep their
  JSON type. NEW IR DEFINITION: `eq`/`neq` with a plain-object value mean
  JSON SEMANTIC equality (key order canonicalizes, like jsonb `=`) — the
  matcher deep-compares, the kysely adapter serializes the object and lets
  Postgres infer the jsonb parameter type. Proven against PGlite with
  shuffled key order.

Plumbing: `Query.PolymorphicRef` (layout union) rides the polymorphic
IncludeNode as `ref`; has-side nodes through a SINGLE-COLUMN member carry
`via: { ref, type }` and adapters batch by whole computed refs
(`Polymorphic.refValue`), grouping through `Polymorphic.key` (sorted-key
canonical JSON) so json refs collide semantically. The two-column layout
keeps the original mechanics (plain FK + type condition) — no `via`.
`src/query/Polymorphic.ts` (exported from the index) is the single parser
all consumers share; malformed refs throw, absent refs are null.
`Reflect_.asRouting` resolves everything an `as` association needs
(join column, owner conditions, type condition or via) against the member's
layout at query time, so configuration applies without re-defining models.

### Direct target references (2026-07-05)

Association targets are authored as the CLASS, not a thunk:
`Model.hasMany(Booking)`, `Model.belongsTo([Post, Photo])`. Field
initializers evaluate at instantiation, which is lazy (first reflection), so
direct references are safe for mutual and same-file-forward topologies — TS
permits forward class references in field initializers, and the circular-TYPE
story is unchanged (both forms reference `typeof Booking`).

- Descriptors still store thunks (`normalizeTarget` wraps classes), so
  nothing downstream changed — `Association.Target`, RecordType, inverses,
  rename all untouched. Classes are told apart from the emitted arrows by
  `prototype` (arrows never have one).
- The TYPED surface accepts classes only. The one deferred form is the babel
  transform's emission (`() => import(...).then((m) => m.default)`) — a
  BUILD ARTIFACT, never hand-written; the runtime's `.default`
  namespace-unwrap was removed with that decision (revised 2026-07-05).
  Tests of the emitted shape use the `codeSplit` helper
  (tests/helpers/codeSplit.ts).
- The babel transform rewrites direct identifiers, namespace members
  (`Models.Booking`), and arrays of them into thunked dynamic imports;
  hand-written thunks are left alone (unsupported, not rewritten).
- The one direct-reference hazard — module-scope reflection inside a
  circular import dereferences a TDZ binding — is handled as an ERROR, not
  an interface: `Reflect_.of` catches the ReferenceError during instantiation
  and rethrows with "move the call out of module scope / break the cycle"
  guidance. No authored use case justified keeping thunks in the types.

### Composable preload specs (2026-07-05)

`Model.Preload.spec(User, ...specs)` — variadic, one or more trees/specs —
is the recommended way to build preload specs, and the composition
primitive. (The model is an explicit first argument, like
`Model.scopes(User)`: statics only see the derived class through
this-parameters on METHODS, and a nested namespace property cannot carry
one — probed and confirmed.) The pattern is "every record-consuming
function exports its spec next to it; callers compose specs by REFERENCE",
so a caller never knows its callees' demands — only that they have them.

- One spec: validates the tree (same contextual `I & Includes<Inst>`
  intersection as `includes`, so keys rename — asserted in the rename lab)
  and brands it with the model via a phantom key (`Record_.specKey`,
  optional, value-less at runtime).
- Several specs: DEEP-MERGE through the same `mergeIncludes` the relation
  chain uses — children of overlapping branches merge, plain absorbs scoped
  (folding the scoped entry's children), and (revised 2026-07-05, see the
  "Additive merge" section below) scoped-over-scoped ORs together.
- `Model.Preload.Resolved<typeof spec>` (one arg) derives model + tree from the
  branded spec; the two-arg `Preload.Resolved<typeof User, {...}>` stays for
  hand-written demands. Misuse (class without spec, unbranded literal)
  resolves to explanatory error-object types.
- The brand's ONE machinery touch: `SpecArgsLiteral` maps every key of a
  spec, so it skips `specKey` explicitly; everything else ignores the
  phantom structurally (mergeIncludes sees no runtime property, RecordType
  only looks up association keys).

### Additive merge + truly variadic spec (2026-07-05, revising the above)

Merging is now ADDITIVE EVERYWHERE — the "one scoped entry per association"
rule (`NoRescope`, both the type and the runtime throw) is GONE. Two scoped
entries for one association OR together: the union loads once and serves
both components, the same set semantics as an authored `Model.or`; children
of the two branches merge; identical branch expressions dedupe
(`Scope.exprEqual`, stable serialization), so diamond composition — two
callees sharing a sub-spec — stays a single branch. This applies uniformly
wherever include trees combine: `Preload.spec`, chained `.includes()`, and
`record.include` (whose old re-scope restriction this deletes; the merge is
still monotone — an or-union is a superset of each component).

- The merge's TYPE is now computed, not an intersection: `MergeIncludes<A, B>`
  (Record.ts) is the type-level twin of runtime `mergeIncludes` — same three
  cases, same left-fold order, same dedupe (mutual-extends check). An
  intersection of two expr brands would corrupt the DNF machinery; the
  computed `or` node feeds `DNF`/`ServesSpace` exactly like an authored
  `Model.or`, so component demands are served by the existing or-load
  machinery, no new assignability rules. `MergeIncludes` is deliberately
  NON-homomorphic (`keyof A | keyof B`) — allowed because it only types
  DERIVED positions (merge results); authored literals keep their contextual
  intersections, and the rename lab still passes.
- `Preload.spec` is now truly variadic: one signature, `Specs` inferred as a
  tuple through a mapped rest parameter
  (`{ [K in keyof Specs]: Specs[K] & Includes<Inst> }` — the per-element
  intersection keeps contextual typing + rename), return
  `Spec<M, MergeAll<Specs>>` where `MergeAll` left-folds `MergeIncludes`
  to mirror the runtime reduce. No arity overloads, no pairwise validation —
  with or-merge there is nothing left to reject.
- Serving nuance: a branch or-merged from two sources serves each component
  via the subset-match rule (matcher-filtered), not the exact-match fast
  path — same behavior as an authored or-expression; scopes with in-memory-
  unevaluable conditions keep their existing limitation there.

## Adapter registry + kysely composition (2026-07-05)

The adapter boundary stays IR-shaped, but the app can now REGISTER its
concrete adapter type once — the redux-`DefaultRootState` pattern — and every
adapter the library hands back carries it:

```ts
declare module "@pretty-good/orm" {
  interface Registry {
    adapter: KyselyAdapter<Database>;
  }
}
```

- `Registry` is a TOP-LEVEL empty interface exported from the entry (declared
  in Orm.ts, re-exported by index.ts; tsdown rolls it into index.d.mts, so
  consumers augment `"@pretty-good/orm"` directly). Deliberately NOT a namespace
  member: interface merging through a re-export is the battle-tested shape
  (vue-router's RouteMeta, TanStack's Register); namespace-in-augmentation is
  not. Verified empirically by tests/registry/fixture.
- `Orm.DefaultAdapter` = the registered type, else `Adapter`; registering a
  non-Adapter resolves to an explanatory error-object type, not a silent
  fallback. It types `Configuration.adapter` (the promise is CHECKED where it
  is made — configuring an adapter that doesn't match the registration
  errors), `Orm.adapter()`, and `Orm.transaction`'s `tx`.
- The transaction guard now PROTOTYPE-DELEGATES to the inner adapter
  (`Object.create(inner)` + own-property overrides for
  select/count/update/delete/subscribe/transaction): the completion check
  wraps only the Adapter query surface; adapter-specific members (`db`,
  `filter`) ride through, which is what makes `tx: DefaultAdapter` honest.
  Direct escape hatches (`tx.db.updateTable(...)`) bypass the completion
  check by construction — documented, not fought. The explicit `matcher`
  copy is gone (rides the prototype chain; nothing reads `adapter.matcher`
  via own-property checks).
- The augmentation merges PROGRAM-WIDE, so our own suite would break under it
  (runtime tests configure FakeAdapters). tests/registry/fixture is its own
  tsc program (root tsconfig excludes it; its tsconfig overrides the
  inherited `exclude`, which would otherwise empty it — inherited
  include/exclude paths resolve relative to the DECLARING config) compiled by
  tests/registry/registry.test.ts shelling `tsc -p`. tsc fails on unused
  `@ts-expect-error`, so the fixture's negative assertions cannot pass
  vacuously.

Composing a scope into a hand-written kysely query:

- `KyselyAdapter<DB = any>` is generic over the kysely schema with a PUBLIC
  `readonly db: Kysely<DB>`; internal IR plumbing goes through a private
  `raw` getter (`Kysely<any>`) because the IR speaks dynamic strings.
- `adapter.filter(relation)` compiles the relation's accumulated conditions
  (scope calls + wheres) into `(eb: ExpressionBuilder<DB, Table & keyof DB>)
=> Expression<SqlBool>` for `.where(...)`. Columns are QUALIFIED with the
  model's table (composed filters run in queries where other tables are
  joined; unqualified `id` would be ambiguous — integration-tested against
  PG). Empty conditions compile to kysely's `eb.and([])` ≡ TRUE. Includes /
  order / limit / offset deliberately do not travel — a filter is rows-only.
- Relations now carry their TABLE NAME as a type-level literal: `Relation`
  gained a 5th param `T extends string = string` living in the `relTypes`
  phantom (`{ inst; i; n; table }` — key-projection machinery in Scope.ts is
  unaffected by added keys), threaded from `ModelStatics<_, Table, _, _>`
  entry points and `Define.scope`'s `Scope.Def`. `TableOf<R>` (Relation.ts)
  extracts it: `string` in generic contexts (filter degrades to loose),
  `never` for non-relations (filter rejects with an error-object type).
  ASSIGNABILITY FACT (lab-tested in tests/types/kysely-compose.test-d.ts):
  kysely's `ExpressionBuilder<DB, TB>` with MORE tables in scope is
  assignable to a callback parameter typed with FEWER — so a filter typed
  against its own table plugs into any query that has the table joined in,
  and errors where it isn't.
- `stateOf(relation)` (Relation.ts) is the package-internal reader adapters
  use to reach a relation's built-up State; it is not re-exported from the
  entry — the IR, not the accessor, is the public contract.

## Model.query: the native surface on models (2026-07-05)

`User.query` surfaces the REGISTERED adapter's own builder API anchored at
the model's table — the escape hatch for statements the IR doesn't speak.
Named `query` (an UPDATE is an "update query"; objection.js's
`Model.query()` covers writes the same way); the statement kind forks BELOW
the neutral noun because SQL has no statement-neutral builder:
`User.query.select / .insert / .update / .delete` (for kysely: exactly
`db.selectFrom(t)` / `insertInto` / `updateTable` / `deleteFrom`, fresh
single-use builder per access — getters, not methods).

- Core stays adapter-agnostic: `Adapter` gained the optional capability
  `query?(table: string): unknown` plus `Adapter.queryTypes` — a REAL
  exported symbol (not `declare const`: a phantom-only symbol referenced in
  a class computed key risks unelided imports/defineProperty crashes) that
  adapters use as a phantom `declare` field carrying their per-table API
  map: `declare readonly [Adapter.queryTypes]?: { [T in tables]: Api<T> }`.
  `Adapter` is now a VALUE export from the entry (adapter authors need the
  symbol).
- `Adapter.QueryOf<A, Table>` projects that map. PROBED FACTS: (1)
  conditional `infer` does NOT instantiate a generic method signature
  (`A extends { query(table: "users"): infer R }` → never for a generic
  `query<T>` — the phantom-map pattern is REQUIRED, not a style choice);
  (2) the bare `Adapter` interface fails the all-optional phantom pattern
  by the WEAK-TYPE rule, taking the conditional's FALSE branch — so the
  unregistered fallback must live on BOTH tail branches (it resolves to an
  explanatory "register your adapter" error-object type, not `never`).
- `ModelStatics.query: Adapter.QueryOf<Orm.DefaultAdapter, Table>`; runtime
  is a static GETTER (defineProperty in base()) resolving per access —
  per-model override, then `Orm.adapter()` — and throwing descriptively
  when the adapter lacks the capability. `query` joined the reserved scope
  names. Define.ts now imports Orm at runtime (no cycle: Orm imports only
  query/ types).
- AMBIENT-RESOLUTION FOOTGUN: `User.query` inside `Orm.transaction` would
  escape the transaction. The scoped form is `tx.query(User)` — the kysely
  adapter's `query` accepts a table name OR a model class (statics carry
  `table`), and the guard's prototype delegation passes it through. Like
  `tx.db`, native statements bypass the completion check by construction.
  Integration-tested by rolling back a `tx.query(User).update` (proof it
  ran on the tx connection).
- Typed assertions live in tests/registry/fixture (the augmented program);
  the main program pins the UNREGISTERED shape (error type) and the
  `adapter.query(...)` direct form, which types via ordinary call-site
  inference (generics work fine when actually called).

## Filter seam verification (2026-07-05)

`filter`'s one unchecked seam — model column names/types vs the kysely
schema — is now verified at the composition site. `FilterArg`'s table-ok
branch became `ColumnsMatch<DB, R>`:

- Every model column (via `ColumnValues<InstOf<R>>` — the association-free
  projection; `InstOf` joins `TableOf` as a phantom reader in Relation.ts)
  must exist in `Selectable<DB[Table]>` under its snake_cased name, with the
  model's type assignable to the schema's. Missing names and mismatched
  types resolve to DISTINCT explanatory error types (mismatches carry
  `{model, db}` pairs).
- `Reflect_.SnakeCase<S>` is the TYPE-LEVEL TWIN of the runtime `snakeCase`,
  declared next to it. The two regex passes are mirrored exactly: pass 1
  (`[a-z0-9][A-Z]`) inserts before an upper after lower/digit; pass 2
  (`[A-Z][A-Z][a-z]`) is the acronym boundary — and its lookahead is a
  lower LETTER only ("ABC1" → "abc1", NOT "ab_c1" — an alnum lookahead is
  the tempting wrong reading). The same pinned cases are asserted at the
  type level (kysely-compose.test-d.ts) and at runtime (smoke.test.ts) so
  the twins cannot drift silently.
- Comparison is against kysely's `Selectable` projection, so codegen
  wrappers (`Generated<number>`, `ColumnType<Date, ...>`) compare by their
  READ type. Direction: model ⊆ schema — models declaring fewer columns
  than the table has stay fine; a model column the schema lacks, or typed
  wider than the schema (model `string|null` vs db `string`), is drift and
  errors. KNOWN LIMIT: if a JSON column type ever lands on models, a typed
  object vs codegen's `JsonValue` may false-positive (no implicit index
  signature on interfaces) — revisit the mismatch rule then.
- Untyped adapters (`DB = any`) and generic-context relations (table =
  `string`) stay permissive via the existing short-circuits.

### SnakeCase now sourced from utils/Case (2026-07-05, revising the above)

The hand-rolled regex-mirror `SnakeCase` is GONE, replaced by the
camel→words→snake pipeline from the vendored `src/utils/Case.mts`
(`FromCamel` → `ToSnake`), per user direction. The extract is VERBATIM
(plus `UString.AfterPrefix`), copied into Reflect.ts rather than imported:
the utils graph is not importable — its modules import each other with
`.mts` extensions (needs `allowImportingTsExtensions`, which our emit
setup can't take), it has unmet deps (`record-tuple`), and `UString`
carries a `declare global` String augmentation that would leak
program-wide. If Case.mts changes, re-sync the extract (marked with
begin/end comments).

- The pinned twin cases all agree between Case's types and the runtime
  regexes ("a1B" → "a1_b", "ABC1" → "abc1", "HTTPServer" →
  "http_server").
- KNOWN residual divergence (exotic): a single upper + digits + lower
  ("planB2x") — runtime regexes give "plan_b2x", Case's word split gives
  "plan_b_2x". Such a model would false-positive the seam check (loudly,
  at compile time). Also noted: Case.mts's OWN runtime splitter disagrees
  with its types on "a1B" ("a_1b" vs "a1_b"), so switching our runtime to
  Case wholesale would not have closed the gap either.
- `SnakeCase<S>` needs an `infer Words extends string[]` indirection —
  checking `FromCamel<S>` against ToSnake's tuple constraint while S is
  generic trips TS2321 (excessive stack depth).

### Case import attempted via tsdown; extract restored + pinned (2026-07-05)

Since NOTHING tsc-emits (typecheck and vitest run `--noEmit`; the build is
tsdown = rolldown/oxc), `allowImportingTsExtensions` is legal and the
direct `import type Case from "../utils/Case.mts"` DOES typecheck once the
vendor gaps are filled (record-tuple installed as a devDep; the missing
`src/utils/global/polyfills/RegExp.escape.ts` recreated — TS's lib.es2025
declares RegExp.escape, the file supplies the runtime fallback). The build
even succeeds — BUT inspection of dist killed it: rolldown-plugin-dts
inlines imported modules WHOLE, including UString/UObject's
`declare global` blocks, so the published .d.mts would rewrite
String.split and Object.keys/values/entries/assign for every consumer.
SnakeCase sits on the public type surface (FilterArg), so its definition
chain ships — there is no way to import Case types without shipping the
globals under this pipeline.

Resolution: the verbatim extract stays in Reflect.ts (dist verified free
of `declare global`), and tests/case-pin is an ISOLATED tsc program (the
registry-fixture pattern; root tsconfig excludes it, its tsconfig turns on
allowImportingTsExtensions + types:["node"] and clears the inherited
exclude) that imports the REAL Case.mts and equates it with the extract
pointwise over a branch-covering corpus — the pointwise mapped type names
the diverging case in the error. Drift in Case.mts now fails CI instead of
relying on a re-sync comment.

Kept from the attempt: record-tuple devDep + the polyfill file (the pin
program compiles the utils graph), and the isomorphism walker now skips
`import type`/`export type` statements — type-only imports are erased and
were never part of the runtime graph that test guards.

### Direct Case import restored; dts bloat accepted (2026-07-05, final)

User decision: implementation cleanliness above all — the extract and the
tests/case-pin drift-guard program are GONE; Reflect.ts imports the real
thing (`import type Case from "../utils/Case.mts"`, SnakeCase =
Case.FromCamel → Case.ToSnake). allowImportingTsExtensions is on in the
ROOT tsconfig (legal: nothing tsc-emits), the registry fixture asks for
types:["node"] (utils/UFunction names NodeJS.\* and now rides into that
program through Reflect), and record-tuple + the recreated RegExp.escape
polyfill remain as vendor completeness.

ACCEPTED, NOT FIXED: dist .d.mts inlines the utils type graph — including
UString/UObject's `declare global` blocks (String.split / Object.\*
overrides leak into consumers' programs) and ~27kB of unused declarations.
To be resolved with a build plugin stripping `declare global` (and
tree-shaking dead types) from emitted .d.mts — TODO marker sits in
tsdown.config.ts where the plugin goes. Until that lands, DO NOT publish
to real consumers without checking dist for `declare global`.

### Case consumed at the use site, not via Reflect (2026-07-05, final shape)

`Reflect_.SnakeCase` is gone — Reflect exposes only its own runtime concern
(`snakeCase`). The kysely adapter imports `utils/Case.mts` itself and
derives a file-local `SnakeCase` (FromCamel → ToSnake, with the TS2321
infer indirection) for the seam check; the type tests do the same. Reflect
no longer forwards anything from utils.

## relation.query: the scoped native anchor (2026-07-05)

`.query` on RELATIONS: the native anchor with the relation's accumulated
WHERE pre-applied — `User.admins().query.update.set(...)`. This is the
".query off a composed scope" form, and it retires the ambient-adapter
footgun for scoped work: the getter resolves the RELATION's adapter
(state.adapter → per-model → default), so `User.on(tx).admins().query`
stays inside the transaction (integration-proved by rollback).

- The Adapter capability grew a second parameter: `query?(table,
conditions?)`. With conditions, the kysely adapter returns
  `ScopedTableQuery` — select/update/delete pre-filtered via the same
  `qualify` + `withConditions` path as `filter` (columns qualified so
  native joins stay unambiguous) — and NO insert (a row filter cannot
  scope an INSERT; `TableQuery = ScopedTableQuery & {insert}`). The
  runtime anchor adds `insert` via defineProperty, NOT object spread — a
  spread would EVALUATE the getter once and freeze a single builder.
- The `queryTypes` phantom entry is now `{ model: TableQuery; relation:
ScopedTableQuery }` per table; `Adapter.QueryEntry` projects the entry,
  `Adapter.QueryOf` picks `model` (Model.query), core `RelationQuery`
  (Relation.ts) picks `relation` for `RelationBase.query`; error types
  pass through both.
- Only the WHERE travels (filter parity): includes/order/limit stay
  behind — add them on the native builder.
- SEAM ASYMMETRY (open choice, flagged): `filter` runs the model↔schema
  ColumnsMatch check; `relation.query` does NOT — its pre-applied
  conditions carry the same trust as executing the relation (`.all()`
  never schema-checks either). The check needs the camel→snake types
  (utils/Case.mts, type-only). With type-only utils imports now allowed
  in core (rule superseded 2026-07-05), the check COULD move to core and
  gate RelationQuery too — if so, compare in SNAKE space only: publishing
  a camel-keyed row through the phantom is wrong for acronym props
  (snake→camel is not the inverse of camel→snake; "HTTPServer" pins to
  "http_server").

## Handle .query: native anchors off associations (2026-07-06)

`.query` on association handles — `user.paymentMethods.cards().query.update
.set(...)` — completing the ladder: statics (whole table) → relations
(scopes) → handles (an owner's routed rows + chained scopes).

- RUNTIME reuses what existed: lazyLoad's condition assembly was extracted
  into `handleConditions(record, key, association, target, chain, action)`
  (fk / `as` routing via `asRouting.ownerConditions` / belongsTo id-eq,
  plus `scopeChainConditions`), shared by lazy loads and `handleQuery`,
  which hands the conditions to the existing `adapter.query(table,
conditions)` capability THROUGH THE RECORD'S OWN EXECUTOR
  (`state.adapter`) — tx-scoping is automatic, no ambient resolution
  anywhere in this form (rollback-proved). A belongsTo with a NULL foreign
  key anchors to an always-false condition (`in []` → `eb.lit(false)`):
  the anchor cannot short-circuit to `undefined` the way a lazy load does.
- Four proxy-get intercepts (many/one × loaded/unloaded), placed with the
  promise-protocol names BEFORE record properties: a loaded handle's
  `.query` is still the DATABASE anchor (fresh builders, never the
  in-memory set), and on singular handles it shadows a target column named
  `query` — the then/catch/finally regime; the column stays reachable on
  the awaited record. Polymorphic belongsTo members fall through (no
  single table; consistent with their no-scope-surface rule).
- Code-split targets: the getter is synchronous, so an unresolved dynamic
  import throws a descriptive "await it once" error; `syncTarget` kicks
  off resolution as a side effect, so the guidance is self-fulfilling
  (integration-tested: throw → await → anchor works).
- TYPES: `HandleQuery<T> = { readonly query:
RelationQuery<Orm.DefaultAdapter, TableOfClass<T>> }` intersected into
  ManySubHandle/OneSubHandle and all HasManyHandle/SingularHandle
  loadedness branches. It TERMINATES chains — no new depth in the chain
  type space (ChainAtCap untouched), identical on every loadedness branch
  (assignability between more/less-preloaded records unaffected), and it
  survives past the chain cap (it lives outside the ScopeCalls map, which
  empties at cap). Registration gating is uniform: unregistered → the
  NoSurface error type; a target table absent from the registered DB →
  the per-table error type (fixture-asserted via User.notes with `notes`
  deliberately missing from the fixture Database).

## Composed-filter ergonomics: relation.filter/.filterAs + Model.cols/.alias (2026-07-06)

`db.selectFrom(User.table).innerJoin(PaymentMethod.table,
PaymentMethod.cols.userId, User.cols.id).where(User.admins().filter)` —
zero raw strings; every token autocompletes in model space and co-renames
with the declarations. Verbosity had two sources, fixed separately:

- `relation.filter` (getter) / `relation.filterAs(alias)` — the mirror of
  `relation.query`, one rung over: drops the `adapter.filter(...)` wrapper.
  Runtime: core Adapter capability `filter?(relation, alias?)` (the kysely
  impl qualifies conditions with `alias ?? table` via the existing
  `qualify`); the relation getter demands the capability like `query` and
  passes ITSELF (`adapter.filter(relation)`) — pure, nothing executes, so
  ambient resolution has no tx hazard. Typing: phantom entry gained
  `filter: TableFilter<DB,T>` and `filterAs: <A extends string>(alias: A)
=> AliasedFilter<DB,T,A>` — a generic FUNCTION type on a concrete entry
  is how the alias parameter survives projection (no HKTs needed); core
  `RelationFilter`/`RelationFilterAs` (Relation.ts) project them.
- SEAM CHECK RESOLVED for filters (the open choice, taken HALF-way, on
  principle): the phantom entry also publishes `row: Selectable<DB[T]>`,
  and core's `ColumnsChecked` compares `ColumnValues<Inst>` against it in
  SNAKE space (Naming.ColumnsMatch) — so `relation.filter` carries the
  same drift check as `adapter.filter`. The `.query` anchors stay
  UNCHECKED deliberately: they hand out DB-space builders kysely checks
  itself; filters carry model-space conditions across the seam. That is
  the principled line, not an accident.
- `src/model/Naming.ts` (NEW, type-only): SnakeCase twin (moved from
  kysely.ts — two consumers now), ColumnRefs, Alias, and the seam types
  (MissingColumns/MismatchedColumns/ColumnsMatch<Cols,Row> — generic,
  adapter-agnostic; kysely's FilterArg now instantiates it).
- `Model.cols` / `Model.alias(a)` (Define.ts statics, adapter-free):
  `cols` is a homomorphic ColumnRefs<Table, Column.Props<Columns>> map —
  values are `${qualifier}.${SnakeCase<K>}` template literals, runtime
  built once from Reflect\_.snakeCase. RENAME-PROVED: rename.test.ts now
  asserts `Book.cols.title` and `Author.alias("a").cols.fullName` are in
  the column declaration's rename group. `alias(a)` returns `{ from:
"table as a", name, cols }`; the alias string itself is query-local and
  never renames (it names nothing in the model).
- Alias soundness (probed + pinned in kysely-compose): wrong alias
  rejected; same alias bound to a DIFFERENT table rejected; plain filter
  under an alias rejected; plugs into aliased joins, self-joins (one
  predicate per occurrence), join-on callbacks, HAVING, full-row CTEs and
  derived tables, correlated subqueries. KNOWN BOUNDARY: a same-table
  alias with a NARROWER projection (CTE selecting a subset) is accepted —
  method bivariance on the builder callback; conditions touching an
  unselected column fail at SQL time, loudly. No type-level fix exists
  that doesn't also reject legitimate sites (invariance markers probed).
- Reserved scope names grew: filter, filterAs, cols, alias. The
  preloads shadowing test's Array-collision example moved filter→slice
  (a scope named `filter` would now hit the no-setter accessor at
  relation construction — same reason `query` was reserved).
- CamelCasePlugin stays out of scope (DB types must be snake-keyed; the
  seam check fails every column loudly under that plugin). The SnakeCase
  twin divergence ("planB2x") now has a value-level surface in cols:
  divergent names either fail to compile against the DB type or error at
  SQL time — never silent, contained by the pinned twin tests.

## Why one hasMany per belongsTo (invariant locked 2026-07-06)

Per (owner, belongsTo member): at most ONE hasMany. Uniqueness of the
inverse pairing is structural, not conventional — `hasForeignKey` resolves
the has side by finding THE belongsTo whose `inverse` selector names it,
and a belongsTo's single selector can bless only one has-side key. A
second hasMany over the same member could only be a literal duplicate
anyway: associations differentiate by target, routing (`foreignKey`/`as`),
and cardinality — there is deliberately no baked-in `scope:` option.

Use-case survey (what Rails-style twin `has_many`s over one FK do, and
where each lands here) — run before locking, so we know what we're NOT
destroying:

- Subset reads (`has_many :cards, -> {where(kind: "card")}`): covered
  BETTER. Handle scope chains push conditions to SQL lazily and serve
  from preloads; scoped includes load the UNION once and serve every
  subset. Rails twins are sibling caches that cannot serve each other
  and double-load overlapping rows.
- Typed subset preloads: `Model.scoped` specs already give subsets their
  own demandable types; a twin's only type-level gain was a distinct key
  name carrying less information than key + scope ref.
- Naming sugar (`user.cards`): a one-line helper today; a declared-alias
  feature later would be additive sugar, never a second real association.
- Same target, different roles (author/reviewer → Book): different
  belongsTo members + FKs — fully supported, not this case.
- "All" + "the distinguished one": hasMany + hasOne over one member IS
  supported (fixtures: notes/pinnedNote). Cardinality is a real axis;
  only hasMany TWINS are excluded.
- Per-owner order/limit associations (`recent_comments` with limit 5):
  inexpressible here (scope→conditions drops order/limit — not preload
  concepts) but NOT a casualty of this invariant: Rails eager loading
  silently ignores limit/offset too (per-owner limits need LATERAL).
  Pre-existing batched-preload limitation everywhere.

NOTES FOR THE WRITES DESIGN (gap #1) — the only real residue lives there:

1. Creation defaults: Rails' `user.cards.create` inherits `kind: "card"`
   from the twin's scope. Our form: `user.paymentMethods.cards()
.create(...)` should inherit the chain's EQUALITY conditions (they are
   already plain data in the IR). Arbitrary predicates can't set
   attributes in Rails either, so equality-only is parity.
2. Per-subset lifecycle rules (`dependent: :destroy` on drafts vs
   `:nullify` on published, one FK): the one pattern twins express that
   one-association-plus-scopes cannot. Rails' encoding is bug-prone
   (overlapping subsets race on whichever rule the deleter walked
   through). If the need materializes, express it as a conditional rule
   on the ONE association (`dependent: (record) => ...`), never as twin
   associations.

## Many-to-many: hasMany/hasOne `{ through }` (2026-07-06)

`Model.hasMany(Organization, { through: Membership, source?, foreignKey? })`
(and the `hasOne` twin) — gap #2 closed for the read side. Decisions and
invariants:

- **Explicit join model only.** No model-less `has_and_belongs_to_many`:
  every IR node names a model (remote-adapter decode), and the join model
  is where join-table columns (`role`) live. Descriptor kinds are DISTINCT
  (`hasManyThrough`/`hasOneThrough`), so every `kind === "hasMany"` switch
  in core stays honest — a through descriptor never masquerades as a plain
  one. Type-level the descriptors still carry `target: () => T` directly
  (Includes/Target extraction just work) plus `through: () => J`.
- **Hop resolution** (`Reflect_.throughForeignKey` / `throughSource`):
  explicit option > unique belongsTo on the join model provably targeting
  the class > (sole unsettled code-split candidate) > name convention.
  TWO provable candidates throw (self-join tables like friendships must
  say `source:`/`foreignKey:` — silently picking one would route half the
  rows). `source` is a key-echo property selector typed by
  `Association.SourceNames<J, T>` — kind AND target checked per member,
  same bind-time lazy-key regime as InverseNames; lands on a belongsTo
  (one-hop type resolution), so no TS7022 re-entry. Rename propagation
  through the selector is pinned in tests/rename (Tag/Tagging fixtures).
- **IR: nothing new.** A through include compiles to ORDINARY nested nodes:
  outer hasMany over the join table (key = association key, fk = owner
  hop), single belongsTo child (key = source member, fk = source hop)
  carrying the branch's scope/conditions/children. Adapters batch it with
  existing machinery — KyselyAdapter and FakeAdapter were untouched. The
  outer node is hasMany EVEN for hasOneThrough (a hasOne hop would attach
  one arbitrary join row and could report null under a scoped include
  while the lazy path finds a match); extraction to a singular happens in
  storePreload via `ResolvedInclude.through.sourceKey`.
- **Distinct by target id** (deliberate AR divergence): lazy = two round
  trips, `fk = id` then `id IN (deduped source fks)` — IN returns each row
  once, so preload extraction dedupes to agree (preload ≡ lazy ≡ matcher).
  Duplicate join rows never duplicate targets; pinned in seed (membership
  1 & 3 both → org 1).
- **No native `.query` anchor** on through handles: two-hop routing is not
  a single-table row filter. Type-level the handle machinery gained a `Q`
  surface parameter (`HandleQuery<T>` default, `{}` for through — chained
  sub-handles included); runtime access throws a structural error (before
  the capability check — no adapter could serve it). Everything else on
  the handle is the TARGET's surface: scope calls, scoped includes, subset
  serving, children, record.include growth.
- Empty join fan-out short-circuits the second round trip (after chain
  validation). Babel transform rewrites `through:` option values into
  dynamic-import thunks alongside targets (join models are often imported
  only for that); `source`/`foreignKey`/other options untouched.
- Inverse selectors cannot land on through members (kind check in
  InverseNames rejects them — an inverse must name the member whose FK
  routes rows, and a through member has no FK of its own).

## Semi-join subqueries: existence filters + capability-gated plans (2026-07-06)

Gap #4's "filtering by associations" plus the through single-trip, one
mechanism. Decisions and invariants:

- **IR**: one new Condition variant `{ column, op: "in", subquery }` with
  `Query.Subquery = { model, table, select, conditions }` — plain JSON,
  recursive (through filters nest one subquery per hop). UNCORRELATED by
  design: no outer-table references exist in the IR, so `filterAs`
  alias-qualification never rewrites it and client-side lowering is always
  possible. The projection EXCLUDES NULLs in all three executors (kysely
  adds `select IS NOT NULL`, matcher and lowering filter): a null fk is "no
  reference", and raw `NOT IN (… NULL …)` would select nothing — a
  plan-dependent divergence otherwise.
- **Capability + lowering (Lower.ts)**: `adapter.capabilities?.
subqueryConditions` means "you may receive subquery IR". Without it the
  ORM NEVER sends one — `Lower.select/count/update/delete_` (the new
  plan-selection seam every core execution passes through) rewrites each
  subquery innermost-first into a literal deduped `in` list via its own
  round trip, and short-circuits a top-level empty `in` (no join rows → no
  target query). Same rows on both plans, pinned by tests. KyselyAdapter
  and FakeAdapter declare it; FakeAdapter takes `{ capabilities }` to
  exercise the lowered plan. *(Superseded 2026-07-09: the capability is
  DELETED and the lowering moved into the `@pretty-good/orm/plugins/lower-uncorrelated-subqueries` plugin —
  see "Adapter plugins" below.)*
- **Through lazy loads** now emit the subquery form unconditionally (the
  bespoke two-query code is gone); capable adapters do one round trip,
  lowering reproduces the old plan exactly.
- **Matcher**: subquery branch checked BEFORE the scalar branch (a subquery
  also has column+op — the plain `in` evaluator would silently read the
  missing `value` as empty). Evaluation needs table access: new Extension
  slot `subquery?: (sub) => values` (FakeAdapter registers one closing over
  its tables, on `adapter.matcher` so record-side serving gets it);
  without it evaluation throws. New `Instance.supports(conditions)` probe;
  `resolveServed` DEGRADES to not-served (lazy re-query) instead of
  throwing when a derived subset needs an evaluator the matcher lacks —
  exact-match serving never needs the matcher and is unaffected.
- **Surface**: WhereRefs = column half & association half (both homomorphic
  — rename pinned via `a.books.some` in tests/rename). `ExistsRef.some/
none(filter?)` where filter is a target-space scope expression (or/and
  trees reuse dnfCondition) or a nested builder (recurses). whereRefs now
  takes the MODEL (associations resolve via reflection). Routing reuses
  handle resolution: belongsTo → `fk IN (select id …)`; hasMany/hasOne →
  `id IN (select fk …)` with `as` typeCondition inline; through → nested
  per hop (inner subquery keeps target-row existence honest for dangling
  fks). REFUSALS (explanatory, synchronous at `.where`): polymorphic
  members (span tables), `as` under single-column layouts (computed refs),
  unresolved code-split targets.
- **none() null semantics**: belongsTo none carries an explicit
  `fk IS NULL OR NOT (…)` — plain NOT would 3VL-drop null-fk rows, but "no
  associated row" plainly includes them. has-side/through none is a plain
  NOT over the id projection.
- **Known constraint**: scope BODIES are typed over columns only (the
  definition chain precedes the class body — the standing TS7022 line), so
  an existence filter inside a scope types its refs param explicitly
  (`(s: any) =>` or a named type); query-site builders are fully typed.
  Runtime reflection makes it work regardless.
- **Correlated subqueries**: deliberately NOT built. Design, sizing, and
  the no-client-side-fallback stance recorded in
  docs/implemented/correlated-subqueries.md — read that before extending the subquery
  machinery (trigger: parent-column refs in some/none builders).

## Correlated existence filters (2026-07-06, same day — minimal form)

`pm.charges.some((c) => c.amount.gt(pm.chargesCount))` — the inner builder
closes over the enclosing builder's refs. Full record (incl. the DELIBERATELY
unbuilt hydrate-and-filter compatibility layer) in
docs/implemented/correlated-subqueries.md; invariants:

- IR: `{ exists: { model, table, conditions } }` + outer-ref scalar
  `{ column, op, outerColumn, outerTable }` (per-CONDITION outerTable —
  nested levels reference different scopes; through refs skip the join).
  NULL DATA compares UNKNOWN in every executor (eq-null convention is for
  condition values only — matcher guards eq/neq refs explicitly).
- Emission fork in existsRef: no outer refs → `subquery` (IN) form
  unchanged, lowering guarantee intact; outer refs → exists. A correlated
  exists nested inside an uncorrelated subquery survives lowering (Lower
  descends but never lowers exists).
- Scope tokens on whereRefs: same-scope compare refused (no IR form),
  parent scope → outer ref, further/foreign → refused (ONE level).
  Self-shadow refused (IR has no aliases; SQL would resolve innermost).
- ColumnRef ops accept `V | RefOf<V>`; invariance via a phantom
  function-typed PROPERTY [refValue] (methods are bivariant —
  ColumnRef<string> must not satisfy ColumnRef<"card"|"bank">).
- Matcher: Extension.subquery hook REPLACED by Extension.tables
  ((name) => rows); matcher owns all semantics via a scope STACK (frames
  {table,row}, outer refs resolve innermost-first by table name);
  evaluate/evaluateAll gained optional root-table arg (all internal
  callers pass it). supports() covers exists → serving degrade unchanged.
- Kysely: eb.exists + eb.ref for outer side; filterAs rewrites
  outerTable === modelTable refs through exists nodes (aliasOuterRefs);
  uncorrelated subqueries skipped by construction (they contain no refs to
  the model table — emission would have chosen exists).
- NO new capability flag: no fallback is possible, so a flag would only
  relocate a loud error (kysely native, Fake via tables hook, HTTP
  forwards; others throw register-an-evaluator).
- Amendment (same day): `correlatedSubqueries` capability ADDED as a hard
  GATE — Lower.assertCapabilities refuses exists-carrying queries up front
  (statement + include-node conditions, every execution path, before any
  round trip) with an error naming the capability. First gating flag
  (subqueryConditions remains a plan-picker). Kysely + FakeAdapter declare
  it; Fake takes { correlatedSubqueries: false } for testing the gate.
  *(2026-07-09: gating is now what a capability IS — see "Adapter
  plugins" below.)*

## Through anchors: `.query` on through handles (2026-07-06)

The "no native anchor on through handles" restriction (above) was a
structural claim that the subquery IR dissolved: the routing is now ONE
synchronous, pure condition — `{ column: "id", op: "in", subquery: {...} }`
— so through handles anchor like every other handle. What changed:

- The `Q` handle-type parameter (added solely to omit `query` on through
  handles) is REMOVED; every non-polymorphic handle carries `HandleQuery<T>`
  again. The anchor's type speaks only the TARGET's table (`ScopedTableQuery
<DB, "organizations">`); the join table rides inside the pre-applied
  condition, so it needn't exist in the registered DB type (pinned in the
  registry fixture — memberships is deliberately absent there).
- `throughCondition` (Record.ts) is the single builder of the semi-join
  condition, shared by lazy loads (where `Lower` picks inline-vs-split) and
  `handleQuery`. `Association.syncThrough` is `syncTarget`'s twin for the
  join thunk (unresolved code-split join → the explanatory anchor error).
- CAPABILITY RULE (new): a through anchor demands
  `capabilities.subqueryConditions === true` at access time. `adapter.query`
  hands conditions to NATIVE builders the app executes later — outside
  `Lower`'s plan selection — so no client-side split is possible; an
  adapter that can't inline subqueries gets a descriptive throw naming the
  capability. First surface where `.query` works on one native adapter but
  not a hypothetical non-inlining one. Scoped anchors still have no
  `insert`; writes through the anchor scope by the semi-join
  (`UPDATE ... WHERE id IN (SELECT ...)`). *(Superseded 2026-07-09: the
  check is deleted — accepting the full condition IR inline is `query`'s
  own contract; an adapter whose native surface can't compile a subquery
  must not expose one. See "Adapter plugins" below.)*

## Test program registration: the kysely reference adapter (2026-07-06)

The MAIN test program now registers `KyselyAdapter<TestDatabase>`
(tests/helpers/registry.ts — rides in via the root tsconfig include, no
imports needed), so every Registry-driven surface (`Model.query`,
`relation.query`/`.filter`/`.filterAs`, handle anchors, `Orm.adapter()`,
`Orm.transaction`) is fully typed suite-wide and type tests assert the REAL
reference surface instead of unregistered error types. This supersedes the
earlier "main program registers nothing" arrangement (above). Structure:

- `TestDatabase` = one snake-cased table per model in tests/helpers/models.ts
  — what the seam check compares against. Keep it in sync when adding models
  (a missing table makes `.filter`/`.query` the absent-table error type,
  which integration/type tests will trip on immediately).
- FakeAdapter runtime tests keep executing against the registered TYPE via
  `configureAdapter(...)` (same helper file) — the ONE place the
  configure-registry check is deliberately opted out of; `.on(adapter)`
  needs nothing (it takes any Adapter).
- The negative spaces each live in their own tsc program (augmentations
  merge program-wide), both compiled by tests/registry/registry.test.ts:
  `tests/registry/unregistered` pins the pre-registration error types;
  `tests/registry/fixture` keeps its deliberately NARROW Database for
  absent-table gating + drifted-model seam rejections + the configure
  rejection. Both dirs (and the fixture's) are excluded from the root
  program in tsconfig.json.
- Integration (kysely + PGlite) dropped its `as any` casts on query/filter
  surfaces — it now reads as the typed reference usage. Casts remain only
  where models are deliberately outside TestDatabase (polymorphic-layout
  locals like stickers) or where a runtime double diverges by design.

## Through paths: explicit `Model.via` doors, multi-hop, inference removed (2026-07-06)

The `{ through: Class, source?, foreignKey? }` form is GONE (same-day
replacement, nothing shipped): a through association now always declares an
explicit path — `through: Model.via(Membership, (m) => [m.user,
m.organization])`, or an ARRAY of vias for multi-hop. Decisions and
invariants:

- **No inference, by design.** Both doors (belongsTo members on the hop
  model, in WALKING ORDER: entry faces the previous node, exit the next)
  are always spelled. Rationale (LOCKED — do not reintroduce an inferred
  shorthand as ergonomics): an inferred hop is a claim about the shape of
  ANOTHER file — "the hop model has exactly one belongsTo targeting X" —
  which holds only until that file changes for its own reasons. Adding an
  unrelated `billingOrganization = belongsTo(Organization)` to Membership
  would then break (ambiguity error at query time, far from the causing
  edit) or — under a name-convention fallback — silently reroute every
  through association in OTHER models that leaned on uniqueness. An
  association's meaning must be local to its own declaration: the only
  edits that may change what it loads are edits to that line, or renaming
  a door member (co-renamed by the language service, rejected loudly by
  the compiler if missed). Secondary reasons: disambiguation needed a
  rename-unsafe raw column string (`foreignKey:`), and the inferred form
  had no multi-hop story. User-facing statement: README "Why the path is
  always explicit". Doors are
  key-echo selectors (rename-pinned in tests/rename for both positions);
  FKs derive from the picked members, so their own `foreignKey` overrides
  apply transitively and the declaration holds zero raw strings.
- **Descriptors**: kinds unchanged (`hasManyThrough`/`hasOneThrough`), now
  carrying `path: readonly Via[]` (normalized; `Via = { model: () => J,
in, out }` + phantom door classes). `HasManyThrough<T>`/`HasOneThrough<T>`
  lost the join-class type param — nothing consumed it. Resolution:
  `Association.resolveHops`/`syncHops` (all-or-nothing over the path).
- **Type checking split**: `DoorNames<J>` (kind check + `Door<C>` target
  extraction, per-member lazy — same TS7022 discipline as inverse/as) at
  the `Model.via` call; `ValidPath<P, T>` (recursive tuple fold: adjacent
  hops' facing doors target the SAME class, last exit targets T, non-empty)
  at the hasMany/hasOne call. The uncatchable case: swapping the doors of a
  SELF-JOIN hop — both target the same class; only walking order carries
  intent (documented, runtime-checkable by nothing either).
- **Runtime checking** (`Reflect_.throughHops`): doors must exist and be
  plain belongsTo; entry/exit target checks run when `syncTarget` knows the
  class — an unsettled code-split door target delays VALIDATION, never
  routing (FKs come from members). Multi-line errors name owner, key, hop
  model, door, and role.
- **Multi-hop execution**: consecutive hops meet at a shared class whose
  table the SEMI-JOIN never queries — loads/anchors/exists compile to one
  nested `Subquery` per hop (`Query.ts` already allowed nesting; `Lower`
  already lowers innermost-first recursively, one round trip per hop on
  incapable adapters; `knownEmpty` short-circuit unchanged). Correlated
  `some/none` nests one `exists` per hop, each level referencing its
  immediate parent by table name, the user's filter referencing the owner
  across all levels — so correlated refuses when the owner's table appears
  anywhere in the chain (existing rule) OR any two ADJACENT levels bind the
  same table (new rule, multi-hop only).
- **Multi-hop preloads** DO query the shared classes: the synthesized node
  chain alternates hasMany(hop table, entry fk) → belongsTo(shared class /
  target via exit fk) — IncludeNode joins through pks only, and the middle
  models make every link pk-based. Middle hasMany nodes nest under the NEXT
  HOP'S TABLE NAME as key; `ResolvedInclude.through.path` records the
  descent keys (even index = belongsTo pluck, odd = hasMany flatten) for
  extraction, which dedupes by target id at the end. Scope conditions and
  children still ride the last (target) node only. Adapters and the IR:
  UNTOUCHED, still.
- Babel: `via` joined ASSOCIATION_METHODS (arg-0 rewrite gives every hop
  model its own split point; receiver-gated, so other libraries' `.via` is
  never touched); the through-property rewrite was deleted (through values
  are calls now, not class refs). `Model.Via` exported; hops are plain
  reusable values (build a path once, share across declarations).
- What the path form deliberately does NOT cover: a final hasMany link
  (AR's `has_many :bookings, through: :organizations` — FK on the TARGET) —
  that is composition (`through: this.organizations`) territory, unbuilt;
  the TS7022 probe for own-member references remains open.

## Forwarded native predicates: `Model.native` (2026-07-07)

The query-passthrough escape hatch — rung 3 of docs/implemented/native-escape-hatch.md,
built ALONE by decision: no `Model.sql` core IR kind (raw SQL is the
ADAPTER's concept — the kysely adapter passes its `sql` tag as the
callback's second parameter, so raw SQL exists exactly when the registered
adapter provides it), and named custom kinds (rung 1) remain the designed
graduation path, unbuilt. Full record + deviations in that doc's "What was
built" section; invariants:

- Authoring: `Model.native("payment_methods", (eb, sql) => …)` returns a
  `NativeWhereExpr<T>` (WhereExpr + covariant table phantom). The table is
  NAMED, not inferred — a scope body cannot reference its own model class
  (define chain precedes it, the standing TS7022 line). Types come from the
  Registry: `Adapter.NativeTables` constrains/autocompletes the table,
  `Adapter.NativeOf` projects the callback from the adapter's `queryTypes`
  `native` entry (kysely: `NativePredicate<DB, T>`); unregistered programs
  get the explanatory error types (pinned in tests/registry/unregistered).
- `where` overloads (relation + static) check the phantom against the
  relation's table; a runtime walker re-checks freshly added conditions
  where combinators erased the phantom — recursing with subquery/exists
  conditions re-scoped to THEIR tables (a native inside `some(…)` names the
  target's table).
- IR: `{ native: fn, table }` — the ONE documented non-JSON condition kind.
  `nativeConditions` capability is a hard GATE (Lower.assertCapabilities,
  statement + include-node conditions, all four execution paths, before any
  round trip): nothing but the adapter the callback was typed for can ever
  execute it. Kysely declares it and compiles by CALLING the fn with
  (eb, sql); `qualify` passes natives through untouched (the callback owns
  its column scoping — filterAs cannot re-qualify a function; qualified
  columns under an alias fail loudly at SQL time, same regime as the
  narrow-CTE boundary).
- Opacity is runtime-complete and type-DEFERRED: matcher `supports()` false
  - a distinct cannot-evaluate error (no evaluator CAN be registered), so
    derived preload serving degrades to a lazy query while exact-match
    serving (scope identity) still works — pinned on real SQL. The type-level
    opaque brand (ChainServed/ServesSpace split) is deliberately NOT built,
    the same stance as subquery/exists scopes; build it together with the
    `matcher: { enabled }` setting (identical exact-vs-derived split). Flag
    on implementation.
- No babel change (the first argument is a table string, not a class); no
  rename pins (table strings and DB-space columns don't rename — the
  unchecked side of the seam, like `.query`).

## `isNull` is the IR's only IS NULL form (2026-07-07)

The eq-null-means-IS-NULL courtesy convention was removed from executors
(kysely's compile, the matcher's eq/neq evaluators). The builders were
already the only sanctioned IR producers and already normalize every
IS NULL intent — `.eq(null)`, `.neq(null)`, `.isNull()`/`.isNotNull()`,
criteria `{ x: null }`, belongsTo `none()`'s orphan arm — to the `isNull`
op at build time, so no library-built IR changes meaning. What changed:
a hand-authored `{ op: "eq", value: null }` now keeps SQL's semantics
(`= NULL` → UNKNOWN, row excluded) instead of receiving a courtesy
rewrite to IS NULL.

Rationale: one canonical form, and it's the one the type system can hold
adapters to — `isNull` is a member of the `Op` union (exhaustiveness-
checkable; the kysely OPERATORS table checks it with `satisfies`), while
a value convention is prose no checker enforces. `eq` now means SQL `=`
unconditionally, whatever the operand. The matcher's special eq/neq
guard on NULL outer-ref data also fell away — the evaluators are
uniformly 3VL, so the guard had nothing left to protect.

Amends the correlated-filters section's "eq-null convention is for
condition values only" note (2026-07-06): there is no condition-value
convention anymore, at any layer below the builders.

## Scopes composing scopes: the block rule (2026-07-07, documented)

Long-standing behavior, now pinned and documented (README "Scopes composing
scopes", Define.scope doc comment, tests/types/scope-compose.test-d.ts,
runtime pin in tests/runtime/scopes.test.ts) because it is the define
chain's sharpest edge:

- A scope body's `q` is `Relation<Columns, Scopes, …>` where `Scopes` is
  what accumulated in EARLIER `.scope` blocks — each block's defs can chain
  prior blocks' scopes, fully typed, and `narrows` flows through the
  chained call (pinned with NEGATIVE assertions: an `any` leak would make
  positive pins pass vacuously).
- SAME-block sibling calls are a type error but resolve at runtime
  (relations attach every scope name regardless of block) — so `(q as
any).sibling()` runs and silently forfeits typing/narrows. The fix is
  always a later block: block order IS the declared dependency order.
- Making same-block references typecheck was PROBED (2026-07-07,
  scope-selfref probes) and is a dead end, not a deferral: the only
  self-reference channel, `ThisType<S>`, resolves sibling members through
  the generic's CONSTRAINT (`Def<Rel>` → `object | ((…) => object)`),
  because every def is context-sensitive (unannotated `q`) and so cannot
  participate in the inference round that fixes `S` — annotating the
  referenced sibling does not help (the access still goes through the
  constraint), and full annotations would require naming the columns type,
  which is unspeakable inside the chain. Worse, the constraint fallback
  MASKS mutual-reference cycles (no circularity error — the loose type
  swallows it). Do not re-attempt via ThisType; a variadic
  `.scope(block1, block2)` would infer left-to-right like `pipe` but is
  spelling-identical to chaining, so it buys nothing.
- Preload-serving identity is untouched by composition: a composed scope is
  its own atomic name in the DNF machinery — no subset relation is assumed
  between `okCards` and `ok` (sound in both directions: serving the broader
  from the narrower would be wrong; the narrower from the broader is the
  ordinary derived-path matcher filter).

## Expressive columns + direct definition namespaces (2026-07-07)

Two coupled changes: columns gained declarative metadata, and the definition
vocabularies stopped being forwarded through `Model`.

**Column metadata (`src/model/Column.ts`).** Considered adopting
[effect-qb](https://github.com/relsunkaev/effect-qb)'s Column definitions and
rejected the dependency: its published build peers on effect ^3 while we are
on the 4.0 beta line (Schema is a different API across that split, and its
main branch pins a different beta than ours — a beta-to-beta version
treadmill on a pre-1.0 single-maintainer package, at the ORM's most
user-facing surface). Its API *shape* was worth copying; we own the ~100
lines instead. Design:

- A column stays literally an effect Schema. Metadata combinators
  (`primaryKey`, `generated`, `defaultTo(value)`, `dbType(string)`) are
  pipe-able and attach one annotation each under `"orm/"`-prefixed keys —
  effect merges annotations key-by-key, so they stack; probed on
  4.0.0-beta.59. They are IDENTITY at the type level (return
  `S["Rebuild"]`), so property typing, criteria checking, and literal
  narrowing are untouched (pinned in tests/types/columns.test-d.ts with
  negative assertions).
- `Column.meta(schema)` reads metadata back, scanning the top node AND its
  checks (effect attaches `.annotate` to the last check when checks exist).
  Combinators must be applied OUTERMOST — an annotation piped inside a
  `Nullable(...)` wrapper is invisible at the top node (pinned; documented).
  *(Renamed `Column.info` 2026-07-29 — see Phase 4's "as built": `Column.meta`
  became the writer for the app's own declared bag.)*
- `Model.columns(cls)` (Reflect.columns) enumerates
  `{ name, column, meta }` for data-driven tooling, mirroring
  `Model.scopes`. *(2026-07-29: the ORM's own fields sit flat on the entry;
  `meta` is the app's declared bag.)*
- The primary-key GATE (Define.define runtime): the query IR's
  include/anchor contract keys rows by the `id` column (adapters fetch
  include children by `child["id"]`, through subqueries anchor
  `{ column: "id" }`, polymorphic refs restore ids by the target's id
  schema), so honoring a non-`id` — or composite — primary key is a
  cross-cutting IR/adapter project, not a metadata question. Until that
  lands, `Column.primaryKey` anywhere but the `id` property throws at the
  definition; carrying a declaration the runtime would silently ignore is
  worse than refusing it. `generated`/`defaultTo`/`dbType` are carried,
  introspectable, and deliberately unconsumed (insert payload typing when
  writes land; DDL tooling someday).
- Known deferred: `Reflect.rowOf` copies DECODED property values to column
  names without encoding — fine while columns are identity-ish, wrong once
  a transforming column (e.g. Date-from-string) feeds a write path. Pin
  down the encode direction when writes land.

**Direct namespaces.** `Column` and `Association` are public namespaces
exported from the package entry and used directly; `Model` no longer
forwards `Number/String/Boolean/Date/Literal/Nullable` or
`hasMany/hasOne/belongsTo/via` (+ the association member types). The entry
has NO default export — `Model` is a named export like its siblings
(`import { Model, Association, Column } from "@pretty-good/orm"`); the internal
module-level default exports (src/Model.ts etc.) are module plumbing, not
public surface. `Model`
keeps behavior: `define`, scope tagging/enumeration, combinators
(`or/and/not`), `native`, `is`, `Preload`, and the reflection enumerations
(`scopes`, `columns`). The babel code-split transform needed NO change —
it matches any receiver imported from the ORM (`options.modules`) plus the
method-name set, so `Association.hasMany(...)` splits exactly like the old
spelling; its tests now spell the public form (`import { Model,
Association } from "@pretty-good/orm"`). Scope tagging (`Model.scope`) and the
expression combinators were deliberately NOT moved: they are cross-domain
behavior (where-exprs + preload-spec exprs), not a definition vocabulary.

## Preload.fn + the deferred spec form (2026-07-09)

**`Model.Preload.fn(spec, body)`** bundles a record-consuming function with
the preload spec it demands — the packaged form of the composable-spec
idiom. `body`'s first parameter is the record, typed
`Preload.Resolved<spec>` (every call site is checked against the demand;
extra parameters flow through), and the spec rides on the returned
function as `.preloadSpec`, so callers compose the demand by reference
(`Preload.spec(User, {...}, card.preloadSpec)`) and load it back with
`includes(card.preloadSpec)`. Decorators were the requested ergonomics and
are impossible here: TypeScript decorators are type-transparent by design
(a decorator cannot change a member's type or add a property to it), so
the spec type would die at the decorator boundary — `fn` is the
expression-position equivalent with the types intact. The spec argument
may itself be a thunk (`UFunction.Maybe<[], S>`, unwrapped at runtime) —
unambiguous because a spec tree is never callable.

**The deferred spec overload.** `Preload.spec(() => Widget, tree)` — model
as thunk — exists so `Preload.fn` values can be defined ON the model as
class members. The validated overload's `Includes<InstanceType<M>>`
constraint resolves the class's members; inside the class's own body those
are still being inferred, which is a TS7022 cycle (probed: the cycle is
the CONSTRAINT, not the class reference — thunking the model under the
validated overload still fails, as does thunking the whole spec in `fn`).
The thunk therefore selects an overload with NO tree constraint: the tree
is captured raw and validated at use sites — `includes(spec)` rejects
all-bogus trees (weak-type check), `Preload.Resolved` never materializes
bogus keys, and query execution throws `Unknown association` on anything
typing let through (a MIXED valid+bogus tree passes the weak check; the
runtime is the deferred form's real validator). The model argument stays a
phantom at runtime in both forms — the runtime never calls the thunk, and
must never try: a class IS `typeof === "function"`, so a
`UFunction.unwrap` on a Maybe-model would invoke the constructor
(TypeError). Direct form at module level (definition-site validation),
thunk form for members; both documented in README, pinned in
tests/types/preload-fn.test-d.ts (the Widget member is itself the TS7022
pin) and tests/runtime/preloads.test.ts.

**REMOVED (same day).** The deferred overload is out — not worth it. What
it bought (defining `Preload.fn` values as class members) cost the thing
specs are for: definition-site validation. A mixed valid+bogus tree passed
the type checker (weak-object check) and surfaced only at query time, the
model-thunk spelling is a second form to learn, and module-level placement
(`serializers/` beside the model) loses nothing else. `Preload.fn` itself
stays, validated-spec only; `spec` is back to a single validated overload
with a plain `model: M`. Keep the probe findings — they are the durable
part: the TS7022 cycle is the `Includes<InstanceType<M>>` CONSTRAINT (not
the class reference; thunking the model or the whole spec under the
validated overload does not help), and a `UFunction.Maybe<[], Model>` must
never be unwrapped at runtime (a class IS `typeof === "function"`;
`UFunction.unwrap` would invoke the constructor).

## Adapter plugins: statement middleware + capabilities become gates-only (2026-07-09)

**The seam.** `Adapter.plugins?: readonly Adapter.Plugin[]` — statement
middleware, outermost first, the general home for machinery an adapter
COMPOSES IN rather than implements (client-side plans, tracing, caching,
routing). A `Plugin` is `{ name, capabilities?, execute? }`; `execute`
receives a reified request (`Adapter.Request` — select/count/group/
update/delete, each with its result type via `Adapter.Result`), a `next`
continuation, and `context: { adapter, run }` where `run` re-enters the
FULL stack — a plugin's own inner round trips are first-class requests
that outer plugins observe. Core (`Lower`) drives every portable
statement through the stack, so a plugin cannot be applied to `select`
but forgotten on `update`; the innermost executor is the adapter method
(where the `group`-absent refusal still lives, so a plugin may intercept
group first). Gate refusals are REJECTIONS (the stack entry is async),
matching the old async entry points.

**Capabilities are gates only.** `subqueryConditions` is DELETED — it was
the one plan-picking flag, and its two roles dissolved: (1) statement
execution needs no declaration, because every outcome is already correct —
an adapter compiles subqueries inline, or mounts `@pretty-good/orm/plugins/lower-uncorrelated-subqueries`
(mounting IS the declaration), or must THROW on IR it can't execute (now
an explicit Adapter contract: execute every condition kind or throw,
never skip — required anyway as the IR grows); (2) the through-anchor
check (Record.ts handleQuery) folded into `query`'s own contract —
exposing the native anchor means accepting the full condition IR inline,
since native builders run outside statement dispatch where no plugin can
split for them (an adapter whose native surface can't compile a subquery
must not expose one). What remains (`correlatedSubqueries`,
`nativeConditions`, the planned `scalarSubqueries`) all name IR with NO
client-side plan; gates consult `Adapter.effectiveCapabilities` (adapter
∪ plugin contributions, ADDITIVE only — a plugin can claim a capability
it implements, e.g. a future hydrate-and-filter correlated fallback, but
can never mask the adapter's own).

**The lower-uncorrelated-subqueries plugin** (`src/lower-uncorrelated-subqueries.ts`, subpath export
`"./lower-uncorrelated-subqueries"`, its own tsdown entry — out of every bundle that doesn't
mount it): the client-side subquery split relocated from core verbatim —
walkers descend or/and/not/exists, the inner select goes through
`context.run` (recursive re-entry lowers nested subqueries innermost-
first by construction), known-empty top-level `in []` short-circuits per
statement kind (`[]`/0 — NEVER group, whose zero-key contract needs the
adapter's one empty-input row). FakeAdapter takes `{ plugins }` and lost
its `subqueryConditions` option; the lowered-plan tests mount
`lowerUncorrelatedSubqueries()` instead, and plugins.test.ts pins ordering, run re-entry,
capability contribution (incl. no-masking), loud failure without the
plugin, and short-circuiting. DX note, accepted: an unmounted incapable
adapter now fails with ITS OWN error at execution (e.g. the matcher's
"No in-memory evaluator") instead of core's curated message — loud
either way; safe-by-default core lowering was the price of the flag.

## Association scalars + `every` (2026-07-10)

The Scalar primitive and its read surfaces, per [scalar.md](implemented/scalar.md)
(joins.md use-cases 2 and 3), plus `every` as independent sugar.

**IR.** `Query.Scalar` (`model`/`table`/`select`/`conditions` — no
`distinct` field, no aliases, `select` non-recursive), two condition arms
(scalar-vs-value, scalar-vs-outer-column), `OrderEntry` becomes a union
with a scalar arm. `every(X)` ≡ `none(not X)` — zero new IR; an
empty-condition filter negates to the always-false `in []` so vacuous
truth survives without a TRUE literal.

**One deliberate deviation from scalar.md.** Emission is NOT "existsRef's
correlated routing with the exists wrapper peeled": that chain roots at
the FIRST HOP, and an aggregate over join rows double-counts wherever the
path fans out. The scalar chain is built TARGET-ROOTED (`stepLevels` →
`buildScalar` in Relation.ts): the terminal table is the subquery's FROM,
earlier levels nest as `exists` innermost-first, each level carrying the
equality to its neighbor one scope out and the innermost carrying the
root ref (reaching across levels — synthesized routing, the one-level
limit binds user refs only). Through counts are distinct-by-target BY
CONSTRUCTION (pinned: duplicate memberships in the fixture). Non-adjacent
table reuse in a chain is legal (each ref resolves to its nearest
intended scope); refusals are root-table-in-chain and adjacent-duplicate
levels, plus the carried-over poly/`via`/code-split set.

**Surfaces.** Plural members gain `count/sum/avg/min/max(pick?, filter?)`
(filter = `some`'s, correlated refs classify identically); singular
members open PATH refs (target columns as `ScalarRef<V | null>` —
missing-row null — plus deeper singular steps and plural-aggregate
endings; typed depth cap 4, runtime uncapped; `some`/`none` do NOT ride
paths). `ScalarRef` comparisons take `NonNullable` values with explicit
`isNull()`/`isNotNull()` (`count` never offers them); a ref argument
INVERTS the same-token refusal (own column → the second arm;
parent-token legal; both shadow-checked against the chain). Exclusion
mechanics: `scalarSym` is a REQUIRED key on `ScalarRef` and an
optional-`never` key on `ColumnRef`/`SomeColumnRef` — the never-typed
optional key is what blocks structural assignability into group keys,
aggregate picks, and comparison-value positions (a brand alone would
not). `order` picks take `SomeColumnRef | SomeScalarRef` (Relation +
Define statics).

**Execution.** `scalarSubqueries` GATES (own flag; kysely + FakeAdapter
declare it). `Lower.assertCapabilities` walks ORDER entries as
pseudo-conditions (scalars are the first condition-like IR in order
position) and every walker (exists/native/scalar) descends scalar
chains; the lower-uncorrelated-subqueries plugin descends them too (an
uncorrelated `some()` inside an aggregate filter still lowers). Matcher:
the scalar branch sits BEFORE the outerColumn branch (the second arm
carries `outerColumn` without `column` — the old branch would read
`row[undefined]` and silently UNKNOWN); scalar-arm outer refs resolve
from the CURRENT frame (a scalar compares against the scope it sits in),
plain outer refs still from one above; singular >1 rows THROWS in every
executor (pg raises "more than one row returned by a subquery…" — pinned
in integration); `Instance.scalar(scalar, row, table)` is public and
FakeAdapter sorts through it (NULLS LAST asc / FIRST desc, pg defaults).
The aggregate fold mirrors FakeAdapter's group fold semantics but is NOT
shared code (kept local to each). `filterAs` rewrites both scalar arms'
`outerTable` AND outer refs inside the chain. Tests:
tests/runtime/scalar.test.ts, tests/types/scalar.test-d.ts,
kysely.test.ts "association scalars on real SQL".

## Aggregate preloads (2026-07-10)

Aggregates as preloadable demands, per
[aggregate-preloads.md](implemented/aggregate-preloads.md) — built the same day
as the decision flow that locked its four choices (reserved verbs, marker
spec form with `Model.scoped` as the only scoping door, the nominal
`Loaded<T>` interface, exact-identity serving). One mechanism for every
case: an aggregate include node carries a `Query.Scalar` correlated to the
parent table — the where-side emission reused verbatim — so through paths,
sum-over-through, and scoped filters inherit distinctness and the refusal
matrix instead of reinventing them.

**IR + gates.** `IncludeNode` gains `{ kind: "aggregate", key, alias,
parentTable, scalar }` (no children/conditions; the filter rides the
scalar). `alias` is INDEXED (`$agg:<key>:<n>`), never serveKey-derived —
it is a SQL identifier and Postgres truncates those at 63 bytes silently.
`nodeHasScalar` is true for the variant; the exists/native walkers and the
lower-uncorrelated-subqueries plugin descend `scalar.conditions`.

**Spec side.** Markers (`Preload.count()`, `Preload.sum(Post, pick)` —
model-anchored picks, no filter param) ride include values under
Record.ts's `aggKey` as entry arrays; `Model.scoped(expr, marker)` folds
the expression INTO the entries (double scoping ANDs). Merging accumulates
entries as a SET — never OR (an OR-merged count is the union's count,
serving neither component); a combined value's record part moves under
`recordsKey` (a bare `{}` means whole-load, so spreading would collide
with a bare marker). Resolution (`resolveAggregates`) rejects OR
expressions (chains are AND-only — the value would be unreachable),
singular/polymorphic members, and dedupes by serveKey; decode closures
(`decodeAggregate` + column codecs) live on `ResolvedInclude.aggregates`,
never in the IR. `ResolvedInclude.node` became OPTIONAL (aggregate-only
branches); every consumer flatMaps record + aggregate nodes.

**Record side.** `state.aggregates` stores DECODED values keyed
`aggregateServeKey(agg, column, set)` (order-free `Scope.setKey`);
`state.rawIncludes` replaced `PreloadBranch.raw` (aggregate-only branches
have no PreloadBranch, and `record.include` must round-trip them). Serving
order in `aggregateCall`: exact store hit → record-branch fold
(`foldAggregate` over decoded records, matcher-filtered subsets via
`resolveServed`) → lazy statement (`count` via `Lower.count`, picked verbs
as zero-key `group`; not memoized — verbs are explicit calls). The
`Loaded<T>` runtime is an ORM thenable with the decoded value as `.value`;
the lazy twin's `.value` getter throws the backstop.

**Type side.** `interface Loaded<T> extends Promise<T> { value: T }`,
namespaced `Aggregate.Loaded` (public: `Model.Aggregate.Loaded<T>`) so the name
itself scopes it to scalar demands — nominal (hovers + the future
Effect-Yieldable seam); records deliberately KEEP direct intersections
(`LoadedMany`) — the box is for primitives only.
Entries ride `IV[aggKey]` as a UNION; `HasManyHandle` splits
`RecordPartOfValue`/`AggsOfValue` before the branch fork and threads `G`
through `ManyScopeCalls`/`ManySubHandle`. THE trick: served picked-verb
signatures are synthesized as CONCRETE overloads (one per matching entry,
`ServedPickSigs`, selected by the pick's `refName` phantom) intersected
ahead of the generic lazy form — a return type conditional on the inferred
pick `K` would make handle subsumption compare deferred conditionals that
never settle (the serves-phantom lesson); concrete overloads keep
`Preload.fn` demand-checking decidable, over-loading included. `count()`
stays a plain conditional (no pick, settles concretely). Chain matching is
`Scope.ChainMatches` — exact both-way set identity, null expr ≡ empty
chain, literal args only. `Includes` gates markers to plural members via
`IncludeValue<TI, Plural>`; the record arm carries optional-`never`
`aggKey`/`recordsKey` so a symbol-keys-only marker can't satisfy it
structurally.

**Adapters.** Kysely: one batched `SELECT id, (compileScalar) AS alias
FROM parentTable WHERE id IN (…)` per node, per level (attachIncludes
recursion covers nesting). FakeAdapter: `matcher.scalar` per row. Tests:
tests/runtime/aggregate-preloads.test.ts,
tests/types/aggregate-preloads.test-d.ts, kysely.test.ts "aggregate
preloads on real SQL" (fan-out distinctness pinned on real Postgres).

## Aggregate preload authoring v2: the demand mirrors the read (2026-07-10, hours after v1)

The v1 authoring surface (marker values `Preload.count()`/`Preload.sum(
Post, pick)` + a generalized `Model.scoped(expr, marker)`) was replaced the
same day, before any call sites existed. The user's objection: `Model.
scoped(expr, X)` was visually ambiguous about whether rows load — the
answer lived in `X`'s type, not in the sentence. The replacement makes the
grammar the disambiguation:

- **`Preload.aggregate(Model, (p) => p.published().count())`** — a
  target-anchored builder; scope calls CHAIN (the chain is the serving
  identity, folded to an AND expression on the entry — `chainExpr`), the
  aggregate verbs TERMINATE, arrays return several demands. An OR-scoped
  aggregate is now UNWRITABLE (the resolve refusal stays as a backstop for
  hand-built IR); a verbless chain is a type error (`SomeAggregateDemand`
  floor) and a runtime refusal. Type side: `AggregateBuilder<T, Chain>` in
  Record.ts maps the target's `scopes` static (rename-propagating),
  accumulating `Scope.Call` tuple types under the handle chain-depth cap;
  the runtime is a ~20-line proxy in Model.ts. Entries, store, serving,
  IR: UNCHANGED — this was an authoring-layer swap only.
- **`Model.scoped` reverted to rows-only** (type: optional-`never` aggKey
  on its children param; runtime: explanatory throw). Markers and the
  scoped-marker overload (FoldAggExpr) are DELETED — one way to say it.
- **Array include values = the single-literal merge**: a non-empty array
  of demands per association means exactly what chained `.includes(...)`
  calls mean (records OR, aggregates accumulate, identical demands dedupe
  — counts now dedupe even authored separately, identity being (verb,
  scope expr) with no pick). Runtime: `normalizeIncludeValue` (left fold
  through the factored `mergeTop`), applied in mergeIncludes AND at
  resolveIncludes' loop (nested branches reach the recursion without
  passing through merge); empty arrays throw. Type: `NormalizeValue`/
  `FoldValues` applied at the handle heads (HasManyHandle/SingularHandle);
  `IncludeValue` gained the non-empty-tuple arm; `includes`/`include`
  gained `const` type params — REQUIRED, a widened element-union array
  normalizes to nothing (tuple inference is load-bearing).

Tests migrated wholesale (aggregate-preloads runtime/types + kysely
integration; new pins: verbless-chain refusal, Model.scoped-demand
refusal, empty-array refusal, hand-built-OR backstop, single-literal
array serving both worlds, multi-demand builder returns).

## Preload becomes its own public namespace (2026-07-10)

`Preload` moved out of `Model` into `src/model/Preload.ts`, exported from
the index like the other definition vocabularies:
`import { Model, Association, Column, Preload } from "@pretty-good/orm"` —
`Preload.spec/fn/aggregate/Spec/Resolved`, no `Model.Preload` forwarding
(the same no-forwarding rule as the 2026-07-07 Column/Association move).
`Model.Aggregate.Loaded` STAYS on Model (it types record surfaces, not
specs). Historical records above spell `Model.Preload.…` as written at the
time. Same day the demo models moved out of `src/` into `sandbox/`
(user reorganization; `sandbox` added to the tsconfig include, imports
repointed at `../../src/…`, the `_usage.ts` type playground moved with
them — nothing in `src/` imports a model anymore).

## `Condition` namespace: native moves, custom-condition design settles (2026-07-10)

A new public `Condition` namespace (src/model/Condition.ts, exported like
Column/Association/Preload — used directly, never forwarded) is the home
for condition authoring beyond the portable criteria grammar. Two changes
ride it:

- **`Model.native` → `Condition.native`** (and `Model.NativeWhereExpr` →
  `Condition.Native<T>`; the internal Relation.NativeWhereExpr name is
  unchanged). Pure move — no behavior change; error texts, comments, tests,
  README all repointed. Historical records above spell `Model.native` as
  written at the time.
- **Custom conditions (rung 1 of the escape-hatch ladder): authoring
  design SETTLED, unbuilt** — recorded in
  [native-escape-hatch.md](implemented/native-escape-hatch.md)
  ("Custom conditions" section): `Condition.custom("pkg.name")<Args>({
  matches })` declares the dialect-independent half (package-distributable,
  adapter-free; `matches` at the declaration makes opacity STATIC);
  `AdapterX.Condition.custom(def, fn)` binds the compiler;
  `conditions: { custom: [...] }` mounts; IR arm `{ custom: name, args }`;
  in-process the value carries a symbol-keyed definition ref so the
  matcher needs no registration. Supersedes the old "named custom
  condition kinds" term and the Matcher.Extension evaluator channel
  (`matcher: { conditions: { custom } }` survives as override-only).
  Naming rule applied throughout: "custom" bare only where context
  supplies the noun; namespace nesting, never camelCase compounds.

## Custom conditions BUILT (2026-07-10, same day as the design)

Rung 1 of the escape-hatch ladder, exactly as settled in
[native-escape-hatch.md](implemented/native-escape-hatch.md)
("Custom conditions" section) plus one discovered piece:

- **Core**: `src/query/CustomCondition.ts` (internal shared machinery —
  `Definition<Args>` with an invariant args phantom for binding-site
  inference, the `ref` symbol, `of()`); IR arm `{ custom: name, args }` in
  Query.Condition (plain JSON; the definition rides under the symbol, so
  spreads keep it and JSON.stringify never sees it).
- **Authoring**: `Condition.custom(name)<Args>({ matches? })` →
  `Condition.Custom<Args>` (src/model/Condition.ts). Empty wire names
  refused at declaration.
- **`CustomWhereExpr`** (the discovered piece): the constructor's return is
  a BRANDED WhereExpr with its own `where` overload — a plain-WhereExpr
  overload would swallow `NativeWhereExpr`'s wrong-table check (every
  native extends WhereExpr) and admit bare combinator values the runtime
  reads as criteria. Runtime `where` dispatch keys on the definition
  symbol beside `nativeBrand`.
- **Matcher**: evaluate/supports follow the riding definition to `matches`
  (row in DB SPACE, snake_case + decoded — the same rows ops read;
  three-valued, `undefined` = UNKNOWN). `Matcher.Extension` gained
  `conditions: { custom: { [name]: evaluator } }` — the OVERRIDE channel
  (wins over `matches`, later-extension-wins like ops; also the only way
  to evaluate a rehydrated condition). The unknown-shape error no longer
  points at Orm.configure (that advice belonged to the pre-custom world).
- **Kysely**: constructor gained `options: { conditions: { custom:
  [...] } }`; bindings made by `KyselyAdapter.Condition.custom(def,
  (eb, sql, args) => …)` (class/namespace merge; `eb` deliberately
  DB-wide — a custom condition is not table-bound). Lookup identity-first,
  wire-name fallback for rehydrated conditions; an impostor definition
  meeting a mounted name is refused at COMPILE, two mounted at MOUNT;
  identical bindings dedupe. Options ride into `transaction()`'s inner
  adapter. `qualify` passes the arm through (no own column). No capability
  flag — custom conditions are portable; refusal is per-name at
  compile/evaluate.
- **Registry-free by design** (pinned in tests/registry/unregistered): a
  definition must be declarable in an adapter-free package.

Tests (+23): tests/runtime/custom-conditions.test.ts (evaluation, 3VL,
combinators, JSON wire form, refusals, override channel, derived-serving
restore/degrade incl. via Orm.configure), "custom conditions on real SQL"
in tests/integration/kysely.test.ts (compile, Model.or composition,
unmounted/collision/impostor refusals, transaction ride-through),
tests/types/custom-conditions.test-d.ts (curried declaration, args
checking, binding inference, mount-option shape). Still unbuilt from the
doc: the type-level opacity brand + `matcher: { enabled }` setting.

## Adapter side hoisted to `Adapter.Base` (2026-07-10, hours after the build)

The per-adapter custom-condition surface (`KyselyAdapter.Condition.{Custom,
custom}` namespace, hand-rolled maps/collision logic, per-adapter options
type) was deleted the day it shipped, replaced by common machinery in core
(user direction: portable across adapters, a base adapter class, no loss of
inline inference — a Registry-typed common binder was proposed and REJECTED
for losing package-side inference):

- **`Adapter.Base<P>`** (query/Adapter.ts): abstract class carrying the
  `conditions:` constructor option (`Adapter.Base.Options<P>`), mount-time
  validation (wire-name collision refusal, identical-binding dedupe), and
  `protected customPredicate(condition): P` (identity-first, wire-name
  fallback, impostor refusal; errors prefixed `this.constructor.name`). It
  declares select/count/update/delete ABSTRACT and `implements Adapter`
  once — concrete adapters drop their `implements` clause. The `Adapter`
  interface stays as the structural CONSUMER contract: FakeAdapter and the
  prototype-delegating Orm.transaction guard satisfy it by shape, and an
  adapter locked into a vendor base class implements it directly.
- **Curried compile** — `(args) => P` where `P` is the adapter's
  NATIVE-PREDICATE form (kysely: `NativePredicate<any, any>`, the existing
  type): a custom-condition binding turns args into a rung-3 predicate,
  and the adapter executes it through the same call as a native. This is
  what makes one type parameter carry the whole adapter-specific half (no
  higher-kinded types).
- **`Adapter.Conditions`** (core): `Binding<P>`, `Options<P>`, `Binder<P>`,
  and `binder<P>()` — the typed binder factory. Statics can't reference
  class type parameters, so the binder is the ONE line an adapter writes
  beside its extends clause: `static readonly Condition =
  Adapter.Conditions.binder<P>()`. (The class-expression-factory mixin that
  would let statics inherit was rejected: protected members in mixin bases
  are a declaration-emit minefield.) Public surface unchanged:
  `KyselyAdapter.Condition.custom(def, ({ floor }) => (eb, sql) => ...)`.

Kysely's whole custom-condition contribution is now: the extends clause,
the static binder line, `super(options)`, and a one-line compile arm
(`this.customPredicate(condition)(eb, sql)`). Tests updated to the curried
signature; error-message pins unchanged (the base's wording matches, with
the class-name prefix now coming from `this.constructor.name`).

## Opacity brand + `matcher: { enabled }` (2026-07-10) — native-escape-hatch RESOLVED

The last two open items of docs/implemented/native-escape-hatch.md, built
together as that doc sequenced: ONE exact-vs-derived serving split,
parameterized twice (per-scope by the opacity brand, globally by the
setting). The doc moved `partially-implemented/` → `implemented/` — every
rung is now built or declined by decision. Full deviations in the doc's
"Opacity brand + matcher setting" section; the ledger-worthy mechanics:

- **The mark rides `N`** (`Scope.OpaqueN`, a required-key phantom): the one
  channel every relation-returning method already threads, so Relation.ts
  return types kept their shape. `Scope.OpaqueOf<D>` extracts it off a
  scope body like `BodyNarrow` but is NEVER tag-gated; scope calls
  intersect `Scope.OpaqueNOf` (composition marks transitively); `Ref`/
  `Call` grew an `O` parameter beside `n`; DNF entries and handle chains
  carry `opaque`. Origins: `Condition.native` (always), `Condition.custom`
  without `matches` (`Custom<Args, Opaque>` — overloads at the declarer;
  explicit `Args` turns off inference for anything else), `CombinedWhere`
  through `Model.or`/`and`/`not` values, exists filters both forms.
- **Builder opacity is CONDITIONAL, never overload choice** (`BuildOpaqueN<R>`
  on a generic `where`; same shape on `some`/`none`/`every`): the first cut
  used an opaque-build overload and the documented `(s: any) =>` scope-body
  pattern matched it — `any` satisfies any overload. Under a conditional,
  `any` distributes to a union whose key set drops the mark: degrade to
  TRANSPARENT; `Matcher.supports` stays the runtime truth.
- **`ChainServed` = `Scope.ExactServed` (single and-set set-equal; OR-loads
  have no exact arm) ∨ (`Scope.Served` subset ∧ `DerivedOk`)** where
  DerivedOk = chain transparent ∧ `Orm.MatcherServingEnabled`. For
  all-transparent scopes under the default this is provably today's
  behavior — the existing suite was the regression pin. Aggregate folds
  ride the same gate (runtime folds pass through resolveServed, where the
  one `enabled` guard sits after the exact-identity return).
- **The serves phantom's second contravariant channel** `ExactSpace<D>`:
  one computation is both the demand's "must serve exactly" (opaque entry
  in a single and-set, or every single and-set when disabled) and the
  source's "can serve exactly" (any single and-set; full-set/OR → never).
  Encoding deliberately FLAT — `{ branch: BranchObject<S>; size:
  S["length"] }` (width + invariant size literal = set equality). The
  sketch's nested invariant-function encoding TRIPPED THE RECURSION
  LIMITER inside deep record comparisons — assumed true and cached, the
  documented silent-unsoundness mode — caught only because the
  width-poisoning type pin refused to fail. Duplicated names in one
  and-set overcount `size`: spurious non-match, degrades lazy, sound.
- **Settings channel**: `Registry { settings: { matcher: { enabled:
  false } } }` — the second declaration-merge use. `Orm.configure`'s
  `matcher.enabled` field is TYPED as the registered literal (coherence
  checked where the promise is made; core's internal read widens to
  boolean; the runtime suite bypasses with a cast and says so).
- **Accepted unclosed routes** (types transparent, runtime still degrades):
  opaque calls nested in combinator EXPRESSIONS used as exists filters;
  opaque builds inside path-aggregate filters (`ScalarRef` threading judged
  not worth its surface); the adapter-dependent matcher-blind subquery case
  (no static brand can see adapter config).

Tests (+13): tests/types/opacity.test-d.ts (brand origins + propagation,
the access-path matrix, exact-channel demand poisoning),
tests/runtime/matcher-enabled.test.ts (derived → database, bare/exact stay
served, deeper-chain-off-exact lazy, explicit uses ungoverned),
tests/registry/settings (third Registry fixture program: flipped
loadedness + the configure coherence refusal). Typecheck time unchanged.

## Plugins become the single adapter extension entry (2026-07-11)

Two revisions to the 2026-07-09 plugin seam and the 2026-07-10 mounting
surface, folding the latter into the former
([implemented/plugins.md](implemented/plugins.md) "Construction-time
composition & the conditions facet"):

- **Construction-time composition**: an implementation's plugins are just
  the DEFAULT set — `Adapter.Base` takes them as the second `super`
  argument; the consumer's `plugins` constructor option in its ARRAY form
  mounts OUTERMOST, wrapping them (added observability sees everything,
  shipped cures stay closest to the adapter). The array form is
  append-only — defaults are the adapter's contract; surgery takes the
  option's FUNCTION form (added the same day): `plugins: (defaults) =>
  [...]` receives the default set and returns the ENTIRE stack, with
  binding collection and capability contributions following its return.
  KyselyAdapter thereby gained middleware mounting (it previously had no
  `plugins` at all); FakeAdapter keeps its own structural `plugins`
  option unchanged (it implements the interface by shape, not via Base).
- **Custom-condition bindings became a plugin facet**
  (`Plugin.conditions`), the second declarative facet after
  `capabilities`: `Adapter.Base` collects bindings from the composed
  stack at construction — same refusals, now naming BOTH plugins on a
  cross-plugin wire-name collision; identical bindings dedupe across
  plugins. `Adapter.Conditions.Options` and the `conditions: { custom:
  [...] }` constructor entry are DELETED: a condition package's adapter
  subpath exports a plugin, and every extension a library ships is
  mounted the same way. `Plugin<P = any>` — generic only for the
  bindings' predicate form; the `any` default keeps plain middleware
  mountable anywhere while concretely-typed foreign bindings are refused
  at a concretely-typed constructor (pinned in
  tests/types/custom-conditions.test-d.ts).
- typed-capabilities.md gained a note: the capability fold's source moves
  to the construction site (a constructor generic over the plugins tuple)
  when that design lands.

Tests: construction-composition describe in tests/runtime/plugins.test.ts
(consumer-outside-default order, default-set-alone, default capability
contribution, binding mounts across both sets, cross-plugin collision
naming both); integration mounting spells migrated + a both-facets pin
(middleware observes while bindings compile). 505 tests, typecheck clean.

## Projection (2026-07-11)

The value world ([implemented/projection.md](implemented/projection.md),
moved from designing/ with the build): `select` is the world switch OUT
of records — a partial record is not a record — and the return type IS
the switch.

- **IR**: `Select.projection` — an ordered entries ARRAY (the index IS
  the row alias, `$p:<index>`, synthesized and positional — caller keys
  are TS properties that never become SQL identifiers; the 63-byte
  truncation lesson) of `{ column }` / `{ scalar }` values, plus
  `distinct`. Presence implies `includes: []`. Gates: projection
  entries reify as pseudo-conditions in `Lower.assertCapabilities` (the
  `orderConditions` pattern), so scalar entries gate on
  `scalarSubqueries` in every walker.
- **Surfaces**: `select` (object pick over `where`'s refs) returns the
  `ProjectedRelation<Inst, N, R>` interface (the GroupedRelation
  precedent — no `I`, no serving phantom, no opacity, no scope
  methods; `where`/`order`/`limit`/`offset`/`distinct`/`all` only);
  `pluck` chain-terminates with one unwrapped ref (`key: ""` in the
  IR); `ids()` = pluck of `id`. Entry narrowing: `ProjectedValue` looks
  the ref's `refName` up in `N` (a FLAT indexed read) with the ref's
  own `V` as the fallback; `(m: any) =>` picks degrade benignly (the
  conditional unions both arms wide).
- **Decode**: per-entry codecs — own columns by their own codec,
  scalars through `decodeScalar` = `decodeAggregate` + the model-class
  recovery walk (`modelByName` BFS over settled association targets,
  `propForColumn` reversing the snake mapping) for min/max and
  singular-path columns.
- **Adapters**: kysely compiles entries natively (`eb.ref(col)` /
  `compileScalar(...)` aliased positionally, `.distinct()`);
  FakeAdapter projects directly (`matcher.scalar` per scalar entry)
  and dedupes BEFORE limit/offset like SQL. The shared raw-layer
  dedupe is `src/query/Distinct.ts` (RecordTuple.deep over the value
  tuple, verbatim; Temporal values intern by value since record-tuple
  3.0.0's kind registry, 2026-07-12; raw JS Dates — client parser
  defaults, never wire data — are refused as foreign, the parser
  passes text through instead).
- **Plugins** (both subpath exports + build entries):
  `lower-projection` — the column-only cure (strip the field, plain
  select, map by index, dedupe raw tuples; scalar entries
  backstop-throw, the partial-cure rule); `lower-scalar-aggregates` —
  the decorrelation cure and the first capability-CONTRIBUTING plugin
  (`scalarSubqueries`): eq-routed condition splice (one `group` round
  trip keyed by the routing FK via `context.run`, 3VL through
  `Matcher.defaults`, absent groups get the empty-set value via a
  NOT-IN arm), projection-position composed plan (column residue + the
  outer id delegated inward, per-outer-id merge, distinct hoisted with
  limit/offset — full tuples dedupe after the merge), and named
  refusals for everything else v1 can't execute: order position,
  scalar-vs-outer-column, singular paths, multi-hop, include-node
  scalars, scalars under NOT (the splice is two-valued; NOT of UNKNOWN
  ≠ NOT of FALSE — and/or splice soundly), scalars nested in
  subquery/exists filters, group-less adapters.
  `lower-uncorrelated-subqueries` grew the projection descent (nested
  subqueries inside scalar entries lower in place). Mount order is
  contract: the cure OUTERMOST of lower-projection.
- **Statics**: `select`/`pluck`/`ids` join relationMethods (and thereby
  the reserved scope names).

Tests (+54): tests/types/projection.test-d.ts (row/narrowing/pluck
types, any-degradation, the projected-world negative space — record
verbs, scope methods, and record-world `distinct` all absent),
tests/runtime/projection.test.ts (IR pins, entry decode, alias
discipline incl. a JSON wire-hop plugin and 63-byte-unsafe keys, the
distinct matrix — NULLs equal, jsonb key order, Temporal raw layer,
distinct-before-limit — and the gate in all three positions on the
stripped fixture), tests/runtime/projection-plugins.test.ts (both cures
end to end, cure-outermost composition, the distinct hoist, splice
isomorphism vs the capable adapter, count/updateAll through the splice,
the full v1 refusal matrix — each before any round trip),
plus "projection on real SQL" in tests/integration/kysely.test.ts
(pg string-count decode, DISTINCT with NULLs, positional aliases,
kysely↔FakeAdapter isomorphism). 561 tests, typecheck clean; the
width-poisoning pins re-ran green with the new surfaces.

## Plugins move to src/plugins/ (2026-07-11)

The three lowering plugins relocate from the src/ root to
`src/plugins/`, and — the adapters/kysely precedent: the directory IS
the public path — their subpath exports follow:
`@pretty-good/orm/plugins/lower-uncorrelated-subqueries`,
`@pretty-good/orm/plugins/lower-projection`,
`@pretty-good/orm/plugins/lower-scalar-aggregates` (package.json exports +
tsdown entries now emit `dist/plugins/*`). Plugin NAME strings (the
`name:` identity, error prefixes) are unchanged — the name is the
plugin's identity, not its address. Unpublished package, so no
compatibility shim; future plugins (the forwarded-scopes trio) land
under the same prefix. 561 tests unchanged.

## Mounting lists compose by flattening (2026-07-11)

The Vite `PluginOption` shape on every plugin mounting surface
([implemented/plugins.md](implemented/plugins.md) "Mounting lists
compose by flattening"): `Adapter.PluginEntry<P>` = a plugin, a nested
readonly list (a PRESET — one factory returning a stack slice composes
as one entry, mounting adjacently in its own order), or
`false`/`null`/`undefined` (conditionals — `debug && tracing()`).
`Adapter.flattenPlugins` resolves depth-first, order-preserving, at the
mounting boundary: both `Adapter.Base` constructor channels (the
`plugins` option's array AND function forms, the defaults `super`
argument) and FakeAdapter's structural option. The resolved
`Adapter.plugins` member stays FLAT — dispatch, the capability fold,
and binding collection never see nesting; the function form receives
flat defaults. Two existing wrong-P refusal pins moved lines (the
union-typed entry reports at the entry, not the property) — refusals
unchanged. The rest of Vite's vocabulary was surveyed and DECLINED with
reasons recorded in plugins.md: Promise entries (construction is
synchronous; async setup settles lazily on first execute), `apply`
(falsy entries + request.kind already fork both axes),
`enforce`/`order` (the refused duplicate-hook arbitration; the
house alternative if ever needed = mount-time REFUSAL of a bad stack,
never reordering), `api` (siblings reachable via
context.adapter.plugins already), config hooks (the declarative facets
are this), per-environment instances (per-adapter mounting is the
model; the shared-instances-across-tx caveat recorded). Tests (+4):
preset/falsy flattening in array form, defaults channel + function
form (flat defaults in, nested return out), declarative facets through
nesting, FakeAdapter parity. 565 tests, typecheck clean.

## Forwarded scopes (2026-07-12)

[implemented/forwarded-scopes.md](implemented/forwarded-scopes.md) built
to its full sequencing, one day after the design; deviations are
recorded in its status header. What shipped, in the design's five steps:

1. **The conditions-only contract.** The first-application probe
   (`scopeBodyConditions` in Relation.ts): apply the def, diff the
   relation's state — identity first (same model, append-only
   conditions PREFIX by element reference; a rebuilt relation reads
   "not a filter over your argument"), then the moved-state refusals
   (order/limit/offset/includes/adapter, each named). One mechanism,
   two consumers: the chain wrapper reads the scope's condition group
   from the same diff, and `scopeCallConditions` probes fresh
   relations for every scope-expression position. The
   REGISTRATION-time probe for non-curried bodies was dropped as
   unimplementable (no class exists at `.scope()`; associations only
   at subclass fields). Type half: `FilterRelation<Inst, Scopes, N, T>`
   (Relation.ts) — the parallel recursive interface (`where`'s five
   arms, `narrow`, earlier-block scope methods, relTypes phantom in
   both directions, no `I`); `Define.scope`'s constraint instantiates
   it, and `Scope.Def`'s return tightened from `object` to the
   phantom-carrying shape (a Promise no longer typechecks). The
   scopeCallConditions order/limit carve-out comment is gone — nothing
   is left to ignore.
2. **Group + annex emission.** `Query.scope` (the IR module's first
   runtime export; `Query` is now a VALUE export of the package index,
   the Adapter precedent) and the typed optional annex field on the
   `and` arm; the wire-only `{ scope: { name, args }, model }` arm
   joined the Condition union, and both reference executors got
   explicit execute-or-throws for it (kysely compile, matcher
   evaluate3 — each naming the lower-scopes plugin; `qualify` passes
   arms through). Both call sites emit annexed groups (the chain
   wrapper appends `scopeGroup(...)`; `scopeCallConditions` returns
   one), so composition nests and dnfCondition's or-of-groups falls
   out. Existing-pin sweep: 13 pins across 9 suites gained the `and`
   level through the JSON-normalize helper (`tests/helpers/ir.ts` —
   the wire view, annex shed).
3. **`@pretty-good/orm/plugins/flatten-scopes`** — annex strip + single-member
   unwrap (`{ and: [c] } ≡ c`), full statement surface (conditions,
   includes + aggregate scalars, order/projection scalars);
   multi-member and empty groups stay.
4. **`@pretty-good/orm/plugins/forward-scopes`** — the outermost-first swap
   across every condition position; contributes `nativeConditions` and
   owns the native story per the partial-cure rule (bare native →
   "wrap it in a scope"; native under an unsendable-args group → loud,
   naming the arg — kept groups DESCEND with context so inner calls
   still swap); args serializability = JSON round-trip fidelity
   (undefined counts as unsendable).
5. **`@pretty-good/orm/plugins/lower-scopes`** — the name→class registry (the
   `modelName` static, never eager reflection — the module-scope TDZ
   hazard), arm resolution through `scopeChainConditions` (arms
   resolve to exactly the group a local call emits), unknown
   model/scope refusals, and the load-bearing `context.run` RE-ENTRY
   (gates run again over the RESOLVED statement — pinned: a backend
   def introducing a native on an incapable backend refuses before any
   round trip, and an outer recorder observes both the armed and the
   resolved statement).

Tests: +37 (tests/runtime/forwarded-scopes.test.ts — refusal matrix,
annex spread/rebuild pins, empty-group truth, gates-through-groups,
the two-edge JSON-hop rig with divergent defs pinning backend
authority, native-bodied scope end to end, all six positions, flatten
parity + the known-empty fast-path restoration;
tests/types/filter-body.test-d.ts — unwritable refused states
including one-call-deep, every where arm writable, `(q: any)`
advisory, both phantom directions; three integration pins — empty
group compiles `1=1` on PGlite, carriers inside groups + filterAs
through a group, and the two edges over real SQL with a NATIVE-bodied
backend def). package.json/tsdown grew the three plugin entries.
602 tests, typecheck clean.

## 2026-10-18: Effect-first follow-ups (housekeeping on the built rework)

Four decisions from the Effect-first review list, folded in together
(record: docs/implemented/effect.md §3, §5, §14; this entry amends the
2026-10-15 build):

1. **Exact and accepting record types.** A query result is the exact
   state (a bare member is `Lazy<V>`, a bare verb `Lazy<number>`; `await`
   and `yield*` read one type), inferred and never spelled by hand. The
   hand-written `Model.RecordType<Inst, I>` and `Preload.Resolved<typeof
   spec>` are the accepting form for parameters ("at least this loaded"),
   where unserved members are `V | Lazy<V>` (names settled 2026-10-20: the
   first cut put the public name on the exact form). One `Loadedness` mode
   parameter threads the record module's `RecordType`, the handle
   branches, sub-handles, the aggregate verb surface and the include door.
   `MaybeLazy` deleted. `Model.is` narrows to the accepting form (a value
   of unknown state may carry loaded members, so a union of records
   narrows honestly both ways). The exact form is public as
   `Model.RecordType.Strict<Inst, I, N>` (a type-only namespace merged onto
   the alias), for pins, `satisfies`, and parameters that want a fresh
   result and refuse a more-loaded one.
2. **The per-model adapter override deleted** (`SomeModel.adapter =`,
   the static, the reserved scope name, the `state.model.adapter` rung).
   Resolution is `.on(adapter)`, then the `Orm.Adapter` service. The
   declared successor (a per-model adapter service) is recorded as a
   follow-up in effect.md §11.
3. **Phantom readers on a required key.** `Adapter.FailureOf`,
   `QueryEntry`, `NativeTables` match a required `declare` member and
   guard `any` explicitly (`Adapter.IsAny`), instead of landing on the
   undeclared arm through the weak-type rule. `Adapter.Base` and the
   kysely adapter declare the phantoms as required. A phantom declared
   optional is refused by name (`Orm.TypeError` in the reader, 2026-10-20),
   never read as undeclared.
4. **Lint lands.** `eslint.config.js` with
   `@typescript-eslint/no-floating-promises` (`checkThenables: true`) over
   the type-aware project service; two dropped terminals in the sandbox
   playground fixed. driver-dates.md moved to docs/implemented/.
5. **Package manager pinned** (2026-10-20): `packageManager: pnpm@12.3.4`
   in package.json and `mise.toml` (`pnpm = "12.3.4"`), so every tool
   resolves the same pnpm and the store the lockfile was linked from.

1257 tests, typecheck and lint clean.

## 2026-10-22: Writes (the persistence lifecycle)

Built from [docs/implemented/writes.md](implemented/writes.md) (designed
2026-10-21, moved from docs/designing/ with its "As built" section) over
the plan at docs/plans/2026-10-21-writes.md, inline in one
session with code reviews after Tasks 4, 7 and 9 and over the whole
diff. Closes gaps.md §1 (writes) and §5 (validations and hooks).

1. **The Insert IR and the verbs.** `Query.Insert { rows, returning?,
   onConflict? }`, `Query.Update.returning`, `Adapter.Result` keyed on
   the `returning` flag, `Adapter.insert` on the kysely adapter (MySQL
   emulates `returning`: one insert per row then a select by the insert
   id, an update then a select by the id arm) and FakeAdapter
   (auto-increment ids, declared `unique` sets, defaults and NULLs
   filled). `create` (one or many; model, relation, handle), `insertAll`
   with `onConflict: "skip"`, `record.update` (a NEW record from the
   returned row; the receiver is immutable and columns readonly),
   `record.delete`, `upsert`/`upsertAll` (conflict targets a typed dialect
   capability, `conflictTargets`, defaulting to the primary key where the
   dialect has one, refused by name on MySQL; `update` picks columns,
   refusals ride the return type), `findOrCreateBy` (select, insert-skip,
   select; `null` criteria refused). `values`/`changes` statics and the
   verbs join the reserved names.
2. **Payloads.** `Model.Values`/`Model.Changes` derived from the column
   brands (`orm/generated`, `orm/generate` carrying E and R as a type
   argument of the brand, `orm/default`, `orm/immutable`,
   `orm/lockVersion`), the relation's single-valued narrowing filling
   columns, excess keys refused (`Payload.Only`), tags checked at the
   door, the exactly-one-of rule for required references. Association
   slots: a record points, a plain object (or `Target.values`) inserts,
   `Target.changes` patches; belongsTo members first, then the row, then
   the has side with the keys injected (the association's own routing
   columns, read off `As`/`FK` phantoms on the has-side types); the
   returned record is loaded as far as the payload built (`IncludesOf`);
   a has-side record is re-parented through its own update pipeline, one
   already pointing is left alone; `handle.create` on hasMany handles in
   every state and on the exact unloaded hasOne handle.
3. **Generation and hooks.** `Column.generate(make, { onUpdate })`,
   `Column.createdAt`/`updatedAt` over `Clock`, the `.generate` chain
   step (`Model.generate(fn, options)`, `q` typed with earlier blocks),
   explicit wins, bulk verbs apply `onUpdate` generators and refuse
   row-aware ones by name. Hooks are body methods found by reserved name
   (`validate`, `before*`, `after*`), `this` the draft or the record,
   one context object (`tx`, `previous`, `changes`), patch-returning
   before-hooks whose patch type narrows the returned record, E and R
   threading to the terminals, promise hooks as defects, nested models'
   hooks inside the parent's transaction.
4. **Presence, errors, transactions.** belongsTo and polymorphic presence
   from the key columns, `Association.hasOne.required`, a required member
   with no row as `DecodeFailed.MissingRequiredAssociation`;
   `Orm.ValidationFailed` (encode-on-write and `validate`) and
   `Orm.StaleRecord` (zero rows, `Column.lockVersion`, a nested `changes`
   with nothing to reach), `Orm.WriteError` one wide alias; a write of
   more than one statement or with hooks runs in a transaction
   (`Orm.transactionOver`), joined or opened, refused without `begin`;
   the after-hook's record is the record returned when the write joined.
5. **Type-system work the build surfaced**, recorded in writes.md §15:
   non-distributive slot folds that stop at the constraint union; empty
   phantom pieces resolving to `unknown` (the recursion limiter counts
   shared identities, found with an instrumented tsc); the record
   template naming the include tree only as an alias argument;
   `HandleCreate` as a mapped type over the target; `RecordMark` carrying
   the instance only.

Rename rig: payload keys on every verb, slot keys, the branded forms,
handle create, the pickers, `.generate` block keys and draft reads, hook
`changes` reads and patch literals all rename with their columns and
associations (the `generate` and `patch` doors intersect their argument
with the homomorphic block type, the `where` door's shape).

1424 tests, typecheck and lint clean.

## 2026-10-22: Has-side inverses, `Column.foreignKey`, the key-name stamp

Plan: `docs/plans/2026-10-22-has-side-inverses.md`. Built
inline in four tasks with a code review after Task 3 and over the whole
diff at the end; the rulings are in the plan's ledger and summarized in
docs/implemented/inverse-associations.md (the 2026-10-22 addendum),
renamable-references.md and writes.md §15.

1. **`Column.foreignKey`** replaces `Column.tag` (the combinator, its
   error text, the babel recognizer); the type-level readers keep their
   names (`TagOf`, `Untagged`, `ValidTags`).
2. **The key-name stamp.** `define` re-brands every tagged column with
   `orm/prop:<property>` (`Column.Named`, through `Nullable`; `Column.NameOf`
   reads it), so a belongsTo's picked key is known BY NAME to the payload
   types (`Payload.ReferenceKeyColumns`); the unique-owner-tagged-column
   guess is gone. A picked key must carry its target's tag
   (`Association.OwnForeignKey`), so every picked key is stamped; stamping
   every column was tried and rejected (every hover would carry the brand).
   A payload supplying a reference member and its key column with a
   different value is refused at runtime (`ValidationFailed` at the key,
   root and nested, inline values and `changes` included).
3. **Inverses on the has side.** `hasMany`/`hasOne`/`hasOne.required`
   take a required `{ inverse: (c) => c.member }` naming the belongsTo or
   polymorphic belongsTo on the child; `as`, the has-side `foreignKey`
   picker, `HasOptions`, `PolymorphicNames` and the `<ownerModel>_id`
   default are deleted; `belongsTo` takes no `inverse`. Reflection
   (`Reflect_.inverseMember`, `polymorphicRouting`, `hasForeignKey`)
   refuses by name a missing member, a member of another kind, a belongsTo
   targeting another class, a polymorphic member not listing the owner, at
   the owner's first reflection; nothing scans. `Payload.InjectedKeys<Child, A>`
   is a lookup off the named member; `RoutedMembers` reads a picked key by
   its stamp. A has-side child supplying an injected key that disagrees
   with its parent is refused (handle create and insertAll, nested slots).
4. **Rename rig and docs.** The rig pins the has-side selector in both
   directions and the belongsTo picker; the three design docs carry the
   amendment; README's examples follow.

1429 tests, typecheck and lint clean.

## 2026-10-23: Polymorphic tags

Plan: `docs/plans/2026-10-23-polymorphic-tags.md`. Built
inline in eight tasks with a code review after Task 6 and over the whole
diff at the end; the rulings are in the plan's ledger
(`.superpowers/sdd/2026-10-23-polymorphic-tags/progress.md`) and
summarized in renamable-references.md ("The polymorphic id column is a
union") and writes.md §3 and §15 (the 2026-10-23 amendment).

1. **The union id column.** `Column.PolymorphicRef.columns` emits a
   `Schema.Union` of one single-target `Column.foreignKey` per target
   (`Column.foreignKey(Model.self)` for a self target) over the picked
   base; `Column.info` folds a same-kind union into one declaration (tags
   merged, every other declaration must agree, refused by name otherwise;
   a union mixing columns with non-columns refused too); `NameOf`, the
   brand readers and `define`'s self rewrite distribute over the union.
2. **The subset rule.** `Relation.TagsAgree` reads per union member of the
   value: a stacked tag passes on one overlap, a union's members must each
   overlap; `find` checks tags too (`Relation.ValidId`).
3. **The `ref` reader.** `note.subject.ref` on the unloaded polymorphic
   handle, typed per target (`Association.Reference`), read off the row
   through the target's id kind, the load's `DecodeFailed` on drift.
   (Amended 2026-10-23, the review fixes below: under the pair layout the
   id is typed as the owner's id column, which is what the runtime
   decodes it through.)
4. **The stamp widened.** `Column.Named` stamps tagged, discriminator and
   polymorphic-ref columns; the single-column presets take the targets
   thunk (babel splits it; the member checks it at resolution);
   `PolymorphicBelongsTo<Ts, Key, TypeKey>`; `ReferenceKeyColumns` and
   `RoutedMembers` read the stamped names before the conventions.
5. **"Both" refused on every door** (`Payload.NoDoubleReference`);
   `RequiredReferences` keeps the neither half.
6. **The minors.** `serveParent` once per branch, the dead has-side `ref`
   arm deleted, `inverseMember` memoized once settled, `RoutedMembers`'s
   belongsTo arm stamp-first with `SameTypeAs` and `InjectedOf`'s `Owner`
   deleted, one disagreement helper, the column-level `onUpdate` flag on
   the generate phantom (`Column.IsUpdateGenerated`, counted by the upsert
   default set), `Orm.transactionOver(base, use, { what, why })`.
7. **Rename rig and docs.** The rig pins a union id column's member
   thunks, a preset's targets thunk, the picked union column and the
   `ref` read's receiver.

Not in this plan (deferred, on record): the exactly-one-of fold over
nested slot elements; `Column.encode`'s full encode on read-side callers;
association `dependent`; the `hook-this-is-draft` lint rule; the review's
deferred minors in the ledger (an id-column tag cross-check at
reflection, `ref` skipping the declared-targets agreement check, tag
dedupe, a `ref` memo, the presets' unused `Targets` parameter, an `info`
fold memo).


## 2026-10-23: The foreign-key list form (reversing the union id column)

Plan: docs/plans/2026-10-23-foreign-key-list.md; the ledger
under `.superpowers/sdd/2026-10-23-foreign-key-list/`. The same day's
polymorphic-tags build typed the polymorphic id column as a runtime
`Schema.Union` of one foreign key per target, which had to read the
targets thunk at define time to know the member count and so started
every code-split import at module evaluation; this plan replaces it with
a list form of `Column.foreignKey`, one brand whose key is the union of
the targets' tags, stored and resolved lazily like the single form, and
deletes everything that existed only for the union.

1. **`Column.foreignKey(() => [User, Team])`.** One brand, union key,
   `Model.self` allowed in the list (`define` replaces the key in the
   type and stamps the owner's name for the runtime), a duplicate or
   empty list refused by name at resolution. `Column.Untagged` strips the
   union-keyed brand; the subset rule reads stacked and listed tags apart
   (`Column.StackedTags`, `Column.ListedTags`) so a shared primary key
   still fits either column. `IdUnion`, the `Column.info` fold,
   `MemberDisagrees` and the member-wise self rewrite are gone.
2. **The keyed spread.** `Column.PolymorphicRef.columns({ subjectType:
   "type", subjectId: "id" }, () => [User, Team])`, a homomorphic mapped
   type over the names object (exactly one key per role, refused by name
   otherwise), so the keys rename into the pickers and payloads; the
   name-string form is gone.
3. **Polymorphic columns are the presets.** A member's type column must
   be `Column.PolymorphicRef.discriminator` (refused at reflection) and
   its id column must carry every target's tag (refused at resolution,
   through `Column.settledTags`); the pickers demand both at the type
   level (`DiscriminatorFor`, `IdTagsFor`). The hand-written
   discriminator refusal under `include.keepColumns` is deleted.
4. **The id is stamped** (`orm/prop:id`), so a belongsTo over
   `() => this.id` has a named key.
5. **The minors.** `ref` is parsed once per record and member and
   resolves the type through the declared-targets checks the load runs
   (`Reflect_.peekPolymorphicTargets`); the presets' unused `Targets`
   type parameters are gone.

## 2026-10-23: The remaining minors from the four October ledgers

Plan: docs/plans/2026-10-23-minors.md; the ledger under
`.superpowers/sdd/2026-10-23-minors/`. The deferred minors of the writes,
has-side inverses, polymorphic tags and foreign-key list ledgers, closed
in three tasks; everything else those ledgers deferred was either built
in an earlier pass or is a feature with its own design, listed at the end
so the record is closed.

1. **The reference rules fold over the elements of a nested slot**
   (`Payload.NestedReferences`, writes.md §3 and §15). Every inline
   insert a payload carries, singular or a tuple element, plain or
   `Target.values`, is checked as a payload of its target: "neither" with
   the owner's injected columns counted as supplied for a has-side slot
   (a belongsTo slot injects nothing), "both" as the element spells it,
   recursively through the element's own slots. Built as `NestedError`
   is: non-distributive, tuple elements only, `unknown` at a union or a
   non-tuple array, so the hook-type cycle guard holds; the elements are
   keyed by index as a plain object, since a second tuple drags the array
   methods into the comparison. Intersected on every door that carried
   `RequiredReferences` or `NoDoubleReference`.
2. **Three small cleanups.** `Column.UnionToIntersection` is exported and
   the copies in Record.ts and Relation.ts are gone; `Column.peekTags`
   resolves the thunks once and reads the names it resolved;
   `Reflect_.Meta.propNames` is the column-to-property reverse map, built
   once at reflection and read by `Write.propOf`, the scope fill and
   `polymorphicReference` instead of a scan per call.
3. **The record.** writes.md §15 names the fold and drops the two minors
   that are now built from its left-open list.

Deferred items the plan declines, and why: `Column.encode`'s full encode
on read-side callers (no measured cost, and the design asked for it);
association `dependent` on delete and the `hook-this-is-draft` lint rule
(features with their own designs); the README's em dashes (the user's
prose throughout, a separate style pass). Everything else the four
ledgers deferred landed in the polymorphic-tags Task 7 or the
foreign-key-list Task 5.

## 2026-10-23: Review fixes after the minors plan

Ledger: `.superpowers/sdd/2026-10-23-review-fixes/progress.md`. The
minors plan's final code review surfaced eight findings in the
uncommitted builds around it (writes, has-side inverses, polymorphic
tags, the foreign-key list form); each was pinned RED, then fixed.

1. **`Column.own` sees through `Schema.brand`.** A brand over a
   `Nullable` tagged column crashed `define()` (the brand wrapper has no
   `members`); the wrapped schema is owned and branded again. The self
   rewrite and the `orm/owner` stamp are independent and both apply, so a
   stacked self form over a list naming `Model.self` keeps the owner
   (and a list naming it twice is refused); `tags` reports each tag once.
   2026-10-24: that shape is fully supported at the type level too
   (`OwnSelf` recurses beneath a stacked self brand; `Column.Untagged`'s
   brand splitting reads the constituents off the brand map), see
   renamable-references.md "The value-type rule".
2. **A has-side child's inverse is typed as served.** A record passed as
   the inverse (`user.paymentMethods.create({ ..., user })`, or the same
   element under a nested slot) is a bare exact owner record in the
   type, as `Write.serveParent` makes it (writes.md §15). The inverse
   members carry a `Served` mark in `BuiltIncludes`' intersection, read
   by `Payload.Outcome`; a homomorphic rewrite of the payload reproduced
   the hook-type cycle and was dropped.
3. **`ref.id` under the pair layout is the owner's id column**
   (`Association.Reference<T, Id>`, `Association.ReferenceId`), since the
   runtime decodes it through that column; a single-column layout keeps
   the target's id per arm. (Superseded 2026-10-24: the value-type rule
   of `Column.foreignKey` makes the pair's id column equal to every
   target's id, so `ref.id` is the target's id in every layout,
   `Association.Reference<T>`, and `ReferenceId` is gone; see
   renamable-references.md "The value-type rule".)
4. **A null reference reads before split targets settle**: the row is
   parsed first, and a null reference is `undefined` with no targets.
5. **The has-side disagreement names the member.** A child created under
   a parent whose inverse member points elsewhere is refused at the
   member, naming the member, the parent and the injected column with
   both values (previously at the injected key column, which the payload
   never carried).
6. **`serveParent` takes the caller's injected columns and a parent built
   once per node** (shared by every has-side branch);
   `routedThroughInjected` is the one helper for the routed-member set.
7. **`Payload.ChildValues`/`ChildRows` lose the dead `Owner` parameter.**
8. (Folded into 1: the stacked self forms keep `orm/owner`.)


## 2026-10-28: Associations in the chain, refs by name (traits, Phase A)

Ledger: `.superpowers/sdd/2026-10-27-traits/progress.md`. The first of
three phases of the traits build (`docs/implemented/traits.md`, plan
`docs/plans/2026-10-27-traits.md`): the two changes the
design makes to models themselves before any trait exists.

1. **`.associations((Base) => class extends Base { ... })` is the one
   home for associations.** A chain step before every `.scope`, so a
   scope body filters through a member. Layers are class expressions
   over the define base, applied inside `base()`; the host's prototype
   chain is the base, the layers in order, then the class. Reflection
   instantiates the outermost layer beside the class instance and
   refuses an association declared in the class body (naming the step)
   and a method, field, accessor or static declared in the step (naming
   the body). Both refusals are runtime ones: a type-level check of the
   step's members reads their types during base resolution and cycles
   when two models each name the other in their steps, the topology the
   step exists for. The lint rule `association-in-chain` covers both
   directions (eslint-plugin.md). Every fixture, the sandbox models and
   the README moved.
2. **Every key filter over an instance tests the key's name against
   chain-carried key sets** (`Record_.Keys` on the instance, written
   fresh per step; `KeysOf`, `IsColumnKey`, `IsAssociationKey`), never
   `Inst[K]`. The rule reaches further than the design's `as` clauses:
   a kind or target test on an association member in a key filter, or
   an index-mapped union over every key, cycles over a parent read from
   its child's chain body just the same. Those tests moved to value
   positions (the `Values` and `Changes` slot arms, where a plural
   member's slot is `never`; the polymorphic exclusion in `WhereRefs`
   and `PathRefs`, where a polymorphic member's ref is an
   `Orm.TypeError`), the unions test the name before reading
   (`RowUpdateColumns`, `GeneratorFailure`, `GeneratorRequirements`),
   `RoutedMembers` ranges over the loaded branches only, and
   `Scope.DefInst` reads the body's return type (inferring its parameter
   type cycles). The D2 topology (parent pointing back, child scope
   filtering through it) and the counter-cache shape (`updateAll` on the
   parent and an include through it from the child's chain body) are
   pinned in `tests/types/refs-by-name.test-d.ts`.
3. **An instance type with no key sets is refused where a refs type is
   built over it** (no fallback to value inspection): the mapped type's
   `as` clause sends every key to `"~orm.typeError"` and the value
   becomes the message, so the result is `Orm.TypeError` by shape and
   the fine case adds nothing. Two shapes were tried and rejected with
   evidence in the ledger: a conditional wrapper at the top of the alias
   (a conditional contextual parameter type is re-instantiated under the
   inference mapper and compared structurally, which cycles from a
   parent's heritage) and an intersected refusal member (the fine case
   stops being a weak type, so `where({ nope })` passes). `Includes`
   carries the refusal on its symbol-keyed constituent, since a
   conditional around its branch keys hides them from `Model.scoped`'s
   target inference. `KeysOf<any>` is the empty sets, so the schema
   seam over a generic static's `ReturnType` stays vacuous.
4. **Two limits remain, both pinned in `refs-by-name.test-d.ts`**: a
   child's heritage reaching the parent's has-many back to the child
   (TS2506 at the child, TS7022 at the parent's member; the cure is a
   scope on the parent), and `Parent.create(...)` from a child's chain
   body (the required-slot arm and `ReferenceKeys` must read every
   member's kind to find the required references; `insertAll`, which has
   no slots, or a static on the parent is the cure).
   `RecordType<Parent>.update(...)` from a child's chain body cycles
   through the body-hook `this`-typed signatures that Phase B replaces
   (`PatchOf`, `HookFailure`), and is pinned there; its other reader,
   `NoDoubleReference`, now ranges over the payload's own keys.
5. **Review fixes (Phase A gate)**: a later `.associations` step
   redeclaring an earlier step's member, and a class-body association
   shadowing a step's, are refused at first reflection (each layer's
   wrapper snapshots the instance's own entries under reflection, and
   reflection compares value identities across the snapshots and against
   the class instance); the compiler already refuses the common case as
   TS2416, the runtime catches a cast. `Object.hasOwn` replaces `in`
   over the columns literal. A class passed in place of a factory meets
   the step's own message. The definition is built after the layer
   reduce (no placeholder). The implemented-doc examples moved to the
   step form.

## 2026-10-28: Hooks as a chain step, afterCommit, noImplicitOverride (traits, Phase B)

Ledger: `.superpowers/sdd/2026-10-27-traits/progress.md`. The second
phase of the traits build: writes.md §6 is reopened and amended.

1. **`.hooks({...})` blocks on the chain** (`Define.hooks`), repeatable,
   typed over the chain's instance at that step (`Payload.HookBlock`,
   `HookFn`, `HookSubject`, `HookContext`, `HookResult`; a key that is
   not a hook name is refused). The draft or record is the first
   argument, the context second; a trait's parameters will ride third.
   The chain carries its blocks on the instance as a tuple phantom
   (`Record_.Hooks`, `HooksOf`), and `HookFailure`, `HookRequirements`
   and `PatchOf` fold over it (the patch type across blocks is the union
   of the blocks' patches). The seven optional methods left
   `Payload.HookTypes`; the phantom stays. The hook names left the
   reserved column names. `Model.HookBlock<T>` types a block outside the
   chain. `.associations` is unavailable after a free step
   (`FreeSteps`).
2. **The runner walks the blocks in chain order** (`Reflect_.Meta.hooks`
   is a map of name to functions; `Reflect_.hooksOf`): a before-hook's
   patch merges over the draft before the next block sees it,
   `validate` runs every block and concatenates `ValidationFailed`
   issues into one failure naming the host (a failure of another kind
   stops at the first), after-hooks run in order. `invoke` calls
   `fn(subject, context)`; nothing binds `this`.
3. **`afterCommit`**, the eighth hook: `Orm.transactionOver` keeps a
   commit queue per opened transaction (`Orm.afterCommit(tx, run)`
   enqueues; a joined call enqueues onto the opener's queue), run after
   the commit in order and discarded on rollback. The verbs enqueue the
   model's blocks with the record built over the adapter the
   transaction was opened over; a failure is the hook's own on the
   owning terminal. Its context is the update pair without `tx`.
4. **`noImplicitOverride` is on.** Two test members gained `override`.
5. **A finding for the user**: from a parent's chain body, an eager
   reference to the child class or to the parent's own has-many cycles
   (the child's heritage names the parent). Body hooks never had this.
   The cures are an annotated return type or a promise hook with a
   statement body, documented in writes.md §6 and pinned; the deeper
   alternative (a lazy `Column.foreignKey` tag and a lazy inverse type)
   is a separate design.
6. **Review fixes (Phase B gate)**: afterCommit entries run with the
   opener's adapter provided as `Orm.Adapter`, every entry runs and the
   failures combine, the delete subject and the update's `previous` are
   rebuilt over the opener's adapter; a block typed as
   `Model.HookBlock<T>` contributes nothing to E and R (its declared
   outcome reads as `any`) and an optional member is read through;
   `Adapter.Transaction.joined` declares a driver transaction the ORM
   did not open (the kysely adapter sets it inside a transaction), over
   which a write with afterCommit is refused naming `Orm.transaction`;
   `Payload.hookNames` is the one list; an entry set to `undefined` is
   absent.

## 2026-10-28: Traits (traits, Phase C)

The trait itself, over the Phase A step and the Phase B hooks: plan
`docs/plans/2026-10-27-traits.md` Tasks 10 to 19; the record
is [traits.md](implemented/traits.md) "As built"; 1589 tests, the
registry programs compiling under upstream TypeScript as well as the
fork.

1. **`Model.trait(columns)`** and its chain (`src/model/Trait.ts`):
   `.params<P>(defaults)`, `.extends<T.Abstract>()`, `.associations`,
   `.with` (composition), `.scope`, `.generate`, `.hooks`, `.base()`.
   Every chain body takes the parameters as its trailing argument. The
   trait base carries the model statics at the trait's view (a query on
   the trait class itself is refused: no host), `T.columns` as declared
   (generate marks stripped), `T.scopes` refs, and a `Types` phantom the
   readers (`ColumnsOf`, `ScopesOf`, `HooksOf`, `DeclaredOf`,
   `ComposedOf`, `StaticsOf`, `AbstractOf`) index by field.
2. **`.with(T, resolver?)` on a model** (`Define.ts`): columns matched by
   constructor at `.with` (`ColumnsMismatch`), a trait member named like
   a host column refused (composed traits included), collisions
   (members, scopes, statics, generators) returning a pending value whose
   `.override(picker)` lists every winner, compiler-checked as function
   types; host hatches `Model.scope(body, { override: true })` and
   `Model.generate(fn, { override: true })`; a host static over a trait
   static refused at reflection. Application is layering by copy: the
   trait's `.associations` layers, then one layer per trait with its
   prototype members and statics by descriptor, instance fields
   constructed per record, the parameter cell registered on the layer.
   `Model.traits(cls)`, `Host.params(T)`, `record instanceof T`.
3. **Parameters**: `Model.Trait.Params`, `Defaulted<T, Needs<...>>`,
   `Required`, `Resolver`, `ResolverArgs` (the resolver is optional
   exactly when nothing is owed); cells resolve lazily over the real
   class, forced by the first reader; `record.params` answers on a
   one-trait host and refuses on a host applying several.
4. **Statics**: a non-generic trait static runs at the trait's view; a
   generic `this: T extends Model.Trait.With<I>` static returns the
   host's record through `Trait.HostQueries<I>` (arguments at the
   trait's view, results at the host's); `order` and the aggregates
   are not on the view.
5. **Composition**: a trait's `.with(C, resolver?)` merges `C`'s
   requirements, scopes, generators and hooks; the host applies `C`
   once, binds `C`'s scopes and generators to `C`'s own cell, keeps the
   composer's resolver unless the host resolves `C` itself, and the
   composer's `super.member()` reaches `C`'s through the trait base's
   prototype chain.
6. **The gates**: the rename harness (`tests/rename`, trait fixtures),
   the babel transform inside a trait's `.associations` and code-split
   targets at runtime, the registry programs (trait handles and scope
   relations carry the native anchor and the seam-checked filter), the
   FakeAdapter and kysely agreement on a trait include.
7. **Final review fixes** (traits.md "As built"): composed-trait
   parameters and resolvers, afterCommit refused before the first
   statement inside a blind driver transaction, the composed-member
   shadowing check, the collision wording, `pending.collisions` as
   names, the `Types` phantom's `Scopes` constraint (a parameterized
   trait scope read as `{}` through `ScopesOf`), the rename-gate
   homomorphism fixes (`Resolver`, `Picker`, the hook phantom's
   precedence and `NoExcessPatch`).

## 2026-11-14: After-commit from application code

The first of four additions drawn from a survey of dire (the Rails
backend the sandbox models come from), which enqueues jobs after commit
from services in 4 places and before commit in about 24. Record:
[writes.md](implemented/writes.md) §6 "After-commit from application
code".

1. **`tx.afterCommit(fn)`** on the guarded transaction adapter (`guard`
   in `src/Orm.ts`), typed through `Orm.TransactionAdapter`, which
   `Orm.transaction`'s promise callback and its `tx.transaction(fn)` now
   receive. `fn` receives the adapter the transaction was opened over.
   An Effect it returns must be `Effect<A, never, never>`
   (`Orm.AfterCommitOutcome`).
2. **`Orm.afterCommit(effect)`**, the Effect form: takes an effect that
   cannot fail, reads the ambient adapter, captures the services at the
   call, and runs the effect after the commit with the opener's adapter
   as `Orm.Adapter`, a scope of its own and the caller's parent span.
   It returns an `EffectPromise`, so `R` reaches the transaction's type
   and a dropped or awaited call is caught.
3. Both queue onto the commit queue the `afterCommit` hook uses, so
   application and hook entries interleave in queue order. Outside an
   open transaction, and inside a driver transaction the ORM did not
   open, both are refused naming the cure.
4. The internal enqueue is renamed `Orm.queueAfterCommit`. The hook
   call lift moved to `Execute.callback`, shared by both.
5. Tests: `tests/runtime/after-commit.test.ts`, the type pins in
   `tests/types/effect.test-d.ts`, and `driverTransaction` in
   `tests/helpers/FakeAdapter.ts` (the blind driver transaction stub,
   shared with the hooks tests).
6. **Review findings left for the user** (both predate this feature and
   are shared with the hook): an interruption after the commit drops the
   queue (writes.md §6), and a nested write whose child model alone has
   an `afterCommit` hook is refused inside a blind driver transaction
   only after its statements ran, since `Write.transactional` checks the
   root model.

## 2026-11-14: Batch iteration, `relation.batches({ size })`

The third dire-driven addition (dire uses `find_each` in 6 places and
plain `.each` over unbounded scopes in its scheduler jobs). Record:
[effect.md](implemented/effect.md) §14 "The dual stream"; gaps.md "Batch
iteration" updated.

1. **`relation.batches({ size })`** in `src/model/Relation.ts`: keyset
   pagination over `id`, one `runAll` per batch, no new IR and no
   adapter change. It yields arrays typed as `all()`'s result.
2. **`Orm.StreamIterable<A, E, R>`** (`src/query/StreamIterable.ts`):
   the dual value, an Effect `Stream` that is also an `AsyncIterable`.
   The probe found one value can be both in effect 4.0.4.
3. Mirrored as a model static (`relationMethods`, which also reserves
   the scope name) and on `Trait.HostQueries`.
4. Refused at the call: no `size`, and a relation with an order, a limit
   or an offset.
5. Tests: `tests/runtime/batches.test.ts`, type pins in
   `tests/types/effect.test-d.ts`, and one PGlite case in
   `tests/integration/kysely.test.ts`.

## 2026-11-14: Preloading a list, `SomeModel.include(records, spec)`

The fourth dire-driven addition. Record:
[immutable-records.md](implemented/immutable-records.md) "As built: a
list of records".

1. **`Record_.includeMany`** groups the records by adapter and loaded
   state (by identity) and runs one `id in (...)` select per group with
   the merged include nodes. One memo per statement.
2. **`SomeModel.include`** is a getter static returning the door
   (`Record_.ListIncludeDoor`), with `keepColumns` on it. The types read
   `Inst`, `I`, `N` and the mode from the list's element type.
3. Refusals: not a record, another model's record, no `id`, missing
   rows (all ids named).
4. Tests: runtime, types, rename harness, PGlite.

## 2026-11-14: `Derivation.startOf`, built and waiting on a ruling

*Ruled 2026-12-23: it ships as a plugin, `Time.startOf`. See the entry of
that date.*

The second dire-driven addition is built in code and tests
(`Derived.startOf` and `Derivation.startOf`, name `orm.time.startOf`,
bound in kysely's `coreDerivations` on Postgres only as the
three-argument `date_trunc`; tests in tests/runtime/start-of.test.ts,
tests/runtime/derived-builtins.test.ts, tests/types/derivation.test-d.ts
and "Derivation.startOf on real SQL" in the integration suite, which
pins parity with the matcher across five units and five zones).
The zone must be an IANA `Area/Location` name or "UTC": offsets and bare
abbreviations are refused, because Postgres reads `+05:00` with the
opposite sign and `CET` as a fixed offset. A rehydrated node with bad
arguments is UNKNOWN in the matcher and an `Adapter.Refusal` in the
binding. Known limit: the matcher's zone rules come from
temporal-polyfill, which a review probe found wrong for years in which
a zone changed its clocks more than twice (Africa/Cairo 2010,
America/Argentina/San_Luis 2008).

It is not recorded in [derived-values.md](implemented/derived-values.md)
because it contradicts two rulings there, and that is the user's call:
first principle 3 ("Core's own derivations must work on every supported
dialect"), and "Derivations worth considering next", which names
`date_trunc` as "the shape plugins exist for ... not core's business".
The precedent the build followed is `orm.json.at`, a core derivation
bound on Postgres only. The alternatives are a plugin export
(`@pretty-good/orm/plugins/...` carrying the definition and the Postgres
binding), or amending principle 3 to "computable by the matcher, bound
where the dialect can".

## 2026-12-21: Per-column name override, `Column.name`

The first of the ORM changes crux-warden's TypeScript backend design asks
for. Record: [column-names.md](implemented/column-names.md).

1. **`Column.name("address_line_1")`** in `src/model/Column.ts`: the
   `orm/columnName` annotation for the runtime (`Info.columnName`) and the
   `orm/column:<name>` brand for the types (`Column.ColumnNameOf`).
2. **`Reflect_.columnName`** decides every column name; `Meta.columnNames`,
   `propNames` and `columnsByName` are built from it, and the five direct
   `snakeCase` callers (`Model.cols`, the ref builder, the path scalar,
   the criteria door, the scalar decoder) go through it.
3. **`Naming.StoredName`** replaces `SnakeCase` in `ColumnRefs` and the
   schema seam.
4. Refusals: a non-literal name (type error), an empty name (throws at
   the pipe), two properties on one column (throws at reflection).
5. Tests: `tests/integration/column-names.test.ts` (PGlite and the
   FakeAdapter compared), type pins in
   `tests/types/kysely-compose.test-d.ts`, the rename harness.

## 2026-12-21: Model names containing the delimited layout's delimiter

The second ORM change crux-warden's TypeScript backend design asks for.
Record: [renamable-references.md](implemented/renamable-references.md),
"Amendment 2026-12-21".

1. **`checkDelimitedNames`** in `src/model/Reflect.ts` refuses a
   delimited member whose target's model name contains the delimiter,
   naming the owner, the member, the target, the delimiter and the column.
2. It runs at first reflection when the targets are known, and at target
   resolution for code-split targets. The delimiter lookup is shared with
   `polymorphicRef` (`delimiterOf`).
3. The columns and json layouts accept any name; a two-column end-to-end
   test with `Booking::BookableTemplate` pins it.

## 2026-12-21: Review fixes for `Column.name` and the delimiter guard

An independent review of the two changes above found:

1. A `Column.name` on `id` broke includes, belongsTo loads, dedupe and the
   MySQL returning emulation, which address the literal "id" column.
   `define` now refuses a stated name on `id` other than "id", and "id"
   stated for another property.
2. The delimiter guard ran only at reflection and resolution while the
   delimiter is read per use; `polymorphicRef` now re-checks per member
   and delimiter.
3. The guard tested `name.includes(delimiter)`, which misses `Foo:`
   under `::`; it now tests that the delimiter first appears where it was
   appended. An empty delimiter is refused with its own message.
4. Two kysely adapter comments still said column names are always
   snake_case.

Not changed: MySQL compares column names case-insensitively, so two
stated names differing only in case are one column there; the
duplicate-column check compares exactly, as Postgres does.

## 2026-12-21: Generators on a column typed by a type parameter

The first of four items the first consumer (crux-warden, its
`PublicId.trait(prefix)`) found. Record:
[writes.md](implemented/writes.md) §5 "Columns typed by a type
parameter".

1. **Defect**: `Column.generate` and the `.generate` step refused every
   generator on a column whose type depends on a type parameter
   (TS2345/TS2322), because the check compared with `Column.Untagged`,
   an `infer` conditional that stays unresolved over a generic type.
2. **`Column.GeneratorFits<V, T, Message>`** is the one check for all
   three doors: the column's brand map copied onto the value and
   compared with the branded type, the `Untagged` test second as a
   floor. **`Column.GeneratorValue<F>`** reads an entry's value by
   inference over both arms.
3. The `.generate` step (Define.ts, Trait.ts, one shared
   `GenerateReturn` and `GeneratorsFit` in Define.ts) carries the check
   as the block type parameter's constraint; in the parameter's type it
   fixed `G` to its constraint before entries with untyped parameters
   were inferred. A wrong entry is refused at the entry, by name.
4. Tests: `tests/types/writes.test-d.ts` ("the check holds across column
   shapes", "a column whose type depends on a type parameter ...") and
   `tests/types/traits.test-d.ts` ("a trait built per type parameter
   ..."). Every existing `@ts-expect-error` pin still fires.
5. Left: `Model.define` inside a generic function still fails at its
   `SelfIdAgrees` check (same cause); not the consumer's case.

## 2026-12-21: Trait statics on hosts of a registered adapter

The second consumer item. Record: [traits.md](implemented/traits.md)
"Statics and `Model.Trait.With<I>`", amended 2026-12-21.

1. **Defect**: a generic trait static (`this: T extends
   Model.Trait.With<I>`) failed with TS2684 on every host once a Kysely
   adapter was registered. The view's table-shaped statics are typed at
   the `string` table, and `Adapter.QueryEntry` typed `string` as the
   missing-table error type, which no typed table's surface matches.
2. **Fix** (`src/query/Adapter.ts`): `QueryEntry` at the wide `string`
   table is `unknown`. Literal tables are unchanged, the missing-table
   pin in the fixture program still fires.
3. **Coverage**: the suite's hosts sat on tables absent from
   `TestDatabase`, whose error type matched the view's by accident. Now
   a host on `users` in `tests/types/traits.test-d.ts` (with `this.query`
   pinned `unknown`), and `Findable` on `Account` in
   `tests/registry/traits.ts`, called from the fixture program under
   both compilers.

## 2026-12-21: `Model.columns` reports nullability

The third consumer item (a gap): its schema-drift test compares each
model column with `information_schema.columns` and had no way to read
whether a column is nullable. Record: [gaps.md](gaps.md) §3.

1. **`Column.Info.nullable?: true`**, set by `Column.info` when the
   column is `Column.Nullable` (the test `Column.isNullable` already
   made), so `Model.columns` reports it. Absent on a NOT NULL column, as
   `primaryKey` and `generated` are absent when false.
2. A `jsonNullAsNull` column reports `nullable` only through its
   `Column.Nullable` wrapper, which `jsonNullAsNull` requires: a stored
   json null is not SQL NULL.
3. Tests: `tests/runtime/columns.test.ts` (`Model.columns` with a
   nullable column; the `Column.info` expectations over `Nullable`).
   README "Everything declared is introspectable" shows the key.

## 2026-12-21: The models' Kysely schema, `KyselyAdapter.Database`

The fourth consumer item (a gap): the consumer derived its registered
Kysely schema from its models by hand, re-implementing the snake_case
rule and the per-kind wire types. README "Registering the adapter type".

1. **`KyselyAdapter.Row<M, W>`** (renamed `Table` the same day, see the
   next record) (`src/adapters/kysely.ts`): one key per
   column under its stored name, read off the model's `cols` static
   (`${table}.${name}`), so it follows the naming rule wherever that rule
   is stated; typed by kind through `Naming.WireOf` (now exported), the
   seam check's own vocabulary, so the derived schema passes the seam;
   `null` added when nullable; a column without a kind is its own value
   type. **`KyselyAdapter.Database<Models, W>`** keys the rows by table
   over a list (`as const` or a tuple); models sharing a table merge
   their columns into one row (the final review found the first cut kept
   only the columns they had in common). **`KyselyAdapter.Wire`** overrides
   the form per kind (`{ int64: string }` for node-postgres).
2. **Decision taken here, open to the user**: `int64` defaults to the
   seam's `number | bigint | string`, since its form is the driver's; the
   consumer passes `{ int64: string }`. The row is the select shape:
   database-filled columns are not wrapped in Kysely's `Generated`, so a
   native `insertInto` still asks for them.
3. **Merging with `conic/column-name-override`** (`Column.name`): that
   branch routes `Naming.ColumnRefs`, and so `Model.cols`, through
   `Naming.StoredName`, and `Row` reads its keys from `cols`, so the
   override reaches `Row` without an edit. A test with `Column.name` on a
   `Row` belongs to the merge.
4. Tests: `tests/types/kysely-compose.test-d.ts` ("KyselyAdapter.Row and
   KyselyAdapter.Database"), including equality with the suite's
   hand-written `TestDatabase` and an adapter over the derived schema
   passing the seam.

## 2026-12-21: A trait column's own generator no longer collides

Record: [traits.md](implemented/traits.md) "Collisions", amended
2026-12-21.

1. **Defect** (found while checking the consumer's shape): a trait whose
   required column carries `Column.generate` collided with itself once
   the host spread `...T.columns`; `.with` returned the pending value.
   Type only: the runtime counts `.generate` blocks alone.
2. **Fix**: `Trait.OwnGeneratedKeys<T>` (generated in the trait's columns,
   not in `Declared`) replaces the full generated set in
   `GenerateCollisions`, the composed-trait exclusion and `WithGenerated`.
3. Tests: `tests/types/traits.test-d.ts` (the spread host compiles, the
   column is optional, a `.generate` trait still collides) and
   `tests/runtime/traits.test.ts` (the column's generator fills it).
4. Left: a host declaring the column without the generator is typed as
   generating it (through the trait's instance type); recorded in
   traits.md.

## 2026-12-21: `KyselyAdapter.Table`, with Kysely's `Generated`

Decided by the user after the first report: the derived schema follows
Kysely's conventions, and `int64` keeps the driver-agnostic default
`number | bigint | string`.

1. **`KyselyAdapter.Row` is renamed `KyselyAdapter.Table`**: it is a
   Kysely table interface, and Kysely spells the row
   `Selectable<Table>` and the insert payload `Insertable<Table>`, so no
   row type of the ORM's own is needed.
2. **`Generated<T>`** wraps a column the database fills
   (`Column.generated`, `Column.defaultTo`); `Insertable` then makes it
   optional. A column the app generates (`Column.generate`, the
   timestamp presets) is not wrapped: a native insert bypasses its
   generator. The seam check reads `Selectable`, so it still passes.
3. Two models on one table that disagree on whether the database fills
   a column intersect `Generated<T>` with `T`; not handled, since such
   models describe the column differently.
4. Tests: `tests/types/kysely-compose.test-d.ts` ("KyselyAdapter.Table
   and KyselyAdapter.Database"): the `Generated` columns, `Selectable`
   rows equal to the hand-written `TestDatabase`, and an `Insertable`
   that leaves out the database-filled columns and refuses to leave out
   an app-generated one.
5. Merging with `conic/column-name-override`: as before, `Table` reads
   its keys from `cols`; the test with `Column.name` belongs to the merge.

## 2026-12-21: A `string`-typed table keeps its explanatory error

Asked for by the user after the first report. The fix for trait statics
(above) typed every `string` table's native surface `unknown`, so a model
whose table name is not a literal lost the error explaining why it has no
`query`. `Adapter.UnknownTable` (`string & {}`) is now the table of
`Model.Trait.With` and its `HostQueries`, and `QueryEntry` gives
`unknown` only there (an exact-type test, since `string & {}` and
`string` accept the same names). Every place that means "no table known"
uses it too (the review of this change found the rest): the default
table of `Relation`, `FilterRelation` and `Model.Relation`, and the
trait's own view (its statics, scope bodies and `.generate` entries).
Without that, a parameter typed `Model.Relation<User, {}>` refused
`User.where(...)`. Record: [traits.md](implemented/traits.md), the
2026-12-21 amendment under "Statics and `Model.Trait.With<I>`". Test:
`tests/types/kysely-compose.test-d.ts` ("a model whose table is typed
string keeps the explanatory error"); the trait-static pins and the
registry programs still pass.

## 2026-12-21: Generator bookkeeping by `.generate` block (review follow-up)

The review of the trait-column fix found that "generated in the trait's
columns and not in `Declared`" missed a trait `.generate` entry on a
column that also pipes a generator, so the types missed a collision the
runtime reports. Record: [traits.md](implemented/traits.md)
"Collisions", amended 2026-12-21.

1. **`orm/generateBlock`** (`Column.IsGenerateBlock`): the `.generate`
   step marks its columns with it, and `.with` carries it with a trait's
   block generators. `Trait.OwnGeneratedKeys` reads it, so `.with`'s
   collision check counts exactly the trait's `.generate` entries.
2. The host side is unchanged: a host `.generate` entry on a column that
   has any generator, piped or added by a block, is refused at compile
   time (user ruling 2026-10-27). A first cut of this follow-up made
   such an entry replace the column's generator at runtime; the second
   review found it reversed that ruling and lost the entry's E and R,
   stopped a `Column.updatedAt` refresh and hid the column's value from
   earlier blocks, so it was withdrawn before commit.
3. **Open for the user**, pre-existing: the runtime does not refuse such
   an entry, and with `{ override: true }` it never runs, because the
   column's generator fills the column first. Options: (A) the runtime
   refuses it too, and `override` makes the entry replace the column's
   generator; (B) the entry replaces the column's generator without
   `override`.
4. Left, type only: a host declaring the trait's column itself, without
   the piped generator, is typed as generating it. The cause is
   `InstanceType<T> & Traits` in `.with`'s result; leaving the trait's
   column keys out of that intersection (`Omit`) turns the trait's
   methods into properties, which breaks host overrides (TS2425) and the
   abstract-requirement checks, so it stays recorded.
5. Tests: `tests/types/traits.test-d.ts` (the review's two scenarios).

## 2026-12-21: Option A for a `.generate` entry over a piped generator, not built

User decision: option A (a runtime refusal by name; `{ override: true }`
makes the entry replace the column's generator), on condition that it
satisfies the 2026-10-27 ruling and the four problems of the withdrawn
attempt. It satisfies the ruling. It does not satisfy the entry's E and
R, the `Column.updatedAt` refresh typing, and the earlier blocks'
visibility cleanly, so it stopped before code. Why, and the options:
[gaps.md](gaps.md) §1, "A host `.generate` entry on a column that pipes
its own generator". The not-fixed trait case has its own entry there too.

## 2026-12-22: A column's generator is declared in one place

User ruling, replacing option A above: a `.generate` entry on a column
that pipes its own generator (`Column.generate`) is not supported,
`{ override: true }` included. Record: [writes.md](implemented/writes.md)
§5; [gaps.md](gaps.md) lists it under "Covered differently".

1. The types and the runtime refuse it by name in the model's step, the
   trait's step, and at `.with` (a trait's entry over a host column with a
   piped generator, which the runtime accepted and never ran).
   `refusePipedGenerator` in Define.ts is the one runtime check.
2. The trait's type check reads brand keys by index
   (`Column.OwnBrandKeys`), so it resolves for a column typed by a type
   parameter; `Column.UngeneratedFits` decides an unresolved
   `Column.Literal(prefix)`. A trait entry returning only `null` or `any`
   passes the types and is refused at runtime.
3. Tests: `tests/runtime/generation.test.ts` and
   `tests/types/traits.test-d.ts`.

## 2026-12-22: `Column.name` merged with the derived Kysely schema

`KyselyAdapter.Table` reads its keys from `Model.cols`, so a stated
column name reached it without an edit, as planned above. Pinned in
`tests/types/kysely-compose.test-d.ts` ("a stated column name
(Column.name) is the table's key").

## 2026-12-21: A `hasOne` whose target is a relation

The first ORM change crux-warden's backend design asks for that touches
the IR. Record:
[has-one-relation-target.md](implemented/has-one-relation-target.md),
written and committed before the build, moved to `implemented/` after
it, and amended the same day after a code review and a design review
(its "As built" lists what each changed).

1. **Declaration.** `Association.hasOne` and `hasOne.required` take a
   relation as the target. `Relation` carries its model class (`Cls`) and
   whether `order` was called (`O`) as type parameters. The descriptor
   gains `first: boolean`: true for an ordered relation. A relation with
   no order is an ordinary hasOne with the relation's conditions.
2. **The target is recorded where it is written and built when the
   member is used.** Inside a step's initializers, under reflection, a
   model's relation-starting statics return a recording
   (`Reflect_.inStep`, `RelationState.ts`) and its other statics refuse.
   A record does not run a step's initializers at all.
3. **`Reflect_.relationTarget`** replays the recording: conditions, and
   for an ordered relation the order with `nulls` stated on every entry
   that can meet a NULL (none over a non-nullable column) and `id`
   ascending appended. A `limit`, an `offset`, includes, a
   bound adapter and an order over an association value are refused by
   name.
4. **IR.** `OrderEntry` is generic over its operand. `Scalar.first`,
   `IncludeNode.first` and `Select.first` (the last two with an optional
   `filter` applied after the first row is taken). Capabilities
   `firstRowSubqueries` and `firstRowPerGroup`.
5. **Emission.** A column through the member is a scalar with `first`.
   `some(filter)`, a deeper path and an aggregate beneath the member tie
   an `exists` level to the first row by id. The lazy load is an
   ordinary ordered select with `limit 1`. A scope call on the member
   and a scoped include are "the first row, if it is in the scope".
6. **Executors.** `lower-includes` sends the node as one child statement
   with `Select.first`; the kysely adapter compiles it as a lateral join
   on Postgres and MySQL and as
   `row_number() OVER (PARTITION BY fk ORDER BY …)` in a derived table
   on SQLite
   (with `projection` and `count` over it) and `Scalar.first` as
   `ORDER BY … LIMIT 1`. The matcher evaluates `Scalar.first`, exposes
   `sorted`, and declines (`supports`) an order over text.
7. **Writes.** A first-row member has no create slot, no update slot, no
   `create` and no `.query`, in the types and at runtime.
8. **Transform.** A call chain rooted at an imported model becomes
   `{ target: () => import(...).then((m) => m.default), relation: (_Model) => _Model.<chain> }`.
   `hasOne.required` is split now, for a model class too.
9. Tests: runtime, types, PGlite parity with pinned SQL, babel, rename.

Not built, each in the record's "Not built" and in gaps.md section 2: a
relation target with `through`; a relation as a `hasMany` target; the
`.query` anchor of a first-row member; a client-side plan for
`Select.first`. An ordered `hasMany` is designed, not built
([ordered-has-many.md](designing/ordered-has-many.md)).

## 2026-12-21: Polymorphic narrowing, designed

Record: [polymorphic-narrowing.md](implemented/polymorphic-narrowing.md).
Requested by crux-warden's schedule endpoint. Design only; nothing built.

1. **Refs.** `r.member.is(Target)` returns a belongsTo's ref surface
   (the 2026-10-27 ruling in joins.md). Semi-joins carry the type
   predicate beside the subquery at the owner's level, with no IR change.
   Scalars need one new condition arm, `outer` (an enclosing scope's
   column compared with a literal), listed for a ruling.
2. **Include trees.** A polymorphic member's include value takes
   per-target entries keyed by model name; a target with no entry loads
   whole. The IR's polymorphic node gains optional per-target `scope`,
   `conditions`, `children` and `annotations`.
3. **Layouts.** Refs: pair layout only (the single-column refusal stands).
   Include entries: every layout.
4. Six build slices; eight choices for Patrick are listed at the end of
   the record. A type probe (scratch, not committed) checked the
   model-name keys and `Model.is` narrowing of a loaded arm.

## 2026-12-21: Polymorphic narrowing, rulings on choices 1–3

Record: [polymorphic-narrowing.md](implemented/polymorphic-narrowing.md)
("Rulings"). Design only; nothing built.

1. **Include-tree form**: `Preload.is(Model, value)`, returning the plain
   keyed object `{ [modelName]: value }`, with the type twin
   `Preload.Is<M, V>`; several models are an array of entries. The raw
   keyed form is documented only as the helper's result and the
   hand-written type form. Public wording: the member's "models", an
   "entry", an "arm"; not "target".
2. **A model with no entry loads whole**, accepted on the condition that
   merging is right: the record now lists the merge tests as a
   requirement (same model and different models, different children and
   different scopes, through every merge door, monotone).
3. **The `outer` condition arm** is accepted, knowing it adds an arm.
4. A second type probe against a patched scratch copy compiled the
   helper, the array form, `Preload.spec` merging, `Preload.Resolved`/
   `Preload.fn` demands, `record.include` and `Model.is` narrowing, and
   a language-service rename of the class, the member and a child. It
   showed the helper needs `Preload.spec`'s parameter shape to refuse a
   wrong child. Choices 4–8 stay open.

## 2026-12-21: Polymorphic narrowing revised after review; polymorphic doors designed

Records: [polymorphic-narrowing.md](implemented/polymorphic-narrowing.md)
(revised) and [polymorphic-doors.md](designing/polymorphic-doors.md)
(new). Design only; nothing built. Driven by Patrick's second batch of
rulings and the review of 2026-12-21 (session b4eaab82, "Record 2" and
section F).

1. **Scoped entries** follow the scoped-singular rule: any scoped entry
   leaves the bare member unloaded, and the scoped result is read as
   `row.template.is(Target).someScope()`. `is` on the member (served
   view and unloaded handle) moves into the include-tree slice; `is`
   becomes a reserved member name.
2. **Only `Preload.is`/`Preload.Is`**: the result carries a brand; a
   hand-written model-name-keyed object is refused.
3. **`is` on the delimited and JSON layouts** (Patrick reversed the
   2026-10-27 refusal): the stored reference is compared whole with one
   built from the target id by a core derivation, `orm.polymorphic.ref`,
   bound on all three dialects; JSON follows `jsonEquality`; the matcher
   uses `Polymorphic.refValue`. Filters are a correlated `exists`;
   scalars use the existing `outerColumn` arm.
4. **Per-target include fields** gate on a new capability,
   `polymorphicTargetIncludes`, contributed by lower-includes; its
   `attachLevel` becomes exhaustive (it executed unknown node kinds as has
   nodes).
5. **Serialization, traits**, the type-column narrowing (decided, probed
   at +0.9% instantiations), "target" kept as the word, `Model.modelName`
   in examples, and one gaps.md entry per thing left out.
6. **Polymorphic doors**: has sides and through entry and exit doors
   over polymorphic members, every layout, in their own record.
7. Open: three IR questions in the narrowing record and two in the doors
   record.

## 2026-12-22: Polymorphic narrowing and doors, IR rulings and the build-or-parse measurement

Records: [polymorphic-narrowing.md](implemented/polymorphic-narrowing.md)
("Measurement") and [polymorphic-doors.md](designing/polymorphic-doors.md).
Design only; nothing built.

1. Patrick accepted all five IR answers, with one condition: measure
   building the reference against parsing it first.
2. Measured on Postgres 18.4, 100,000 targets and 1,000,000 references,
   JSON and delimited. Through `is`, a scalar over a built reference
   scans every target per row (annotating 50 rows: 2,419 ms JSON, 464 ms
   delimited); over a parsed one it uses the target's primary key (0.2 and
   0.3 ms). Filters split: parse wins for a page or one author, build wins
   when few targets match and the reference has a plain index.
3. **`is` now parses**, through a new derivation `orm.polymorphic.id`. The
   parse is strict: it gives an id exactly when `Polymorphic.refValue`
   gives the stored value, so results equal the built comparison. Filters
   become the uncorrelated semi-join and need no `correlatedSubqueries`.
   This replaces the correlated `exists` accepted the same day and awaits
   Patrick's confirmation.
4. **Has sides and entry doors still build** (`orm.polymorphic.ref`): in
   that direction the plain index on the reference serves the lookup.
5. The literal `outer` arm takes the shape `{ table, operand }`, shared
   with the operand-to-operand arm, which moves into the narrowing
   record's slice 4.
6. A `uuid` target id needs `Column.dbType("uuid")` for `is` on a
   single-column layout, because Postgres does not compare uuid with text.

## 2026-12-22: Polymorphic narrowing, slices 1 to 3 built

Record: [polymorphic-narrowing.md](implemented/polymorphic-narrowing.md)
("What building changed" lists the corrections).

1. **Filters**: `r.member.is(Target).some/none/every` on the type/id pair.
   No IR change.
2. **Scalars**: columns, further steps and aggregates through `is`, in
   `where`, `order`, annotations and projections. `Query.Condition` gains
   the literal `outer` arm.
3. **Include trees**: `Preload.is(Target, value)` and `Preload.Is`; `is` on
   the record's member; per-target `conditions`, `children` and
   `annotations` on the polymorphic include node, gated by
   `polymorphicTargetIncludes`.
4. **lower-includes refuses an include node of an unknown kind.** It ran
   one as a has node.
5. **A polymorphic member a write built is a view over the passed record**,
   no longer the same object ([writes.md](implemented/writes.md) §3).
6. Patrick confirmed that `is` parses the single-column layouts, for order,
   annotation and filters. That is slice 4, not built; nor are slice 5
   (the type column narrows the member) and
   [polymorphic-doors.md](designing/polymorphic-doors.md).
7. **Plugin gaps the review of the merge found, all closed.**
   translate-driver-dates converts the children of a polymorphic
   `belongsTo`; lower-uncorrelated-subqueries lowers a subquery inside an
   order entry's scalar and inside the `first.filter` of a count;
   lower-scalar-aggregates keeps a derived column entry that sits beside a
   scalar in a projection (it came back null), and refuses a scalar in the
   `first.filter` of a count.
8. **Patrick kept two behaviours as built**: item 5 above, which amends
   the 2026-10-21 ruling for polymorphic members only; and an entry for
   one target does not load the other targets whole when another entry is
   scoped (merge test 6 in the record is corrected).

## 2026-12-21: Array columns, designed

Design record: [array-columns.md](partially-implemented/array-columns.md), status
DESIGN, nothing built. Scope decided by Patrick the same day (Postgres
behind an adapter capability, three slices); crux-warden's schedule
endpoint needs slice 1.

1. **Slice 1.** `Column.Array(element)` with kinds `` `${ScalarKind}[]` ``,
   a wire form that is a JS array of element wire forms, a codec reading
   a parsed array or Postgres array text (`ArrayText`), the binder
   writing array literal text on Postgres, identity parsers for the
   temporal array OIDs, and the `arrayColumns` typed dialect capability.
   `eq`/`neq`/`in` are the existing operand arm; `has`, `contains`,
   `containedBy`, `overlaps` are boolean derivations compared to `true`
   (compiled as the bare operand); `length` and zero-based `at` are
   derivations. No new IR arm.
2. **Slice 2.** One condition arm (element existence, with `none` and
   `every` as `not` around it, the association rule), the derivations
   `append`/`remove`/`concat`, and the aggregate verb `collect` at all
   three grains (NULLs skipped, `[]` over zero rows, an explicit order
   always in the IR). Atomic appends wait on computed values in writes;
   the record lists the five things slice 2 needs from that change.
3. **Slice 3.** A fan-out group key arm (`{ each, kind }`), compiled as
   an inner lateral join over `SELECT DISTINCT` of `unnest`; one
   membership per distinct element per row; the bucket form needs no
   new IR.

Fifteen choices are listed for Patrick in the record's "Choices for
Patrick". Every cited Postgres behaviour was probed on PGlite and the
type surface was probed in a scratch program; neither probe is kept.

## 2026-12-21 (later): Array columns, revised after review

[array-columns.md](partially-implemented/array-columns.md) revised after the design
review in session b4eaab82 and Patrick's rulings; still DESIGN, nothing
built. This entry amends the previous one.

1. **No new aggregate verb.** The first draft's `collect` is gone:
   `pluck` extends to per record (a plural ref, a handle, an aggregate
   preload) and per group, keeping NULLs, with `order` taking the
   arguments `order()` takes and `distinct` as projection spells it.
   Zero rows give `[]`; every IR order entry carries explicit `nulls`.
2. **NULL arrays in `append`/`concat` act as empty, as in Postgres**
   (`remove` stays NULL in, NULL out, also as in Postgres), through a
   "called on NULL input" flag on core definitions; `length()` and the
   other total derivations are nullable only when their input is. Both
   amend derived-values.md's contract at build time; neither changes
   the IR.
3. **Three capability flags** (`arrayColumns`, `arrayAggregates`,
   `elementGroupKeys`), one per arm a plugin could cure; an unregistered
   program reads as capable.
4. **Built in rather than refused**: parent-column references inside
   element predicates, `having` over an aggregate operand, derived arrays
   as group keys, element aggregates (`min`/`max`/`sum`/`avg`). Json
   `has`/`contains` move to boolean derivations so they reach through a
   path like the array predicates.
5. **Settled**: criteria narrowing of literal-element arrays, frozen
   decoded arrays, change detection (none, as for every column),
   introspection (`element` in `Column.info`), traits (the existing
   value-type rule), driver `Date` arrays (identity parsers and
   `translate-driver-dates`), and a text-order rule (SQL uses the
   collation; the matcher reports a text-ordered value unsupported
   unless the adapter's matcher extension supplies a comparison).
6. **Renamed**: `each()` to `element()`, one IR word for both new arms;
   helpers moved from new top-level exports onto `Column.Array`.
7. **Tickets**: one gaps.md §4 entry per item left out, and a §6 note
   that decoded json values are not frozen. Eight IR questions are
   listed for Patrick in the record.

## 2026-12-22: Array columns, the operators as a plugin

[array-columns.md](partially-implemented/array-columns.md) revised after Patrick's
rulings on the previous revision; still DESIGN, nothing built. This entry
amends the two before it.

1. **The array operators are a plugin.** Definitions and evaluators in
   `@pretty-good/orm/plugins/arrays`, SQL in `postgresArrays()` from the
   kysely entry, mounted by default on Postgres and contributing
   `arrayColumns`. Core keeps the column, codec, types and ref methods,
   which build nodes by wire name; the matcher finds evaluators through
   the definitions mounted on the adapter (a new lookup layer and a
   `Plugin.definitions` facet). Element existence, the `pluck` aggregate,
   the `element` group key and parameter binding cannot leave core or the
   adapter; the record says why. A type-only `Adapter.contributes` member
   makes a default plugin's capability visible to the types.
2. **One new condition form, `{ predicate: operand }`**, replaces a
   boolean derivation compared to `true`. Seven functions change; json's
   `has` and `contains` move to it.
3. **Kind `"array"` with an `element` field** replaces `"text[]"`. One
   existing IR node (`Query.Derived`) and one new one (the `pluck`
   aggregate) carry the pair; six places that would silently accept the
   new kind are listed.
4. **NULLs last by default, both directions**, in `pluck`. The same rule
   for `order()` is ticketed in gaps.md §4, with a measured cost: `DESC
   NULLS LAST` skips an ordinary Postgres index even on a `NOT NULL`
   column.
5. **Corrected**: an evaluator needs the input column to compare elements
   by kind, which the previous revision missed; it becomes the
   evaluator's fourth argument.

Three IR questions were listed and decided the same day: the condition
form keeps the name `predicate`; `element` keeps its three positions; and
an order entry over a column the model declares non-nullable carries no
NULL placement, while every value that can be NULL states it (ORM-wide;
`order()` itself stays a gaps.md ticket for Patrick, because it changes
released behaviour). No IR question is open. The build waits for the
hasOne branch to be merged.

## 2026-12-22: Array columns, slice 1 BUILT

[array-columns.md](partially-implemented/array-columns.md), moved to
`partially-implemented/`; its "As built, slice 1" lists what the build
changed.

1. **`Column.Array(element)`** over any scalar column, with the kind
   `"array"` and an `element` beside it. It reads a parsed array or
   Postgres array text, writes array text, and freezes decoded arrays.
2. **Operators**: `eq`, `neq`, `in`, `has`, `contains`, `containedBy`,
   `overlaps`, `length()`, `at(index)`, on an own column and through a
   singular association, equal in the matcher and on PGlite.
3. **They are a plugin.** `@pretty-good/orm/plugins/arrays` holds the
   definitions, `postgresArrays()` the SQL and the `arrayColumns`
   capability. Core builds each node from a signature, and executors find
   the mounted definition by wire name (`Plugin.definitions`, a matcher
   lookup layer, `Adapter.contributes` for the types).
4. **The condition form `{ predicate: operand }`.** Json's `has` and
   `contains` use it and now work through a singular association;
   `CustomCondition.builtins` is gone.
5. **Criteria narrow** an array of a literal union.
6. **`numeric` equality in the matcher is by value** for every column
   (`"1.0"` equals `"1"`), as on Postgres; it was by text.
7. **Tickets** in gaps.md §4: scalar temporal equality in the matcher, a
   distinct projection ordered by a derived value that binds a parameter,
   and `Column.declarationOrder` on a Postgres enum column.

## 2026-12-23: Array columns, slice 2 BUILT

[array-columns.md](partially-implemented/array-columns.md); its "As
built, slice 2" lists what the build changed.

1. **`some`, `none` and `every` over an array's elements**, with a new
   condition arm (`element`) whose inner conditions are a closed type of
   their own. The element compares with a literal or with a column of the
   row. A NULL array counts as empty.
2. **`pluck` per record and per group**: on a plural association in every
   builder, on a handle, in `Preload.aggregate` and in a grouping's
   `aggregate`. The result is an array, never NULL, with an array
   column's operators. Options `order` and `distinct`, on the
   whole-relation `pluck` too. Without an order the list is sorted by the
   value, NULLs last. New capability `arrayAggregates`.
3. **`having` takes an operand over an aggregate.** `GroupHaving` is
   `{ operand, op, value }` or `{ predicate }`; it was `{ agg, op, value }`.
4. **`append`, `concat` and `remove`** as derived arrays, and **`min`,
   `max`, `sum` and `avg`** of an array's elements. `append` and `concat`
   are the first derivations called on a NULL input.
5. **Fixed on the way**: a distinct projection ordered by a selected
   expression that binds a parameter, unchecked order words in the kysely
   adapter's SQL, and NaN's place in the matcher's order.
6. **A filter for the per-record `pluck`**, as the other aggregates of an
   association take: `m.things.pluck(pick, filter, options?)`, beside
   `m.things.pluck(pick, options?)`.
7. **Tickets** in gaps.md §4: derivations over an aggregate in `having`,
   and text `min` and `max` in the matcher.

## 2026-12-23: Polymorphic narrowing, slices 4 and 5 BUILT

Record: [polymorphic-narrowing.md](implemented/polymorphic-narrowing.md),
now complete ("What building changed", items 16 to 25).

1. **`is(Target)` in queries on the delimited and JSON layouts**: filters,
   orders, annotations, projections and aggregates. Core reads the
   target's id out of the stored reference with the derivation
   `orm.polymorphic.id`, on Postgres, SQLite and MySQL (the MySQL form has
   not run on a server).
2. **`Query.Condition` gains the operand-to-operand `outer` arm**,
   `{ operand, op, outer: { table, operand } }`, which
   [polymorphic-doors.md](designing/polymorphic-doors.md) reuses.
3. **`some` on a single column carries a second condition**, so that
   `Model.not(r.member.is(T).some())` gives the same rows on every layout.
   A filter over a whole table takes about 1.5 to 1.9 times as long for it;
   a page of 50 rows does not change.
4. **`where({ templateType: X.modelName })` narrows the type of
   `row.template`** to X's record, for a type column that is not nullable.
5. **A write that names a polymorphic member no longer keeps the old
   narrowing of its type column.**
6. **`is` on the JSON layout needs no `jsonEquality`**, so it runs on
   SQLite without `canonicalJson`. The record had planned a refusal there;
   parsing removed its reason.
7. **Tickets** in gaps.md: the MySQL form that has not run on a server, and
   forward-scopes with lower-scopes on one adapter, which never ends.

## 2026-12-23: Text ordering in memory, owned by the adapter

Ruled by Patrick the same day. Record:
[text-ordering.md](implemented/text-ordering.md).

1. **`Collation`** (`src/query/Collation.ts`): `compare`, and `equal` and
   `fold` for a collation whose equality is not "the same text".
   `Collation.named` maps a database's name for a collation (Postgres
   libc and ICU names, MySQL's, SQLite's) to code-point order or an
   `Intl.Collator`.
2. **`Matcher.Extension.text`**: the adapter's collation. The matcher
   asks "the collation of this column" (the column's own, else the
   adapter's, else code point) in `sorted`, `min`/`max`, `Scalar.first`,
   `gt`/`gte`/`lt`/`lte`, and in `eq`/`neq`/`in`/`like` when the
   collation has its own equality. `supports` no longer declines a first
   row ordered by text or by a column of unknown kind.
3. **`Column.collation(name | { compare })`**, reported by `Model.columns`.
4. **The Kysely adapter** reads the database's collation once, before its
   first statement (Postgres `pg_database`, MySQL `@@collation_database`;
   SQLite is `BINARY`), shares it with its transactions, and takes
   `collation` in its options to state it instead.
5. **Code-point order** is real code-point order, not UTF-16 code units.
6. Tests: unit, PGlite parity over the database's `C` and a column
   declared `COLLATE "und-x-icu"`, type pins.

Left for the array work, and done the same day: `pluck`'s order and an
array's `min`/`max` over text elements.

## 2026-12-23: Patrick's rulings on four open items

The rule behind all of them, in his words: "don't do weird things for tiny
edge cases that worsen the experience for most. only justified when there's
real correctness issues for something that would matter in practice".

1. **`startOf` is a plugin.** `Derivation.startOf` is now `Time.startOf`,
   from the new export `@pretty-good/orm/plugins/time`; the wire name
   (`orm.time.startOf`) is unchanged. `postgresTime()` holds the SQL and
   the new `timeDerivations` capability, and is in the kysely adapter's
   default set on Postgres. Record:
   [derived-values.md](implemented/derived-values.md), "A calendar
   truncation, as a plugin".
2. **Temporal values are equal by value in memory**, durations included:
   `eq`, `neq`, `in`, group keys and distinct rows. The reason recorded
   for comparing durations as written did not hold: a row stored as 90
   minutes reads back from Postgres as `PT1H30M`, which SQL finds with a
   filter for 90 minutes and memory did not. Accepted difference: on MySQL
   and SQLite, which compare durations as text, an in-memory filter holds
   two spellings of one length equal; `groupBy` keeps them apart there, as
   the database does. Record:
   [driver-dates.md](implemented/driver-dates.md).
3. **`order()` keeps leaving NULL placement to the database.** The gaps.md
   ticket for an ORM-wide NULLs-last default is now a recorded decision
   against it. `pluck` and the row a hasOne picks keep NULLs last.
4. **Plans live in `docs/plans/`**, moved from `docs/superpowers/plans/`.
5. **`pluck` and an array's `min` and `max` follow the adapter's text
   order**, and a record's `pluck` is computed from loaded rows when its
   association is loaded. `picksByOrder` is deleted. Records:
   [array-columns.md](partially-implemented/array-columns.md) and
   [text-ordering.md](implemented/text-ordering.md).
6. **`groupBy(...).aggregate(...)` refuses two returned groups that decode
   to one key.** It kept the last one and lost the other's rows from every
   total. Only a database that compares the key as text can return them.
7. **Tickets** in gaps.md §4, from the review: `numeric` group keys, and
   temporal values with nanoseconds.

Left for the array work: `pluck`'s order and an array's `min`/`max` over
text elements (`picksByOrder`), as that record lists.

## 2026-12-23: An ordered `hasMany`

Record: [ordered-has-many.md](implemented/ordered-has-many.md), designed
2026-12-22, built on the choices ruled 2026-12-23.

1. **`Association.hasMany` takes a relation**, recorded in the step and
   replayed at each use as for `hasOne`. `Reflect_.relationTarget`
   answers for it with `conditions` and `order`.
2. **IR**: `IncludeNode.order` on a `hasMany` node, behind the capability
   `orderedIncludes`, which `lower-includes` declares; it sends the order
   as the child statement's `order`.
3. **Lazy loads and scope calls** on the member are ordered selects.
   Filters and aggregates through it use its conditions.
4. **Writes**: `create`, `insertAll` and nested slots fill the relation's
   plain-value conditions; the array a write returns is sorted into the
   member's order by the adapter's comparison (text included).
5. **Transform**: a `hasMany` target written as a call chain is split
   like a `hasOne`'s.
6. Tests: runtime, types, PGlite parity with pinned SQL, babel, rename.

Not built: the same through a path; `limit` in the target.

## 2026-12-23: One `order` field on the include node

Decided the same day, after the ordered hasMany. Records:
[ordered-has-many.md](implemented/ordered-has-many.md) "IR, decided" and
[has-one-relation-target.md](implemented/has-one-relation-target.md) "IR".

1. `IncludeNode.order` is the one order of a record node: the array's on
   a hasMany, the first row's on a hasOne. `IncludeNode.first` is
   `{ filter? }` and no longer carries an order.
2. `lower-includes` builds the child statement's `Select.first` from the
   node's `order`; the gates read `first` for `firstRowPerGroup` and an
   `order` without `first` for `orderedIncludes`.
3. `Scalar.first` and `Select.first` are unchanged: no duplication there.

## 2026-12-23: Tables derived from models, and a nullable foreign key

Two items from the first consumer's organization endpoint.

1. **A registered schema derived from a list of models is circular** when a
   model has an expression scope and a two-way association. Cause and
   options: [gaps.md](gaps.md) §3, "`KyselyAdapter.Database` in the
   Registry". The README now registers an interface with the table names
   written out and each table derived by `KyselyAdapter.Table`;
   `tests/registry/derived` pins it under both compilers.
2. **`Column.Nullable(X).pipe(Column.foreignKey(...))`** lost `null` in the
   type: the tag was a brand on the union, and a brand intersected with
   `null` is `never`. `foreignKey` now brands inside `Nullable`
   (`Column.Marked`, as the write-side combinators do) and puts its
   annotation on the inner schema, so both orders build the same column.
   A check on the nullable column is kept when the union is rebuilt, by
   `foreignKey` and by `define` (the review found it dropped).
   Tests: `tests/types/foreign-keys.test-d.ts` and
   `tests/runtime/foreign-keys.test.ts`.
3. **Row locking is designed, not built**:
   [row-locking.md](designing/row-locking.md), waiting on four answers.

## 2026-12-23: Native types applied to a table name; tables from the list

Decided under Patrick's instruction to proceed: deriving the registered
tables from the list of models is the documented form.

1. **What changes for an adapter author.** `Adapter.queryTypes` was a map,
   `{ [T in tables]: { model, relation, ... } }`. It is now an interface
   extending `Adapter.QueryTypes`, with the same members (`model`,
   `relation`, and optionally `row`, `filter`, `filterAs`, `native`) typed
   for ONE table read as `this["table"]`, and `tables`, the names it types.
   Core no longer checks a name against `tables` before it reads a member,
   so a member says `Adapter.MissingTable<this["table"]>` itself for a table
   it does not know. The map form is refused by name. Run time: nothing.
2. **Why.** `Model.query` is typed while model classes are being resolved.
   Looking a table up in a map asks for all its keys, and with a schema
   derived from the models that resolves every class. `Orm.DefaultAdapter`
   no longer compares `query` and `filter` for the same reason.
3. **What an app sees.** `query` on a model whose table the schema lacks is
   an object whose builders carry the explanatory error, so the error is
   one member later (`X.query.select.selectAll`), with the same sentence.
4. **Cost**: none measured. Instantiations and check time on the main
   program and the registry programs are the same within noise.
5. Tests: `tests/registry/derived-list` (the list) and `derived` (by name)
   under both compilers, `tests/types/effect.test-d.ts` (an author's
   interface; the map refused).

## 2026-12-23: Row locks, `lock()` BUILT

Record: [row-locking.md](implemented/row-locking.md), with the four decisions.

1. **`relation.lock(options?)`** and the model static; **`record.lock()`**, a
   new record with nothing loaded, `Orm.StaleRecord` when the row is gone.
   `Model.LockOptions` types the options.
2. **IR**: `Select.lock` (`Query.RowLock`), behind the capability `rowLocks`.
3. **`Adapter.inTransaction?`**: a locked read outside a transaction is
   refused before any round trip.
4. **Kysely**: the clause on Postgres and MySQL, none on SQLite. MySQL error
   3572 is `LockTimeoutError`.
5. `lock` is now a reserved column, association and scope name. A class's own
   `lock()` method is kept.

## 2026-12-23: Locking a record loaded earlier; native predicates with a derived schema

1. **`record.lock()` finds the calling Effect's transaction**, and
   **`record.on(adapter)`** binds a record to one by name, for promise code.
   Record: [row-locking.md](implemented/row-locking.md), "A record loaded
   before the transaction". `Orm.sameSource` compares what two adapters were
   opened over. `on` and `lock` are not reserved on a record: a model's own
   column, association or method of that name is kept (two of the suite's own
   models have a column `on`).
2. **`Condition.native` in a scope of a model whose table is derived**
   compiled in neither registry form. Three places asked for all the
   schema's table names while the class was being resolved: the table
   argument's constraint, the predicate's type, and inference from the
   predicate. The table is now any string, checked against the relation at
   `where`; the builder is `NativeBuilder`, an interface that looks its
   table up when it is used; and the predicate takes no part in inference.
   Lost: completion of the table name, and an error on an unknown name
   outside `where` when the predicate is raw SQL. A predicate that uses the
   builder writes its return type (README).
3. **`tests/integration/row-locking-postgres.test.ts`**: two connections,
   opt-in with `ORM_TEST_POSTGRES_URL`. `pg` is a dev dependency.
