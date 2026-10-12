# Effect-first execution (plan)

Status: DESIGN, not implemented. Date: 2026-07-08. Scheduled AFTER the
remaining feature work ([gaps.md](../gaps.md) — writes, projection/annotate,
scalars): this reworks the machinery *under* every surface, so it lands
once the surfaces stop moving. One piece (the error taxonomy, §3) may need
to land earlier — `findOrCreateBy` and optimistic locking depend on it —
and is designed here so an early build is already Effect-shaped.

The direction: the execution machinery becomes Effect-native — typed
error channel, adapter through the Requirements channel, transactions as
scoped provides, interruption — and the promise interface survives
**unchanged in shape** as a fallback view over the same machinery.
Promise users must never import from `effect` or learn a new verb.

effect is already a hard dependency (column schemas); today the library
uses its schema/Option machinery and none of its execution machinery.
Version pinned at `4.0.0-beta.59`; every API named below is verified
against it.

## 1. First principles: one machinery, two consumptions

`await` and `yield*` dispatch differently — `await` calls `.then()` on
any `PromiseLike`; `yield*` inside `Effect.gen` calls the operand's
`[Symbol.iterator]()`, and the fiber runtime then calls **`.asEffect()`**
on what was yielded (structurally — `effect/dist/internal/effect.js:870`;
Effect 4 formalizes this as the public `Yieldable` interface, with
`Effect.YieldableClass` providing the iterator so implementors write one
method). Both protocols can live on one object, so nothing forces two
APIs:

```ts
// promise style — unchanged, no effect import anywhere
const rows = await SomeModel.scope1().all();

// effect style — the same value, same call
const program = Effect.gen(function* () {
  const rows = yield* SomeModel.scope1().all();
});
```

The design rule that follows: **the Effect view is the real one; the
promise view is an erasure of it.** Internals produce Effects; the typed
error channel, the adapter requirement, and interruptibility exist there;
`.then` collapses all of it (provide the default adapter, run, reject
with the typed error as the rejection value). Nothing is implemented
twice, and the promise view cannot drift from the Effect view.

## 2. The dual value: `Pending`

Every terminal that returns `Promise<X>` today returns a `Pending<X, E>`
(name provisional): a lazy description that is both consumptions at once.

```ts
class Pending<A, E> extends Effect.YieldableClass<A, E, CurrentAdapter>
  implements PromiseLike<A>
{
  constructor(private readonly make: () => Effect.Effect<A, E, CurrentAdapter>) { super(); }
  asEffect() { return this.make(); }
  then(f?, g?) { return runFallback(this.make()).then(f, g); }   // §4
  catch(g?)   { return runFallback(this.make()).catch(g); }
  finally(h?) { return runFallback(this.make()).finally(h); }
}
```

Surfaces that change type, none of which change shape:

- Relation terminals: `all`, `first`, `last`, `find`, `findBy`, `count`,
  `sum`/`avg`/`min`/`max`, `exists`, `updateAll`, `deleteAll`, and the
  grouped forms (`groupBy(...).all()`, `.aggregate(...).all()`).
  `Promise<X>` → `Pending<X, ReadError | ...>` in the declared types
  (`Relation.ts`); `await` still typechecks everywhere because `await`
  accepts any `PromiseLike`, and `.catch`/`.finally` are implemented
  explicitly (promise users keep the full promise vocabulary).
- Record association handles: the `Promise<X> & chainable` intersections
  in `Record.ts` become `Pending<X, E> & chainable`. The runtime already
  routes `then`/`catch`/`finally` through the handle proxies'
  `promiseMethods`; the same table grows `asEffect` and
  `Symbol.iterator` (the symbol must be answered before `chainProp`,
  which ignores symbols). Loaded handles' resolve-a-copy behavior maps to
  `Effect.sync` the same way. So `yield* record.someAssoc.scope1()`
  works, loaded or lazy.
- `Orm.transaction` — see §6.

