# Native escape hatch: raw SQL & forwarded adapter predicates (plan)

Status: rung 3 BUILT (2026-07-07, see "What was built" below); rungs 1–2 and
the type-level opacity brand remain design. Date: 2026-07-06. Resolves the
"raw SQL escape hatch" tension flagged in [gaps.md](../gaps.md) §4, and records
the serving/opacity semantics worked out alongside the semi-join plan and
the matcher `enabled` setting (the setting has its own section below; the
final section sequences all three, which share infrastructure).

## What was built (2026-07-07)

Rung 3 only — `Model.native`, the forwarded-predicate passthrough — with
three deviations from the sketch below, all deliberate:

- **No `Model.sql`, ever as a core IR kind (decision, not deferral): raw SQL
  is the ADAPTER's concept.** The kysely adapter passes its `sql` template
  tag as the callback's second parameter (`Model.native("posts", (_eb, sql)
  => sql<SqlBool>`…`)`), so raw SQL exists exactly when the registered
  adapter provides it, dialect questions never reach core, and the IR keeps
  a single non-JSON exception instead of two escape kinds. An adapter
  without SQL simply types no such parameter. (Named custom kinds — rung 1 —
  remain the designed graduation path and are still unbuilt.)
- **The table is a named argument, not inferred**: `Model.native("posts",
  fn)`, typed `T extends Adapter.NativeTables<Orm.DefaultAdapter>`
  (autocompletes; unknown names refused), with the callback typed
  `Adapter.NativeOf<Orm.DefaultAdapter, T>` (a new `native` entry in the
  adapter's `queryTypes` map — kysely: `(eb: ExpressionBuilder<DB, T>, sql:
  Sql) => Expression<SqlBool>`). The sketch's `q.where(Model.native(fn))`
  cannot type the callback: the natural home for a native predicate is a
  scope body, and a scope body cannot reference its own model class (the
  define chain precedes the class — the standing TS7022 line). The declared
  table is checked against the relation's table at `where` (a
  `NativeWhereExpr<T>` overload; the covariant phantom degrades to loose in
  generic contexts like composed filters do), and re-checked at RUNTIME by a
  walker over freshly added conditions — combinators erase the phantom, and
  subquery/exists conditions switch the scope to their own table (a native
  inside `some(...)` names the TARGET's table).
- **IR**: `{ native: fn, table }` (the one documented non-JSON exception).
  **Capability**: `nativeConditions`, a hard GATE in
  `Lower.assertCapabilities` (statement conditions + include nodes, every
  execution path, before any round trip) — kysely declares it; FakeAdapter
  doesn't. The matcher refuses evaluation with a message distinct from the
  register-an-evaluator family (no evaluator CAN be registered) and
  `supports()` reports false, so derived preload serving degrades to lazy
  and exact-match serving is untouched — the access-path matrix below holds
  at runtime as written.

**Type-level opacity brand: NOT built** — the same deliberate stance the
subquery/exists work shipped with ("serving degrade unchanged"): a derived
chain over an opaque scope types as served but returns a lazy promise at
runtime. The lie already exists for subquery-condition scopes on
matcher-blind adapters; solving it is ONE piece of work (the
`ChainServed`/`ServesSpace` split below) that should land together with the
`matcher: { enabled }` setting, which needs the identical exact-vs-derived
split. Flag on implementation.

Tests: refusal surfaces in tests/runtime/native.test.ts; execution,
composition (`filter`, `.query` anchor, `Model.or`), and the serving matrix
in tests/integration/kysely.test.ts; type pins in
tests/types/native.test-d.ts and tests/registry/unregistered.

The problem: every comparison ORM has a way to say something the query
language can't. Ours can't bolt one on naively — two invariants stand in
the way:

1. **The IR is plain JSON** (HTTP adapter portability).
2. **Matcher ↔ SQL parity**: identical IR selects identical rows in memory
   and in the database.

Raw SQL breaks parity by construction (nothing can evaluate an arbitrary
fragment in memory), and a forwarded adapter callback breaks JSON by
construction (it's a function). The design below doesn't pretend
otherwise; it **restates both invariants** so they stay checkable:

> Every condition is either matcher-evaluable or explicitly **opaque**,
> and opaque conditions never reach the matcher — derived serving degrades
> to a database query instead.
>
> Every condition is either JSON-portable or explicitly **non-portable**,
> and a non-portable condition is refused loudly by any adapter that
> cannot host it in-process.

## The ladder: three ways in

Ordered by preference; the API should make the healthier forms the
easier ones.

### 1. Named custom condition kinds (portable, full citizen)

```ts
// IR — plain JSON, HTTP-portable:
{ kind: "withinRadius", args: { lat, lng, km } }
```

- Declared once; each adapter registers a **compiler** for the kind
  (kysely: an `(eb, args) => Expression<SqlBool>` factory; HTTP: forwards
  the JSON and lets the far side compile).
- Optionally registers a **matcher evaluator** (the existing
  `Matcher.Extension` mechanism, `Orm.configure({ matcher })` /
  `adapter.matcher`) — with one, the kind is *not opaque at all*: derived
  preload serving, subset filtering, everything works.
- This is the shape gaps.md §4 anticipated ("custom Condition kinds plus
  adapter-side extensions"). Anonymous escape hatches below are for
  one-offs; anything used twice should graduate to a named kind.

### 2. Raw SQL fragments (JSON-portable, dialect-bound, opaque)

```ts
// authoring — tagged template, values become bound params:
byFts: (q) => (needle: string) =>
  q.where(Model.sql`search_vector @@ plainto_tsquery(${needle})`)

