# Effect-first execution

Status: IMPLEMENTED 2026-10-15 (the "As built" section at the end records
what the build changed against this design). Revised 2026-10-15;
supersedes the 2026-07-08 draft in full. Every Effect API named here is
verified against `effect@4.0.4`, the pinned dependency.

The direction is unchanged: the execution machinery becomes Effect-native
(typed error channel, adapter through the Requirements channel,
transactions as scoped provides, interruption), and the promise interface
is a strict subset derived from it. Promise users never import from
`effect` and learn no new verb. What changed since the first draft: the
library grew statement middleware, loaded associations are reshaped so the
two views agree, errors follow Effect's own convention and are typed by the
adapter through the Registry, and the rework now runs before the remaining
feature work (writes need the error channel) as one slice rather than a
phased shim.

## 1. One machinery, two consumptions

`await` calls `.then()` on any `PromiseLike`. `yield*` inside
`Effect.gen` calls `[Symbol.iterator]()`, and the fiber then evaluates
what was yielded as an Effect primitive: the runtime checks the
`~effect/Effect` type id and runs the value through the Effect prototype.
Both protocols fit on one object, so nothing forces two APIs:

```ts
// promise style, no effect import anywhere
const rows = await SomeModel.scope1().all();

// effect style, the same value, the same call
const program = Effect.gen(function* () {
  const rows = yield* SomeModel.scope1().all();
});
```

The design rule: **the Effect view is the real one; the promise view is an
erasure of it.** Internals produce Effects. The typed error channel, the
adapter requirement and interruptibility exist there. `.then` collapses
all of it: provide the configured adapter, run, reject with the typed
error as the rejection value. Nothing is implemented twice, and the
promise view cannot drift from the Effect view.

## 2. The dual value: `Orm.EffectPromise`

Every terminal that returns `Promise<X>` today returns an
`Orm.EffectPromise<X, E, R>`: a lazy description that is both consumptions
at once. It extends `Effectable.Class`, so it is a real Effect (iterable,
`Pipeable`, recognized by `Effect.isEffect`), and it implements the three
promise methods:

```ts
class EffectPromise<A, E, R = Orm.Adapter>
  extends Effectable.Class<A, E, R>
  implements PromiseLike<A>
{
  constructor(readonly asEffect: () => Effect.Effect<A, E, R>, context?: Context<R>) { super(); }
  then(f?, g?)  { return run(this).then(f, g); }
  catch(g?)     { return run(this).catch(g); }
  finally(h?)   { return run(this).finally(h); }
}
```

The type is exported from the root as `Orm.EffectPromise`; the
constructor is internal. Nobody outside core builds one: terminals build
them, and the plugin seam hands them out (§6). Three internal helpers,
all in `src/query/EffectPromise.ts`:

- `make(() => effect)`: the constructor.
- `succeed(value)`: for the trivial terminals (`find()` with zero ids,
  the loaded aggregate verbs).
- `run(pending)`: the one `Effect.runPromiseWith` in the library (§5).

**Surfaces that change type, none of which change shape.** Relation
terminals (`all`, `first`, `last`, `find`, `findBy`, `count`, `sum`,
`avg`, `min`, `max`, `pluck`, `ids`, `exists`, `updateAll`,
`deleteAll`, the grouped and projected `all()`), their `Model` static
mirrors in `Define.ts`, `record.include(...)` (and its
`include.keepColumns` variant; both return a new record and leave the
receiver untouched, immutable-records.md), the lazy aggregate verbs
on handles, and `Orm.transaction` (§7). `await` still typechecks
everywhere because `await` accepts any `PromiseLike`, and `.catch` and
`.finally` are implemented explicitly so promise users keep the full
vocabulary.

**One internal rule.** Never call `.then` on an `EffectPromise` inside
the library: that executes it. The `.then((records) => records[0])`
chains in `Relation.ts` become `Effect.map` inside the effect.

**Laziness.** An `EffectPromise` executes nothing until consumed. This
is forced (an Effect that already ran before the fiber reaches it is not
an Effect) and is the one observable behavior change for promise users:

1. A fire-and-forget terminal (`relation.updateAll({...})` with no
   `await`) becomes a no-op instead of an executed statement. No runtime
   mitigation is possible without breaking the Effect view. The guard is
   lint: `no-floating-promises` sees thenables only with
   `checkThenables: true`, recorded in eslint-plugin.md. The changelog
   entry is loud.
2. Re-consuming one value re-executes: `const p = rel.all(); await p;
   await p` runs the query twice (today once).

**Memoization: relations never, records always.** A relation terminal is
a description and re-runs on every consumption, in both views alike.
Association loads on a record are different: `lazyLoad` already caches
the in-flight load per association and scope chain in `state.lazy`
(`Record.ts`), and `lazyValue` caches aggregate loads. That cache is the
record's identity, not the thenable's, and it stays: two loads of
`user.posts` on one record issue one query in both views, exactly as
today. The cache becomes `Effect.cached` (memoizes the first run,
in-flight included, failures included, which is what the stored promise
does today). The first draft claimed handles ran fresh per `.then`; they
do not, and the draft's "unify on no memoization" argument is withdrawn.

**No progress state, no `.cancel()`.** Cancellation is one of the
reasons to be in the Effect view (§8). A promise-side abort needs a
stateful value, which laziness just removed.

## 3. Loaded associations are plain values

Today a preloaded plural association is `LoadedMany<R> = R[] &
Promise<R[]>`, a Proxy over the real array that answers `then`, and a
preloaded singular one is the record intersected with its Promise. The
intersection existed so a more-preloaded record is a subtype of a
less-preloaded one, and so preload-agnostic code can `await record.assoc`
uniformly.

