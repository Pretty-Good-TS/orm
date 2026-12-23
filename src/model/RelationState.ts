/** The key a relation keeps its built-up state under. Its own module so
 * `Association` can recognise a relation handed to `hasOne` as a target
 * (has-one-relation-target.md) without importing `Relation`, which imports
 * `Association`. */
export const relState: unique symbol = Symbol("orm.relation.state");

// Inside an `.associations` step's field initializers (`Reflect_.inStep`;
// they run for the reflection instance only, never for a record) a model's
// relation-starting statics build nothing. A query written there is a hasOne
// target (`Association.hasOne(Branch.order((b) => b.id), ...)`), and
// building it in the initializer would reflect the target model while the
// declaring model is still collecting its members. So the statics answer
// with a RECORDING: the model and the calls made on it, in order.
// `Association.hasOne` keeps it and replays it into a real relation each
// time the member is used, never during construction.

const recorded = Symbol("orm.relation.recorded");

/** One recorded call: the method name and its arguments. */
export type RecordedCall = readonly [name: string, args: readonly unknown[]];
export type Recording = {
  /** The model class the chain started on. */
  readonly model: unknown;
  /** The calls made so far, in order. */
  readonly calls: readonly RecordedCall[];
  /** Replays the chain into a fresh relation. */
  readonly build: () => unknown;
};

/** A recording of `calls` on `model`; every further method call extends
 * it. `replay` turns a call list into a relation (Define.ts supplies it,
 * since this module cannot import `Relation`). */
export const recordRelation = (
  model: unknown,
  replay: (calls: readonly RecordedCall[]) => unknown,
  calls: readonly RecordedCall[],
): unknown =>
  new Proxy(
    {},
    {
      get: (_target, key) =>
        key === recorded
          ? ({ model, calls, build: () => replay(calls) } satisfies Recording)
          : typeof key === "symbol" || key === "then"
            ? undefined
            : (...args: unknown[]) => recordRelation(model, replay, [...calls, [key, args]]),
    },
  );

export const recordingOf = (value: unknown): Recording | undefined =>
  value !== null && typeof value === "object"
    ? (value as { [recorded]?: Recording })[recorded]
    : undefined;
