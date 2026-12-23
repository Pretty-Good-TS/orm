import { Cause, Context, Effect, Exit, Layer, Tracer } from "effect";
import type AdapterContract from "./query/Adapter.js";
import EffectPromise_ from "./query/EffectPromise.js";
import type StreamIterable_ from "./query/StreamIterable.js";
import Execute from "./query/Execute.js";
import Failure from "./query/Failure.js";
import type Matcher from "./query/Matcher.js";

/**
 * The app-level type registry — the same declaration-merging pattern as
 * redux's `DefaultRootState`. Register the concrete adapter type once and
 * everything the library hands back (`Orm.adapter()`, the `tx` in
 * `Orm.transaction`) carries it, no generics threading:
 *
 *     declare module "@pretty-good/orm" {
 *       interface Registry {
 *         adapter: KyselyAdapter<Database>;
 *       }
 *     }
 *
 * Unregistered, everything falls back to the plain `Adapter` interface.
 */
export interface Registry {}

// Library-level configuration and execution scoping. In the promise world
// all scoping is explicit argument passing; in the Effect world the adapter
// rides the fiber's context (isomorphic, unlike AsyncLocalStorage).
// Resolution order for a query's adapter: explicit `.on(adapter)`, then the
// `Orm.Adapter` service, which the promise edge provides from the default
// configured here.
namespace Orm {
  /** The registered default-adapter type ([[Registry]]), or `Adapter` when
   * the app registered none. Registering a non-Adapter is a loud error type
   * rather than a silent fallback. */
  export type DefaultAdapter = Registry extends { adapter: infer A }
    ? // `query` and `filter` are checked to be functions and no further:
      // their signatures name the adapter's tables, and comparing those
      // resolves every model's class when the tables are derived from the
      // models, while this type is read as a class is still being resolved.
      A extends Omit<AdapterContract, "query" | "filter"> & { readonly query?: Function; readonly filter?: Function }
      ? A
      : {
          "the registered adapter type does not implement Adapter": A;
        }
    : AdapterContract;

  /** The adapter as an Effect requirement (effect.md §5). The key's shape is
   * the Registry-resolved type, so a yield site sees the app's concrete
   * adapter; the provide at the edge is checked against the registration. */
  export class Adapter extends Context.Service<Adapter, DefaultAdapter>()("orm/Adapter") {}

  /** Sugar over `Layer.succeed(Orm.Adapter, adapter)`: what an Effect
   * program provides instead of calling `Orm.configure`. */
  export const layer = (adapter: DefaultAdapter): Layer.Layer<Adapter> =>
    Layer.succeed(Adapter, adapter);

  /** The return type of every terminal that answers once (effect.md §2).
   * Build nothing with it; `await` it or `yield*` it. `batches`, which
   * answers in parts, returns a [[StreamIterable]]. */
  export type EffectPromise<A, E, R = Adapter> = EffectPromise_<A, E, R>;

  /** What a terminal that yields its result in parts returns
   * (`relation.batches`, effect.md §14): an Effect `Stream` that is also an
   * `AsyncIterable`. Build nothing with it; run it as a stream or loop
   * over it with `for await`. */
  export type StreamIterable<A, E, R = Adapter> = StreamIterable_<A, E, R>;

  /** Core's two errors (effect.md §4): the failure type when no adapter
   * declares one, and a row failing its column Schema. */
  export const QueryFailed = Failure.QueryFailed;
  export type QueryFailed = Failure.QueryFailed;
  /** The class, its type, and the namespace of structured causes it
   * carries for polymorphic drift (`Orm.DecodeFailed.UnknownPolymorphicType`
   * and siblings, effect.md §4). */
  export import DecodeFailed = Failure.DecodeFailed;

  /** A payload failing its column schemas at the door, or a model's
   * `validate` refusing it (writes.md §8). */
  export const ValidationFailed = Failure.ValidationFailed;
  export type ValidationFailed = Failure.ValidationFailed;
  /** A record write that reached no row: gone, or its lock version moved;
   * a nested `changes` with no referent (writes.md §8). */
  export const StaleRecord = Failure.StaleRecord;
  export type StaleRecord = Failure.StaleRecord;

