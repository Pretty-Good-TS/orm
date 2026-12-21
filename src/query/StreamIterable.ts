import { Stream } from "effect";
import Orm from "../Orm.js";

/**
 * The dual value for a result that arrives in parts (effect.md §14, "The
 * dual stream"): one value that is both an Effect `Stream` (it is one:
 * `Stream.isStream` holds, `pipe` and every `Stream` combinator work) and an
 * `AsyncIterable`, so `for await` works with no import. Like an
 * `EffectPromise` it is a lazy description. Nothing runs until the stream
 * is run or the iteration starts, and each consumption runs it again.
 */
type StreamIterable<A, E, R = Orm.Adapter> = Stream.Stream<A, E, R> & AsyncIterable<A>;

namespace StreamIterable {
  /** `build` runs once per consumption. The async-iterable view runs
   * under the promise edge's services (`Orm.edgeContext()`, read when the
   * iteration starts), and a failure rejects `next()` with the squashed
   * cause, as `EffectPromise.run` rejects. Leaving a `for await` early
   * interrupts the stream. */
  export const make = <A, E, R = Orm.Adapter>(build: () => Stream.Stream<A, E, R>): StreamIterable<A, E, R> => {
    const stream = Stream.suspend(build);
    return Object.defineProperty(stream, Symbol.asyncIterator, {
      value: () =>
        Stream.toAsyncIterableWith(stream as Stream.Stream<A, E, any>, Orm.edgeContext())[Symbol.asyncIterator](),
    }) as StreamIterable<A, E, R>;
  };
}

export default StreamIterable;