The intersection cannot survive the Effect view. Arrays own
`Symbol.iterator`, and `yield*` dispatches on exactly that: a loaded
handle that answered the iterator as an Effect would break `for...of`
and spread, and one that kept the array iterator would hand records to
the fiber, which dies on the first non-Effect. A lazy plural handle could
be yieldable, but then the surface would flip with preload state, which
`Record.ts` enforces against in four places.

**The rule:** a loaded association is the plain value, an unloaded one is
an `EffectPromise`, and a record type says which it means by what it is
for. A query result is exact: every member its include tree does not
serve is the dual, precisely, so hover, `await` and `yield*` all read one
type. It is inferred and never spelled by hand. The type you write, at
every parameter that takes a record "with at least this loaded", is
`Model.RecordType<Inst, I>` (and `Preload.Resolved<typeof spec>`, the same
type derived from a spec): the accepting form, where every member the
demand does not serve is the union, under which a more-loaded record is
assignable by union membership. (Revised 2026-10-18, names settled
2026-10-20: the first build put the union on the exact type too, which
paid a subtyping concern that only parameter positions have on every
hover and every `yield*`; the hand-written name is the accepting one
because that is the only one anybody writes.)

```ts
LoadedMany<R>  = R[]                                   // a Proxy over the array for chains/query/verbs, no then
Lazy<R>        = Orm.EffectPromise<R[], ReadError, never> & Chains
// Model.RecordType.Strict<Inst, I>: what a query returns (exactly I loaded, inferred):
//   unloaded member Lazy<R>, loaded member R[]
// Model.RecordType<Inst, I> = Preload.Resolved<typeof Model, I>: what a parameter
//   accepts (at least I): unserved member R[] | Lazy<R>, served member R[]
```

`await` is uniform in both states and both forms (awaiting a non-thenable
returns it). `yield*` works on an exact unloaded member directly and is a
compile error on a loaded one, which is the consistency we want: the same
program means the same thing in both views. Singular associations follow
the same rule with `R | undefined`. Internally one mode parameter
(`Loadedness`) rides the record module's `RecordType` and every handle
type under it, so nested records agree with their root; the exact form is
the module's default, named `Model.RecordType.Strict` (2026-10-20), and
the plain `Model.RecordType` is the `"atLeast"` instantiation. Annotating
a query result with the plain type widens it, as annotations do; annotate
with `Strict`, leave the annotation off, or lift with `Association.load`.

Consequences, each carried through:

- **Effect code over the accepting form lifts with `Association.load`.**
  `yield*` does not typecheck on the union, so one helper ships beside
  the association vocabulary:

  ```ts
  Association.load<T, E, R>(value: T | Orm.EffectPromise<T, E, R>): Effect.Effect<T, E, R>
  // inside a function taking Model.RecordType<User>:
  // yield* Association.load(user.posts)       // R[] either way
  // yield* Association.load(user.profile)     // R | undefined either way
  // yield* Association.load(user.posts.count())  // T either way (§ next bullet)
  ```

  It is `Effect.isEffect(value) ? value : Effect.succeed(value)`, returns
  a plain Effect (never an `EffectPromise`; promise code just awaits),
  and is generic over the value, so it serves served aggregates too. On
  an exact record it is never needed. `Array.isArray` still narrows the
  plural union for code that wants the branch.
- **`Aggregate.Loaded<T>` dissolves.** The box existed because a
  primitive cannot intersect with a Promise. A served `posts.count()` is
  now `T`; an unserved one is `EffectPromise<T, ReadError, never>`. The
  `.value` door and its throwing backstop go away, and hovers read
  `number`. The served-verb overloads (the `refName` phantom) already
  type the two states separately, so this is a return-type change only.
- **Awaiting a loaded handle no longer un-proxies.** Today `await
  user.posts` resolves a plain copy, the documented escape to an array
  method shadowed by a same-named scope. With a non-thenable, `await`
  returns the proxy itself. Spread remains the escape; the docs say so.
- **`pipe` joins the reserved member names.** The lazy handle carries the
  Effect prototype, whose string-keyed members include `pipe`. A scope
  named `pipe` would be shadowed, so `Model.define` refuses it, as it
  refuses the aggregate verbs.
- **Handles need no adapter requirement.** Records capture their adapter
  as a value (`state.adapter`), so every handle effect has `R = never`,
  and the transaction guarantee (records loaded inside a transaction keep
  reading through the guarded `tx`) survives verbatim.
