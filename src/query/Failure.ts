import { Effect, Schema } from "effect";
import * as SchemaIssue from "effect/SchemaIssue";

/**
 * Core's four errors (effect.md §4, writes.md §8): `QueryFailed`,
 * `DecodeFailed`, `ValidationFailed` and `StaleRecord`. Everything else in
 * E is the adapter's own failure type, read through the Registry
 * (`Adapter.FailureOf`). All are Schema classes so they cross the HTTP
 * adapter wire like the IR, and YieldableError, so `yield* new
 * DecodeFailed(...)` fails the effect.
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

  /** A stored polymorphic reference names a type the program does not
   * declare: database drift under a correct program (a target removed
   * while its rows remain, a row written by another program). The cause of
   * a `DecodeFailed` on the parent's model, with the facts a handler or
   * the far side of a wire can act on. */
  class UnknownPolymorphicType_ extends Schema.TaggedError<UnknownPolymorphicType_>()(
    "UnknownPolymorphicType",
    {
      /** The model whose row holds the reference. */
      model: Schema.String,
      /** The association member on that model. */
      key: Schema.String,
      /** The stored type value. */
      type: Schema.String,
      /** The targets the association declares, by model name. */
      declared: Schema.Array(Schema.String),
    },
  ) {
    override get message(): string {
      return (
        `Unknown polymorphic type ${JSON.stringify(this.type)} for ` +
        `${JSON.stringify(this.key)} on ${this.model}; declared targets are ` +
        `[${this.declared.join(", ")}].`
      );
    }
  }

  /** A stored polymorphic reference that cannot name a target at all (a
   * delimited value without its delimiter, json that is not a ref): the
   * other drift case, thrown by `Polymorphic.read` without a model (the
   * matcher and adapters share it) and wrapped into `DecodeFailed` by
   * whoever knows the row's model. */
  class MalformedPolymorphicRef_ extends Schema.TaggedError<MalformedPolymorphicRef_>()(
    "MalformedPolymorphicRef",
    {
      /** The ref column (the type column for the columns layout). */
      column: Schema.String,
      layout: Schema.Literals(["columns", "delimited", "json"]),
      /** The stored value as read. */
      value: Schema.Unknown,
    },
  ) {
    override get message(): string {
      return (
        `Malformed polymorphic reference ${JSON.stringify(this.value)} in column ` +
        `${JSON.stringify(this.column)} (${this.layout} layout).`
      );
    }
  }

  /** A stored polymorphic reference whose id cannot be read as the matched
   * target's id kind under its layout (`Polymorphic.targetId`): the third
   * drift case, wrapped into `DecodeFailed` like `MalformedPolymorphicRef`. */
  class UnreadablePolymorphicId_ extends Schema.TaggedError<UnreadablePolymorphicId_>()(
    "UnreadablePolymorphicId",
    {
      idKind: Schema.Literals(["number", "bigint", "string"]),
      layout: Schema.Literals(["columns", "delimited", "json"]),
      /** The id as stored in the reference. */
      id: Schema.Unknown,
    },
  ) {
    override get message(): string {
      return (
        `Polymorphic reference id ${JSON.stringify(this.id)} cannot be read as a ` +
        `${this.idKind} under the ${this.layout} layout` +
        (this.idKind === "bigint" ? `; a bigint id is written as its decimal string.` : `.`)
      );
    }
  }

  /** A required association member found no row (writes.md §7): a
   * belongsTo or polymorphic reference whose non-null key points at a row
   * that is gone, or a `hasOne.required` with no child. `id` is the key
   * value the lookup used: the foreign key, the polymorphic id, or the
   * owner's own id for a has side. */
  class MissingRequiredAssociation_ extends Schema.TaggedError<MissingRequiredAssociation_>()(
    "MissingRequiredAssociation",
    {
      model: Schema.String,
      /** The association member on the model. */
      key: Schema.String,
      id: Schema.Unknown,
    },
  ) {
    override get message(): string {
      return (
        `Required association "${this.key}" on ${this.model} found no row ` +
        `(key ${JSON.stringify(this.id)}): the member is declared present, ` +
        `and the referenced row is missing.`
      );
    }
  }

  /** A row failed its column Schema on the way in, or holds a polymorphic
   * reference the program cannot resolve (`DecodeFailed.UnknownPolymorphicType`,
   * `DecodeFailed.MalformedPolymorphicRef`, `DecodeFailed.UnreadablePolymorphicId`),
   * or a required association member found no row
   * (`DecodeFailed.MissingRequiredAssociation`); the structured causes. A
   * schema failure is the defect arm. Held in E because the database can
   * drift under a correct program. */
  export class DecodeFailed extends Schema.TaggedError<DecodeFailed>()("DecodeFailed", {
    model: Schema.String,
    cause: Schema.Union([
      UnknownPolymorphicType_,
      MalformedPolymorphicRef_,
      UnreadablePolymorphicId_,
      MissingRequiredAssociation_,
      Schema.Defect(),
    ]),
  }) {
    override get message(): string {
      return `A ${this.model} row failed to decode: ${describe(this.cause)}`;
    }
  }

  /** The structured causes a `DecodeFailed` carries for polymorphic drift,
   * namespaced under the failure they belong to: narrow on `cause._tag`,
   * or `instanceof Failure.DecodeFailed.UnknownPolymorphicType`. Declared
   * above the class (the cause union needs them) and published here (a
   * namespace merges only after its class). */
  export namespace DecodeFailed {
    export const UnknownPolymorphicType = UnknownPolymorphicType_;
    export type UnknownPolymorphicType = UnknownPolymorphicType_;
    export const MalformedPolymorphicRef = MalformedPolymorphicRef_;
    export type MalformedPolymorphicRef = MalformedPolymorphicRef_;
    export const UnreadablePolymorphicId = UnreadablePolymorphicId_;
    export type UnreadablePolymorphicId = UnreadablePolymorphicId_;
    export const MissingRequiredAssociation = MissingRequiredAssociation_;
    export type MissingRequiredAssociation = MissingRequiredAssociation_;
  }

  /** One validation issue: where in the payload, and what was wrong. The
   * Standard Schema shape, so a form layer renders every validation
   * failure in a program the same way. */
  const Issue = Schema.Struct({
    path: Schema.Array(Schema.Union([Schema.String, Schema.Number])),
    message: Schema.String,
  });

  /** A payload failed its column schemas' encode direction at the door,
   * or a model's `validate` hook refused it (writes.md §8). Raised in E
   * by every write verb, bulk included. */
  export class ValidationFailed extends Schema.TaggedError<ValidationFailed>()("ValidationFailed", {
    model: Schema.String,
    issues: Schema.Array(Issue),
  }) {
    override get message(): string {
      return (
        `${this.model} failed validation: ` +
        this.issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`).join("; ")
      );
    }
  }

  /** A `record.update` or `record.delete` whose statement affected no row
   * (the row is gone, or `Column.lockVersion` no longer matches), or a
   * nested `changes` with no referent (`member` names it) or whose
   * polymorphic class differs from the stored type (writes.md §8). */
  export class StaleRecord extends Schema.TaggedError<StaleRecord>()("StaleRecord", {
    model: Schema.String,
    id: Schema.Unknown,
    member: Schema.optional(Schema.String),
  }) {
    override get message(): string {
      return this.member === undefined
        ? `${this.model} ${JSON.stringify(this.id)} is stale: the row is gone, or its lock version changed.`
        : `${this.model} ${JSON.stringify(this.id)}: the association "${this.member}" reaches no row to change.`;
    }
  }

  const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

  /** A `SchemaError`'s issues flattened to the `ValidationFailed` shape,
   * each path prefixed with `under` (the payload key the value sat at). */
  export const issuesOf = (
    error: Schema.SchemaError,
    under: readonly (string | number)[] = [],
  ): readonly { readonly path: readonly (string | number)[]; readonly message: string }[] =>
    formatIssues(error.issue).issues.map((issue) => ({
      path: [...under, ...(issue.path ?? []).map(pathStep)],
      message: issue.message,
    }));
  // A Standard Schema path step is a property key or a `{ key }` segment.
  const pathStep = (step: PropertyKey | { readonly key: PropertyKey }): string | number => {
    const key = typeof step === "object" ? step.key : step;
    return typeof key === "symbol" ? String(key) : key;
  };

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

  /** The failure a decode's throw means: a `DecodeFailed` as thrown, a
   * `SchemaError` or one of the polymorphic drift causes wrapped into
   * `DecodeFailed` naming the stamped model (the given one when nothing
   * stamped it), anything else returned as is (a defect to the caller). */
  export const ofDecode = (model: string, cause: unknown): unknown =>
    cause instanceof DecodeFailed
      ? cause
      : cause instanceof MalformedPolymorphicRef_ ||
          cause instanceof UnreadablePolymorphicId_ ||
          Schema.isSchemaError(cause)
        ? new DecodeFailed({
            model: (cause as { [modelKey]?: string })[modelKey] ?? model,
            cause,
          })
        : cause;

  /** Runs a synchronous decode (`materialize`, a projection entry's codec,
   * a polymorphic ref read) inside an effect: what `ofDecode` makes a
   * `DecodeFailed` fails the effect, any other throw stays a defect. */
  export const decoding = <A>(model: string, thunk: () => A): Effect.Effect<A, DecodeFailed> =>
    Effect.try(thunk).pipe(
      Effect.catch((unknown) => {
        const failure = ofDecode(model, unknown.cause);
        return failure instanceof DecodeFailed ? Effect.fail(failure) : Effect.die(failure);
      }),
    );

  /** The synchronous twin of `decoding`, for a walk that throws rather
   * than yields (an in-memory adapter): the `DecodeFailed` is thrown. */
  export const decodingSync = <A>(model: string, thunk: () => A): A => {
    try {
      return thunk();
    } catch (error) {
      throw ofDecode(model, error);
    }
  };
}

export default Failure;