**Laziness.** A `Pending` executes nothing until consumed. This is
forced (an Effect that already ran before the fiber executes it is not
an Effect) and is the ONE observable behavior change for promise users:

1. A fire-and-forget terminal — `relation.updateAll({...})` with no
   `await` — becomes a no-op instead of an executed statement. No
   runtime mitigation is possible (executing on a timer would break the
   Effect view); `no-floating-promises` lint is the guard, and the
   changelog entry is loud.
2. Re-consuming one value re-executes: `const p = rel.all(); await p;
   await p` runs the query twice (today: once). See memoization, next.

**Memoization: none.** Each consumption — every `.then()` call, every
run of the effect — executes the query fresh. Three reasons, in order:
the association handles already work exactly this way today
(`promiseMethods` calls `make()` per invocation — awaiting the same lazy
handle twice already issues two loads), so this *unifies* the library on
the semantics it already half-has; it is Effect's semantics (a
description, not a receipt), so the two views agree about what the value
is; and a memoizing `then` beside a non-memoizing `asEffect` would make
`await p` and `yield* p` mean different things. The `const p = ...;
await p; await p` pattern is the cost — judged rare enough to document
rather than design around.

**No progress state, no `.cancel()`.** The promise view gets no
cancellation surface — cancellation is one of the reasons to be *in* the
Effect view (interruption, §7). A promise-side abort would need the
value to be stateful, which laziness just removed.

## 3. Errors: the E channel

The discipline (Effect's own): **E is for environmental failures a
correct program must handle at runtime; defects are bugs.** Everything
that is deterministic per (program, adapter) stays a thrown/defect —
capability gates (`Lower.assertCapabilities`), builder misuse (aggregate
alias collisions, same-block scope calls, chain caps), unresolved
association timing, unconfigured adapter on the promise path. None of
these belong in a `catchTag`; fixing the program is the only handler.
The E channel gets what the database can do to you at runtime:

```ts
// Schema.TaggedErrorClass, not Data.TaggedError: errors must cross the
// HTTP adapter boundary like every other part of the IR story, so they
// are wire-codable classes from day one.
DbError =
  | ConnectionFailed      // pool/socket/auth — the driver never ran it
  | QueryFailed           // ran and failed, unclassified; carries cause
  | SerializationFailure  // isolation conflict — the retry candidate
  | UniqueViolation       // constraint family: prerequisite for
  | ForeignKeyViolation   //   findOrCreateBy (rescue-and-retry),
  | NotNullViolation      //   upsert, optimistic locking (gaps §1/§7)
  | CheckViolation
  | DecodeFailed          // row failed the column Schema on the way in
```

Per-verb unions keep `catchTag` exhaustiveness honest — a `select`
cannot raise `UniqueViolation` and its type should say so:

```ts
type ReadError  = ConnectionFailed | QueryFailed | SerializationFailure | DecodeFailed;
type WriteError = ReadError | UniqueViolation | ForeignKeyViolation
                | NotNullViolation | CheckViolation;
// all/first/find/count/aggregates → Pending<X, ReadError>
// updateAll/deleteAll (and future insert/save) → Pending<X, WriteError>
```

**Classification is an adapter capability.** The adapter contract stays
promise-based (§8); core wraps each call in `Effect.tryPromise` and maps
the rejection through an optional hook:

```ts
interface Adapter {
  // Optional. Return undefined for "not mine to classify" — core falls
  // back to QueryFailed with the raw value as `cause`. The kysely
  // adapter implements it per dialect (pg error codes 23505/23503/...,
  // sqlite result codes); a forwarding adapter decodes the wire error.
  classifyError?(error: unknown): DbError | undefined;
}
```

The taxonomy is core's and closed (adapters map *into* it, never extend
it) — that is what makes E exhaustively listable, the point of the
exercise. An unrecognized failure is always representable as
`QueryFailed{cause}`, so the closed union costs nothing.

