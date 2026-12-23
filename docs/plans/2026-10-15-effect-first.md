# Effect-first execution: implementation plan

> **Execution method (decided with the user's standing preference):** execute
> **inline** in one session with `superpowers:executing-plans`, one
> accumulating context, no per-task subagents. Independent review runs at the
> three domain boundaries marked **Review gate** (`/code-review` over the diff
> since the previous gate) and once more over the full diff at the end. Steps
> use checkbox (`- [ ]`) syntax for tracking. **Never commit**: the user
> commits. There are no commit steps in this plan.

**Goal:** every query terminal, record load and transaction becomes an Effect
with a typed error channel and the adapter as a requirement, and the promise
surface survives unchanged in shape as a thenable view over the same value.

**Architecture:** one dual value (`Orm.EffectPromise`, an `Effectable.Class`
that is also `PromiseLike`) built by every terminal; one execution seam
(`Execute.statement`) that runs the capability gates, the plugin onion and
the adapter, normalizing promise and Effect returns in one `lift`; the
adapter as a `Context.Service` whose shape is the Registry-resolved type;
failures typed by the adapter through a Registry-read phantom; transactions
as `acquireUseRelease` over an adapter `begin()` capability. Loaded
associations become plain values so the two views agree.

**Tech stack:** TypeScript 6 (`pnpm typecheck` = `tsc --noEmit`), `effect`
4.0.4 (`Effect`, `Effectable`, `Context`, `Layer`, `Schema`, `effect/sql`
`SqlError`), kysely 0.29 (`startTransaction`), vitest 4 (runtime +
`test-d.ts` typecheck tests), PGlite for the integration suite.

**Spec:** `docs/designing/effect.md` (revised 2026-10-15). Read it first;
section numbers below refer to it.

## Global constraints

- `effect` stays pinned at `4.0.4`; every API named here exists there
  (verified against `node_modules/effect/dist`). Do not upgrade.
- Promise users never import from `effect`: no public parameter or return
  type outside `Orm.EffectPromise`, `Orm.Adapter` (the service), `Orm.layer`
  and `Orm.configure({ context })` names an Effect type.
- The promise surface keeps every verb, argument and return shape. The only
  behavior changes are the four the spec enumerates (§2 laziness and re-run,
  §3 no `.then` on loaded values, no un-proxy on `await`).
- No `.then` on an `EffectPromise` inside `src/` (it executes the value).
  Internals chain with `Effect.map` / `Effect.flatMap` / `yield*`.
- The one `Effect.runPromiseWith` in the library is `EffectPromise.run`; the
  one `Effect.runSync` is the lazy-cache memoizer in `Record.ts`.
- The IR (`Query.*`) stays plain JSON: no Effect value touches it.
- Writing style for every comment, doc and test name: no em dashes, no
  all-caps emphasis, plain sentences.
- Adapter and plugin contracts stay satisfiable by promise-only code
  (`FakeAdapter`, the shipped plugins, the integration kysely adapter).
- `src/utils` stays excluded from the compile surface; nothing new goes there.

## Review focus

Inputs the spec implies but no existing test exercises. Each one has its
test added to the task named.

1. `User.on(adapter).all()` with no `Orm.configure` must still run (promise
   view). The edge provides nothing and the `.on()` chain never reads the
   service. Test in Task 6.
2. A plugin whose `execute` throws synchronously must surface as a defect
   (rejection with the same Error), never be swallowed by `lift`. Test in
   Task 5.
3. A row that fails its column Schema on a lazy association load (not the
   root select) must fail with `DecodeFailed`, through the handle, in both
   views. Test in Task 7.
4. A `commit()` that fails must be classified into the adapter's failure
   type and reject the transaction with it, after the guard is closed. Test
   in Task 9.
5. A terminal that is built and dropped must run nothing, and one consumed
   twice must run twice; a lazy association load consumed twice on one
   record must run once. Tests in Tasks 6 and 7.

---

## File map

Created:

- `src/query/EffectPromise.ts`: the dual value (class + `make`, `succeed`,
  `run`). Type exported as `Orm.EffectPromise`.
- `src/query/Failure.ts`: core's two errors, `QueryFailed` and
  `DecodeFailed`, and the `Failure` base shape adapters classify into.
- `src/query/Execute.ts`: capability gates (moved from `Lower.ts`), `lift`,
  `dispatch`, the plugin onion, `statement`, and the five verb names.
- `src/adapters/kysely-errors.ts`: Postgres and MySQL classifiers into
  `effect/sql` `SqlError`, plus the dialect switch.
- `tests/runtime/effect-promise.test.ts`, `tests/runtime/execute.test.ts`,
  `tests/runtime/effect-view.test.ts`, `tests/runtime/kysely-errors.test.ts`,
  `tests/types/effect.test-d.ts`.

Modified (anchors as of this writing):

- `src/Orm.ts`: `Orm.Adapter` service, `Orm.layer`, `edgeContext`,
  `configure({ context })`, `Failure`/`ReadError`/`WriteError` aliases,
  `transaction` rewritten over `begin()`, guard re-seated.
- `src/query/Adapter.ts:22-60` (interface), `:186-262` (Request, Execute,
  Plugin), `:405-470` (Base), `:582` (phantoms).
- `src/query/Lower.ts`: reduced to transitional shims in Task 5, deleted
  in Task 11. Its matcher helpers (`matcherOf`, `assertEvaluable`,
  `operandOver`) move to the new `src/query/Evaluate.ts`.
- `src/model/Relation.ts:1171-1181, 1299, 1388-1441` (types),
  `:4161-4230` (execution), `:4319-4530` (projection, aggregates, groups),
  `:4565-4680` (terminals), `:3493-3660` (`resolveIncludes`).
- `src/model/Define.ts:174-242` (static mirrors), `:263-283, 330-360`
  (reserved names).
- `src/model/Record.ts:65-87` (LoadedMany, Aggregate), `:361-400` (verb
  sigs), `:658-790` (handle branches), `:848-851` (include), `:1166`
  (lazy cache), `:1664-1700` (promiseMethods, loadedValue, lazyValue),
  `:1706-1830` (aggregates), `:1825-1945` (handles), `:1945-2077`
  (lazyLoad, includeInto).
- `src/model/Association.ts`: `Association.load`.
- `src/Model.ts`: `Model.Aggregate` forwarding removed with the box.
- `src/adapters/kysely.ts:416-470` (class header), `:812, 990, 1028, 1051,
  1060` (method signatures), `:1067-1076` (transaction → begin).
- `tests/helpers/FakeAdapter.ts`, `tests/helpers/registry.ts`,
  `tests/runtime/routing.test.ts`, `tests/runtime/plugins.test.ts`,
  `tests/integration/kysely.test.ts`, `tests/registry/fixture/app.ts`,
  `tests/registry/unregistered/app.ts`, every `tests/types/*.test-d.ts`
  asserting `Promise<...>` (39 sites across 31 files),
  `tests/types/aggregate-preloads.test-d.ts` and
  `tests/runtime/aggregate-preloads.test.ts` (`.value` sites).
- Docs: `docs/designing/effect.md` moves to `docs/implemented/effect.md`
  with an "As built" section; `docs/implemented/plugins.md`,
  `docs/designing/eslint-plugin.md`, `docs/gaps.md`, `docs/README.md`.

Commands used throughout:

```bash
pnpm typecheck                       # tsc --noEmit over src + tests
pnpm vitest run tests/runtime/x.test.ts
pnpm vitest run --typecheck tests/types/x.test-d.ts
pnpm test                            # everything, including tests/registry programs
```

---

### Task 1: `Orm.Adapter` service, `Orm.layer`, the promise edge context

**Files:**
- Modify: `src/Orm.ts`
- Test: `tests/runtime/effect-view.test.ts` (new)

**Interfaces:**
- Produces: `Orm.Adapter` (a `Context.Service` class; `yield* Orm.Adapter`
  yields `Orm.DefaultAdapter`), `Orm.layer(adapter): Layer<Orm.Adapter>`,
  `Orm.edgeContext(): Context.Context<any>`, `Orm.Configuration.context?:
  Context.Context<any>`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/runtime/effect-view.test.ts
import { Context, Effect, Layer } from "effect";
import { afterEach, describe, expect, test } from "vitest";
import Orm from "../../src/Orm.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { seed } from "../helpers/models.js";
import { configureAdapter } from "../helpers/registry.js";

describe("Orm.Adapter service", () => {
  afterEach(() => Orm.configure({ adapter: undefined, context: undefined }));

  test("yield* Orm.Adapter yields the provided adapter", async () => {
    const adapter = new FakeAdapter(seed());
    const program = Effect.gen(function* () {
      return yield* Orm.Adapter;
    });
    const seen = await Effect.runPromise(
      program.pipe(Effect.provide(Orm.layer(adapter as Orm.DefaultAdapter))),
    );
    expect(seen).toBe(adapter);
  });

  test("the edge context carries the configured adapter and nothing else when unconfigured", () => {
    expect(Context.getOption(Orm.edgeContext(), Orm.Adapter)._tag).toBe("None");
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    expect(Context.get(Orm.edgeContext(), Orm.Adapter)).toBe(adapter);
  });

  test("configure({ context }) merges under the adapter", () => {
    class Tracer extends Context.Service<Tracer, { name: string }>()("test/Tracer") {}
    Orm.configure({ context: Context.make(Tracer, { name: "t" }) });
    expect(Context.get(Orm.edgeContext(), Tracer).name).toBe("t");
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run tests/runtime/effect-view.test.ts`
Expected: FAIL, `Orm.Adapter` / `Orm.layer` / `Orm.edgeContext` undefined.

- [ ] **Step 3: Implement in `src/Orm.ts`**

Rename the type import so the service can take the public name:

```ts
import { Context, Layer } from "effect";
import type AdapterContract from "./query/Adapter.js";
import type Matcher from "./query/Matcher.js";
```

Replace every `Adapter` reference in the file's existing types with
`AdapterContract` (`DefaultAdapter`'s `A extends Adapter`, `guard`'s
parameter and `overrides` type, the `transaction` capability check). Then
add, inside `namespace Orm`, after `DefaultAdapter`:

```ts
  /** The adapter as an Effect requirement (effect.md §5). The key's shape is
   * the Registry-resolved type, so a yield site sees the app's concrete
   * adapter; the provide at the edge is checked against the registration. */
  export class Adapter extends Context.Service<Adapter, DefaultAdapter>()("orm/Adapter") {}

  /** Sugar over `Layer.succeed(Orm.Adapter, adapter)`: what an Effect
   * program provides instead of calling `Orm.configure`. */
  export const layer = (adapter: DefaultAdapter): Layer.Layer<Adapter> =>
    Layer.succeed(Adapter, adapter);
```

Extend `Configuration`:

```ts
    /** Services the promise edge provides beside the adapter (a tracer, a
     * logger). Optional, and the one place a promise user touches an Effect
     * type; Effect programs provide their own context instead. */
    context?: Context.Context<any>;
```

Add after `configure`:

```ts
  /** The promise edge's services: the configured `context`, plus the
   * configured adapter under `Orm.Adapter` when there is one. Nothing is
   * provided when nothing is configured, so an `.on(adapter)` chain runs
   * unconfigured and an unbound terminal dies at consumption with the
   * configure hint (the `executor` helper in Execute.ts). */
  export const edgeContext = (): Context.Context<any> => {
    const base: Context.Context<any> = config.context ?? Context.empty();
    return config.adapter === undefined
      ? base
      : Context.add(base, Adapter, config.adapter);
  };
```

- [ ] **Step 4: Run the test and typecheck**

Run: `pnpm vitest run tests/runtime/effect-view.test.ts && pnpm typecheck`
Expected: PASS, no type errors (the `afterEach` passes `context: undefined`,
which `Object.assign` writes through; that is what the reset needs).

---

### Task 2: `EffectPromise`, the dual value

**Files:**
- Create: `src/query/EffectPromise.ts`
- Modify: `src/Orm.ts` (type re-export)
- Test: `tests/runtime/effect-promise.test.ts` (new)

**Interfaces:**
- Consumes: `Orm.edgeContext()` (Task 1).
- Produces:
  ```ts
  class EffectPromise<A, E, R = Orm.Adapter> extends Effectable.Class<A, E, R> implements PromiseLike<A>
  EffectPromise.make<A, E, R = Orm.Adapter>(make: () => Effect.Effect<A, E, R>, binding?: EffectPromise.Binding): EffectPromise<A, E, R>
  EffectPromise.succeed<A>(value: A): EffectPromise<A, never, never>
  EffectPromise.run<A, E, R>(pending: EffectPromise<A, E, R>): Promise<A>
  type EffectPromise.Binding = { readonly context: Context.Context<any>; readonly signal?: AbortSignal }
  type Orm.EffectPromise<A, E, R = Orm.Adapter>   // the public name
  ```

- [ ] **Step 1: Write the failing test**

```ts
// tests/runtime/effect-promise.test.ts
import { Context, Effect } from "effect";
import { describe, expect, test } from "vitest";
import EffectPromise from "../../src/query/EffectPromise.js";

describe("EffectPromise", () => {
  test("is lazy, awaitable, yieldable, and re-runs per consumption", async () => {
    let runs = 0;
    const pending = EffectPromise.make(() =>
      Effect.sync(() => {
        runs += 1;
        return runs;
      }),
    );
    expect(runs).toBe(0);
    expect(await pending).toBe(1);
    expect(await pending).toBe(2);
    const viaGen = await Effect.runPromise(
      Effect.gen(function* () {
        return yield* pending;
      }),
    );
    expect(viaGen).toBe(3);
    expect(Effect.isEffect(pending)).toBe(true);
  });

  test("rejects with the typed failure instance and supports catch/finally", async () => {
    class Boom extends Error {
      readonly _tag = "Boom";
    }
    const pending = EffectPromise.make(() => Effect.fail(new Boom("x")));
    await expect(pending).rejects.toBeInstanceOf(Boom);
    expect(await pending.catch((e) => (e as Boom)._tag)).toBe("Boom");
    let ran = false;
    await pending.finally(() => (ran = true)).catch(() => undefined);
    expect(ran).toBe(true);
  });

  test("a defect rejects with the thrown object itself", async () => {
    const error = new Error("bug");
    const pending = EffectPromise.make(() => Effect.die(error));
    await expect(pending).rejects.toBe(error);
  });

  test("pipe works directly, no asEffect hop", async () => {
    const pending = EffectPromise.make(() => Effect.succeed(1));
    expect(await Effect.runPromise(pending.pipe(Effect.map((n) => n + 1)))).toBe(2);
  });

  test("a bound context is what the promise edge provides", async () => {
    class Svc extends Context.Service<Svc, number>()("test/Svc") {}
    // a service key is itself an Effect of its shape
    const pending = EffectPromise.make(() => Svc, {
      context: Context.make(Svc, 7),
    });
    expect(await pending).toBe(7);
  });

  test("succeed wraps a value", async () => {
    expect(await EffectPromise.succeed([1, 2])).toEqual([1, 2]);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run tests/runtime/effect-promise.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Create `src/query/EffectPromise.ts`**

```ts
import { Context, Effect, Effectable } from "effect";
import Orm from "../Orm.js";

/**
 * The dual value (effect.md §2): a lazy description that is both an Effect
 * (it IS one: `Effectable.Class` puts the Effect prototype under it, so
 * `yield*`, `pipe` and `Effect.isEffect` all work) and a thenable, so
 * `await` works with no import. Nothing is memoized here: every consumption
 * runs the description again, in both views alike. Record-level caches live
 * on the record (Record.ts), not on this value.
 *
 * No ES private fields: association handles are Proxies over instances of
 * this class, and `#private` does not survive a Proxy `this`.
 */
class EffectPromise<A, E, R = Orm.Adapter>
  extends Effectable.Class<A, E, R>
  implements PromiseLike<A>
{
  constructor(
    readonly make: () => Effect.Effect<A, E, R>,
    /** The services the promise edge runs under. Absent, the configured
     * edge (`Orm.edgeContext()`); present, the calling fiber's, which is how
     * a promise-style plugin that re-enters the stack keeps the tracer, the
     * signal and the transaction's adapter (effect.md §6). */
    readonly binding?: EffectPromise.Binding,
  ) {
    super();
  }

  asEffect(): Effect.Effect<A, E, R> {
    return this.make();
  }

  then<B = A, C = never>(
    onFulfilled?: ((value: A) => B | PromiseLike<B>) | null,
    onRejected?: ((reason: unknown) => C | PromiseLike<C>) | null,
  ): Promise<B | C> {
    return EffectPromise.run(this).then(onFulfilled, onRejected);
  }

  catch<C = never>(onRejected?: ((reason: unknown) => C | PromiseLike<C>) | null): Promise<A | C> {
    return EffectPromise.run(this).catch(onRejected);
  }

  finally(onFinally?: (() => void) | null): Promise<A> {
    return EffectPromise.run(this).finally(onFinally);
  }
}

namespace EffectPromise {
  export type Binding = {
    readonly context: Context.Context<any>;
    readonly signal?: AbortSignal;
  };

  export const make = <A, E, R = Orm.Adapter>(
    make: () => Effect.Effect<A, E, R>,
    binding?: Binding,
  ): EffectPromise<A, E, R> => new EffectPromise(make, binding);

  export const succeed = <A>(value: A): EffectPromise<A, never, never> =>
    make(() => Effect.succeed(value));

  /** The one `runPromise` in the library. Rejections are `Cause.squash`:
   * a failure rejects with the tagged instance, a defect with the thrown
   * object, so promise users see exactly what they see today. */
  export const run = <A, E, R>(pending: EffectPromise<A, E, R>): Promise<A> => {
    const binding = pending.binding;
    const context: Context.Context<any> = binding?.context ?? Orm.edgeContext();
    return Effect.runPromiseWith(context)(
      pending.asEffect() as Effect.Effect<A, E, any>,
      binding?.signal === undefined ? undefined : { signal: binding.signal },
    );
  };
}

export default EffectPromise;
```

In `src/Orm.ts`, add the type re-export inside the namespace (type-only, so
no import cycle at runtime; `EffectPromise.ts` value-imports `Orm`):

```ts
import type EffectPromise_ from "./query/EffectPromise.js";
// inside namespace Orm:
  /** Every terminal's return type (effect.md §2). Build nothing with it;
   * `await` it or `yield*` it. */
  export type EffectPromise<A, E, R = Adapter> = EffectPromise_<A, E, R>;
```

- [ ] **Step 4: Run the test and typecheck**

Run: `pnpm vitest run tests/runtime/effect-promise.test.ts && pnpm typecheck`
Expected: PASS. If `Effectable.Class` complains about the constructor
signature, the base is `new <A, E, R>() => Effect`, so `super()` takes no
arguments; keep the fields as constructor parameter properties.

---

### Task 3: core failures

**Files:**
- Create: `src/query/Failure.ts`
- Modify: `src/Orm.ts` (re-exports)
- Test: `tests/runtime/effect-view.test.ts` (extend)

**Interfaces:**
- Produces:
  ```ts
  namespace Failure {
    type Base = { readonly _tag: string }                      // what an adapter classifies into
    class QueryFailed extends Schema.TaggedError<QueryFailed>()("QueryFailed", { cause: Schema.Defect })
    class DecodeFailed extends Schema.TaggedError<DecodeFailed>()("DecodeFailed", { model: Schema.String, cause: Schema.Defect })
    const decoding: <A>(model: string, thunk: () => A) => Effect.Effect<A, DecodeFailed>
  }
  Orm.QueryFailed, Orm.DecodeFailed (type + value)
  ```

- [ ] **Step 1: Write the failing test** (append to `effect-view.test.ts`)

```ts
import { Schema } from "effect";
import Failure from "../../src/query/Failure.js";

describe("core failures", () => {
  test("QueryFailed and DecodeFailed are tagged, yieldable errors", async () => {
    const q = new Orm.QueryFailed({ cause: new Error("x") });
    expect(q._tag).toBe("QueryFailed");
    const exit = await Effect.runPromiseExit(Effect.gen(function* () {
      return yield* q;
    }));
    expect(exit._tag).toBe("Failure");
    const d = new Orm.DecodeFailed({ model: "User", cause: new Error("bad") });
    expect(d.message).toContain("User");
  });

  test("decoding wraps SchemaError only; other throws stay defects", async () => {
    const schema = Schema.Struct({ n: Schema.Number });
    const decode = Schema.decodeUnknownSync(schema);
    const failed = await Effect.runPromiseExit(
      Failure.decoding("User", () => decode({ n: "no" })),
    );
    expect(failed._tag).toBe("Failure");
    const bug = new Error("bug");
    await expect(
      Effect.runPromise(Failure.decoding("User", () => { throw bug; })),
    ).rejects.toBe(bug);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run tests/runtime/effect-view.test.ts`
Expected: FAIL, `Orm.QueryFailed` undefined.

- [ ] **Step 3: Create `src/query/Failure.ts`**

```ts
import { Effect, Schema } from "effect";

/**
 * Core's two errors (effect.md §4). Everything else in E is the adapter's
 * own failure type, read through the Registry (`Adapter.FailureOf`). Both
 * are Schema classes so they cross the HTTP adapter wire like the IR, and
 * YieldableError, so `yield* new DecodeFailed(...)` fails the effect.
 */
namespace Failure {
  /** What `classifyError` returns on the structural `Adapter` interface:
   * any tagged error. `Adapter.Base` narrows it to the declared type. */
  export type Base = { readonly _tag: string };

  /** The failure type when no adapter is registered, and what an adapter
   * with no finer classification (FakeAdapter, a thin wrapper) classifies
   * into. */
  export class QueryFailed extends Schema.TaggedError<QueryFailed>()("QueryFailed", {
    cause: Schema.Defect,
  }) {
    override get message(): string {
      return `A query failed: ${String((this.cause as { message?: unknown })?.message ?? this.cause)}`;
    }
  }

  /** A row failed its column Schema on the way in. Held in E because the
   * database can drift under a correct program. */
  export class DecodeFailed extends Schema.TaggedError<DecodeFailed>()("DecodeFailed", {
    model: Schema.String,
    cause: Schema.Defect,
  }) {
    override get message(): string {
      return `A ${this.model} row failed to decode: ${String((this.cause as { message?: unknown })?.message ?? this.cause)}`;
    }
  }

  /** Runs a synchronous decode (`materialize`, a projection entry's codec)
   * inside an effect: a `SchemaError` becomes `DecodeFailed`, any other
   * throw stays a defect. */
  export const decoding = <A>(model: string, thunk: () => A): Effect.Effect<A, DecodeFailed> =>
    Effect.try(thunk).pipe(
      Effect.catch((unknown) =>
        Schema.isSchemaError(unknown.cause)
          ? Effect.fail(new DecodeFailed({ model, cause: unknown.cause }))
          : Effect.die(unknown.cause),
      ),
    );
}

export default Failure;
```

In `src/Orm.ts`:

```ts
import Failure from "./query/Failure.js";
// inside namespace Orm:
  export const QueryFailed = Failure.QueryFailed;
  export type QueryFailed = Failure.QueryFailed;
  export const DecodeFailed = Failure.DecodeFailed;
  export type DecodeFailed = Failure.DecodeFailed;
```

`Failure.ts` must not import `Orm` (Orm value-imports it). It does not.

- [ ] **Step 4: Run the test and typecheck**

Run: `pnpm vitest run tests/runtime/effect-view.test.ts && pnpm typecheck`
Expected: PASS. If `override get message()` conflicts with the generated
class, drop `override` (the base defines `message` on `Error`).

---

### Task 4: the adapter contract: `Outcome`, failure phantom, `classifyError`, `begin`, plugin types

**Files:**
- Modify: `src/query/Adapter.ts`, `src/Orm.ts`, `tests/helpers/FakeAdapter.ts`,
  `tests/runtime/routing.test.ts:104-115` (the inline `incapable` adapter),
  `tests/registry/fixture/app.ts`, `tests/registry/unregistered/app.ts`
- Test: `tests/types/effect.test-d.ts` (new)

**Interfaces:**
- Consumes: `Failure.Base`, `Failure.QueryFailed` (Task 3), `EffectPromise`
  type (Task 2).
- Produces (all under `namespace Adapter`):
  ```ts
  type Failure = Failure_.Base
  type Outcome<T, F extends Failure = Failure> = Promise<T> | Effect.Effect<T, F>
  const failureType: unique symbol
  type FailureOf<A> = A extends { readonly [failureType]?: infer F extends Failure } ? F : Failure_.QueryFailed
  type Options = { readonly signal?: AbortSignal }
  type Transaction = { readonly adapter: Adapter; commit(): Outcome<void>; rollback(): Outcome<void> }
  type Next = <R extends Request>(request: R) => EffectPromise<Result<R["kind"]>, Failure, never>
  type Execute = Next
  type Context = { readonly adapter: Adapter; readonly run: Next; readonly signal: AbortSignal }
  Plugin.execute?: <R extends Request>(request: R, next: (request: R) => EffectPromise<Result<R["kind"]>, Failure, never>, context: Context) => Outcome<Result<R["kind"]>>
  class Refusal extends Error                                   // an adapter's or plugin's "cannot run this IR"; lift makes it a defect
  interface Adapter { select(query, options?): Outcome<readonly Row[]>; count/update/delete/group likewise; begin?(): Outcome<Transaction>; transaction?<T>(fn: (tx: Adapter) => Promise<T>): Promise<T>; classifyError(error: unknown): Failure }
  abstract class Base<P, E = P, F extends Failure = Failure_.QueryFailed> { declare readonly [failureType]?: F; abstract classifyError(error: unknown): F; abstract select(...): Outcome<readonly Row[], F>; ...; transaction(fn) derived from begin() }
  ```
  And on `Orm`: `type Failure = Adapter.FailureOf<DefaultAdapter>`,
  `type ReadError = Failure | DecodeFailed`, `type WriteError = Failure`.

- [ ] **Step 1: Write the failing type test**

```ts
// tests/types/effect.test-d.ts
import { Effect } from "effect";
import { describe, expectTypeOf, test } from "vitest";
import Adapter from "../../src/query/Adapter.js";
import Orm from "../../src/Orm.js";

describe("adapter failure typing", () => {
  test("an adapter without the phantom types QueryFailed", () => {
    expectTypeOf<Adapter.FailureOf<Adapter>>().toEqualTypeOf<Orm.QueryFailed>();
  });

  test("the phantom is read off a declaring adapter", () => {
    class Mine extends Error {
      readonly _tag = "Mine";
    }
    type Declaring = Adapter & { readonly [Adapter.failureType]?: Mine };
    expectTypeOf<Adapter.FailureOf<Declaring>>().toEqualTypeOf<Mine>();
  });

  test("Outcome admits a promise or an effect of the declared failure", () => {
    const p: Adapter.Outcome<number, Orm.QueryFailed> = Promise.resolve(1);
    const e: Adapter.Outcome<number, Orm.QueryFailed> = Effect.succeed(1);
    void p;
    void e;
    // @ts-expect-error a foreign failure is refused
    const bad: Adapter.Outcome<number, Orm.QueryFailed> = Effect.fail(new Error("x"));
    void bad;
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run --typecheck tests/types/effect.test-d.ts`
Expected: FAIL, `Adapter.FailureOf` / `Adapter.failureType` do not exist.

- [ ] **Step 3: Edit `src/query/Adapter.ts`**

Imports at the top:

```ts
import type { Effect } from "effect";
import type EffectPromise from "./EffectPromise.js";
import type Failure_ from "./Failure.js";
```

The interface (`:22-60`): change each method and add the new members.

```ts
interface Adapter {
  select(query: Query.Select, options?: Adapter.Options): Adapter.Outcome<readonly Adapter.Row[]>;
  count(query: Query.Select, options?: Adapter.Options): Adapter.Outcome<number>;
  update(query: Query.Update, options?: Adapter.Options): Adapter.Outcome<number>;
  delete(query: Query.Delete, options?: Adapter.Options): Adapter.Outcome<number>;
  group?(query: Query.Group, options?: Adapter.Options): Adapter.Outcome<readonly Adapter.Row[]>;
  subscribe?(query: Query.Select, onRows: (rows: readonly Adapter.Row[]) => void): () => void;
  /** Transactions, the controlled form (effect.md §7): begin, then commit or
   * roll back explicitly. Optional capability, and the ONE an adapter
   * author implements; `transaction` below is derived from it. A guarded
   * transaction's own `begin` JOINS it (same adapter, no-op commit and
   * rollback). */
  begin?(): Adapter.Outcome<Adapter.Transaction>;
  /** The user-facing callback form, kept (it is what `tx.transaction(fn)`
   * reads as inside a transaction). `Adapter.Base` derives it from `begin`
   * (commit on return, roll back on throw); the guard's joins. An adapter
   * implementing the interface directly derives it the same way. */
  transaction?<T>(fn: (tx: Adapter) => Promise<T>): Promise<T>;
  /**
   * Maps a rejection from this adapter into its declared failure type
   * (effect.md §4). Required and total: own the unknown arm (an
   * `UnknownError` reason, or `QueryFailed` for an adapter with nothing
   * finer to say). An Effect returned by a method is trusted as already
   * classified; core wraps nothing.
   */
  classifyError(error: unknown): Adapter.Failure;
  matcher?: Matcher.Extension;
  capabilities: { /* unchanged */ };
  plugins?: readonly Adapter.Plugin[];
  query?: ...;   // unchanged
  filter?: ...;  // unchanged
}
```

Keep the doc comments that are there. In the namespace, after `Row`:

```ts
  export type Failure = Failure_.Base;

  /** What an adapter method or a plugin returns: a promise, or an Effect
   * already failing with the declared failure type. Core normalizes both
   * in one place (`Execute.lift`). */
  export type Outcome<T, F extends Failure = Failure> = Promise<T> | Effect.Effect<T, F>;

  /** Per-call options core passes to adapter methods. Ignoring `signal` is
   * always safe (the fiber detaches and the query completes in the void). */
  export type Options = { readonly signal?: AbortSignal };

  export type Transaction = {
    readonly adapter: Adapter;
    commit(): Outcome<void>;
    rollback(): Outcome<void>;
  };

  /** Phantom under which an adapter declares its failure type, beside
   * `queryTypes`: `declare readonly [Adapter.failureType]?: SqlError`.
   * `Adapter.Base<P, E, F>` sets it from its third parameter. */
  export const failureType = Symbol("orm.adapter.failureType");

  /** The registered adapter's failure type, `QueryFailed` when none is
   * declared (the unregistered program, or an adapter that classifies into
   * core's own error). */
  export type FailureOf<A> = A extends { readonly [failureType]?: infer F extends Failure }
    ? F
    : Failure_.QueryFailed;

  /** What an adapter or plugin THROWS for IR it cannot run (the contract:
   * execute every condition kind you receive or throw, never skip). A
   * refusal is deterministic per (program, adapter), so it is a defect,
   * never a classified failure: `Execute.lift` dies on it instead of
   * calling `classifyError`. Thrown synchronously or as a rejection, same
   * result. */
  export class Refusal extends Error {
    override readonly name = "AdapterRefusal";
  }
```

Replace `Execute` (`:218-220`) and `Plugin.execute` (`:258-261`):

```ts
  /** Runs one request through a full execution stack (gates, every plugin,
   * the adapter). The value is the dual (effect.md §6): a promise-style
   * plugin awaits it, an Effect-style plugin yields it. */
  export type Next = <R extends Request>(
    request: R,
  ) => EffectPromise<Result<R["kind"]>, Failure, never>;
  export type Execute = Next;

  export type Context = {
    readonly adapter: Adapter;
    /** Re-enters the full stack, gates included. */
    readonly run: Next;
    /** The statement's interruption signal; `context.run` re-entries share it. */
    readonly signal: AbortSignal;
  };

  // in Plugin:
    readonly execute?: <R extends Request>(
      request: R,
      next: (request: R) => EffectPromise<Result<R["kind"]>, Failure, never>,
      context: Context,
    ) => Outcome<Result<R["kind"]>>;
```

`Base` (`:405-412`):

```ts
  export abstract class Base<P, E = P, F extends Failure = Failure_.QueryFailed> implements Adapter {
    declare readonly [failureType]?: F;
    abstract readonly capabilities: Adapter["capabilities"];
    abstract select(query: Query.Select, options?: Options): Outcome<readonly Row[], F>;
    abstract count(query: Query.Select, options?: Options): Outcome<number, F>;
    abstract update(query: Query.Update, options?: Options): Outcome<number, F>;
    abstract delete(query: Query.Delete, options?: Options): Outcome<number, F>;
    abstract classifyError(error: unknown): F;
    begin?(): Outcome<Transaction, F>;

    /** The callback form, derived from `begin` (Task 9 gives the kysely
     * adapter its `begin`; until then this is unreachable there). Present
     * only when `begin` is: a subclass without `begin` has no
     * `transaction` either, which `Orm.transaction` checks. */
    async transaction<T>(fn: (tx: Adapter) => Promise<T>): Promise<T> {
      if (!this.begin) throw new Error(`${this.constructor.name} declares no \`begin\` capability.`);
      const tx = await Promise.resolve(this.begin() as Promise<Transaction>);
      try {
        const result = await fn(tx.adapter);
        await tx.commit();
        return result;
      } catch (error) {
        await tx.rollback();
        throw error;
      }
    }
```

The kysely adapter's own `transaction` method (`src/adapters/kysely.ts:1067`)
stays until Task 9 replaces it with `begin`, overriding the base one.

In `src/Orm.ts`, inside the namespace:

```ts
  /** The registered adapter's failure type (effect.md §4). */
  export type Failure = AdapterContract.FailureOf<DefaultAdapter>;
  export type ReadError = Failure | DecodeFailed;
  export type WriteError = Failure;
```

(`AdapterContract` is the aliased type import from Task 1; `FailureOf`
lives on the namespace, so the import must be `import type AdapterContract
from "./query/Adapter.js"` with the namespace merged in, which is how the
file already imports it.)

- [ ] **Step 4: Update `FakeAdapter` and the inline adapters**

`tests/helpers/FakeAdapter.ts`, add a method beside `transaction`:

```ts
  /** The fake declares no failure type: everything classifies into core's
   * QueryFailed. */
  classifyError(error: unknown): Orm.QueryFailed {
    return new Orm.QueryFailed({ cause: error });
  }
```

with `import Orm from "../../src/Orm.js";`. In
`tests/runtime/routing.test.ts:104-115`, the `incapable` literal gains
`classifyError: (error) => new Orm.QueryFailed({ cause: error }),`. Grep
the tests for other `: Adapter = {` literals and add the same line:

Run: `grep -rn ": Adapter = {\|implements Adapter" tests src`

- [ ] **Step 5: Run the type test, then the whole suite**

Run: `pnpm vitest run --typecheck tests/types/effect.test-d.ts && pnpm typecheck && pnpm test`
Expected: all PASS. The kysely adapter still compiles because `Base`'s
third parameter defaults to `QueryFailed`; it does not yet implement
`classifyError`, so add a temporary one in `src/adapters/kysely.ts` next to
`transaction` (Task 10 replaces it):

```ts
  classifyError(error: unknown): Orm.QueryFailed {
    return new Orm.QueryFailed({ cause: error });
  }
```

with `import Orm from "../Orm.js";` (kysely.ts already imports from core).

---

### Task 5: `Execute`, the execution seam

**Files:**
- Create: `src/query/Execute.ts`
- Create: `src/query/Evaluate.ts` (the matcher helpers, moved out of `Lower.ts`)
- Modify: `src/query/Lower.ts` (reduced to five transitional shims returning
  `EffectPromise`), `src/plugins/*.ts` (local `next` and `run` parameter
  types; refusal throws), `src/adapters/kysely.ts` and
  `tests/helpers/FakeAdapter.ts` (refusal throws),
  `src/plugins/lower-uncorrelated-subqueries.ts:258` (passes `context.run`)
- Test: `tests/runtime/execute.test.ts` (new), `tests/runtime/plugins.test.ts`
  (existing, must keep passing)

**Interfaces:**
- Consumes: `Adapter.Outcome`, `Adapter.Next`, `Adapter.Context`,
  `Adapter.failureType` (Task 4), `EffectPromise.make` (Task 2),
  `Orm.Failure` (Task 4).
- Produces:
  ```ts
  namespace Execute {
    const lift: <T, F extends Adapter.Failure>(out: Adapter.Outcome<T, F>, classify: (error: unknown) => F) => Effect.Effect<T, F>
    const statement: <R extends Adapter.Request>(adapter: Adapter, request: R) => Effect.Effect<Adapter.Result<R["kind"]>, Orm.Failure>
    const select: (adapter: Adapter, query: Query.Select) => Effect.Effect<readonly Adapter.Row[], Orm.Failure>
    const count, group, update, delete_: likewise
  }
  ```
  `Lower.select/count/group/update/delete_` keep their names but return
  `EffectPromise<..., Orm.Failure, never>` (thenable, so every `await
  Lower.select(...)` in Relation.ts and Record.ts keeps working until Tasks
  6 and 7 switch them to `Execute.*`).

- [ ] **Step 1: Write the failing tests**

```ts
// tests/runtime/execute.test.ts
import { Context, Effect } from "effect";
import { describe, expect, test } from "vitest";
import Adapter from "../../src/query/Adapter.js";
import Execute from "../../src/query/Execute.js";
import Orm from "../../src/Orm.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { seed } from "../helpers/models.js";

const users: Query.Select = {
  type: "select", model: "User", table: "users", conditions: [], order: [], includes: [],
};

class Mine extends Error {
  readonly _tag = "Mine";
}

/** A minimal adapter whose methods return what the test says. */
const adapterOf = (select: Adapter["select"]): Adapter => ({
  capabilities: { jsonEquality: true },
  select,
  count: async () => 0,
  update: async () => 0,
  delete: async () => 0,
  classifyError: (error) => new Mine(String((error as Error).message)),
});

describe("Execute.lift", () => {
  test("adopts an Effect as-is and classifies a rejection", async () => {
    const ok = await Effect.runPromise(Execute.lift(Effect.succeed(1), () => new Mine("")));
    expect(ok).toBe(1);
    const exit = await Effect.runPromiseExit(
      Execute.lift(Promise.reject(new Error("boom")), (e) => new Mine((e as Error).message)),
    );
    expect(exit._tag).toBe("Failure");
    if (exit._tag === "Failure") expect(String(exit.cause)).toContain("boom");
  });
});

describe("Execute.statement", () => {
  test("runs gates first: a correlated condition on an incapable adapter dies before any round trip", async () => {
    let called = 0;
    const adapter = new FakeAdapter(seed(), { capabilities: { correlatedSubqueries: false } });
    adapter.select = async () => { called += 1; return []; };
    const query: Query.Select = {
      ...users,
      conditions: [{ exists: { model: "Profile", table: "profiles", conditions: [] } } as any],
    };
    await expect(Effect.runPromise(Execute.select(adapter, query))).rejects.toThrow(/correlatedSubqueries/);
    expect(called).toBe(0);
  });

  test("a rejecting adapter fails with its classified error; an Effect adapter fails with its own", async () => {
    const rejecting = adapterOf(async () => { throw new Error("db down"); });
    const exit = await Effect.runPromiseExit(Execute.select(rejecting, users));
    expect(exit._tag === "Failure" && String(exit.cause)).toContain("db down");
    const effectful = adapterOf(() => Effect.fail(new Mine("typed")));
    const exit2 = await Effect.runPromiseExit(Execute.select(effectful, users));
    expect(exit2._tag === "Failure" && String(exit2.cause)).toContain("typed");
  });

  test("a plugin that throws synchronously is a defect, not swallowed", async () => {
    const bug = new Error("plugin bug");
    const stacked = new FakeAdapter(seed(), {
      plugins: [{ name: "bad", execute: () => { throw bug; } }],
    });
    await expect(Effect.runPromise(Execute.select(stacked, users))).rejects.toBe(bug);
  });

  test("a rejected Adapter.Refusal is a defect, never classified", async () => {
    const refusal = new Adapter.Refusal("cannot run this IR");
    const refusing = adapterOf(async () => { throw refusal; });
    await expect(Effect.runPromise(Execute.select(refusing, users))).rejects.toBe(refusal);
    // and from an async plugin, where a throw is a rejection
    const stacked = new FakeAdapter(seed(), {
      plugins: [{ name: "refuse", execute: async () => { throw refusal; } }],
    });
    await expect(Effect.runPromise(Execute.select(stacked, users))).rejects.toBe(refusal);
  });

  test("next is dual: a promise-style and an effect-style plugin both see it", async () => {
    const log: string[] = [];
    const stacked = new FakeAdapter(seed(), {
      plugins: [
        { name: "promise", execute: async (request, next) => { log.push("p"); return await next(request); } },
        { name: "effect", execute: (request, next) => Effect.gen(function* () { log.push("e"); return yield* next(request); }) },
      ],
    });
    const rows = await Effect.runPromise(Execute.select(stacked, users));
    expect(rows.length).toBeGreaterThan(0);
    expect(log).toEqual(["p", "e"]);
  });

  test("a promise-style plugin re-entering the stack keeps the fiber's services", async () => {
    class Seen extends Context.Service<Seen, string>()("test/Seen") {}
    let seen: string | undefined;
    const stacked = new FakeAdapter(seed(), {
      plugins: [
        { name: "outer", execute: (request, next) => Effect.gen(function* () { seen = yield* Seen; return yield* next(request); }) },
      ],
    });
    const program = Execute.select(stacked, users).pipe(Effect.provideService(Seen, "here"));
    await Effect.runPromise(program);
    expect(seen).toBe("here");
    // and through a promise-style plugin's await of context.run:
    seen = undefined;
    const reentering = new FakeAdapter(seed(), {
      plugins: [
        { name: "outer", execute: (request, next) => Effect.gen(function* () { seen = yield* Seen; return yield* next(request); }) },
        { name: "promise", execute: async (request, _next, context) => context.run(request) },
      ],
    });
    await Effect.runPromise(Execute.select(reentering, users).pipe(Effect.provideService(Seen, "again")));
    expect(seen).toBe("again");
  });

  test("the fallback QueryFailed carries the cause when the adapter classifies into it", async () => {
    const fake = new FakeAdapter(seed());
    fake.select = async () => { throw new Error("nope"); };
    const exit = await Effect.runPromiseExit(Execute.select(fake, users));
    expect(exit._tag === "Failure" && String(exit.cause)).toContain("QueryFailed");
    void Orm;
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run tests/runtime/execute.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Create `src/query/Execute.ts`**

Move the whole "capability gates" section of `Lower.ts` (`nested`,
`hasExists`, `nodeHasExists`, `hasNative`, `nodeHasNative`, `hasScalar`,
`hasComposite`, `nodeHasComposite`, `nodeHasScalar`, `pseudoConditions`,
`orderConditions`, `projectionConditions`, `annotationConditions`,
`nodeAnnotationConditions`, `assertCapabilities`) verbatim into the new
module, then add:

```ts
import { Context, Effect } from "effect";
import Adapter from "./Adapter.js";
import EffectPromise from "./EffectPromise.js";
import type Orm from "../Orm.js";
import Query from "./Query.js";

/**
 * The execution seam (effect.md §6): gates, then the plugin onion
 * (outermost first), then the adapter method, as one Effect. Adapters and
 * plugins may return a promise or an Effect; `lift` normalizes both in one
 * place. `context.run` re-enters the full stack, gates included.
 */
namespace Execute {
  // ... the moved gates (assertCapabilities and helpers) ...

  /** Normalizes what an adapter or plugin returned: an Effect is adopted
   * as already classified; a promise's rejection is a defect when it is an
   * `Adapter.Refusal` and goes through `classifyError` otherwise. */
  export const lift = <T, F extends Adapter.Failure>(
    out: Adapter.Outcome<T, F>,
    classify: (error: unknown) => F,
  ): Effect.Effect<T, F> =>
    Effect.isEffect(out)
      ? out
      : Effect.tryPromise({ try: () => out as Promise<T>, catch: (error) => error }).pipe(
          Effect.catch((error) =>
            error instanceof Adapter.Refusal ? Effect.die(error) : Effect.fail(classify(error)),
          ),
        );

  /** The innermost executor: the adapter method itself. `group` is a
   * capability by construction, refused here so a mounted plugin may still
   * intercept the request first. */
  const dispatch = (
    adapter: Adapter,
    request: Adapter.Request,
    signal: AbortSignal,
  ): Adapter.Outcome<unknown> => {
    switch (request.kind) {
      case "select":
        return adapter.select(request.query, { signal });
      case "count":
        return adapter.count(request.query, { signal });
      case "group":
        if (!adapter.group)
          throw new Error(
            `This query aggregates (a \`group\` statement), and the ` +
              `adapter implements no \`group\` method. Aggregation has no ` +
              `client-side fallback; execute through a capable adapter ` +
              `(the kysely adapter is one), or load records and reduce ` +
              `in app code.`,
          );
        return adapter.group(request.query, { signal });
      case "update":
        return adapter.update(request.query, { signal });
      case "delete":
        return adapter.delete(request.query, { signal });
    }
  };

  const spanAttributes = (adapter: Adapter, request: Adapter.Request) => ({
    "db.operation.name": request.kind,
    "db.collection.name": request.query.table,
    ...("dialect" in adapter && typeof adapter.dialect === "string"
      ? { "db.system.name": adapter.dialect }
      : {}),
  });

  /** One statement: gates (a refusal is a defect), one AbortController
   * whose signal rides to the adapter and to every plugin through
   * `context`, the onion, a span. A plugin's or the adapter's synchronous
   * throw is a defect; a rejection goes through `classifyError`. */
  export const statement = <R extends Adapter.Request>(
    adapter: Adapter,
    request: R,
  ): Effect.Effect<Adapter.Result<R["kind"]>, Orm.Failure> =>
    Effect.gen(function* () {
      try {
        assertCapabilities(
          adapter,
          request.query.conditions,
          request.kind === "select" ? request.query.includes : undefined,
          "order" in request.query ? request.query.order : undefined,
          request.kind === "select" || request.kind === "count"
            ? request.query.projection
            : undefined,
          request.kind === "select" ? request.query.annotations : undefined,
        );
      } catch (error) {
        return yield* Effect.die(error);
      }
      const classify = (error: unknown) => adapter.classifyError(error) as Orm.Failure;
      const controller = new AbortController();
      const fiberContext = yield* Effect.context<never>();
      const binding: EffectPromise.Binding = { context: fiberContext, signal: controller.signal };
      const context: Adapter.Context = {
        adapter,
        signal: controller.signal,
        run: (<R2 extends Adapter.Request>(inner: R2) =>
          EffectPromise.make(() => statement(adapter, inner), binding)) as Adapter.Next,
      };
      const guarded = <T>(thunk: () => Adapter.Outcome<T>): Effect.Effect<T, Orm.Failure> =>
        Effect.suspend(() => {
          let out: Adapter.Outcome<T>;
          try {
            out = thunk();
          } catch (error) {
            return Effect.die(error);
          }
          return lift(out as Adapter.Outcome<T, Orm.Failure>, classify);
        });
      const innermost: Adapter.Next = (<R2 extends Adapter.Request>(inner: R2) =>
        EffectPromise.make(
          () => guarded(() => dispatch(adapter, inner, controller.signal) as Adapter.Outcome<Adapter.Result<R2["kind"]>>),
          binding,
        )) as Adapter.Next;
      const chain = (adapter.plugins ?? []).reduceRight<Adapter.Next>(
        (next, plugin) =>
          plugin.execute === undefined
            ? next
            : ((<R2 extends Adapter.Request>(inner: R2) =>
                EffectPromise.make(
                  () => guarded(() => plugin.execute!(inner, next as any, context)),
                  binding,
                )) as Adapter.Next),
        innermost,
      );
      return yield* chain(request).asEffect().pipe(
        Effect.onInterrupt(() => Effect.sync(() => controller.abort())),
      );
    }).pipe(Effect.withSpan(`orm.${request.kind}`, { attributes: spanAttributes(adapter, request) }));

  export const select = (adapter: Adapter, query: Query.Select) =>
    statement(adapter, { kind: "select", query });
  export const count = (adapter: Adapter, query: Query.Select) =>
    statement(adapter, { kind: "count", query });
  export const group = (adapter: Adapter, query: Query.Group) =>
    statement(adapter, { kind: "group", query });
  export const update = (adapter: Adapter, query: Query.Update) =>
    statement(adapter, { kind: "update", query });
  export const delete_ = (adapter: Adapter, query: Query.Delete) =>
    statement(adapter, { kind: "delete", query });
}

export default Execute;
```

Note on `Effect.withSpan` placement: it wraps the `Effect.gen`, so the
span covers gates and the onion. `Effect.context<never>()` yields the
fiber's full service map (the type parameter only narrows what R demands).

- [ ] **Step 4: Move the matcher helpers to `src/query/Evaluate.ts`; `Lower.ts` keeps only transitional shims**

Create `src/query/Evaluate.ts` holding `matcherOf`, `assertEvaluable` and
`operandOver` verbatim (the `matchers` WeakMap with them), under
`namespace Evaluate` with a header saying the module is the in-memory
evaluation seam the client-side plugins and the buckets form share (one
matcher instance per adapter over its extension). Update the nine call
sites: `grep -rn "Lower\.\(matcherOf\|assertEvaluable\|operandOver\)" src`
become `Evaluate.*` with the import switched.

`Lower.ts` then loses the gates section, `dispatch`, `execute`, the five
verb bodies and the matcher helpers, and keeps only five shims so the
current `await Lower.select(...)` callers in `Relation.ts` and `Record.ts`
keep working until Tasks 6 to 8 switch them to `Execute.*`; Task 11
deletes the file:

```ts
import Execute from "./Execute.js";
import EffectPromise from "./EffectPromise.js";
  // Transitional (the module is deleted in Task 11): thenable views over Execute.
  export const select = (adapter: Adapter, query: Query.Select) =>
    EffectPromise.make(() => Execute.select(adapter, query));
  export const count = (adapter: Adapter, query: Query.Select) =>
    EffectPromise.make(() => Execute.count(adapter, query));
  export const group = (adapter: Adapter, query: Query.Group) =>
    EffectPromise.make(() => Execute.group(adapter, query));
  export const update = (adapter: Adapter, query: Query.Update) =>
    EffectPromise.make(() => Execute.update(adapter, query));
  export const delete_ = (adapter: Adapter, query: Query.Delete) =>
    EffectPromise.make(() => Execute.delete_(adapter, query));
```

- [ ] **Step 5: Sweep refusal throws into `Adapter.Refusal`**

A throw inside an `async` adapter method or plugin `execute` is a
rejection, and `lift` classifies rejections; refusals must therefore be
`Adapter.Refusal` to stay defects. Sweep every `throw new Error(` that is
reachable from a statement's execution path and change it to `throw new
Adapter.Refusal(`, leaving mount-time and build-time validation (plugin
construction, `Base`'s constructor collisions, pick validation) as plain
`Error`:

Run: `grep -n "throw new Error" src/adapters/kysely.ts src/plugins/*.ts tests/helpers/FakeAdapter.ts`

Expected sites (23 at this writing): `kysely.ts` 7 (unsupported dialect
derivation and json bindings, aggregate casts, the `group` key refusal),
`lower-scalar-aggregates.ts` 11, `lower-projection.ts` 2,
`forward-scopes.ts` 1, `lower-scopes.ts` 1, `translate-driver-dates.ts` 1
(the Date-without-config refusal), `FakeAdapter.ts` 1. For each, decide by
asking "does this fire while a statement is executing?"; if yes, `Refusal`.
The `dispatch` refusal for a missing `group` in `Execute.ts` is a
synchronous throw inside `guarded`, already a defect; make it a `Refusal`
too for uniformity. Add one assertion to `tests/runtime/execute.test.ts`
that the kysely `group`-less refusal still rejects with its message:

```ts
  test("a missing group method refuses with a Refusal", async () => {
    const adapter = new FakeAdapter(seed(), { capabilities: { group: false } });
    const query = { type: "group", model: "User", table: "users", conditions: [], keys: [], aggregates: {}, having: [] } as any;
    await expect(Effect.runPromise(Execute.group(adapter, query))).rejects.toBeInstanceOf(Adapter.Refusal);
  });
```

- [ ] **Step 6: Update the plugins' local signatures**

Every shipped plugin types its local `execute` as `next: (request:
Adapter.Request) => Promise<unknown>` and returns `Promise<unknown>`; the
bodies `await next(...)` and `await context.run(...)`. Change each local
annotation from `Promise<unknown>` to `PromiseLike<unknown>` for `next` and
for `run` parameters (an `EffectPromise` is `PromiseLike`), keep the return
type `Promise<unknown>` (an async function). Files and lines:
`forward-scopes.ts:191-197`, `flatten-scopes.ts:110-116`,
`lower-composite-comparisons.ts:127-133`, `lower-projection.ts:105-109`,
`lower-scopes.ts:251-257`, `lower-uncorrelated-subqueries.ts:200-258` (its
`run` parameter too), `translate-driver-dates.ts:258-262`,
`lower-scalar-aggregates.ts:519-587` (`rewriteConditions`, `projectedPlan`,
`annotationsPlan` take `run`). The `as Adapter.Plugin["execute"]` casts at
each plugin's export stay.

- [ ] **Step 7: Run the new tests, the plugin tests, and the suite**

Run: `pnpm vitest run tests/runtime/execute.test.ts tests/runtime/plugins.test.ts && pnpm typecheck && pnpm test`
Expected: all PASS. The plugin tests prove the onion order and `context.run`
re-entry are unchanged.

**Review gate 1.** Run `/code-review` over the diff so far (Tasks 1 to 5).
Apply confirmed findings before Task 6.

---

### Task 6: relation terminals become `EffectPromise`; internals become `Effect.fn`

**Files:**
- Modify: `src/model/Relation.ts` (types `:1171-1181, 1299, 1388-1441`;
  runtime `:4161-4230, 4319-4530, 4565-4680`; `resolveIncludes` `:3493-3660`),
  `src/model/Define.ts:174-242`, every `tests/types/*.test-d.ts` with a
  `Promise<` assertion (list: `grep -ln "Promise<" tests/types/*.ts`)
- Test: `tests/runtime/effect-view.test.ts` (extend), `tests/types/effect.test-d.ts` (extend)

**Interfaces:**
- Consumes: `Execute.*` (Task 5), `EffectPromise.make/succeed` (Task 2),
  `Failure.decoding` (Task 3), `Orm.Adapter`, `Orm.ReadError`,
  `Orm.WriteError`.
- Produces: every terminal in `RelationBase`, `GroupedRelation`,
  `AggregatedRelation`, `ProjectedRelation` and the `Define` static mirrors
  typed `Orm.EffectPromise<X, Orm.ReadError>` (reads) or
  `Orm.EffectPromise<number, Orm.WriteError>` (`updateAll`, `deleteAll`);
  `resolveIncludes(model, includes): Effect.Effect<ResolvedTree>`;
  `Relation_.executor(state): Effect.Effect<Adapter, never, Orm.Adapter>`.

- [ ] **Step 1: Write the failing tests**

Runtime (append to `effect-view.test.ts`):

```ts
import { User, PaymentMethod } from "../helpers/models.js";

describe("terminals as EffectPromise", () => {
  afterEach(() => { Orm.configure({ adapter: undefined }); User.adapter = undefined; });

  test("yield* on a terminal under a provided adapter", async () => {
    const adapter = new FakeAdapter(seed());
    const program = Effect.gen(function* () {
      const admins = yield* User.admins().all();
      const n = yield* User.count();
      return [admins.length, n] as const;
    });
    const [admins, n] = await Effect.runPromise(program.pipe(Effect.provide(Orm.layer(adapter as Orm.DefaultAdapter))));
    expect(admins).toBeGreaterThan(0);
    expect(n).toBe(adapter.tables.users!.length);
  });

  test("a terminal is lazy and re-runs per consumption", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const pending = User.all();
    expect(adapter.selects()).toHaveLength(0);
    await pending;
    await pending;
    expect(adapter.selects()).toHaveLength(2);
  });

  test(".on(adapter) runs with nothing configured; an unbound terminal dies at consumption", async () => {
    const adapter = new FakeAdapter(seed());
    expect((await User.on(adapter).first())?.id).toBe(1);
    const unbound = User.first();
    await expect(unbound).rejects.toThrow(/Orm\.configure\(\{ adapter \}\)/);
    const exit = await Effect.runPromiseExit(unbound.pipe(Effect.provide(Orm.layer(adapter as Orm.DefaultAdapter))));
    expect(exit._tag).toBe("Success");
  });

  test("a rejecting adapter fails the terminal with QueryFailed, catchable by tag", async () => {
    const adapter = new FakeAdapter(seed());
    adapter.select = async () => { throw new Error("down"); };
    const program = User.all().pipe(
      Effect.catchTag("QueryFailed", (e) => Effect.succeed(`caught:${(e.cause as Error).message}`)),
      Effect.provide(Orm.layer(adapter as Orm.DefaultAdapter)),
    );
    expect(await Effect.runPromise(program)).toBe("caught:down");
    configureAdapter(adapter);
    await expect(User.all()).rejects.toMatchObject({ _tag: "QueryFailed" });
  });

  test("a row that fails its schema fails with DecodeFailed", async () => {
    const adapter = new FakeAdapter({ ...seed(), users: [{ id: "not-a-number", email: "x", role: "admin" }] });
    configureAdapter(adapter);
    await expect(User.all()).rejects.toMatchObject({ _tag: "DecodeFailed", model: "User" });
  });

  test("updateAll and deleteAll are EffectPromises too", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const n = await Effect.runPromise(
      PaymentMethod.where({ id: 1 }).updateAll({ status: "expired" }).pipe(Effect.provide(Orm.layer(adapter as Orm.DefaultAdapter))),
    );
    expect(n).toBe(1);
  });
});
```

Types (append to `tests/types/effect.test-d.ts`):

```ts
import { PaymentMethod, User } from "../helpers/models.js";
import type Model from "../../src/Model.js";

describe("terminal types", () => {
  test("reads carry ReadError, writes WriteError, R is the adapter service", () => {
    expectTypeOf(User.all()).toEqualTypeOf<Orm.EffectPromise<Model.RecordType<User>[], Orm.ReadError>>();
    expectTypeOf(User.count()).toEqualTypeOf<Orm.EffectPromise<number, Orm.Failure>>();
    expectTypeOf(User.exists()).toEqualTypeOf<Orm.EffectPromise<boolean, Orm.Failure>>();
    expectTypeOf(User.where({ id: 1 }).deleteAll()).toEqualTypeOf<Orm.EffectPromise<number, Orm.WriteError>>();
    expectTypeOf(PaymentMethod.sum((pm) => pm.chargesCount)).toEqualTypeOf<Orm.EffectPromise<number | null, Orm.ReadError>>();
  });

  test("the registered adapter is the kysely one, so ReadError is QueryFailed | DecodeFailed until Task 10 declares SqlError", () => {
    expectTypeOf<Orm.Failure>().toEqualTypeOf<Orm.QueryFailed>();
  });

  test("await and yield* both type", async () => {
    const rows: Model.RecordType<User>[] = await User.all();
    void rows;
    const program = Effect.gen(function* () {
      const first = yield* User.first();
      return first?.email;
    });
    expectTypeOf(program).toEqualTypeOf<Effect.Effect<string | undefined, Orm.ReadError, Orm.Adapter>>();
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run tests/runtime/effect-view.test.ts && pnpm vitest run --typecheck tests/types/effect.test-d.ts`
Expected: FAIL (`yield*` on a Promise is a type error; laziness test sees one
select before await).

- [ ] **Step 3: Rewrite the Relation execution section (`:4161-4230`)**

```ts
import { Effect } from "effect";
import EffectPromise from "../query/EffectPromise.js";
import Execute from "../query/Execute.js";
import Failure from "../query/Failure.js";
import Orm from "../Orm.js";

/** Explicit `.on(adapter)`, then the per-model override, then the service
 * (effect.md §5). The service is read as an Option so an unconfigured
 * promise-edge run dies with today's configure hint instead of Effect's
 * generic missing-service defect. */
export const executor = (state: State): Effect.Effect<Adapter, never, Orm.Adapter> => {
  const bound = state.adapter ?? state.model.adapter;
  if (bound !== undefined) return Effect.succeed(bound);
  return Effect.flatMap(Effect.serviceOption(Orm.Adapter), (option) =>
    option._tag === "Some"
      ? Effect.succeed(option.value as Adapter)
      : Effect.die(
          new Error(
            "No adapter configured. Call Orm.configure({ adapter }) once at " +
              "startup, provide Orm.layer(adapter) to the effect, set a " +
              "per-model override (User.adapter = ...), or bind one " +
              "explicitly with User.on(adapter).",
          ),
        ),
  );
};

const runAll = Effect.fn("orm.Relation.runAll")(function* (
  state: State,
  overrides?: Partial<Pick<Query.Select, "order" | "limit" | "annotations">>,
) {
  const adapter = yield* executor(state);
  const tree = yield* resolveIncludes(state.model, state.includes);
  const rows = yield* Execute.select(adapter, buildSelect(state, tree, overrides));
  return yield* Failure.decoding(Reflect_.of(state.model).name, () =>
    rows.map((row) => materialize(state.model, row, adapter, tree)),
  );
});
```

`Orm.adapter()` keeps existing for `Model.query`'s synchronous resolution
(`Define.ts`'s getter) and `resolveAdapter` stays for `relation.query`,
`composeAdapter` and `Model.query` only (synchronous surfaces). Delete the
`Orm.adapter()` fallback from every executing path.

- [ ] **Step 4: Rewrite `resolveIncludes` (`:3493-3660`) as an Effect**

Frame:

```ts
export const resolveIncludes = (
  model: any,
  includes: unknown,
): Effect.Effect<ResolvedTree> =>
  Effect.gen(function* () {
    const meta = Reflect_.of(model);
    const entries = Object.entries((includes ?? {}) as { [key: string]: unknown });
    const resolved = yield* Effect.forEach(
      entries,
      ([key, rawValue]) => resolveEntry(model, meta, key, rawValue),
      { concurrency: "unbounded" },
    );
    const tree: { [key: string]: any; [annotationsKey]?: readonly ResolvedAnnotation[]; [specsKey]?: readonly AnnotationSpec[] } = {};
    for (const [key, entry] of resolved) tree[key] = entry;
    // annotations: keep the existing tail of the function (the annotationsKey
    // and specsKey assembly) here, unchanged
    return tree as ResolvedTree;
  });

const resolveEntry = (model: any, meta: Reflect_.Meta, key: string, rawValue: unknown): Effect.Effect<readonly [string, unknown]> =>
  Effect.gen(function* () {
    // the existing per-key loop body, moved verbatim, with these edits:
    //   await Reflect_.polymorphicTargets(...)  ->  yield* Effect.promise(() => Reflect_.polymorphicTargets(...))
    //   await Association.resolveTarget(...)    ->  yield* Effect.promise(() => Association.resolveTarget(...))
    //   await Association.resolveHops(...)      ->  yield* Effect.promise(() => Association.resolveHops(...))
    //   await resolveIncludes(target, children) ->  yield* resolveIncludes(target, children)
    //   tree[key] = X                           ->  return [key, X] as const
    //   throw new Error(...)                    ->  unchanged (a throw inside Effect.gen is a defect, which is what these refusals are)
  });
```

The annotation entries (`annotationsKey`, `specsKey`) are resolved after the
keys today; keep that order by resolving them after `Effect.forEach`
returns. Module-load promises (`resolveTarget`, `resolveHops`,
`polymorphicTargets`) stay memoized promises; `Effect.promise` treats a
rejection as a defect, which an import failure is.

- [ ] **Step 5: Rewrite the terminals (`:4565-4680`) and the projection, aggregate and group runtimes (`:4319-4530`)**

Every terminal becomes `EffectPromise.make(() => effect)`; every internal
`.then` becomes `Effect.map`:

```ts
    find: (...ids: readonly (number | string)[]) =>
      ids.length === 0
        ? EffectPromise.succeed([])
        : ids.length === 1
          ? EffectPromise.make(() =>
              runAll(
                { ...state, conditions: [...state.conditions, { operand: { column: "id" }, op: "eq", value: ids[0] }] },
                { limit: 1 },
              ).pipe(Effect.map((records) => records[0])),
            )
          : EffectPromise.make(() =>
              runAll({ ...state, conditions: [...state.conditions, { operand: { column: "id" }, op: "in", value: ids }] }),
            ),
    findBy: (criteria: object) => relation.where(criteria).first(),
    first: (count?: number) =>
      EffectPromise.make(() =>
        count === undefined
          ? runAll(state, { order: defaultedOrder(), limit: 1 }).pipe(Effect.map((records) => records[0]))
          : runAll(state, { order: defaultedOrder(), limit: count }),
      ),
    last: (count?: number) =>
      EffectPromise.make(() =>
        count === undefined
          ? runAll(state, { order: invert(defaultedOrder()), limit: 1 }).pipe(Effect.map((records) => records[0]))
          : runAll(state, { order: invert(defaultedOrder()), limit: count }),
      ),
    all: () => EffectPromise.make(() => runAll(state)),
    count: () =>
      EffectPromise.make(() =>
        Effect.flatMap(executor(state), (adapter) => Execute.count(adapter, buildSelect(state, {}, { order: [] }))),
      ),
    sum: (pick: unknown) => EffectPromise.make(() => wholeAggregate("sum", pick)),
    avg: (pick: unknown) => EffectPromise.make(() => wholeAggregate("avg", pick)),
    min: (pick: unknown) => EffectPromise.make(() => wholeAggregate("min", pick)),
    max: (pick: unknown) => EffectPromise.make(() => wholeAggregate("max", pick)),
    pluck: (pick: unknown) => {
      // validation unchanged (throws synchronously: builder misuse is a defect at build time)
      const entry = resolveProjectionEntry(model, "", picked, what);
      return EffectPromise.make(() =>
        projectedRows(state, [entry], false).pipe(
          Effect.flatMap((rows) => Failure.decoding(Reflect_.of(model).name, () => rows.map((row) => entry.decode(row["$p:0"])))),
        ),
      );
    },
    ids: () => relation.pluck((m: any) => m.id),
    exists: () =>
      EffectPromise.make(() =>
        Effect.flatMap(executor(state), (adapter) =>
          Execute.select(adapter, buildSelect(state, {}, { order: [], limit: 1 })),
        ).pipe(Effect.map((rows) => rows.length > 0)),
      ),
    updateAll: (changes: { [prop: string]: unknown }) => {
      // The statement is built synchronously (encoding at the door is
      // builder work, and a bad value should throw at the call); only the
      // round trip is deferred. The object literal is the one at the
      // current `:4658-4670`, moved out of the Lower.update call.
      const query: Query.Update = {
        type: "update",
        model: Reflect_.of(model).name,
        table: Reflect_.of(model).table,
        conditions: state.conditions,
        changes: Object.fromEntries(
          Object.entries(changes).map(([prop, value]) => [
            Reflect_.snakeCase(prop),
            Column.encode(Reflect_.of(model).columns[prop], value),
          ]),
        ),
      };
      return EffectPromise.make(() => Effect.flatMap(executor(state), (adapter) => Execute.update(adapter, query)));
    },
    deleteAll: () => {
      const query: Query.Delete = {
        type: "delete",
        model: Reflect_.of(model).name,
        table: Reflect_.of(model).table,
        conditions: state.conditions,
      };
      return EffectPromise.make(() => Effect.flatMap(executor(state), (adapter) => Execute.delete_(adapter, query)));
    },
```

`projectedRows`, `wholeAggregate`, `grouped().all`, `aggregated().all` and
`projected().all` convert the same way: `const x = await Lower.y(...)`
becomes `const x = yield* Execute.y(...)` inside `Effect.fn("orm.Relation.<name>")`
bodies, `resolveAdapter(...)` becomes `yield* executor(...)`, and the
public `all` members wrap in `EffectPromise.make`. Decodes of aggregate
values and projected entries go through `Failure.decoding`. `grouped().all`
calls `runAll` with `yield*`.

- [ ] **Step 6: Update the declared types**

In `Relation.ts` (`:1171, 1181, 1299, 1388-1441`) replace each
`Promise<X>` with the precise channel: terminals that decode rows or
values (`all`, `first`, `last`, `find`, `findBy`, `sum`, `avg`, `min`,
`max`, `pluck`, `ids`, the grouped, aggregated and projected `all`) take
`Orm.EffectPromise<X, Orm.ReadError>`; `count` and `exists` decode nothing
and take `Orm.EffectPromise<X, Orm.Failure>`; `updateAll` and `deleteAll`
take `Orm.WriteError`. Same edit in `Define.ts:174-242`.
`Orm` is already imported in both files (check; add `import Orm from
"../Orm.js"` if only the type was imported).

- [ ] **Step 7: Update the type tests**

For every file in `grep -ln "Promise<" tests/types/*.ts`, replace
`Promise<X>` in `toEqualTypeOf<...>` assertions with
`Orm.EffectPromise<X, Orm.ReadError>` (or `Orm.WriteError` for the write
verbs), adding `import Orm from "../../src/Orm.js"` where missing. Leave
`tests/babel/*` alone (those strings are source text).

- [ ] **Step 8: Run everything**

Run: `pnpm typecheck && pnpm test`
Expected: all PASS. Known places that need attention when they fail:
`relation.test.ts` or `scopes.test.ts` tests that call a terminal without
awaiting and then inspect the adapter log (now lazy: add the `await`, the
behavior change is the spec's), and `routing.test.ts`'s first test, whose
`rejects.toThrow` still passes because the defect rejects.

---

### Task 7: records and association handles

**Files:**
- Modify: `src/model/Record.ts` (`:65-87`, `:658-790`, `:848-851`,
  `:1166`, `:1664-1700`, `:1825-1945`, `:1945-2077`),
  `src/model/Define.ts:263-283` and `:330-360` (reserved names),
  `src/Model.ts` (any `LoadedMany` doc mention)
- Test: `tests/runtime/effect-view.test.ts` (extend),
  `tests/types/effect.test-d.ts` (extend), existing
  `tests/types/preloads.test-d.ts` / `through.test-d.ts` /
  `opacity.test-d.ts` / `tests/registry/settings/app.ts` (`LoadedMany`,
  `Promise<` sites)

**Interfaces:**
- Consumes: `Execute.*`, `EffectPromise`, `Failure.decoding`.
- Produces: `LoadedMany<R> = R[]`; `Lazy<A> = Orm.EffectPromise<A,
  Orm.ReadError, never>`; handle branch types as unions (below);
  `record.include(...)` returns `Orm.EffectPromise<RecordType<...>,
  Orm.ReadError, never>`; `RecordState.lazy: Map<string, Map<string,
  Effect.Effect<unknown, Orm.ReadError>>>`.

- [ ] **Step 1: Write the failing tests**

Runtime (append to `effect-view.test.ts`):

```ts
import { Context } from "effect";
import Preload from "../../src/model/Preload.js";

describe("handles", () => {
  afterEach(() => Orm.configure({ adapter: undefined }));

  test("a lazy handle yields in Effect and awaits in promise; the load is cached per record", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const user = (await User.find(1))!;
    const viaEffect = await Effect.runPromise(Effect.gen(function* () {
      return yield* user.paymentMethods;
    }));
    const viaPromise = await user.paymentMethods;
    expect(viaEffect.length).toBe(viaPromise.length);
    // one root select, one lazy load, no third
    expect(adapter.selects()).toHaveLength(2);
  });

  test("a loaded handle is a plain array: no then, spread and for..of work, await returns it", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const user = (await User.includes({ paymentMethods: {} }).find(1))!;
    const loaded = user.paymentMethods;
    expect((loaded as any).then).toBeUndefined();
    expect([...loaded].length).toBeGreaterThan(0);
    expect(await loaded).toBe(loaded);
    expect(Effect.isEffect(loaded)).toBe(false);
  });

  test("a lazy singular handle yields; a loaded one is the record", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const lazy = (await PaymentMethod.find(1))!;
    const owner = await Effect.runPromise(Effect.gen(function* () { return yield* lazy.user; }));
    expect(owner.id).toBe(1);
    const loaded = (await PaymentMethod.includes({ user: {} }).find(1))!;
    expect((loaded.user as any).then).toBeUndefined();
    expect(loaded.user.id).toBe(1);
  });

  test("a lazy load whose rows fail to decode fails with DecodeFailed in both views", async () => {
    const adapter = new FakeAdapter({ ...seed(), payment_methods: [{ id: "x", user_id: 1, kind: "card", status: "ok", charges_count: 0 }] });
    configureAdapter(adapter);
    const user = (await User.find(1))!;
    await expect(user.paymentMethods).rejects.toMatchObject({ _tag: "DecodeFailed", model: "PaymentMethod" });
    const exit = await Effect.runPromiseExit(Effect.gen(function* () { return yield* user.paymentMethods; }));
    expect(exit._tag).toBe("Failure");
  });

  test("record.include is an EffectPromise", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const user = (await User.find(1))!;
    const more = await Effect.runPromise(user.include({ profile: {} }));
    expect((more.profile as any)?.then).toBeUndefined();
  });

  test("a scope named pipe or asEffect is refused at define", () => {
    expect(() =>
      (Model as any).define("Bad", "bads", { id: Column.Int32 }).scope({ pipe: (q: any) => q }).base(),
    ).toThrow(/reserved/);
  });
});
```

(`Model` and `Column` imports: `import Model from "../../src/Model.js"; import Column from "../../src/model/Column.js";`.)

Types (append to `tests/types/effect.test-d.ts`):

```ts
describe("handle types", () => {
  test("loaded is the plain array; unloaded is the union; yield* only on the lazy arm", async () => {
    const loaded = (await User.includes({ paymentMethods: {} }).find(1))!;
    expectTypeOf(loaded.paymentMethods).toMatchTypeOf<Model.RecordType<PaymentMethod>[]>();
    const bare = (await User.find(1))!;
    expectTypeOf(bare.paymentMethods).toMatchTypeOf<
      Model.RecordType<PaymentMethod>[] | Orm.EffectPromise<Model.RecordType<PaymentMethod>[], Orm.ReadError, never>
    >();
    // a more-preloaded record is assignable to a less-preloaded one
    const widened: Model.RecordType<User> = loaded;
    void widened;
    const ok = Effect.gen(function* () {
      // @ts-expect-error a maybe-loaded union does not yield; narrow or lift it
      return yield* bare.paymentMethods;
    });
    void ok;
  });
});
```

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run tests/runtime/effect-view.test.ts && pnpm vitest run --typecheck tests/types/effect.test-d.ts`
Expected: FAIL.

- [ ] **Step 3: Types in `Record.ts`**

```ts
/** Preloaded plural values are the plain array (effect.md §3). A
 * less-preloaded record types the member as `R[] | Lazy<R[]>`: the honest
 * "may or may not be loaded", under which a more-preloaded record is a
 * subtype by union membership. `await` is uniform; `yield*` is for the
 * lazy arm, and `Association.load` lifts the union. */
export type LoadedMany<R> = R[];
export type Lazy<A> = Orm.EffectPromise<A, Orm.ReadError, never>;
```

In `HasManyBranch` (`:672-700`), each of the three non-loaded arms
(`[IV] extends [never]`, the `exprBrand` arm, the `scopedKey` arm) changes
its head from

```ts
      Promise<RecordType<InstanceType<T>>[]> &
```

to

```ts
      (RecordType<InstanceType<T>>[] | Lazy<RecordType<InstanceType<T>>[]>) &
```

so the intersection distributes into the two-member union. The loaded arm
keeps `LoadedMany<...> & ...` (now a plain array). In `SingularBranch`
(`:716-770`), the three non-loaded arms change
`Promise<RecordType<InstanceType<T>> | MaybeMissing<Kind>>` to
`(RecordType<InstanceType<T>> | Lazy<RecordType<InstanceType<T>> | MaybeMissing<Kind>>)`,
and the two loaded arms drop their `& Promise<...>` member.
`PolymorphicHandle` (`:787-789`): lazy arm `(PolyRecord<T> |
Lazy<PolyRecord<T>>) & ServesPhantom<never>`, `PolyLoaded` drops `&
Promise<All>`. `include` (`:848-851`): both overloads return
`Orm.EffectPromise<RecordType<...>, Orm.ReadError, never>`.

`RecordState.lazy` (`:1166`):

```ts
  /** Memoized lazy loads per association then per scope chain: `Effect.cached`
   * effects, so both views share one run per record (effect.md §2). */
  readonly lazy: Map<string, Map<string, Effect.Effect<unknown, Orm.ReadError>>>;
```

- [ ] **Step 4: Runtime in `Record.ts`**

Replace `promiseMethods` (`:1664-1668`) with a memoizer and the handle
builder:

```ts
/** One memoized run shared by both views: `Effect.cached` memoizes the
 * first Exit, in flight included, failures included (what the stored
 * promise did). The one `runSync` in the library: `cached` only builds the
 * memo, it runs nothing. */
const memoized = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.runSync(Effect.cached(effect));

const HANDLE_RESERVED = new Set(["then", "catch", "finally", "pipe", "asEffect"]);
```

`lazyLoad` (`:1945-2030`) returns the memoized effect:

```ts
const lazyLoad = (record, key, association, chain): Effect.Effect<unknown, Orm.ReadError> => {
  const state = stateOf(record);
  const lazy = memoFor(state.lazy, key);
  const chainKey = Scope.chainKey(chain);
  const pending = lazy.get(chainKey);
  if (pending) return pending;
  const effect = memoized(
    Effect.gen(function* () {
      // the existing body, with:
      //   await Reflect_.polymorphicTargets(...) -> yield* Effect.promise(() => ...)
      //   await Association.resolveTarget(...)   -> yield* Effect.promise(() => ...)
      //   await Association.resolveHops(...)     -> yield* Effect.promise(() => ...)
      //   const rows = await Lower.select(state.adapter, {...}) -> const rows = yield* Execute.select(state.adapter, {...})
      //   const records = rows.map(... materialize ...) ->
      //     const records = yield* Failure.decoding(targetMeta.name, () => rows.map((row) => materialize(target, row, state.adapter, {})));
    }),
  );
  lazy.set(chainKey, effect);
  return effect;
};
```

Lazy handles (`manyHandle`'s and `oneHandle`'s unserved branches) become
Proxies over an `EffectPromise` instead of over `{}`:

```ts
  const pending = EffectPromise.make(() => lazyLoad(record, key, association, chain));
  return new Proxy(pending, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && HANDLE_RESERVED.has(prop)) return Reflect.get(target, prop, target);
      if (prop === "query") return handleQuery(record, key, association, chain);
      if (typeof prop === "string" && (AGGREGATE_VERBS as readonly string[]).includes(prop))
        return aggregateCall(record, key, association, chain, prop as AggregateVerb);
      const chained = chainProp(record, key, association, chain, prop);
      if (chained) return chained;
      // Symbols (the Effect type id, Symbol.iterator, the runtime's
      // evaluate key) and anything else reach the EffectPromise itself.
      return Reflect.get(target, prop, target);
    },
  });
```

`Reflect.get(target, prop, target)` (receiver = target, not the proxy) so
`asEffect` reads `this.make` off the real instance. For singular lazy
handles the `query` branch keeps its `association.kind !==
"polymorphicBelongsTo"` guard.

Served branches (`manyHandle` over the records array, `oneHandle` over the
target record) drop the `then/catch/finally` branch entirely; everything
else in their traps stays.

`includeInto` (`:2040-2077`) becomes `Effect.fn("orm.Record.include")` with
the same `await` to `yield*` substitutions (`resolveIncludes` is already an
Effect; `Lower.select` becomes `Execute.select`); the `include` property in
`materialize` (`:1251-1254`) wraps it:
`value: (includes: unknown) => EffectPromise.make(() => includeInto(record, includes))`.

`Define.ts`: add `"pipe"` and `"asEffect"` to `ReservedScopeName`
(`:279-283`) and to `reservedScopeNames` (`:352-360`), with the comment
"the Effect protocol on lazy handles" beside "the thenable protocol".

- [ ] **Step 5: Fix the type tests that named the old shapes**

`grep -n "LoadedMany\|Promise<" tests/types/preloads.test-d.ts tests/types/through.test-d.ts tests/types/opacity.test-d.ts tests/registry/settings/app.ts tests/types/scoped-preloads.test-d.ts tests/types/inverse.test-d.ts tests/types/polymorphic.test-d.ts`
and rewrite each assertion to the new shape: loaded members are
`RecordType<...>[]` (or the record), unloaded members are the union with
`Lazy<...>`. Where a test asserted `toEqualTypeOf<Promise<X>>` on an
unloaded handle, assert `toMatchTypeOf<X | Orm.EffectPromise<X, Orm.ReadError, never>>`.

- [ ] **Step 6: Run everything**

Run: `pnpm typecheck && pnpm test`
Expected: all PASS. Probe (spec §13): if a `tests/types/preloads.test-d.ts`
assignability assertion between two preload states fails, the union is
not distributing over the `Overlay` intersection; fix by applying the union
in `HasManyBranch` after `Overlay` (wrap the whole arm, not the head), and
record the finding in the "As built" section (Task 12).

---

### Task 8: aggregates and `Association.load`

**Files:**
- Modify: `src/model/Record.ts` (`:66-87` Aggregate namespace, `:361-400`
  verb sigs, `:1670-1700` loadedValue/lazyValue, `:1706-1823`
  lazyAggregate/aggregateCall), `src/Model.ts` (`Model.Aggregate`
  forwarding), `src/model/Association.ts` (`load`),
  `tests/types/aggregate-preloads.test-d.ts` and
  `tests/runtime/aggregate-preloads.test.ts` (`.value` sites),
  `docs/implemented/aggregate-preloads.md` (the planned-change note becomes
  the record; do in Task 12)
- Test: `tests/runtime/effect-view.test.ts`, `tests/types/effect.test-d.ts` (extend)

**Interfaces:**
- Produces: served aggregate verbs return the bare value `V`; unserved ones
  return `Lazy<V>`; `Aggregate.Loaded` deleted;
  `Association.load<T, E, R>(value: T | Orm.EffectPromise<T, E, R>): Effect.Effect<T, E, R>`.

- [ ] **Step 1: Write the failing tests**

Runtime:

```ts
import Association from "../../src/model/Association.js";

describe("aggregates and Association.load", () => {
  afterEach(() => Orm.configure({ adapter: undefined }));

  test("a served count is the bare number; a lazy one is an EffectPromise", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const served = (await User.includes({ paymentMethods: Preload.count() }).find(1))!;
    expect(typeof served.paymentMethods.count()).toBe("number");
    const bare = (await User.find(1))!;
    const lazy = bare.paymentMethods.count();
    expect(Effect.isEffect(lazy)).toBe(true);
    expect(await lazy).toBe(served.paymentMethods.count());
  });

  test("Association.load lifts loaded and lazy values alike", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const loaded = (await User.includes({ paymentMethods: {} }).find(1))!;
    const bare = (await User.find(1))!;
    const [a, b, n] = await Effect.runPromise(Effect.gen(function* () {
      const a = yield* Association.load(loaded.paymentMethods);
      const b = yield* Association.load(bare.paymentMethods);
      const n = yield* Association.load(bare.paymentMethods.count());
      return [a.length, b.length, n] as const;
    }));
    expect(a).toBe(b);
    expect(n).toBe(a);
  });
});
```

Types:

```ts
describe("aggregate and load types", () => {
  test("served verbs are bare values, unserved are lazy", async () => {
    const served = (await User.includes({ paymentMethods: Preload.count() }).find(1))!;
    expectTypeOf(served.paymentMethods.count()).toEqualTypeOf<number>();
    const bare = (await User.find(1))!;
    expectTypeOf(bare.paymentMethods.count()).toEqualTypeOf<Orm.EffectPromise<number, Orm.ReadError, never>>();
  });

  test("Association.load yields the value type from either arm", async () => {
    const bare = (await User.find(1))!;
    const program = Effect.gen(function* () {
      return yield* Association.load(bare.paymentMethods);
    });
    expectTypeOf(program).toEqualTypeOf<Effect.Effect<Model.RecordType<PaymentMethod>[], Orm.ReadError, never>>();
  });
});
```

(`import Preload from "../../src/model/Preload.js"; import Association from "../../src/model/Association.js";`)

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run tests/runtime/effect-view.test.ts && pnpm vitest run --typecheck tests/types/effect.test-d.ts`
Expected: FAIL.

- [ ] **Step 3: Implement**

`Record.ts`: delete the `Aggregate` namespace (`:66-87`) and every
`Aggregate.Loaded<V>` in `ServedPickSigs`, `FoldedAggSigs` and `AggApi`
(`:351, 374-381, 389-394`) becomes the bare `V`; every `Promise<V>` in
`LazyAggSigs` and `AggApi.count` becomes `Lazy<V>`. `src/Model.ts`: remove
the `Aggregate` re-export (grep `Aggregate` in `Model.ts`).

Runtime (`:1670-1700`): delete `loadedValue` and `lazyValue`; in
`aggregateCall` (`:1795-1823`) the two served returns become the value
itself (`return served.get(serveKey)` and `return foldAggregate(...)`). The
lazy return is cached per record like loads are ("records always",
effect.md §2): keyed by the serve identity when the target is known
synchronously and the pick is a column (a derived pick has no column
identity, and an in-flight code-split target has no refs to resolve the
pick against), uncached otherwise:

```ts
    const cacheKey =
      target !== undefined && (picked === undefined || picked.prop !== undefined)
        ? aggregateServeKey(agg, picked?.column, chain)
        : undefined;
    const run = () => lazyAggregate(record, key, association, chain, agg, pick, what);
    if (cacheKey === undefined) return EffectPromise.make(() => memoized(run()));
    const cache = memoFor(state.lazyAggregates, key);
    let effect = cache.get(cacheKey);
    if (effect === undefined) {
      effect = memoized(run());
      cache.set(cacheKey, effect);
    }
    return EffectPromise.make(() => effect!);
```

`RecordState` gains `readonly lazyAggregates: Map<string, Map<string,
Effect.Effect<unknown, Orm.ReadError>>>` beside `lazy`, initialized to a
new Map in `materialize`, and a branch refresh (`storePreload` after
`include`) clears both maps' entries for its key, as it clears `chains`.

`lazyAggregate` (`:1706-1777`) becomes an `Effect.fn("orm.Record.aggregate")`
with `await Association.resolveTarget` / `resolveHops` as
`yield* Effect.promise(() => ...)`, `Lower.count`/`Lower.group` as
`yield* Execute.count` / `yield* Execute.group` on `state.adapter`, and the
final `decodeAggregate` wrapped in `Failure.decoding(targetMeta.name, () => ...)`.
`memoized` makes the returned object re-run-free (the cache is per call
object, as `lazyValue`'s `started ??=` was; the record-level map stays for
record loads only).

`Association.ts`, in the namespace:

```ts
import { Effect } from "effect";
import type Orm from "../Orm.js";

  /** Lifts a maybe-loaded association or aggregate value for `yield*`
   * (effect.md §3): a loaded value succeeds, a lazy handle runs. Returns a
   * plain Effect, never an EffectPromise; promise code just awaits. */
  export const load = <T, E = never, R = never>(
    value: T | Orm.EffectPromise<T, E, R>,
  ): Effect.Effect<T, E, R> =>
    Effect.isEffect(value)
      ? (value as Orm.EffectPromise<T, E, R>)
      : Effect.succeed(value as T);
```

Check `Association.ts` does not already value-import `Orm` in a way that
cycles (it imports `effect/Brand` only; a type import of `Orm` is fine).

- [ ] **Step 4: Fix the `.value` sites**

`tests/types/aggregate-preloads.test-d.ts:22, 29, 183, 205, 245, 261, 285`
and `tests/runtime/aggregate-preloads.test.ts:55, 87, 91`: drop `.value`;
the served call is the value. Line 29 (`void bare!.paymentMethods.count().value`
under a `@ts-expect-error`) becomes an assertion that the lazy form is not
a number: `// @ts-expect-error a lazy count is an EffectPromise, not a number` over `const n: number = bare!.paymentMethods.count();`.

- [ ] **Step 5: Run everything**

Run: `pnpm typecheck && pnpm test`
Expected: all PASS.

**Review gate 2.** `/code-review` over the diff since gate 1 (Tasks 6 to 8).

---

### Task 9: transactions over `begin()`

**Files:**
- Modify: `src/Orm.ts` (`transaction`, `guard`), `src/query/Adapter.ts`
  (delete `transaction?`), `src/adapters/kysely.ts:1067-1076`,
  `tests/helpers/FakeAdapter.ts:442-445`, `tests/runtime/routing.test.ts`,
  `tests/integration/kysely.test.ts:376-435, 751, 838, 936, 967`,
  `tests/registry/fixture/app.ts:48-60`
- Test: `tests/runtime/effect-view.test.ts` (extend)

**Interfaces:**
- Consumes: `Adapter.Transaction`, `Adapter.begin`, `Execute.lift`,
  `Orm.Adapter`.
- Produces:
  ```ts
  Orm.transaction<A, E, R>(body: Effect.Effect<A, E, R>): Effect.Effect<A, E | Orm.WriteError, Orm.Adapter | Exclude<R, Orm.Adapter>>
  Orm.transaction<T>(fn: (tx: Orm.DefaultAdapter) => Promise<T>): Orm.EffectPromise<T, Orm.WriteError>
  ```
  The guard's `begin()` joins (returns itself, no-op commit and rollback).

- [ ] **Step 1: Write the failing tests**

```ts
describe("transactions", () => {
  afterEach(() => Orm.configure({ adapter: undefined }));

  test("Effect form: the body sees the transaction adapter; success commits, failure rolls back", async () => {
    const adapter = new FakeAdapter(seed());
    const program = Orm.transaction(Effect.gen(function* () {
      const tx = yield* Orm.Adapter;
      expect(Object.getPrototypeOf(tx)).toBe(adapter);
      return yield* User.count();
    }));
    const n = await Effect.runPromise(program.pipe(Effect.provide(Orm.layer(adapter as Orm.DefaultAdapter))));
    expect(n).toBe(adapter.tables.users!.length);
    expect(adapter.calls.map((c) => c.method)).toContain("commit");
    const failing = Orm.transaction(Effect.fail(new Error("boom")));
    const exit = await Effect.runPromiseExit(failing.pipe(Effect.provide(Orm.layer(adapter as Orm.DefaultAdapter))));
    expect(exit._tag).toBe("Failure");
    expect(adapter.calls.map((c) => c.method)).toContain("rollback");
  });

  test("interruption rolls back", async () => {
    const adapter = new FakeAdapter(seed());
    const slow = Orm.transaction(Effect.sleep("5 seconds"));
    const exit = await Effect.runPromiseExit(
      slow.pipe(Effect.timeout("20 millis"), Effect.provide(Orm.layer(adapter as Orm.DefaultAdapter))),
    );
    expect(exit._tag).toBe("Failure");
    expect(adapter.calls.map((c) => c.method)).toContain("rollback");
  });

  test("a failing commit rejects with the classified failure, after the guard closed", async () => {
    const adapter = new FakeAdapter(seed());
    adapter.failCommit = new Error("could not serialize");
    configureAdapter(adapter);
    const leaked = Orm.transaction(async (tx) => User.on(tx).find(1));
    await expect(leaked).rejects.toMatchObject({ _tag: "QueryFailed" });
  });

  test("nested Orm.transaction joins in the Effect view; tx.transaction joins in the promise view", async () => {
    const adapter = new FakeAdapter(seed());
    const program = Orm.transaction(Effect.gen(function* () {
      const outer = yield* Orm.Adapter;
      const inner = yield* Orm.transaction(Effect.gen(function* () { return yield* Orm.Adapter; }));
      expect(inner).toBe(outer);
    }));
    await Effect.runPromise(program.pipe(Effect.provide(Orm.layer(adapter as Orm.DefaultAdapter))));
    expect(adapter.calls.filter((c) => c.method === "begin")).toHaveLength(1);
    configureAdapter(adapter);
    await Orm.transaction(async (tx) => {
      await tx.transaction!(async (nested) => {
        expect(nested).toBe(tx);
      });
      const joined = await tx.begin!();
      expect(joined.adapter).toBe(tx);
    });
  });

  test("the promise overload keeps its shape and the after-completion refusal", async () => {
    const adapter = new FakeAdapter(seed());
    configureAdapter(adapter);
    const leaked = await Orm.transaction(async (tx) => (await User.on(tx).find(1))!);
    await expect(leaked.profile).rejects.toThrow(/transaction has completed/);
  });
});
```

`FakeAdapter` needs `begin` and a `failCommit` knob (Step 3).

- [ ] **Step 2: Run them to see them fail**

Run: `pnpm vitest run tests/runtime/effect-view.test.ts`
Expected: FAIL.

- [ ] **Step 3: Adapters**

`tests/helpers/FakeAdapter.ts`: add `begin` (the primitive) and derive
`transaction` from it exactly as `Adapter.Base` does (the fake implements
the interface directly, so it carries its own copy of the derivation):

```ts
  /** Set to make the next commit reject (classified by `classifyError`). */
  failCommit: Error | undefined;

  async transaction<T>(fn: (tx: Adapter) => Promise<T>): Promise<T> {
    const tx = await this.begin();
    try {
      const result = await fn(tx.adapter);
      await tx.commit();
      return result;
    } catch (error) {
      await tx.rollback();
      throw error;
    }
  }

  async begin(): Promise<Adapter.Transaction> {
    this.calls.push({ method: "begin", query: null });
    return {
      adapter: this,
      commit: async () => {
        this.calls.push({ method: "commit", query: null });
        if (this.failCommit) {
          const error = this.failCommit;
          this.failCommit = undefined;
          throw error;
        }
      },
      rollback: async () => {
        this.calls.push({ method: "rollback", query: null });
      },
    };
  }
```

and extend the `calls` union with `{ method: "begin" | "commit" | "rollback"; query: null }`.

`src/adapters/kysely.ts:1067-1076`:

```ts
  async begin(): Promise<Adapter.Transaction> {
    // A transaction-scoped adapter joins (the Rails default): same adapter,
    // nothing to commit or roll back of its own.
    if (this.db.isTransaction)
      return { adapter: this, commit: async () => {}, rollback: async () => {} };
    const trx = await this.db.startTransaction().execute();
    // Mounted options ride into the transaction's adapter: a custom
    // condition must compile inside `tx` exactly as outside it.
    return {
      adapter: new KyselyAdapter(trx, this.options),
      commit: () => trx.commit().execute(),
      rollback: () => trx.rollback().execute(),
    };
  }
```

Delete the kysely adapter's own `transaction` method (`:1067-1076`): the
inherited `Adapter.Base.transaction` derives it from `begin`. The
`transaction?` member stays on the interface (Task 4).

- [ ] **Step 4: `Orm.transaction` and the guard**

```ts
import { Effect, Exit } from "effect";
import Execute from "./query/Execute.js";
import EffectPromise from "./query/EffectPromise.js";

  /** Guarded transaction adapters, so a nested `begin` joins instead of
   * opening a second transaction on the same connection. */
  const guardedAdapters = new WeakSet<object>();

  const transactionEffect = <A, E, R>(
    body: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | WriteError, Adapter | Exclude<R, Adapter>> =>
    Effect.gen(function* () {
      const base = yield* Adapter;
      if (!base.begin)
        return yield* Effect.die(
          new Error(
            "The configured adapter does not support transactions (no " +
              "`begin` capability). HTTP-style adapters typically don't; " +
              "run this against a database-backed adapter.",
          ),
        );
      const classify = (error: unknown) => base.classifyError(error) as WriteError;
      const begun = Execute.lift(base.begin() as AdapterContract.Outcome<AdapterContract.Transaction, WriteError>, classify);
      return yield* Effect.acquireUseRelease(
        begun.pipe(
          Effect.map((tx) => {
            const [scoped, done] = guardedAdapters.has(tx.adapter)
              ? [tx.adapter as DefaultAdapter, () => {}]
              : guard(tx.adapter);
            return { tx, scoped, done };
          }),
        ),
        ({ scoped }) => Effect.provideService(body, Adapter, scoped),
        ({ tx, done }, exit) =>
          (Exit.isSuccess(exit)
            ? Execute.lift(tx.commit() as AdapterContract.Outcome<void, WriteError>, classify)
            : Execute.lift(tx.rollback() as AdapterContract.Outcome<void, WriteError>, classify)
          ).pipe(Effect.ensuring(Effect.sync(done))),
      );
    }) as Effect.Effect<A, E | WriteError, Adapter | Exclude<R, Adapter>>;

  export function transaction<A, E, R>(
    body: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | WriteError, Adapter | Exclude<R, Adapter>>;
  export function transaction<T>(
    fn: (tx: DefaultAdapter) => Promise<T>,
  ): EffectPromise<T, WriteError, Adapter>;
  export function transaction(arg: unknown): unknown {
    if (Effect.isEffect(arg)) return transactionEffect(arg as Effect.Effect<unknown, unknown, unknown>);
    const fn = arg as (tx: DefaultAdapter) => Promise<unknown>;
    return EffectPromise.make(() =>
      transactionEffect(Effect.flatMap(Adapter, (tx) => Effect.promise(() => fn(tx)))),
    );
  }
```

The guard: `overrides` gains `begin` (joins) and keeps `transaction`
(joins, as today), so both doors nest inside a transaction in the promise
view:

```ts
      begin: async (): Promise<AdapterContract.Transaction> => {
        check();
        return { adapter: tx, commit: async () => {}, rollback: async () => {} };
      },
      // A nested transaction JOINS the current one (the Rails default): the
      // callback runs against the same guarded adapter and completes only
      // when the OUTER transaction does.
      transaction: async <T>(fn: (nested: AdapterContract) => Promise<T>) => {
        check();
        return fn(tx);
      },
      classifyError: (error: unknown) => inner.classifyError(error),
```

and after `const tx = Object.assign(Object.create(inner), overrides)`, add
`guardedAdapters.add(tx)`. `Effect.promise` treats the promise callback's
rejection as a defect, so a thrown "boom" rolls back and rejects with
"boom" exactly as today.

`Orm.transaction`'s doc comment: the Effect form provides the scoped
adapter as the `Orm.Adapter` service for the body (ambient, fiber-local,
isomorphic); the promise form hands it to the callback for `.on(tx)`.
Delete the "never AsyncLocalStorage" sentence from the module header; keep
"all promise-world scoping is explicit argument passing".

- [ ] **Step 5: Update the existing tests**

The existing promise-world tests keep their shape: `routing.test.ts`'s
"nested transactions join" (`tx.transaction!`) and `kysely.test.ts:414-435`
(`tx.transaction!` through the guard, then `adapter.transaction(async
(outer) => outer.transaction!(...))` through `Adapter.Base`'s derived
form and the kysely `begin` join) pass unchanged. Two edits only:
"demands the capability" in `routing.test.ts:104` asserts
`/no `begin` capability/`, and its `incapable` literal is unchanged
(no `begin`, no `transaction`). `tests/registry/fixture/app.ts:50`'s
`void Orm.transaction(async (tx) => {...})` stays valid (promise overload),
and `tx.transaction` inside it still types, since `KyselyAdapter` inherits
the derived method.

- [ ] **Step 6: Run everything**

Run: `pnpm typecheck && pnpm test`
Expected: all PASS, including the PGlite commit and rollback test (`:376`).

---

### Task 10: the kysely adapter declares `SqlError`

**Files:**
- Create: `src/adapters/kysely-errors.ts`
- Modify: `src/adapters/kysely.ts:416-420` (class header), the temporary
  `classifyError` from Task 4, `tests/helpers/registry.ts` (nothing to
  change; the registration now yields `SqlError`), `tests/types/effect.test-d.ts`
  (the `Orm.Failure` assertion flips to `SqlError.SqlError`)
- Test: `tests/runtime/kysely-errors.test.ts` (new),
  `tests/integration/kysely.test.ts` (extend)

**Interfaces:**
- Produces:
  ```ts
  classifyPostgresError(cause: unknown): SqlError.SqlErrorReason
  classifyMysqlError(cause: unknown): SqlError.SqlErrorReason
  classifySqlError(dialect: Adapter.Dialect, cause: unknown): SqlError.SqlError
  KyselyAdapter<DB, D, Declared> extends Adapter.Base<NativePredicate, NativeExpression, SqlError.SqlError>
  declare readonly [Adapter.failureType]?: SqlError.SqlError
  ```

- [ ] **Step 1: Write the failing unit tests**

```ts
// tests/runtime/kysely-errors.test.ts
import { describe, expect, test } from "vitest";
import { classifyMysqlError, classifyPostgresError, classifySqlError } from "../../src/adapters/kysely-errors.js";

const pg = (code: string, extra: object = {}) => Object.assign(new Error("pg"), { code, ...extra });
const my = (errno: number) => Object.assign(new Error("mysql"), { errno });

describe("postgres classification", () => {
  test.each([
    ["23505", "UniqueViolation"],
    ["23503", "ConstraintError"],
    ["23502", "ConstraintError"],
    ["23514", "ConstraintError"],
    ["40P01", "DeadlockError"],
    ["40001", "SerializationError"],
    ["55P03", "LockTimeoutError"],
    ["57014", "StatementTimeoutError"],
    ["08006", "ConnectionError"],
    ["28P01", "AuthenticationError"],
    ["42501", "AuthorizationError"],
    ["42601", "SqlSyntaxError"],
    ["XX000", "UnknownError"],
  ])("%s -> %s", (code, tag) => {
    expect(classifyPostgresError(pg(code))._tag).toBe(tag);
  });

  test("a unique violation carries the constraint name from either driver field", () => {
    expect((classifyPostgresError(pg("23505", { constraint: "users_pkey" })) as any).constraint).toBe("users_pkey");
    expect((classifyPostgresError(pg("23505", { constraint_name: "users_pkey" })) as any).constraint).toBe("users_pkey");
  });

  test("a non-driver error is UnknownError with the cause", () => {
    const e = new Error("refused");
    const reason = classifyPostgresError(e);
    expect(reason._tag).toBe("UnknownError");
    expect(reason.cause).toBe(e);
  });
});

describe("mysql classification", () => {
  test.each([
    [1062, "UniqueViolation"],
    [1451, "ConstraintError"],
    [1452, "ConstraintError"],
    [1048, "ConstraintError"],
    [3819, "ConstraintError"],
    [1213, "DeadlockError"],
    [1205, "LockTimeoutError"],
    [3024, "StatementTimeoutError"],
    [2002, "ConnectionError"],
    [1045, "AuthenticationError"],
    [1142, "AuthorizationError"],
    [1064, "SqlSyntaxError"],
    [9999, "UnknownError"],
  ])("%d -> %s", (errno, tag) => {
    expect(classifyMysqlError(my(errno))._tag).toBe(tag);
  });
});

describe("classifySqlError", () => {
  test("wraps the reason in SqlError and exposes isRetryable", () => {
    const error = classifySqlError("postgres", pg("40001"));
    expect(error._tag).toBe("SqlError");
    expect(error.reason._tag).toBe("SerializationError");
    expect(error.isRetryable).toBe(true);
    expect(classifySqlError("sqlite", Object.assign(new Error("s"), { code: "SQLITE_CONSTRAINT_UNIQUE" })).reason._tag).toBe("UniqueViolation");
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run tests/runtime/kysely-errors.test.ts`
Expected: FAIL, module not found.

- [ ] **Step 3: Create `src/adapters/kysely-errors.ts`**

```ts
import { SqlError } from "effect/sql";
import type Adapter from "../query/Adapter.js";

// The kysely adapter's failure type is effect/sql's SqlError verbatim
// (effect.md §4): one tagged error with a tagged reason union. Effect
// ships the sqlite classifier; Postgres (SQLSTATE) and MySQL (errno) are
// classified here. Anything unrecognized is UnknownError carrying the
// cause. Refusals never reach this: they are `Adapter.Refusal`, which
// `Execute.lift` turns into a defect before classification.

const stringField = (cause: unknown, ...names: string[]): string | undefined => {
  if (typeof cause !== "object" || cause === null) return undefined;
  for (const name of names) {
    const value = (cause as { [key: string]: unknown })[name];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
};

const messageOf = (cause: unknown): string | undefined =>
  cause instanceof Error ? cause.message : undefined;

export const classifyPostgresError = (cause: unknown): SqlError.SqlErrorReason => {
  const code = stringField(cause, "code");
  const message = messageOf(cause);
  const base = { cause, ...(message === undefined ? {} : { message }) };
  if (code === undefined) return new SqlError.UnknownError(base);
  if (code === "23505")
    return new SqlError.UniqueViolation({
      ...base,
      constraint: stringField(cause, "constraint", "constraint_name") ?? "",
    });
  if (code === "23503" || code === "23502" || code === "23514" || code === "23P01")
    return new SqlError.ConstraintError(base);
  if (code === "40P01") return new SqlError.DeadlockError(base);
  if (code === "40001") return new SqlError.SerializationError(base);
  if (code === "55P03") return new SqlError.LockTimeoutError(base);
  if (code === "57014") return new SqlError.StatementTimeoutError(base);
  if (code.startsWith("08")) return new SqlError.ConnectionError(base);
  if (code.startsWith("28")) return new SqlError.AuthenticationError(base);
  if (code === "42501") return new SqlError.AuthorizationError(base);
  if (code === "42601") return new SqlError.SqlSyntaxError(base);
  return new SqlError.UnknownError(base);
};

const numberField = (cause: unknown, name: string): number | undefined => {
  if (typeof cause !== "object" || cause === null) return undefined;
  const value = (cause as { [key: string]: unknown })[name];
  return typeof value === "number" ? value : undefined;
};

export const classifyMysqlError = (cause: unknown): SqlError.SqlErrorReason => {
  const errno = numberField(cause, "errno");
  const message = messageOf(cause);
  const base = { cause, ...(message === undefined ? {} : { message }) };
  switch (errno) {
    case 1062:
      return new SqlError.UniqueViolation({ ...base, constraint: stringField(cause, "constraint") ?? "" });
    case 1451:
    case 1452:
    case 1048:
    case 3819:
      return new SqlError.ConstraintError(base);
    case 1213:
      return new SqlError.DeadlockError(base);
    case 1205:
      return new SqlError.LockTimeoutError(base);
    case 3024:
      return new SqlError.StatementTimeoutError(base);
    case 2002:
    case 2003:
    case 2006:
    case 2013:
      return new SqlError.ConnectionError(base);
    case 1045:
      return new SqlError.AuthenticationError(base);
    case 1044:
    case 1142:
      return new SqlError.AuthorizationError(base);
    case 1064:
      return new SqlError.SqlSyntaxError(base);
    default:
      return new SqlError.UnknownError(base);
  }
};

export const classifySqlError = (dialect: Adapter.Dialect, cause: unknown): SqlError.SqlError => {
  if (SqlError.isSqlError(cause)) return cause;
  const reason =
    dialect === "postgres"
      ? classifyPostgresError(cause)
      : dialect === "mysql"
        ? classifyMysqlError(cause)
        : SqlError.classifySqliteError(cause);
  return new SqlError.SqlError({ reason });
};
```

If `SqlError.SqlError`'s constructor field is named differently from
`reason` in the generated class (the d.ts shows `reason` in the struct and
`cause` as a getter), use the struct field name; the unit test pins it.

`src/adapters/kysely.ts`:

```ts
import { SqlError } from "effect/sql";
import { classifySqlError } from "./kysely-errors.js";

export class KyselyAdapter<DB = any, D extends Dialect = Dialect, Declared extends KyselyAdapter.Declarations = {}>
  extends Adapter.Base<NativePredicate<any, any>, NativeExpression<any, any>, SqlError.SqlError> {
  /** The declared failure type (effect.md §4): effect/sql's SqlError, with
   * Postgres and MySQL classifiers beside Effect's shipped sqlite one. */
  declare readonly [Adapter.failureType]?: SqlError.SqlError;

  classifyError(error: unknown): SqlError.SqlError {
    return classifySqlError(this.dialect, error);
  }
```

Remove the temporary `QueryFailed` classifier.

- [ ] **Step 4: Integration pins (append to `tests/integration/kysely.test.ts`)**

```ts
  test("driver errors classify into SqlError reasons, catchable by reason", async () => {
    Orm.configure({ adapter });
    // a primary key collision is a unique violation
    await expect(User.where({ id: 1 }).updateAll({ id: 2 })).rejects.toMatchObject({
      _tag: "SqlError",
      reason: { _tag: "UniqueViolation" },
    });
    // deleting a referenced row is a constraint error
    await expect(User.where({ id: 1 }).deleteAll()).rejects.toMatchObject({
      _tag: "SqlError",
      reason: { _tag: "ConstraintError" },
    });
    const caught = await Effect.runPromise(
      User.where({ id: 1 }).updateAll({ id: 2 }).pipe(
        Effect.catchReason("SqlError", "UniqueViolation", (reason) => Effect.succeed(reason.constraint)),
        Effect.provide(Orm.layer(adapter)),
      ),
    );
    expect(caught).toContain("users");
  });
```

(`import { Effect } from "effect";` is needed; the file imports `Schema`
from effect already.) If PGlite's error exposes the constraint under another
field, extend `stringField`'s names in `classifyPostgresError` and keep the
assertion.

- [ ] **Step 5: Flip the type pin and run everything**

In `tests/types/effect.test-d.ts`, the `Orm.Failure` assertion becomes
`expectTypeOf<Orm.Failure>().toEqualTypeOf<SqlError.SqlError>()` with
`import { SqlError } from "effect/sql"`. `tests/registry/unregistered/app.ts`
gains `type _failure = Expect<Equal<Orm.Failure, Orm.QueryFailed>>;`.

Run: `pnpm typecheck && pnpm test`
Expected: all PASS.

---

### Task 11: cancellation and cleanup

**Files:**
- Modify: `src/query/Lower.ts` (delete the five shims),
  `src/model/Relation.ts` / `src/model/Record.ts` (any remaining
  `Lower.select/count/group/update/delete_` call becomes `Execute.*`; after
  Tasks 6 to 8 there should be none: `grep -rn "Lower\.\(select\|count\|group\|update\|delete_\)" src`),
  `src/adapters/kysely.ts` method signatures (accept and ignore `options`)
- Test: `tests/runtime/execute.test.ts` (extend)

**Interfaces:**
- Consumes: `Adapter.Options.signal` reaching `dispatch` (Task 5).

- [ ] **Step 1: Write the failing test**

```ts
describe("cancellation", () => {
  test("interrupting the fiber aborts the signal the adapter received", async () => {
    let received: AbortSignal | undefined;
    const adapter = adapterOf((_query, options) => {
      received = options?.signal;
      return new Promise((resolve) => {
        options?.signal?.addEventListener("abort", () => resolve([]));
      });
    });
    const exit = await Effect.runPromiseExit(Execute.select(adapter, users).pipe(Effect.timeout("20 millis")));
    expect(exit._tag).toBe("Failure");
    expect(received?.aborted).toBe(true);
  });

  test("a plugin sees the same signal on its context", async () => {
    let seen: AbortSignal | undefined;
    const stacked = new FakeAdapter(seed(), {
      plugins: [{ name: "sig", execute: (request, next, context) => { seen = context.signal; return next(request); } }],
    });
    await Effect.runPromise(Execute.select(stacked, users));
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen?.aborted).toBe(false);
  });
});
```

- [ ] **Step 2: Run it to see it fail**

Run: `pnpm vitest run tests/runtime/execute.test.ts`
Expected: the first test FAILS only if `dispatch` does not pass `{ signal }`
(it does from Task 5), so expect PASS for both; if the abort listener never
fires, `Effect.onInterrupt` is not reaching the controller: check that the
`onInterrupt` is attached to the yielded chain effect, inside the gen.

- [ ] **Step 3: Cleanup**

Delete `src/query/Lower.ts` entirely (its last contents were the five
shims; the matcher helpers moved to `Evaluate.ts` in Task 5); confirm no
importer remains with `grep -rn "Lower" src tests`. In `src/adapters/kysely.ts`, the
five methods accept `_options?: Adapter.Options` and ignore it (kysely
has no per-query signal), with a one-line comment saying so. Remove
`resolveAdapter`'s `Orm.adapter()` fallback only where no synchronous
surface needs it (`relation.query`, `filter` and `Model.query` keep it: a
native builder is built synchronously and must resolve the ambient
adapter now).

- [ ] **Step 4: Run everything**

Run: `pnpm typecheck && pnpm lint && pnpm test`
Expected: all PASS.

**Review gate 3.** `/code-review` over the diff since gate 2 (Tasks 9 to 11).

---

### Task 12: docs, records and the final review

**Files:**
- Move: `docs/designing/effect.md` to `docs/implemented/effect.md`
- Modify: `docs/implemented/plugins.md:41-52` (the `execute` contract),
  `docs/designing/eslint-plugin.md:132-138`, `docs/gaps.md:365-385`,
  `docs/README.md:27`, `docs/implemented/aggregate-preloads.md` (the
  planned-change note becomes the record), `src/Orm.ts` `TypeError` comment
  (`Pending<never, ...>` becomes `EffectPromise<never, ...>`),
  `src/model/Record.ts` any comment naming `Yieldable` or `Pending`.

- [ ] **Step 1: Append "As built" to `effect.md` and move it**

Add a final section recording what the build changed against the design:
`Lower.ts` deleted, the matcher helpers living in `Evaluate.ts`; the
adapter contract's two transaction doors (`begin` is what an author
implements, `transaction(fn)` is derived by `Adapter.Base` and is the
user-facing form, both joining on a guarded adapter); `Adapter.Refusal`
as the typed refusal that `lift` turns into a defect, with the sweep of
adapter and plugin throws; the per-record aggregate cache keyed by serve
identity (uncached for derived picks and in-flight code-split targets);
`count` and `exists` typed `Orm.Failure` rather than `ReadError`; the
serves phantom probe result from Task 7; the `Effect.withSpan` placement
around gates and onion. Then
`git mv docs/designing/effect.md docs/implemented/effect.md` and fix the
links in `gaps.md`, `README.md`, `eslint-plugin.md`,
`typed-capabilities.md:169-171`, `json.md:328`, `aggregate-preloads.md`.

- [ ] **Step 2: `plugins.md`**

Rewrite the contract line at `:41` to
`Adapter.Plugin = { name, capabilities?, conditions?, derivations?, execute? }`,
`execute(request, next, context)` where `next(request)` is an
`Orm.EffectPromise` (await it or yield it), `context` carries `adapter`,
`run` (full-stack re-entry, same dual value) and `signal`, and the return
is `Adapter.Outcome` (a promise or an Effect failing with the adapter's
failure type). One paragraph on classification: a rejection from a
promise-style plugin goes through the adapter's `classifyError`; an
Effect-style plugin fails with the typed error directly.

- [ ] **Step 3: `eslint-plugin.md`**

Under the deferred list, add the one rule the laziness change requires:
`@typescript-eslint/no-floating-promises` with `checkThenables: true`, since
a dropped `EffectPromise` is a silent no-op; and mark the
"transaction-scope misuse" entry as resolved by the Effect form.

- [ ] **Step 4: `gaps.md` and `README.md`**

`gaps.md:365-385`: both entries say "built 2026-10-15" with the new doc
path. `README.md:27`: the designing list drops "Effect-first rework" and the
implemented list gains it.

- [ ] **Step 5: Code comments**

`src/Orm.ts` `TypeError` doc: `Pending<never, TypeError<...>>` becomes
`EffectPromise<never, TypeError<...>>`. `grep -rn "Pending\|Yieldable" src`
and fix each hit.

- [ ] **Step 6: Final verification and review**

Run: `pnpm typecheck && pnpm lint && pnpm test`
Expected: all PASS; record the test count in the "As built" section.
Then `/code-review` over the full diff against the branch base, and
`/security-review` is not warranted (no new input boundary). Apply
confirmed findings, re-run the three commands, and stop. The user commits.