  /** The registered adapter's failure type (effect.md §4): what every
   * terminal fails with, plus `DecodeFailed` on the decoding reads. */
  export type Failure = AdapterContract.FailureOf<DefaultAdapter>;
  export type ReadError = Failure | DecodeFailed;
  /** Everything core can raise from a write, short of a model's own hooks
   * and generators (writes.md §8). The terminals stay precise by
   * inference; the alias is for hand-written annotations, where wider
   * compiles. */
  export type WriteError = Failure | DecodeFailed | ValidationFailed | StaleRecord;

  /** A type-level refusal, in the ecosystem's shape (Drizzle's
   * `DrizzleTypeError`): a branded object carrying the message, RETURNED
   * by the surface that cannot be offered so the error reads at the point
   * of use, and hover shows the sentence. Under the Effect-first rework
   * the same refusal is the E channel of an
   * `EffectPromise<never, TypeError<...>>` (effect.md "Type-level
   * refusals"). */
  export type TypeError<Message extends string> = {
    readonly "~orm.typeError": Message;
  };

  /** The registered type-affecting settings ([[Registry]] `settings`) — the
   * second use of the declaration-merge pattern after the adapter, and the
   * home for any future setting that loadedness types must see:
   *
   *     declare module "@pretty-good/orm" {
   *       interface Registry { settings: { matcher: { enabled: false } } }
   *     }
   */
  export type Settings = Registry extends { settings: infer S } ? S : {};

  /** Undeclared metadata: any key, `unknown` value — so tooling metadata
   * works before an app declares its shape, just untyped on read. */
  type OpenMeta = { readonly [key: string]: unknown };

  /**
   * The app's declared SCOPE metadata ([[Registry]] `scopeMeta`) — the bag
   * `Model.scope(fn, { meta })` carries and `Model.scopes` reads back. The
   * ORM never interprets a key of it; core's own scope vocabulary is
   * `narrows`, which lives beside `meta`, not in it:
   *
   *     declare module "@pretty-good/orm" {
   *       interface Registry {
   *         scopeMeta: { title?: string; expose?: boolean };
   *       }
   *     }
   *
   * Declared, the definition site is checked (a typo is an unknown key) and
   * reads are typed. Undeclared, the bag is open.
   */
  export type ScopeMeta = Registry extends { scopeMeta: infer M }
    ? M extends object
      ? M
      : { "the registered scope metadata is not an object type": M }
    : OpenMeta;

  /** The app's declared COLUMN metadata ([[Registry]] `columnMeta`) — the bag
   * `Column.meta({ ... })` attaches and `Column.info`/`Model.columns` read
   * back, on the same terms as [[ScopeMeta]]. Core's own column vocabulary
   * (kind, primaryKey, tags) is separate: those are `Column.Info` fields. */
  export type ColumnMeta = Registry extends { columnMeta: infer M }
    ? M extends object
      ? M
      : { "the registered column metadata is not an object type": M }
    : OpenMeta;

  /** Whether DERIVED preload serving is on (`settings.matcher.enabled`,
   * default true): serving a chained subset by matcher-filtering loaded
   * rows in memory. Disabled, only exact-identity and full-set-bare
   * accesses serve — every derived chain types (and runs) as a lazy
   * database query. The gate points are the exact-vs-derived split in
   * Record.ts (`ChainServed`, the serves phantom's exact channel) — the
   * same split the per-scope opacity brand rides. */
  export type MatcherServingEnabled = Settings extends {
    matcher: { enabled: infer E extends boolean };
  }
    ? E
    : true;