The promise view rejects with the same tagged instances (`err._tag ===
"UniqueViolation"`), so promise users get the taxonomy too — just
untyped, as rejections always are. If the taxonomy is needed before this
rework lands (findOrCreateBy), the classes and `classifyError` can ship
standalone: they are plain classes and an optional method, useful in the
promise world on their own; the rework then just moves them into E.

## 4. The adapter through R

The requirements channel cannot carry types backward — a service key's
shape is fixed where the key is *defined* (`Context.Service<Id,
Shape>`), R is only a phantom set of key identifiers accumulated upward
from yield sites, and `Effect.provide` subtracts identifiers; nothing
about a provide site can retype a yield site. But the backward channel
already exists and is already this library's committed pattern: the
[[Registry]] declaration-merge. The key's shape IS the registry-resolved
type:

```ts
class CurrentAdapter extends Context.Service<CurrentAdapter, Orm.DefaultAdapter>()(
  "orm/CurrentAdapter",
) {}
```

Division of labor: **the Registry carries the TYPE, R carries the
VALUE.** At every yield site the service is the app's concrete adapter
type; the provide at the edge is *checked against* the registration —
the same "fails at the one place the promise is made" property
`Orm.configure` has today, relocated. Every surface that reads types
from the registry rather than from a value — `relation.query`,
`relation.filter`/`filterAs`, `Condition.native` (moved from
`Model.native` 2026-07-10) via `Adapter.QueryOf`/`NativeOf` — is
untouched.

Resolution order is preserved with R as the new *last* step: explicit
`.on(adapter)` > per-model override > `yield* CurrentAdapter`. The
requirement appears in R unconditionally (a `Pending` built from an
`.on()` chain still *types* as requiring `CurrentAdapter` even though it
won't read it — tracking override state in the type is complexity with
no consumer; recorded as an accepted over-approximation).

**The promise fallback is one function:**

```ts
const runFallback = <A, E>(effect: Effect.Effect<A, E, CurrentAdapter>) =>
  Effect.runPromiseWith(Context.make(CurrentAdapter, Orm.adapter()))(effect);
```

`Orm.configure({ adapter })` + `await` keeps working identically
(including its throw-on-unconfigured, now surfacing at consumption
instead of build — laziness again). Effect users never call
`Orm.configure`: they provide a Layer (`Orm.layer(adapter)` sugar over
`Layer.succeed(CurrentAdapter, adapter)`), and "no adapter configured"
becomes unrepresentable — R forces the provide at compile time.

Softer ambient config (matcher extension, polymorphic defaults) can
later become `Context.Reference` keys — default-valued services that
contribute `never` to R and are overridable by providing. Considered and
**rejected for the adapter itself**: a Reference hides the requirement
from the signature, and the visible requirement is the point.

The registry approach keeps the one-adapter-TYPE-per-program stance
(already committed — `Orm.ts`, `tests/helpers/registry.ts`). If that
stance ever falls, the fork is an instance-generic `Orm.make<A>()`
minting a per-instance service key and `define`; only the key-definition
line moves, nothing in this design forecloses it.

## 5. What the internals become

`runAll`, `resolveIncludes`, `Lower.select/count/group`, the update/
delete paths: `async` functions become `Effect.gen` (or `Effect.fn`)
returning typed effects; every adapter call becomes
`tryPromise` + `classifyError`; `materialize` stays synchronous. The
single `runPromise` in the library lives in `runFallback`. The IR, the
matcher (synchronous, unchanged), scope machinery, preload serving:
untouched — this rework is strictly about the execution seam between
"IR built" and "rows returned".

Instrumentation falls out: wrap each adapter call in
`Effect.withSpan("orm.select", { attributes: { model, table } })`. Both
views run the same effect, so promise users get spans too when a tracer
layer is present, and the `Orm.configure({ onQuery })` seam sketched in
gaps §7 becomes unnecessary for the Effect world (it may still ship
earlier as a plain hook; the span is the durable form).

## 6. Transactions: scoped provides

