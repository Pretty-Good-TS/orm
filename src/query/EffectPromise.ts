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