  export type Configuration = {
    /** The default adapter. Checked against the registered type ([[Registry]])
     * so a configured adapter that doesn't live up to the registration —
     * which code reading `Orm.adapter()` will assume — fails here, at the
     * one place the promise is made. */
    adapter?: DefaultAdapter;
    /** App-level matcher extension: custom ops / semantics for in-memory
     * condition evaluation. Wins over adapter-shipped semantics. Also home
     * of the `enabled` switch over the matcher's one IMPLICIT use — derived
     * preload serving ("never serve a subset the database didn't literally
     * return"). Loadedness types read the setting from the [[Registry]]
     * `settings` channel, so this field is TYPED as the registered literal:
     * a runtime value contradicting the registration (which would make
     * loadedness types lie in the crash direction) fails to compile here,
     * at the one place the promise is made. Explicit matcher uses —
     * FakeAdapter query evaluation, registered `ops` — are not governed. */
    matcher?: Matcher.Extension & { readonly enabled?: MatcherServingEnabled };
    /** The default delimiter of `Column.PolymorphicRef.delimited(targets)` columns
     * that declare none (built-in ":"). The layout itself is declared by
     * the columns, never configured. */
    polymorphic?: {
      readonly delimiter?: string;
    };
    /** Annotation members' visibility to plain JavaScript (spread, keys,
     * snapshots; annotations.md): the program default, overridden per spec
     * by `Preload.annotate(..., { enumerable })`. Built-in default true. */
    annotations?: {
      readonly enumerable?: boolean;
    };
    /** Services the promise edge provides beside the adapter (a tracer, a
     * logger). Optional, and the one place a promise user touches an Effect
     * type; Effect programs provide their own context instead. */
    context?: Context.Context<any>;
  };

  export const config: Configuration = {};

  export const configure = (options: Configuration): void => {
    Object.assign(config, options);
  };

  /** The promise edge's services: the configured `context`, plus the
   * configured adapter under `Orm.Adapter` when there is one. Nothing is
   * provided when nothing is configured, so an `.on(adapter)` chain runs
   * unconfigured and an unbound terminal dies at consumption with the
   * configure hint (the `executor` helper in Relation.ts). */
  export const edgeContext = (): Context.Context<any> => {
    const base = config.context ?? (Context.empty() as Context.Context<any>);
    return config.adapter === undefined
      ? base
      : Context.add(base, Adapter, config.adapter);
  };

  export const adapter = (): DefaultAdapter => {
    if (!config.adapter)
      throw new Error(
        "No adapter configured. Call Orm.configure({ adapter }) once at " +
          "startup, or bind one explicitly with User.on(adapter).",
      );
    return config.adapter;
  };

  /** The `Orm.Adapter` service read as an Option, so an unconfigured
   * promise-edge run dies with the configure hint instead of Effect's
   * generic missing-service defect (effect.md §5). The requirement still
   * rides R: an Effect program must provide the adapter to run this. */
  export const requireAdapter: Effect.Effect<DefaultAdapter, never, Adapter> = Effect.flatMap(
    Effect.serviceOption(Adapter),
    (option) =>
      option._tag === "Some"
        ? Effect.succeed(option.value)
        : Effect.die(
            new Error(
              "No adapter configured. Call Orm.configure({ adapter }) once at " +
                "startup, provide Orm.layer(adapter) to the effect, or bind " +
                "one explicitly with User.on(adapter).",
            ),
          ),
  );

  /** Guarded transaction adapters, so a nested `begin` joins instead of
   * opening a second transaction on the same connection. */
  const guardedAdapters = new WeakSet<object>();

  /** What a transaction was opened for, when the caller can say: a write
   * names itself and the feature that needs one (`create on User` runs
   * `hooks`), so the refusal below reads as the write's own. */
  export type TransactionNaming = { readonly what: string; readonly why: string };

  /** The one refusal text for an adapter without `begin`, with the
   * write's name and reason in front when the caller gave them. */
  const noTransactions = (naming?: TransactionNaming): Error =>
    new Error(
      naming === undefined
        ? "The configured adapter does not support transactions (no " +
            "`begin` capability). HTTP-style adapters typically don't; " +
            "run this against a database-backed adapter."
        : `${naming.what} runs ${naming.why}, which needs a transaction, and the adapter does not ` +
            "support transactions (no `begin` capability). HTTP-style adapters typically don't; " +
            "use a database-backed adapter, or the single-statement form (no hooks, no nested payload).",
    );

