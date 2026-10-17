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

  const describe = (cause: unknown): string =>
    String((cause as { message?: unknown } | null)?.message ?? cause);

  /** The failure type when no adapter is registered, and what an adapter
   * with no finer classification (FakeAdapter, a thin wrapper) classifies
   * into. */
  export class QueryFailed extends Schema.TaggedError<QueryFailed>()("QueryFailed", {
    cause: Schema.Defect(),
  }) {
    override get message(): string {
      return `A query failed: ${describe(this.cause)}`;
    }
  }

  /** A row failed its column Schema on the way in. Held in E because the
   * database can drift under a correct program. */
  export class DecodeFailed extends Schema.TaggedError<DecodeFailed>()("DecodeFailed", {
    model: Schema.String,
    cause: Schema.Defect(),
  }) {
    override get message(): string {
      return `A ${this.model} row failed to decode: ${describe(this.cause)}`;
    }
  }

  /** The model a thrown `SchemaError` belongs to, stamped at the decode
   * site: a root decode recurses into nested include rows of other models,
   * and the failure must name the row that failed, not the root. */
  const modelKey = Symbol("orm.failure.model");

  /** Stamps a decode error with the model whose row was being decoded
   * (`materialize` calls it around the row decode) and returns it. */
  export const fromModel = (error: unknown, model: string): unknown => {
    if (typeof error === "object" && error !== null && !(modelKey in error))
      Object.defineProperty(error, modelKey, { value: model, enumerable: false });
    return error;
  };

  /** Runs a synchronous decode (`materialize`, a projection entry's codec)
   * inside an effect: a `SchemaError` becomes `DecodeFailed` naming the
   * stamped model (the given one when nothing stamped it), any other throw
   * stays a defect. */
  export const decoding = <A>(model: string, thunk: () => A): Effect.Effect<A, DecodeFailed> =>
    Effect.try(thunk).pipe(
      Effect.catch((unknown) =>
        Schema.isSchemaError(unknown.cause)
          ? Effect.fail(
              new DecodeFailed({
                model: (unknown.cause as { [modelKey]?: string })[modelKey] ?? model,
                cause: unknown.cause,
              }),
            )
          : Effect.die(unknown.cause),
      ),
    );
}

export default Failure;