The Effect overload of `Orm.transaction` is "run this region with
`CurrentAdapter` swapped for the scoped adapter":

```ts
Orm.transaction(body: Effect<A, E, CurrentAdapter | R>): Effect<A, E | WriteError, CurrentAdapter | R>
```

Implementation bridges the adapter's promise-shaped `transaction`
capability: capture the fiber's context (`Effect.context()`), and inside
the adapter's callback run the body with `CurrentAdapter: tx` added
(`Effect.runPromiseWith(captured.pipe(Context.add(CurrentAdapter,
guardedTx)))`). A failed body rejects the inner promise → the adapter
rolls back → the typed error re-surfaces in E. Two subtleties to carry:

- **Interruption must be forwarded by hand.** The body runs on a
  bridged `runPromise`, so interrupting the outer fiber does not reach
  it automatically; the bridge must `onInterrupt` and abort the inner
  run (and the rejection then rolls the transaction back — interruption
  and failure share the rollback path).
- **The guard semantics are value-level and survive verbatim**: records
  loaded inside capture the guarded `tx` as their executor, lazy loads
  read consistently within the transaction, and the after-completion
  refusal still fires (`Orm.ts`'s `guard`). Nesting reuses the existing
  nested-transaction handling.

The promise overload (`fn: (tx) => Promise<T>`) remains, unchanged,
implemented over the same bridge.

This dissolves the recorded rationale at the top of `Orm.ts` ("all
scoping is explicit argument passing — never AsyncLocalStorage (not
isomorphic)"): Effect context rides the fiber, not node's ALS, so
Effect users get ambient transaction scoping that IS isomorphic.
Explicit `.on(tx)` stays — it is the promise world's only mechanism and
still composes in the Effect world.

## 7. Cancellation

Real interruption needs the driver to hear about it. One additive,
optional change to the adapter contract:

```ts
select(query: Query.Select, options?: { readonly signal?: AbortSignal }): Promise<...>
// likewise count/update/delete/group
```

Effect 4's promise constructors already hand over the fiber's signal
(`Effect.tryPromise(({ signal }) => ...)` / `Effect.promise((signal) =>
...)`), so core threads it for free; adapters that ignore `options` are
exactly as interruptible as today (the fiber detaches, the query
completes in the void). Per-driver support is the adapter's problem
(node-postgres honors AbortSignal; better-sqlite3 is synchronous and
never will) — which is why the parameter is optional and undeclared
support is not a capability flag: ignoring a signal is always safe.

## 8. What stays, deliberately

- **The Adapter contract stays promise-based.** Adapters are the
  portability boundary — an HTTP adapter is a `fetch`, a wrapper adapter
  is someone else's ORM; requiring adapter authors to produce Effects
  would export our dependency (and its exact version) across that
  boundary. Core wraps. (Cross-version tolerance everywhere else is
  structural: `Yieldable` dispatch is duck-typed on `asEffect`, and the
  service key is string-identified.)
- **The IR and its plain-JSON invariant** — no Effect types touch it;
  `DbError` classes being Schema classes is for the same wire, not in
  the same statements.
- **The promise surface's shape** — every verb, argument, and return
  shape identical; the two behavior changes are laziness-related and
  enumerated in §2.

## 9. Type-level refusals

Recorded 2026-10-10 from the json design, general from the start.

A surface the registered adapter cannot honor is refused at the TYPE
level by RETURNING a refusal instead of its value, never by typing a
parameter to reject. The refusal is one branded shape,
`Orm.TypeError<Message>` (`{ readonly "~orm.typeError": Message }`),
the shape the ecosystem converged on: Drizzle's `DrizzleTypeError` is a
branded object carrying the message, returned by an unsupported chain
step so the next call is the compile error; ArkType brands the message
string itself. The message is a plain sentence naming the cure, in the
register of "MySQL doesn't support RETURNING clause, use .$returningId()
instead".

Why a return type. It is what a reader of those libraries expects, it
reads at the point of use (the arrow's return, the next chained call,
the `where` argument), hover shows the sentence, and it composes with
this rework: a terminal the type level refuses becomes
`Pending<never, Orm.TypeError<...>>`, the E channel carrying the refusal
and the success channel empty, so an Effect user sees it exactly where a
runtime failure would appear and a promise user sees `await` refuse to
type. A parameter typed to reject gives neither: the error points at the
argument rather than the surface, and there is no E channel to carry it.

Builder steps that can never be executed (a gated `eq`, a gated
`distinct`) return `Orm.TypeError<...>` directly, in both worlds, since
nothing effectful has happened yet. Pick FLOORS stay parameter
constraints (`SomeOrderableRef`, `SomeGroupableRef`): a floor constrains
what may be picked rather than withholding a surface, and the ecosystem
constrains picks the same way.

Follow-up, outside any current slice: the earlier ad hoc explanatory
object types (`Adapter.NoSurface`, `Orm.DefaultAdapter`'s error arm, the
`FilterArg` messages) migrate to `Orm.TypeError` so there is one shape to
recognize.

## Explicitly not building

- **An Effect-native adapter interface** (adapters returning Effects) —
  see §8. Revisit only if an adapter genuinely needs fiber context.
- **Retry policies, timeouts, backoff in the library** — the reason to
  BE an Effect is that `pending.asEffect().pipe(Effect.retry(...))` is
  userland. The library ships descriptions, not policies. (The one
  exception worth a future look: auto-retry of `SerializationFailure`
  inside `Orm.transaction`, opt-in.)
- **A promise-side `.cancel()`** — §2.
- **Runtime/Layer management** — no `Orm.runtime`, no ManagedRuntime
  wrapper; apps own their runtime. `Orm.layer(adapter)` sugar only.
- **R-typed variation by override state** (`.on()` removing
  `CurrentAdapter` from R) — accepted over-approximation, §4.

## Sequencing

Ordered so each phase ships alone; 0 is independent of the feature
queue, 2+ come after the feature work per the plan of record.

0. **Dual `Pending` as a boundary shim** — wraps the existing promise
   internals (`asEffect` = `tryPromise` → `QueryFailed`); `yield*`
   works everywhere with a coarse E. Handles grow the two protocol
   members. The laziness behavior change lands here, loudly.
1. **Error taxonomy + `classifyError`** — the classes, per-verb unions,
   kysely classification. May be pulled earlier if `findOrCreateBy`
   needs it first (§3); it is promise-world-useful standalone.
2. **Adapter via R** — `CurrentAdapter`, `runFallback`, `Orm.layer`;
   internals rewritten `Effect.gen`-first; spans (§5).
3. **Transactions as scoped provides** — the bridge, interruption
   forwarding, promise overload re-seated on it.
4. **Cancellation** — `signal` through the adapter contract; kysely
   adapter wiring where the driver supports it.
5. Later, riding this substrate when demand exists: `subscribe` →
   `Stream`, batch iteration (gaps §4) as a `Stream` of records.

## Open questions

- Whether `Pending` should also be `Pipeable` (`.pipe(Effect.retry…)`
  without the `asEffect()` hop). Cheap; decide at build time.
- The class's public name (`Pending` is provisional) and whether it is
  exported at all or stays structural in the declared types.
- Whether `DecodeFailed` belongs in E or is a defect: a decode failure
  usually means schema-vs-database drift — arguably a bug. Held in E for
  now because the database can drift *under* a correct program (the
  environmental test), and an HTTP adapter's far side makes it
  genuinely runtime. Revisit with field experience.
- Granularity of `SerializationFailure` on reads: reads inside a
  serializable transaction can raise it; `ReadError` includes it for
  that reason, at the cost of a curiosity (`.all()` outside any
  transaction types an error it cannot raise).
- Whether the memoization stance (§2, none) survives contact with
  promise-user expectations; flipping to memoize-the-then-path-only is
  a two-line change recorded here as the fallback position.