  /** The Effect form (effect.md §7): `acquireUseRelease` over the adapter's
   * `begin`, the body run with the guarded transaction adapter provided as
   * `Orm.Adapter`, commit on success, rollback on failure or interruption,
   * commit errors classified into E like any statement. Nested calls join
   * the current transaction (the body runs against the same guarded
   * adapter and completes when the outer one does). */
  const transactionEffect = <A, E, R>(
    body: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | WriteError, Adapter | Exclude<R, Adapter>> =>
    Effect.flatMap(requireAdapter, (base) => transactionOver(base, () => body)) as Effect.Effect<
      A,
      E | WriteError,
      Adapter | Exclude<R, Adapter>
    >;

  /** The transaction effect over an EXPLICIT adapter (what a write that
   * resolved its adapter runs its statements inside, writes.md §9): join
   * when `base` is a guarded transaction (its `begin` hands itself back),
   * open one through `begin` otherwise, refuse without `begin`. `use`
   * receives the guarded transaction adapter, also provided as
   * `Orm.Adapter` for the body; `naming` puts the write's name and reason
   * in front of the no-`begin` refusal. Package-internal. */
  export const transactionOver = <A, E, R>(
    base: AdapterContract,
    use: (tx: DefaultAdapter) => Effect.Effect<A, E, R>,
    naming?: TransactionNaming,
  ): Effect.Effect<A, E | WriteError, Exclude<R, Adapter>> =>
    Effect.gen(function* () {
      if (!base.begin) return yield* Effect.die(noTransactions(naming));
      const classify = (error: unknown) => base.classifyError(error) as WriteError;
      /** One transaction step: a synchronous throw (a closed guard, a
       * driver's state assertion) is a defect, a rejection is classified. */
      const step = <T>(thunk: () => AdapterContract.Outcome<T>): Effect.Effect<T, WriteError> =>
        Execute.attempt(thunk, classify);
      const { result, queue } = yield* Effect.acquireUseRelease(
        step(() => base.begin!()).pipe(
          Effect.map((tx) => {
            const joined = guardedAdapters.has(tx.adapter);
            const [scoped, done] = joined ? [tx.adapter as DefaultAdapter, () => {}] : guard(tx.adapter);
            // The opener owns the commit queue (traits.md "Hooks", afterCommit):
            // a joined call enqueues onto it and runs nothing itself. A
            // driver transaction the ORM did not open (`begin` answering
            // `joined`, a no-op commit) is a join whose commit the ORM never
            // sees: its queue is marked, and enqueuing on it is refused
            // naming the cure.
            const queue = joined ? undefined : { base, entries: [] as CommitEntry[], blind: tx.joined === true };
            if (queue) commitQueues.set(scoped, queue);
            if (!joined) openedOver.set(scoped, base);
            return { tx, scoped, done, queue };
          }),
        ),
        ({ scoped, queue }) =>
          Effect.provideService(use(scoped), Adapter, scoped).pipe(Effect.map((result) => ({ result, queue }))),
        ({ tx, done, scoped, queue }, exit) =>
          (Exit.isSuccess(exit)
            ? // A failed commit still rolls back (the server already did; the
              // driver releases its connection on the call), then fails with
              // the commit's own classified error.
              step(() => tx.commit()).pipe(
                Effect.catch((error) =>
                  step(() => tx.rollback()).pipe(
                    Effect.ignore,
                    Effect.andThen(Effect.fail(error)),
                  ),
                ),
              )
            : // A rollback failure never masks the error that caused it.
              step(() => tx.rollback()).pipe(Effect.ignore)
          ).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                if (queue) commitQueues.delete(scoped);
                done();
              }),
            ),
          ),
      );
      // After the commit, outside the transaction, in order, each over the
      // adapter the transaction was opened over (provided as the ambient
      // adapter, as the hooks inside the transaction had it). The rows are
      // committed, so every entry runs whatever the earlier ones did; the
      // failures combine into the terminal's failure after the fact.
      if (queue) {
        let failed: Cause.Cause<unknown> | undefined;
        for (const entry of queue.entries) {
          const exit = yield* Effect.exit(Effect.provideService(entry(queue.base), Adapter, queue.base as DefaultAdapter));
          if (Exit.isFailure(exit)) failed = failed === undefined ? exit.cause : Cause.combine(failed, exit.cause);
        }
        if (failed !== undefined) return yield* Effect.failCause(failed);
      }
      return result;
    }) as Effect.Effect<A, E | WriteError, Exclude<R, Adapter>>;

  /** One queued `afterCommit` run: given the adapter the transaction was
   * opened over (usable after the commit), the effect to run. */
  type CommitEntry = (base: AdapterContract) => Effect.Effect<unknown, unknown, unknown>;
  type CommitQueue = { readonly base: AdapterContract; readonly entries: CommitEntry[]; readonly blind: boolean };
  const commitQueues = new WeakMap<object, CommitQueue>();
  /** The adapter each transaction was opened over, kept after it completes:
   * a record of an earlier transaction still names its database. */
  const openedOver = new WeakMap<object, AdapterContract>();
  /** Whether two adapters reach one database as far as core can tell: the
   * same adapter, or transactions opened over it. */
  export const sameSource = (a: AdapterContract, b: AdapterContract): boolean =>
    (openedOver.get(a) ?? a) === (openedOver.get(b) ?? b);

  /** Enqueues an `afterCommit` run on the transaction `tx` belongs to: the
   * queue of the transaction's opener, run after its commit in order and
   * discarded on rollback. A nested join enqueues onto the outermost
   * transaction's queue. `tx` is the guarded transaction adapter a write
   * runs over. An adapter that is not an open transaction is refused, and
   * so is a driver transaction the ORM did not open, whose commit it
   * cannot see. Hook entries (`from` a write) and application entries
   * (`tx.afterCommit`, `Orm.afterCommit`) share the one queue.
   * Package-internal. */
  export const queueAfterCommit = (tx: AdapterContract, run: CommitEntry, from: CommitSource = "write"): void => {
    const queue = commitQueues.get(tx);
    if (queue === undefined) throw outsideTransaction(from);
    if (queue.blind) throw blindAfterCommit(from);
    queue.entries.push(run);
  };
  /** Who queues an entry: a write with `afterCommit` hooks, or one of the
   * two application forms. It only words the refusals. */
  type CommitSource = "write" | "callback" | "effect";
  /** Whether `tx` is a transaction whose commit the ORM never sees (a
   * driver transaction `begin` handed back as `joined`): a write with
   * afterCommit hooks refuses BEFORE its first statement, since such a
   * transaction cannot undo a partial write. */
  export const commitsBlindly = (tx: AdapterContract): boolean => commitQueues.get(tx)?.blind === true;
  export const blindAfterCommit = (from: CommitSource = "write"): Error =>
    new Error(
      from === "write"
        ? "afterCommit hooks run after a commit the ORM performs, and this write runs inside a " +
            "driver transaction the ORM did not open (the adapter's begin handed itself back). Run " +
            "the write inside Orm.transaction, or over an adapter that is not a transaction."
        : "afterCommit runs after a commit the ORM performs, and this call is inside a driver " +
            "transaction the ORM did not open (the adapter's begin handed itself back). Open the " +
            "transaction with Orm.transaction over an adapter that is not itself a transaction.",
    );
  /** The refusal outside an open transaction. The entry never runs
   * immediately. A caller that wants that runs its work directly. */
  const outsideTransaction = (from: CommitSource): Error =>
    new Error(
      "afterCommit needs an open transaction, and there is none here, so no commit would ever " +
        "run the entry. Call it inside Orm.transaction, or " +
        (from === "effect" ? "yield the effect directly." : "call the function directly."),
    );

  /** What a `tx.afterCommit` callback may return: anything, except an
   * Effect that can fail or needs services. Nothing after the commit could
   * type that failure or provide those services, so it is refused here. */
  export type AfterCommitOutcome<T> =
    T extends Effect.Effect<any, infer E, infer R>
      ? [E | R] extends [never]
        ? unknown
        : TypeError<"an Effect returned to tx.afterCommit must handle its own failures and need no services: Effect<A, never, never>">
      : unknown;

  /** The adapter `Orm.transaction` hands its promise callback: the
   * registered adapter over the open transaction, plus the transaction's
   * own verb. Only a transaction adapter carries `afterCommit`. The
   * registered adapter type does not. */
  export type TransactionAdapter = {
    /** Queues `run` to follow the commit of the outermost transaction, in
     * queue order with every `afterCommit` hook entry. A rollback discards
     * it. `run` receives the adapter the transaction was opened over, which
     * is usable after the commit, and may return a plain value, a promise
     * or an Effect that cannot fail. A rejection or a throw in it behaves
     * as it does in an `afterCommit` hook (writes.md §6). Refused once the
     * transaction has completed, and inside a driver transaction the ORM
     * did not open. */
    afterCommit<T>(run: (adapter: DefaultAdapter) => T & AfterCommitOutcome<T>): void;
    /** The nested callback form joins, so its `tx` is this transaction. */
    transaction<T>(fn: (tx: TransactionAdapter) => Promise<T>): Promise<T>;
  } & DefaultAdapter;

  /**
   * The Effect form of `tx.afterCommit`: queues `effect` to follow the
   * commit of the transaction the calling fiber is in (the ambient
   * `Orm.Adapter`), in queue order with the hook entries. A rollback
   * discards it. Like a finalizer, the effect must handle its own
   * failures (`E` is `never`): it runs after the code that queued it has
   * returned, where nothing could catch them.
   *
   * The effect runs with the services it was queued under, with three
   * exceptions. `Orm.Adapter` is the adapter the transaction was opened
   * over, as for a hook's entries. The entry gets a scope of its own,
   * closed when it finishes. Its parent span is the transaction's
   * caller's, since the span it was queued under has ended by then.
   *
   * Outside a transaction it is refused (a defect naming the cure). It
   * never runs the effect immediately. The call is lazy like every
   * terminal: it queues when yielded.
   */
  export const afterCommit = <R>(effect: Effect.Effect<unknown, never, R>): EffectPromise<void, never, R | Adapter> =>
    EffectPromise_.make(
      () =>
        Effect.flatMap(Effect.context<R>(), (context) =>
          Effect.flatMap(Effect.serviceOption(Adapter), (option) =>
            Effect.sync(() => {
              if (option._tag === "None") throw outsideTransaction("effect");
              const queued = Context.omit(Tracer.ParentSpan)(context as Context.Context<any>);
              queueAfterCommit(
                option.value,
                // innermost wins: the entry's own scope, then the opener's
                // adapter, then the queued services
                (base) =>
                  Effect.scoped(effect).pipe(
                    Effect.provideService(Adapter, base as DefaultAdapter),
                    Effect.provideContext(queued),
                  ),
                "effect",
              );
            }),
          ),
        ) as Effect.Effect<void, never, R | Adapter>,
    );

  /**
   * A transaction over the adapter's `begin` capability. The Effect form
   * provides the guarded transaction adapter as the `Orm.Adapter` service
   * for the body (ambient, fiber-local); the promise form hands it to the
   * callback for explicit `.on(tx)` routing. Work that must follow the
   * commit is queued with `tx.afterCommit(fn)` in the promise form and
   * `Orm.afterCommit(effect)` in the Effect form. Records loaded inside capture
   * `tx` as their executor, so lazy loads read consistently within the
   * transaction — and refuse to run after it completes rather than silently
   * escaping it.
   *
   * Both forms are lazy (effect.md §2): nothing begins until the value is
   * awaited or yielded. In the promise form a tagged error the callback
   * rethrows (a failed statement it awaited) stays a typed failure; any
   * other throw is a defect, rejecting unchanged after the rollback.
   */
  export function transaction<A, E, R>(
    body: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | WriteError, Adapter | Exclude<R, Adapter>>;
  export function transaction<T>(
    fn: (tx: TransactionAdapter) => Promise<T>,
  ): EffectPromise<T, ReadError, Adapter>;
  export function transaction(arg: unknown): unknown {
    if (Effect.isEffect(arg))
      return transactionEffect(arg as Effect.Effect<unknown, unknown, unknown>);
    const fn = arg as (tx: TransactionAdapter) => Promise<unknown>;
    return EffectPromise_.make(() =>
      transactionEffect(
        Effect.flatMap(Adapter, (tx) =>
          Effect.tryPromise({ try: () => fn(tx as TransactionAdapter), catch: (error) => error }).pipe(
            Effect.catch((error) =>
              Execute.isFailure(error) ? Effect.fail(error as ReadError) : Effect.die(error),
            ),
          ),
        ),
      ),
    );
  }

  const guard = (inner: AdapterContract): [DefaultAdapter, () => void] => {
    let done = false;
    const check = () => {
      if (done)
        throw new Error(
          "This transaction has completed; a record loaded inside it tried " +
            "to run a query through it (usually a lazy association load). " +
            "Preload what you need inside the transaction, or re-query " +
            "outside it.",
        );
    };
    // The guard PROTOTYPE-DELEGATES to the inner adapter: only the Adapter
    // query surface is wrapped with the completion check; anything else the
    // concrete adapter exposes (a typed `db`, composition helpers like the
    // kysely adapter's `filter`) rides through untouched — which is what lets
    // `tx` honestly carry the registered adapter type. Direct escape hatches
    // (`tx.db.updateTable(...)`) bypass the completion check by construction.
    const overrides: AdapterContract = {
      capabilities: inner.capabilities,
      select: (query, options) => {
        check();
        return inner.select(query, options);
      },
      count: (query, options) => {
        check();
        return inner.count(query, options);
      },
      insert: (query, options) => {
        check();
        return inner.insert(query, options);
      },
      update: (query, options) => {
        check();
        return inner.update(query, options);
      },
      delete: (query, options) => {
        check();
        return inner.delete(query, options);
      },
      ...(inner.group
        ? {
            group: (query: Parameters<NonNullable<AdapterContract["group"]>>[0], options?: AdapterContract.Options) => {
              check();
              return inner.group!(query, options);
            },
          }
        : {}),
      ...(inner.subscribe
        ? {
            subscribe: (query: Parameters<NonNullable<AdapterContract["subscribe"]>>[0], onRows: Parameters<NonNullable<AdapterContract["subscribe"]>>[1]) => {
              check();
              return inner.subscribe!(query, onRows);
            },
          }
        : {}),
      // A nested transaction JOINS the current one (the Rails default), by
      // either door: `begin` hands back the guarded adapter with no-op
      // commit and rollback; the callback form runs against it, needing no
      // adapter capability, never leaking the raw inner adapter, and
      // completing only when the OUTER transaction does.
      // Both check synchronously: a completed transaction is a program bug,
      // a defect, never a rejection for `classifyError` to type.
      begin: (): Promise<AdapterContract.Transaction> => {
        check();
        return Promise.resolve({ adapter: tx, commit: async () => {}, rollback: async () => {} });
      },
      transaction: <T>(fn: (nested: AdapterContract) => Promise<T>) => {
        check();
        return fn(tx);
      },
      classifyError: (error: unknown) => inner.classifyError(error),
    };
    const tx: AdapterContract = Object.assign(Object.create(inner), overrides, {
      // The transaction's own verb (`TransactionAdapter`): no completion
      // check of its own, since a completed transaction has no queue left
      // and the enqueue refuses.
      afterCommit: (run: (adapter: DefaultAdapter) => unknown): void =>
        queueAfterCommit(tx, (base) => Execute.callback(() => run(base as DefaultAdapter)), "callback"),
    });
    // defined, not assigned: the inner adapter may answer with a getter
    Object.defineProperty(tx, "inTransaction", { get: () => !done });
    guardedAdapters.add(tx);
    return [tx as DefaultAdapter, () => (done = true)];
  };
}

export default Orm;