// IR — still JSON:
{ sql: "search_vector @@ plainto_tsquery(?)", params: [needle] }
```

- Serializable, so it *travels* over HTTP — but it's dialect-bound and
  semantically opaque. Portable between adapters sharing the dialect;
  meaningless to the matcher and to non-SQL adapters (FakeAdapter throws
  its existing "register an evaluator"-style error at evaluation time).
- Always **opaque** (brand below). Never silently approximated.
- Placeholder style / interpolation rules are an implementation detail of
  the tagged template; the IR carries positional params.

### 3. Forwarded native predicates (in-process only, opaque, non-portable)

```ts
// authoring — the adapter's own expression builder, typed through the
// Registry (same phantom channel as `.query`/`.filter`):
heavy: (q) =>
  q.where(Model.native((eb) => eb("charges_count", ">", eb.ref("failed_count"))))

// IR — carries a FUNCTION; explicitly non-portable:
{ native: (eb) => ... }
```

- The mirror image of `relation.filter`: `.filter` exports model
  predicates INTO hand-written native queries; `native()` imports native
  predicates INTO model queries. The callback parameter is typed via the
  registered adapter's `queryTypes` entry for the model's table — the
  same projection that types `TableFilter`, so autocomplete works and an
  unregistered program gets the explanatory error type.
- **Seam line**: the callback lives in DB space (snake-case columns,
  kysely's checking), like the `.query` anchors — deliberately on the
  UNCHECKED side of the model↔schema seam. The checked surfaces remain
  the ones whose conditions travel from model space.
- **Non-portable**: `JSON.stringify` of a query containing it must not
  happen — a serializing adapter (HTTP) throws a descriptive error before
  sending. In-process adapters (kysely) compile it by calling it.
- Always **opaque**.

## Opacity: the shared machinery

One mechanism serves all three (kinds 2 and 3 always; kind 1 only when no
evaluator is registered). Both halves must move together or loadedness
types lie.

### Runtime

- `Matcher.supports(condition): boolean` — a probe alongside
  `evaluate/evaluateAll`, true iff every reachable op/kind has a
  registered evaluator. Direct evaluation of an unsupported condition
  keeps today's loud error.
- `resolveServed`'s **derived** path probes first and returns
  `not-served` instead of throwing — the access quietly becomes a lazy
  database query. Property access on a handle must never crash over
  evaluability.
- The **exact-match** path is untouched and needs no probe: it serves by
  scope identity (`Scope.setEqual` on name + literal args), never by
  evaluation. This is the existing invariant ("even a scope with
  in-memory-unevaluable conditions serves its own exact path") doing
  exactly the job it was built for: the database already filtered the
  branch; identity proves the demand is the same set.

Access-path matrix for a scope `weird` containing an opaque condition:

| loaded branch | access | served? |
|---|---|---|
| `{ pms: {} }` (full set) | `u.pms` | yes (no matcher) |
| `{ pms: {} }` | `u.pms.weird()` | **no → lazy query** (was: throw) |
| `{ pms: PM.weird() }` | `u.pms.weird()` | yes (identity, no matcher) |
| `{ pms: PM.weird() }` | `u.pms` | no → lazy (existing rule) |
| `{ pms: PM.weird() }` | `u.pms.weird().cards()` | **no → lazy query** |

### Type level

The types currently assume every chain is evaluable (`ChainServed<"all",
Chain>` is unconditionally true) — sound today because the where-builder
only emits the closed op set. Opaque conditions need a brand that flows:

- `Model.sql` / `Model.native` (and evaluator-less named kinds) return a
  `WhereExpr` variant carrying an `opaque` phantom flag.
- A scope whose body uses one carries the flag in its `exprBrand`
  metadata; DNF entries inherit it (same channel `narrows` rides).
- `ChainServed` and `Scope.Served` split by path, mirroring the runtime:
  - **exact** match: opaqueness irrelevant (identity serving);
  - **derived** match: requires every entry of the requested chain
    non-opaque (the runtime matcher-filters by the chain's FULL
    conditions, so one opaque entry poisons the whole derived path).
- The record-level `ServesSpace` phantom needs opaque branch entries to
  poison width-subtyping (only an identical branch object may satisfy the
  demand). Encoding TBD — likely the invariant-position trick over whole
  branch objects rather than per-key args. **Recursion budget caution**:
  any change to the serves-phantom encoding must re-run the
  poisoning-order fixtures and watch typecheck time (a comparison that
  trips TS's limiter is assumed true and cached — the silent-unsoundness
  failure mode).

Asymmetry worth recording: the runtime needs no per-DNF opaque flags
(`supports()` probes the actual conditions); only the types need the
brand, because types can't probe.

### Scope identity survives

Opaque bodies don't disturb preload-serving identity: `chainKey` /
`exprEqual` compare scope NAME + LITERAL ARGS, never bodies. Raw/native
expressions live in scope bodies; scope args remain plain values gated by
the existing `LiteralArgs` machinery. Nothing new to build — but it's the
reason exact-match serving of opaque scopes is sound, so pin it in tests.

## Adapter obligations

- **KyselyAdapter**: `compile` gains three cases — named kinds (look up
  the registered compiler; unknown kind keeps the loud error), `sql`
  (kysely's `sql` template with params), `native` (call the function with
  `eb`). Registration surface for named-kind compilers rides the adapter
  constructor or a registry — design open, lean constructor-option.
- **FakeAdapter / matcher-backed adapters**: named kinds work iff an
  evaluator is registered (tests should register one and pin derived
  serving coming back). `sql`/`native` throw descriptively at evaluation.
- **HTTP adapter (future)**: named kinds and `sql` travel as JSON;
  `native` is refused at serialization with an error naming the scope to
  fix. Whether the far side *accepts* `sql` is its own policy decision
  (arbitrary SQL from a client is an injection surface — the server-side
  executor should be able to disallow kind 2 wholesale and require named
  kinds; note this in the HTTP adapter's plan when it exists).

## The matcher setting: `matcher: { enabled: boolean }`

A global switch over the matcher's one IMPLICIT use — derived preload
serving — for teams that want "never serve a subset the database didn't
literally return" (auditability, or matcher-semantics distrust). Disabled,
only exact-match and full-set-bare accesses serve; every derived chain
goes back to the database. Two config channels, because loadedness is
encoded in both layers:

- **Runtime**: `Orm.configure({ matcher: { enabled: false } })` — the
  flag joins the EXISTING `matcher` config object, which already carries
  `ops` evaluator extensions (resolution layers unchanged: defaults ←
  adapter.matcher ← app config). Default `true`, today's behavior. One
  guard in `resolveServed` before the derived matcher-filter path — the
  exact-match and bare paths never used the matcher and stay untouched.
  Explicit/internal uses are NOT governed by the flag: FakeAdapter builds
  its own Matcher instance for query evaluation, and registered `ops`
  still resolve — `enabled` gates core's implicit serving use only.
- **Type**: the Registry grows a `settings` channel — the second use of
  the declaration-merge pattern after the adapter, and the natural home
  for any future type-affecting setting:

  ```ts
  declare module "@repo/orm" {
    interface Registry { settings: { matcher: { enabled: false } } }
  }
  ```

  Looked up with a default (`Registry extends { settings: infer S } ?
  ... : true`). The gate points are the same two the opaque brand uses —
  `ChainServed` and `Scope.Served`/`ServesSpace` — which is why the
  exact-vs-derived split gets implemented ONCE and parameterized twice:
  the opaque brand disables derived serving per-scope; the setting
  disables it globally.

**Coherence** (the trap): the two channels are declared in different
places and can disagree. Types-lazier-than-runtime is sound (you await
something that was actually sync); runtime-lazier-than-types crashes
(type says loaded array, runtime hands back a lazy proxy). The tie is the
adapter registration's own trick — check the promise where it is made:
`Orm.configure`'s `matcher.enabled` field is TYPED as the
Registry-declared literal, so a runtime value contradicting the
registered type is a compile error at the single configure site.

**Decisions taken** (flag on implementation if revisited):

- Exact-match serving stays ON when disabled — it serves by scope
  identity, never by evaluation, so it carries zero divergence risk; the
  flag disables *derived* serving only. (A stricter "only plain full-set
  includes serve" stance would be a separate future setting, not an
  overload of this boolean.)
- Global-only granularity. Per-model/per-branch settings would multiply
  the phantom machinery for little gain; declined.

**Testing wrinkle**: a Registry augmentation is global to a TS program,
so exact-mode TYPE behavior needs a second isolated tsc fixture program
(the tests/registry pattern: own tsconfig with `exclude: []`, an app.ts
asserting flipped loadedness — derived chains typed as promises, exact
accesses still synchronous). Runtime tests live in the main suite (config
is per-test swappable).

## Deliberately not doing

- No raw SQL in ORDER BY / projections / includes — conditions only.
  (Order/projection escape hatches belong to the gaps.md §4 projection
  work — designed 2026-07-08: [projection.md](../designing/projection.md) — not here.)
- No auto-parsing of fragments to recover evaluability. Opaque means
  opaque.
- No implicit client-side fallback that *evaluates* something else — the
  EF-Core-3 lesson (they removed silent client evaluation): degrade means
  "run the real query in the database", never "approximate in memory".

## Shared infrastructure & sequencing

Three planned work items touch the same seams; build order matters:

1. **`Matcher.supports` + degrade-to-lazy** (small, from the semi-join
   plan): prerequisite for everything above and for the subquery
   condition kind. Ships alone safely — today nothing emits unevaluable
   conditions, so it's pure infrastructure.
2. **Semi-join / exists condition kind** (separate plan, discussed
   2026-07-06): `{ column, op: "in", subquery: { model, table, select,
   conditions } }` — uncorrelated by design (composes with `filterAs`
   aliasing untouched; Postgres plans it as a hashed semi-join).
   Delivers association-exists filters (`u.paymentMethods.some(...)`,
   `.none()`) with routing reused from handles (hasForeignKey/asRouting/
   through hops), and single-round-trip through lazy loads behind an
   adapter capability flag. First core-emitted condition needing
   `supports()`.
3. **This escape hatch**: named kinds first (they're also the semi-join
   story's extension point), then `Model.sql`, then `Model.native` with
   the Registry-typed callback.
4. **`matcher: { enabled }` setting** (own section above): rides the same
   exact-vs-derived split — implement the split once, parameterize twice
   (per-scope via the opaque brand, globally via the setting). Cheapest
   built together with, or immediately after, the type-level half of the
   opacity work.

Testing obligations when built: parity matrix per access path (the table
above) at runtime AND as type tests; a named kind with evaluator pinning
derived serving restored; FakeAdapter/HTTP rejection errors; rename pins
for any new authoring surface; poisoning-order fixture re-run after the
ServesSpace encoding change.