- **The serves phantom is re-probed before commit.** Loadedness types lean
  on homomorphic mapped types and the narrowing overlay (since
  immutable-records.md, `RecordType`'s own third parameter). A union in
  the property position should distribute cleanly; that is a probe, not
  an assumption. (Probed: it does, in both the first build's union form
  and the mode-threaded form of 2026-10-18.)

## 4. Errors

The discipline is Effect's own: **E is for environmental failures a
correct program must handle at runtime; defects are bugs.** Everything
deterministic per (program, adapter) stays a defect: capability gates
(`Execute`'s refusals become `Effect.die`), builder misuse, unresolved
association timing, no adapter configured on the promise path. None of
these belong in a handler; fixing the program is the only cure. The
promise edge rejects defects with the same Error objects they are today
(`Cause.squash` returns the defect), so promise behavior is preserved.

**Errors follow Effect's convention: one tagged error per boundary with a
tagged `reason` union inside.** Splitting belongs in reasons, handled
with `Effect.catchReason` / `catchReasons`, not in E. A `select` and an
`update` fail with the same error type; the reason says what happened.

**The failure type is the adapter's, read through the Registry.** The
adapter declares its failure type as a phantom beside `queryTypes`, and
core reads it off the registered adapter:

```ts
namespace Adapter {
  export const failureType = Symbol("orm.adapter.failureType");
  // a required declare member on the adapter (nothing at runtime), matched
  // structurally; `any` is answered the undeclared way (§14)
  export type FailureOf<A> = IsAny<A> extends true
    ? Orm.QueryFailed
    : A extends { readonly [failureType]: infer F } ? F : Orm.QueryFailed;
}
namespace Orm {
  export type Failure    = Adapter.FailureOf<DefaultAdapter>;
  export type ReadError  = Failure | DecodeFailed;
  // one wide alias for hand-written annotations (writes.md §8, 2026-10-22);
  // every verb's terminal stays precise by inference
  export type WriteError = Failure | DecodeFailed | ValidationFailed | StaleRecord;
}
// all/first/find/count/aggregates/pluck/include → EffectPromise<X, ReadError>
// create/update/delete/updateAll/deleteAll/upsert → EffectPromise<X, a precise subset of WriteError, plus the model's hook and generator E>
```

`classifyError(error: unknown): F` is a required member of the Adapter
contract, total, owning the unknown arm (`UnknownError` in a reason
union, `QueryFailed { cause }` for an adapter with nothing finer to say).
Every rejection goes through it; an Effect returned by an adapter method
is trusted as already classified. Core wraps nothing. The phantom is
the type-level half of the same declaration: `Adapter.Base<P, E, F>`
ties `classifyError` to `F` and sets the phantom, so an adapter author
declares once; `FakeAdapter` and the transaction guard (which forwards
to the inner adapter's) satisfy the structural interface with a
classifier returning `QueryFailed`. Unregistered, `FailureOf` reads
`QueryFailed` while the runtime delivers whatever the adapter classified
into, the same type-over-approximation as `.on(other)` keeping the
registered type (§5). Plugins contributing failure types is a later
slice on the typed-capabilities channel.

**Core owns four errors**, all `Schema.TaggedError` (wire-codable for
the HTTP adapter story, and `YieldableError`, so `yield* new
DecodeFailed(...)` fails the effect directly). Two came with reads, two
with writes (2026-10-22, [writes.md](writes.md) §8):

- `Orm.QueryFailed { cause }`: the failure type when no adapter is
  registered, and what an adapter with no finer classification
  (`FakeAdapter`, a thin wrapper) classifies into.
- `Orm.DecodeFailed { model, cause }`: a row failed its column Schema
  on the way in, or holds a polymorphic reference the program cannot
  resolve. The cause is a union: `Schema.Defect` for a schema failure,
  or one of three structured causes for polymorphic drift (2026-10-18,
  the lazy and the preload path alike, the oracle's walk and the
  lower-includes plugin included), namespaced under the failure they
  belong to: `Orm.DecodeFailed.UnknownPolymorphicType { model, key, type,
  declared }`, `Orm.DecodeFailed.MalformedPolymorphicRef { column,
  layout, value }` (a delimited value without its delimiter; the json
  layout's column codec rejects malformed text at row decode first), and
  `Orm.DecodeFailed.UnreadablePolymorphicId { idKind, layout, id }` (an
  id that is not what the target's id column holds under that layout,
  `Polymorphic.targetId`: the columns layout takes the native column, the
  delimited layout parses integer text in the Int64 codec's grammar, the
  json layout requires the native type the writer emitted). All four are
  Schema classes, so the failure crosses the HTTP wire with its cause
  intact and a handler narrows on `cause._tag`. `materialize`
  stays synchronous; `Failure.decoding` catches `Schema.SchemaError` and
  the drift causes into `DecodeFailed`, passes a `DecodeFailed` the
  decode threw itself through, and rethrows anything else as a defect.
  Held in E because the database can drift under a correct program and
  an HTTP adapter's far side makes it genuinely runtime. Writes added a
  fourth cause, `Orm.DecodeFailed.MissingRequiredAssociation { model,
  key, id }`: a required member (a belongsTo over a non-nullable key, an
  `Association.hasOne.required`) that finds no row.
- `Orm.ValidationFailed { model, issues }`: a payload failing its column
  schemas' encode direction at a write door (the issues in the Standard
  Schema shape, a nested row's paths prefixed with its slot key), or
  raised by a model's `validate` hook. One shape for every validation
  failure a form layer renders.
- `Orm.StaleRecord { model, id, member? }`: a `record.update` or
  `record.delete` whose statement affected no row (the row is gone, or
  `Column.lockVersion` moved), or a nested `changes` with no referent
  (`member` names it) or a polymorphic `changes` whose class differs from
  the stored type.

**The kysely adapter declares `effect/sql/SqlError` verbatim.** The
eleven-reason union (`ConnectionError`, `AuthenticationError`,
`AuthorizationError`, `SqlSyntaxError`, `UniqueViolation { constraint }`,
`ConstraintError`, `DeadlockError`, `SerializationError`,
`LockTimeoutError`, `StatementTimeoutError`, `UnknownError`) already
draws the lines this library wants: unique violations and the retryable
cases get their own reasons, foreign key, not-null and check violations
fold into one constraint reason, and every reason carries `isRetryable`.
Effect ships `classifySqliteError`; the Postgres and MySQL classifiers are
written beside it in the kysely subpath, keyed on SQLSTATE and MySQL
error numbers respectively (23505 unique, 23503/23502/23514 constraint,
40P01 deadlock, 40001 serialization, 55P03 lock timeout, 57014 statement
timeout, class 08 connection, class 28 authentication, 42501
authorization, 42601 syntax; 1062, 1451/1452/1048/3819, 1213, 1205,
3024, 2002/2003/2006/2013, 1045, 1044/1142, 1064). `effect/sql` is
marked unstable; the risk is confined to the kysely subpath, and core
never names `SqlError`.

**No new verbs, no `RecordNotFound`.** `first` and `find` keep returning
`undefined`: `Effect.filterOrFail` is the Effect form of "or fail",
`undefined` checks stay the promise form.

**No retry anywhere in core.** `Effect.retry({ while: (e) =>
e.isRetryable })` is the feature, in userland, around a terminal or a
whole transaction. Core checks `isRetryable` structurally nowhere.

**The promise view** rejects with the same tagged instances
(`err._tag === "SqlError"`, `err.reason._tag === "UniqueViolation"`), so
promise users get the taxonomy too, just untyped, as rejections always
are.

## 5. The adapter through R

The requirements channel cannot carry types backward: a service key's
shape is fixed where the key is defined, R is a phantom set of
identifiers accumulated upward from yield sites, and `Effect.provide`
subtracts identifiers. The backward channel already exists and is this
library's committed pattern, the [[Registry]] declaration merge. The
key's shape is the registry-resolved type:

```ts
// Orm.ts
export const Adapter = Context.Service<Adapter, DefaultAdapter>("orm/Adapter");
```

**The Registry carries the type, R carries the value.** Every yield site
sees the app's concrete adapter type; the provide at the edge is checked
against the registration. Surfaces that read types from the registry
rather than from a value (`relation.query`, `relation.filter`,
`Condition.native` via `Adapter.QueryOf` / `NativeOf`) are untouched.

Resolution order, with R as the last step: explicit `.on(adapter)`, then
the service. One helper in the execution module:

```ts
const executor = (state: State): Effect.Effect<Adapter, never, Orm.Adapter> =>
  state.adapter !== undefined
    ? Effect.succeed(state.adapter)
    : Orm.requireAdapter;   // serviceOption, dying with today's configure hint
```

Nothing else routes. The mutable per-model override (`SomeModel.adapter =
other`, assignment on the class) that used to sit between the two was
deleted 2026-10-18: it was undeclared state the type system could not
see, and the one routing decision that escaped a transaction silently in
both forms. A model that lives on another database is a declaration about
the model, which is a service of its own (§11), not a runtime mutation.

The requirement appears in R unconditionally: an `EffectPromise` built
from an `.on()` chain still types as requiring `Orm.Adapter` though it
never reads it. Tracking that in the type would need a new Relation
parameter with no consumer; recorded as an accepted over-approximation.

**The promise edge is one function.** `run` builds its context from
`Orm.config.adapter` when configured and provides nothing otherwise, with
one cast at that single call site:

```ts
const edgeContext = () =>
  Orm.config.adapter
    ? Context.make(Orm.Adapter, Orm.config.adapter)
    : Context.empty();
const run = <A, E>(pending: EffectPromise<A, E, Orm.Adapter>) =>
  Effect.runPromiseWith(pending.context ?? (edgeContext() as Context<Orm.Adapter>))(pending.asEffect());
```

This keeps today's behavior exactly: `User.on(adapter).all()` works with
no `Orm.configure`, and an unbound terminal with nothing configured
throws the same message, now at consumption instead of at build
(laziness again). The first draft's `runFallback` called `Orm.adapter()`
unconditionally and would have broken the first case. Effect users never
call `Orm.configure`: they provide `Orm.layer(adapter)` (sugar over
`Layer.succeed(Orm.Adapter, adapter)`), and "no adapter configured" is
unrepresentable because R forces the provide at compile time.

**Service, not Reference.** `Context.Reference` (a default-valued key,
`never` in R) would make R empty everywhere and remove the edge cast,
at the price of the compile-time "you forgot to provide the database"
check, which is the main reason to be in the Effect view. Service wins.
The softer ambient settings (`polymorphic.delimiter`,
`annotations.enumerable`, the matcher extension) are not candidates
either way: they are read synchronously at materialize and record-access
time, outside any fiber, so they stay on `Orm.config`.

**Promise-edge context.** `Orm.configure({ context })` accepts an
optional `Context` merged under the adapter at the edge. It is the only
way a promise user ever sees spans or logs from the library, and the one
place a promise user touches an Effect type; it is optional and
documented as such.

## 6. The execution seam

The seam today is `Lower.execute`: capability gates, then the plugin
onion (outermost first), then the adapter method, with `context.run`
re-entering the full stack for a plugin's own round trips. That structure
stays; what changes is that it produces Effects and that adapters and
plugins may produce either shape.

**One return shape for everything an adapter or plugin produces:**

```ts
namespace Adapter {
  export type Outcome<T, F = unknown> = Promise<T> | Effect.Effect<T, F>;
}
select(query: Query.Select, options?: { readonly signal?: AbortSignal }): Outcome<readonly Row[]>;
// count/update/delete/group likewise; begin() in §7
```

An Effect-native adapter (one over `effect/sql`, or a forwarding adapter
that decoded a wire error) fails with its declared type directly, no
rejection and reclassification round trip. A promise adapter keeps
rejecting and the required `classifyError` (§4) maps the rejection.
`Adapter.Base<P, E, F>` types its abstract methods as `Outcome<_, F>` and
`classifyError` as `(error: unknown) => F`, so an adapter author gets the
contract checked; the structural `Adapter` interface stays satisfiable by
`FakeAdapter` and the transaction guard. R stays `never` on the contract: an adapter is a
value and closes over its own services. If an Effect-native adapter ever
needs the caller's fiber context, the Registry can derive an R
contribution from the registered adapter's method signatures; nothing
here forecloses it.

**Core normalizes in exactly one function.** `Execute.statement` owns an
`AbortController`, calls the adapter with its signal, and either adopts
the returned Effect or wraps the promise:

```ts
const lift = <T, F>(call: (signal: AbortSignal) => Outcome<T, F>, classify: (e: unknown) => F) =>
  Effect.suspend(() => {
    const controller = new AbortController();
    const out = call(controller.signal);
    return Effect.isEffect(out)
      ? out
      : Effect.tryPromise({ try: () => out, catch: classify }).pipe(
          Effect.onInterrupt(() => Effect.sync(() => controller.abort())));
  });
```

`Lower`'s five verbs become `Execute.select/count/group/update/delete`,
thin names over `Execute.statement(adapter, request)`, which runs the
gates (`Effect.die`), the onion, the lift, and `Effect.withSpan` with
attributes following the OpenTelemetry database semantic conventions
(`db.system.name`, `db.operation.name`, `db.collection.name`,
`db.namespace` where the adapter knows it) rather than invented names.

**Plugins take either shape through the dual value itself.** The `next`
handed to a plugin is an `EffectPromise<Result, F>`: a promise-style
plugin writes `await next(request)`, an Effect-style plugin writes
`yield* next(request)`, and the plugin's own return is an `Outcome` core
normalizes. The two lanes mean two things to `Execute.lift`, and that is
the rule (2026-10-18): a promise rejection is raw, so a Refusal dies and
anything else goes to the adapter's `classifyError`; an Effect is adopted
as authored meaning. So a plugin that has a failure it can name, such as
lower-includes meeting a stored polymorphic ref it cannot read, raises it
through the Effect lane (`yield* Effect.fail(new DecodeFailed(...))`)
rather than rejecting for a SQL classifier to misread. The rule has one
clause for the stack's own failures, recognized by identity, never by
shape: `lift` marks every failure it emits (on either lane), and a
rejection that is one of them, or one of core's own failure classes
wherever it was built, passes through as itself (`Execute.isFailure`,
the predicate `Orm.transaction` uses for a callback's rethrow too). So a
promise-style plugin that awaits `next` and rethrows an inner statement's
failure never has it classified twice (FakeAdapter wrapped it again, a
SQL classifier turned a `DecodeFailed` into an `SqlError`), while a
tagged error nothing in the stack produced (a plugin's own TaggedError,
effect's `SchemaError`) stays raw and classifies.
`Adapter.middleware(fn)` builds `execute` from the one function over
the `Request` union every plugin writes (the generic signature's
kind-preservation promise is cast once there, never in a plugin). One detail makes this correct rather than merely working:
`next` is bound to the calling fiber's context (the optional `context`
on `EffectPromise`), not the configured edge context, so a promise-style
plugin that re-enters the stack keeps the tracer, the signal and the
transaction's adapter. The same value serves the public surface and the
middleware seam, and no plugin needs to forward anything for
cancellation: the per-statement `context` object plugins already receive
grows a `signal`, and `dispatch` passes it to the adapter method.

**Internals as `Effect.fn`.** `runAll`, `resolveIncludes`, `lazyLoad`,
`includeInto`, `wholeAggregate`, `projectedRows` become
`Effect.fn("orm.Relation.all")(function* (...) {...})`: named spans and
clean stack traces with no explicit `withSpan`. `resolveIncludes` moves
its sequential child awaits to `Effect.forEach` with unbounded
concurrency, so code-split imports resolve in parallel. Code-split target
resolution (`Association.resolveTarget`) is a module-load cache, not a
query: it stays a memoized promise consumed through `Effect.promise`,
with import failure as a defect. The IR, the matcher, scope machinery and
preload serving are untouched: this rework is strictly the seam between
"IR built" and "rows returned".

## 7. Transactions

**The controlled form is the authoring primitive.** Kysely 0.29 exposes
`startTransaction().execute()` with `commit()` and `rollback()`; the
Adapter contract adopts the same shape as `begin`, the one method an
adapter author implements. The callback form `transaction(fn)` stays on
the contract as the user-facing door (`tx.transaction(fn)` inside a
transaction reads as it always did), derived from `begin` by
`Adapter.Base` (an authoring convenience never reshapes the public
surface):

```ts
begin?(): Outcome<{
  readonly adapter: Adapter;
  commit(): Outcome<void>;
  rollback(): Outcome<void>;
}>;
```

`Orm.transaction(body)` is then `Effect.acquireUseRelease` on one fiber:
acquire `begin`, use the body with `Orm.Adapter` provided as the guarded
`tx`, release with `commit` on success and `rollback` on failure or
interruption. No nested `runPromise`, native interruption, and commit
failures (serialization conflicts surface at commit under serializable
isolation) classified into E like any statement:

```ts
Orm.transaction(body: Effect<A, E, R>): Effect<A, E | Orm.WriteError, Orm.Adapter | Exclude<R, Orm.Adapter>>
```

The promise overload (`fn: (tx) => Promise<T>`) is one line over the
Effect one. An adapter over a driver that only offers callback
transactions bridges itself; none we care about does.

**The guard survives verbatim.** Records loaded inside capture the
guarded `tx` as their executor, lazy loads read consistently within the
transaction, and the after-completion refusal still fires. A nested
`Orm.transaction` joins the current one: the body runs against the same
guarded adapter when the current `Orm.Adapter` service is already a
guarded `tx`, completing only when the outer transaction does.

Effect context rides the fiber, not node's AsyncLocalStorage, so Effect
users get ambient transaction scoping that is isomorphic; this dissolves
the recorded rationale at the top of `Orm.ts`. Explicit `.on(tx)` stays:
it is the promise world's only mechanism and still composes in the
Effect world.

## 8. Cancellation

Real interruption needs the driver to hear about it: the optional
`signal` on every adapter method (§6). Promise adapters that ignore it
are exactly as interruptible as today (the fiber detaches, the query
completes in the void); Effect adapters are interrupted natively.
Per-driver support is the adapter's problem (node-postgres honors
AbortSignal, better-sqlite3 is synchronous and never will), which is why
the parameter is optional and undeclared support is not a capability
flag: ignoring a signal is always safe. Timeouts are `Effect.timeout` in
userland.

## 9. Type-level refusals

Recorded 2026-10-10 from the json design, general from the start.

A surface the registered adapter cannot honor is refused at the type
level by returning a refusal instead of its value, never by typing a
parameter to reject. The refusal is one branded shape,
`Orm.TypeError<Message>` (`{ readonly "~orm.typeError": Message }`), the
shape the ecosystem converged on: Drizzle's `DrizzleTypeError` is a
branded object carrying the message, returned by an unsupported chain
step so the next call is the compile error. The message is a plain
sentence naming the cure.

Why a return type: it reads at the point of use, hover shows the
sentence, and it composes with this rework. A terminal the type level
refuses becomes `EffectPromise<never, Orm.TypeError<...>>`, the E
channel carrying the refusal and the success channel empty, so an Effect
user sees it where a runtime failure would appear and a promise user sees
`await` refuse to type. Builder steps that can never execute (a gated
`eq`, a gated `distinct`) return `Orm.TypeError<...>` directly in both
worlds, since nothing effectful has happened yet. Pick floors stay
parameter constraints (`SomeOrderableRef`, `SomeGroupableRef`).

Follow-up, outside any current slice: the earlier ad hoc explanatory
object types (`Adapter.NoSurface`, `Orm.DefaultAdapter`'s error arm, the
`FilterArg` messages) migrate to `Orm.TypeError` so there is one shape to
recognize.

## 10. What stays, and what is not built

Stays, deliberately:

- **Adapters and plugins may stay promise-shaped.** They are the
  portability boundary; `Outcome` admits an Effect without requiring one.
- **The IR and its plain-JSON invariant.** No Effect types touch it; the
  error classes being Schema classes is for the same wire, not in the
  same statements.
- **The promise surface's shape.** Every verb, argument and return shape
  identical. The behavior changes are the two laziness items in §2 and
  the two loaded-handle items in §3 (no `.then` on a loaded value, no
  un-proxy on await).

Not building:

- New verbs or `RecordNotFound` (§4).
- Retry, timeout or backoff policies in core (§4, §8).
- A promise-side `.cancel()` (§2).
- Runtime or Layer management: no `Orm.runtime`, no ManagedRuntime
  wrapper; apps own their runtime. `Orm.layer(adapter)` sugar only.
- R-typed variation by override state (§5).
- A shim phase. The first draft's phase 0 wrapped promise internals so
  `yield*` would work early; with no external consumers it is throwaway.
- An Effect-native adapter interface as the only form (§6).

## 11. Follow-ups riding the substrate

- **Live queries as a Stream.** `Adapter.subscribe` exists with no
  consumer. `relation.watch()` returning `Stream<R[], ReadError,
  Orm.Adapter>` is one `Stream.callback` over a Queue; the promise
  derivation is `Stream.toAsyncIterable`.
- **Batch iteration as a Stream.** `Stream.paginate` keyed by the last
  id, same promise derivation. *Built 2026-11-14 as `relation.batches`,
  one value for both views (§14 "The dual stream").*
- **Plugins contributing failure types**, on the typed-capabilities
  channel (tuple-typed contributions folded into `FailureOf`).
- **R from adapter method signatures**, if an Effect-native adapter needs
  the caller's fiber context.
- **From the writes slice (2026-10-22).** Association `dependent`
  semantics on `delete`; a `.hooks` step for traits (declined here as
  unneeded; reopened 2026-10-25 by
  [traits.md](../implemented/traits.md), where hooks become a chain step
  on models and traits alike); the exactly-one-of reference check folded over the ELEMENTS of a
  nested slot (today the runtime refuses with `ValidationFailed`); a
  pessimistic lock flag on the IR.
- **A declared per-model adapter service.** The replacement for the
  deleted assignment override (§5): a model declares, at define time, the
  `Context.Service` it reads from, and the executor resolves `.on()`, then
  that service, then `Orm.Adapter`. The requirement then shows in R, an
  Effect program must provide it, the promise edge provides it through
  `Orm.configure({ context })`, and `Orm.transaction` provides
  `Orm.Adapter` only, so a model on another database is visibly outside
  the transaction with no silent escape. Its native surface (`Model.query`,
  `relation.filter`) would want the declared service's shape instead of
  the registered default's, which is a Registry-level change scoped with
  it.

## 12. Sequencing and verification

One slice, now, before writes: writes need the error channel, and
building insert/save on promise internals only to re-seat them later is
double work. Internally the slice is ordered so each step typechecks:

1. `EffectPromise`, `Orm.Adapter`, `Execute` (gates, lift, onion, spans),
   the core errors, `FailureOf`. `Lower` retired.
2. Relation and Define terminals; `Record.include`; the loaded-value
   reshape (§3) with the serves-phantom probe.
3. Handles: lazy handles carry the Effect prototype, loaded handles drop
   `then`, aggregate box dissolves, `pipe` reserved, `Effect.cached` for
   the record cache.
4. `begin()` on the contract, kysely over `startTransaction`,
   `Orm.transaction` as `acquireUseRelease`, guard re-seated.
5. Kysely `SqlError` declaration and the Postgres and MySQL classifiers;
   `FakeAdapter` stays promise-shaped and classifies into `QueryFailed`.
   `Association.load` beside the association vocabulary.
6. `Orm.layer`, `Orm.configure({ context })`, `signal` wiring.

Verification: the 39 `Promise<...>` assertions across the type tests
become `Orm.EffectPromise<...>` assertions with their E; a type test pins
`yield*` on a lazy handle, refuses it on a loaded one, and accepts
`Association.load` on the union with the value type coming out; integration
tests on PGlite pin `UniqueViolation` and `ConstraintError`
classification against a real database (PGlite exposes `code`); a
runtime test pins "no `Orm.configure`, `.on(adapter)` works" and "no
`Orm.configure`, unbound terminal dies at consumption"; the lint rule
lands with the laziness change.

## 13. Probe at build

- The serves phantom under the union property type (§3).
- Whether `Effect.cached` is the right memo for the record cache, or
  whether failures should be evicted (today a rejected lazy promise stays
  cached; parity says keep).
- `Effect.fn` span naming versus the OTel attribute set on
  `Execute.statement`: one span per statement, traced functions above it.
- `Schema.SchemaError` as a `DecodeFailed` field: `Schema.Defect` if it
  has no Schema of its own.

## 14. As built (2026-10-15)

What the build changed against the design above, with the reason for
each. The test count at the end of the build: 1185 (83 files), typecheck
clean.

- **Two transaction doors on the contract.** `begin()` is what an adapter
  author implements; `transaction(fn)` is derived from it by
  `Adapter.Base` through the shared `Adapter.transactionOver` (FakeAdapter
  uses the same derivation) and stays user-facing. Both join on a guarded
  transaction adapter: the guard's `begin` hands back the guarded adapter
  with no-op commit and rollback, and nested `Orm.transaction` joins
  through a `WeakSet` of guarded adapters. A failed commit rolls back
  (the server already has; kysely's controlled transaction releases its
  connection only on the call) and then fails with the commit's own
  classified error, in `Orm.transaction`'s release and in the derived
  door alike. The promise overload's Effect view types E as `ReadError`:
  a tagged error the callback rethrows (a failed statement it awaited)
  stays a typed failure, any other throw is a defect.
- **`Adapter.Refusal`.** The typed throw for IR an adapter or plugin
  cannot run; `Execute.lift` dies on it instead of classifying, whether
  it was thrown synchronously or as a rejection. The existing refusal
  throws in the kysely adapter, the shipped plugins, `Evaluate.assertEvaluable`
  and the matcher's evaluation-time refusals were swept to it; build-time
  and mount-time validation stays a plain `Error`.
- **`Lower.ts` deleted.** The gates and the onion live in
  `src/query/Execute.ts`; the matcher helpers (`matcherOf`,
  `assertEvaluable`, `operandOver`) live in `src/query/Evaluate.ts`, the
  in-memory evaluation seam the client-side plugins and the buckets form
  share. Tests that run raw statements use a test-only thenable view
  (`tests/helpers/statements.ts`); the library yields `Execute.*`
  directly.
- **Exact and accepting record types (revised 2026-10-18).** The first
  build typed every unserved member and verb of a bare record as the
  union `V | Lazy<V>`, because with a precise `Lazy<V>` a more-loaded
  record was no longer assignable to a less-loaded one and the loadedness
  lattice (preload composition, `Preload.fn`, scoped demands) failed. That
  put a parameter-position concern on every hover and every `yield*`. The
  union now lives only on the accepting form. A query result is exact (a
  bare member is `Lazy<V>`, a bare verb is `Lazy<number>`, awaiting or
  yielding either gives exactly `V`) and inferred; the hand-written
  `Model.RecordType<Inst, I>` and `Preload.Resolved<typeof spec>` are the
  accepting form, `RecordType<Inst, I, {}, "atLeast">` in the record
  module, used for every parameter that takes a record at or above a
  demand (2026-10-20: the first cut of this revision had the public name
  on the exact form, which made "any record of the model" read as
  `Preload.Resolved<typeof M, {}>`, preloading nothing; the exact form is
  exposed as `Model.RecordType.Strict`). One `Loadedness`
  mode parameter rides the module's `RecordType`, the handle branches, the
  chained sub-handles, the aggregate verb surface and the include door
  (the new record keeps the receiver's mode); the handle aliases take it
  required. `MaybeLazy` is gone. `Model.is` narrows to the accepting form:
  the value's state is unknown at the guard.
- **Record-level memoization.** Record loads are cached per record and
  chain as `Effect.cached` effects (`state.lazy`), failures included, as
  the stored promise was. Lazy aggregate verbs are cached per record by
  serve identity (verb, column, scope set) in `state.lazyAggregates` when
  the pick has a column identity, and per returned value otherwise (a
  derived pick, or a code-split target still in flight). Both maps clear
  with a branch refresh.
- **`DecodeFailed` names the row's own model.** `materialize` stamps the
  thrown `SchemaError` with the model being decoded, so a nested include
  row that fails names its own model, not the root's. `Schema.Defect()` is
  a function in 4.0.4; the error classes use it for `cause`.
- **`count` and `exists` type `Orm.Failure`** (nothing to decode);
  every decoding read types `ReadError`; `updateAll`/`deleteAll` type
  `WriteError`.
- **Lazy handles carry the Effect prototype.** `String(handle)` renders
  Effect's own description; `pipe` and `asEffect` are reserved scope
  names beside `then`/`catch`/`finally`; the runtime's `~effect/` string
  keys and every symbol reach the real instance before any scope chaining
  (an in-flight code-split target chains optimistically on unknown
  strings).
- **`Orm.requireAdapter`.** The service read as an Option with the
  configure hint, shared by `Relation.executor` and `Orm.transaction`, so
  the promise edge dies with today's message when nothing is configured.
- **Spans.** `Effect.withSpan("orm.<kind>", ...)` wraps gates and the
  onion on `Execute.statement`; `runAll`, `resolveIncludes`,
  `projectedRows`, the whole-relation aggregate, `lazyLoad`, `include`
  and the lazy aggregate are `Effect.fn` with `orm.*` names. The kysely
  adapter's five methods accept and ignore `options` (no per-query
  cancellation in kysely).
- **Builder misuse stays synchronous.** `sum`/`avg`/`min`/`max` resolve
  their pick at the call (like `pluck`, `updateAll`, `groupBy`); only the
  round trip is deferred.
- **Kept as a defect, by ruling.** `record.include(...)` on a row that
  vanished throws inside the effect (core owns two errors only); the row
  check runs before the new record is built, so a vanished row leaves the
  receiver as it was. An
  adapter's Effect-returning `begin`/`commit`/`rollback` runs under no
  services through the derived promise door (`Adapter.settle`); through
  `Orm.transaction` it runs on the caller's fiber.
- **Classifiers.** Beyond the SQLSTATE and errno tables in §4: Node
  socket codes classify as `ConnectionError` on both dialects, as do
  Postgres 57P01/57P02/57P03 and 53300 and mysql2's `PROTOCOL_*` codes;
  the whole Postgres class 23 is a `ConstraintError`; a MySQL unique
  violation reads its key name from the message. The PGlite integration
  suite pins `UniqueViolation`, `ConstraintError` (including a deferred
  constraint failing at commit) and `catchReason`.
- **Lint.** `@typescript-eslint/no-floating-promises` with
  `checkThenables: true` is the guard for dropped terminals; since
  2026-10-18 it is the repo's own `eslint.config.js` (the one rule, over
  the type-aware project service), and `pnpm lint` runs it.
- **The per-model override is gone (2026-10-18).** `SomeModel.adapter =
  other` was deleted (§5): resolution is `.on(adapter)`, then the service.
  Its declared successor is a follow-up (§11).
- **Phantom readers match a required key (2026-10-18).** `FailureOf`,
  `QueryEntry` and `NativeTables` used to land on the undeclared arm by
  the weak-type rule (an all-optional pattern that a type sharing no key
  fails to match), which `any` defeats: a registration typed `any`
  widened `Orm.Failure` to the structural base with no error. The
  phantoms are now required `declare` members (`Adapter.Base` declares
  `failureType` from its third parameter, the kysely adapter declares
  `queryTypes`), the readers match them structurally, and an explicit
  `Adapter.IsAny` guard answers `any` the undeclared way (`QueryFailed`,
  `NoSurface`, `string`). A phantom declared optional (the one shape a
  required pattern cannot match) is refused by name (2026-10-20): the
  reader resolves to an `Orm.TypeError` naming the cure, so every
  terminal's E (or the native anchor) carries the sentence until the
  declaration is fixed, instead of silently reading as undeclared.
- **The dual stream: `Orm.StreamIterable` (2026-11-14).** The batch
  follow-up of §11, built as `relation.batches({ size })`
  (`src/query/StreamIterable.ts`). The probe §11 left open: one value can
  be both views in effect 4.0.4. A Stream is any object carrying the
  stream type id and a `channel`, so `StreamIterable.make` takes the
  stream `Stream.suspend` returns (a fresh instance per call) and defines
  `Symbol.asyncIterator` on it. No subclass and no copy of Effect's
  prototype is involved, and `Stream.isStream`, `pipe` and every
  combinator see an ordinary stream.

  ```ts
  type StreamIterable<A, E, R = Orm.Adapter> = Stream.Stream<A, E, R> & AsyncIterable<A>;

  for await (const batch of SomeModel.scope1().batches({ size: 500 })) { ... }
  SomeModel.scope1().batches({ size: 500 }).pipe(Stream.runForEach((batch) => ...));
  ```

  - It follows `EffectPromise`'s rules. It is a lazy description, each
    consumption runs it again, and the async-iterable view runs under the
    promise edge's services (`Orm.edgeContext()`, read when the iteration
    starts) through `Stream.toAsyncIterableWith`. A failure rejects
    `next()` with the squashed cause, as `EffectPromise.run` rejects.
    Leaving a `for await` early interrupts the stream.
  - `batches` is `Stream.paginate` keyed by the last `id`. Each page is
    `runAll` over the relation's state plus `id > last`, ordered by `id`
    and limited to `size`, so includes and annotations resolve per batch
    exactly as in `all()`. A page shorter than `size` ends the stream
    with no further statement. A row count that divides evenly costs one
    last statement that returns nothing, and no empty batch is yielded.
  - The options are checked at the call, like every builder misuse: a
    missing or non-positive `size`, and a relation carrying an order, a
    limit or an offset, each refused by name. The relation type does not
    track those three, so the refusal is at runtime only.
  - Mirrored as a model static through `relationMethods` (so `batches`
    is now a reserved scope name) and on the trait view
    (`Trait.HostQueries`). Projected and grouped relations do not have it.
  - Each batch is its own statement, so outside a transaction rows
    written between batches may or may not be seen, and the README says
    so. A transaction gives one snapshot only at a stricter isolation
    level than the usual default, which `Orm.transaction` cannot ask for
    yet (transaction options are an open gap).
  - The cursor condition is built through the `id` ref
    (`m.id.gt(last)`), so it is encoded at the door like any comparison
    value. A model with no `id` column is refused at the call. `find`
    still passes its ids unencoded, which is wrong for an `id` column
    with a codec of its own: a finding of the 2026-11-14 review, left
    for a separate fix.
  - Not done: the include tree is resolved once per batch (inside
    `runAll`), not once per walk. The cost is small beside a statement.
