import type Class from "./Class.js";
import * as Record_ from "./Record.js";
import {
  mergeIncludes,
  type AnnotationTree,
  type LinkIncludes,
  type ProjectionPick,
  type WhereRefs,
} from "./Relation.js";
import Scope_ from "./Scope.js";

/**
 * Preload specs as values — its own public namespace, like `Column` and
 * `Association` (used directly, never forwarded through `Model`).
 *
 * `spec` takes one or more trees/specs: one validates it and brands it with
 * its model (so demands derive from the spec alone:
 * `Preload.Resolved<typeof spec>`); more DEEP-MERGE — a caller folds its
 * callees' demands in by REFERENCE, never by knowing their contents:
 * `Preload.spec(User, { paymentMethods: {} }, cardSpec)`. Children of
 * overlapping branches merge, a plain entry absorbs a scoped one (the full
 * set serves every subset), and two scoped entries for one association OR
 * together — the union loads once and serves both components (identical
 * branches dedupe, so diamond composition is free). Merging is monotone, so
 * the result satisfies every component's demand. (The model is an explicit
 * argument, like `Model.scopes(User)` — statics only see the derived class
 * through `this` parameters, which a namespace property cannot carry.)
 */
namespace Preload {
  /** A spec built by `Preload.spec`: the include tree, phantom-branded
   * with its model so `Preload.Resolved<typeof spec>` can derive the demand. */
  export type Spec<M extends Class, I> = Record_.PreloadSpec<M, I>;

  // Left fold of the runtime reduce, so the declared type IS the merge the
  // value performs.
  type MergeAll<Specs extends readonly unknown[]> = Specs extends readonly [
    infer H
  ]
    ? H
    : Specs extends readonly [infer H, infer H2, ...infer T]
    ? MergeAll<[Record_.MergeIncludes<H, H2>, ...T]>
    : {};

  export function spec<
    M extends Class,
    const Specs extends readonly [
      Record_.Includes<InstanceType<M>>,
      ...Record_.Includes<InstanceType<M>>[]
    ]
  >(
    model: M,
    ...specs: {
      [K in keyof Specs]: Specs[K] &
        Record_.Includes<InstanceType<M>> &
        LinkIncludes<InstanceType<M>, Specs[K]>;
    }
  ): Spec<M, MergeAll<Specs>>;
  export function spec(_model: Class, ...specs: unknown[]): any {
    return specs.length === 1
      ? specs[0]
      : specs.reduce((acc, spec) => mergeIncludes(acc, spec), {});
  }

  /** Bundle a function with the preload spec it demands. The record is a
   * plain argument, typed by the spec — `const card = Preload.fn(spec,
   * (user) => ...)` accepts only records whose loadedness serves the
   * spec — and the spec rides on the function as `.preloadSpec`, so
   * callers fold the demand into their own specs by reference
   * (`Preload.spec(User, {...}, card.preloadSpec)`) and load it back
   * with `User.includes(card.preloadSpec)`. Note the value lives BESIDE
   * its class at module level, not as a class member: a member
   * initializer naming its own class is a TS7022 inference cycle (the
   * `Includes<InstanceType<M>>` validation resolves the class's members
   * while they are still being inferred). A deferred, use-site-validated
   * escape was built and REMOVED — not worth the validation loss; see
   * docs/implementation-plan.md. */
  export function fn<
    S extends Spec<Class, unknown>,
    Args extends readonly unknown[],
    R
  >(
    spec: S,
    body: (record: Resolved<S>, ...args: Args) => R
  ): ((record: Resolved<S>, ...args: Args) => R) & {
    readonly preloadSpec: S;
  };
  export function fn(
    spec: unknown,
    body: (...args: never[]) => unknown
  ): any {
    return Object.assign(body, { preloadSpec: spec });
  }

  // ------------------ one target of a polymorphic member -------------------

  /** What `Preload.is(Target, value)` returns, for a demand written as a
   * type: `{ template: Preload.Is<typeof Service, { teacher: {} }> }`. */
  export type Is<M extends Class, V> = Record_.EntryFor<M, V>;

  /** What one target of a polymorphic member loads
   * (polymorphic-narrowing.md): the value of the member in an include
   * tree. `value` is what an include of a plain belongsTo to `model`
   * takes, a child tree or a scope; a target with no entry loads whole.
   *
   * ```ts
   * Bookable.includes({
   *   template: [
   *     Preload.is(BookableTemplate, { classTagLinks: { classTag: {} } }),
   *     Preload.is(Service, Service.scopes.active),
   *   ],
   * });
   * ```
   *
   * Entries merge like every other include value, target by target. Read
   * a target back with `record.template.is(Service)`. */
  // The empty tree is its own overload: `V` is not inferred from `{}` (it
  // falls back to its constraint, which would type every child as maybe
  // loaded). The tree overload is last, so a misspelt child is what the
  // error names.
  export function is<M extends Class>(model: M, value: Record_.WholeLoad): Is<M, {}>;
  export function is<M extends Class, const V extends Record_.ScopedIncludeValue<InstanceType<M>>>(
    model: M,
    value: V,
  ): Is<M, V>;
  export function is<M extends Class, const V extends Record_.Includes<InstanceType<M>>>(
    model: M,
    value: V & Record_.Includes<InstanceType<M>> & LinkIncludes<InstanceType<M>, V> & Record_.PlainTree,
  ): Is<M, V>;
  export function is(model: Class, value: unknown): any {
    const name =
      typeof model === "function" ? (model as { readonly modelName?: unknown }).modelName : undefined;
    if (typeof name !== "string")
      throw new Error(`Preload.is(Target, value): the first argument must be a model class.`);
    if ((typeof value !== "object" && typeof value !== "function") || value === null)
      throw new Error(
        `Preload.is(${name}, value): the value must be an include tree or a scope of ${name}; ` +
          `write Preload.is(${name}, {}) to load it whole.`,
      );
    return { [name]: value, [Record_.entriesKey]: [name] };
  }

  // ----------------------- aggregate demands -----------------------------
  // aggregate-preloads.md. An aggregate demand is a spec VALUE written
  // EXACTLY like its access site: `Preload.aggregate(Post, (p) =>
  // p.published().count())` is read back as
  // `record.posts.published().count()` — a bare `number` when served, the
  // dual value when not (await works either way). The
  // builder's scope calls chain (their (name, args) set IS the serving
  // identity — and a chain cannot spell OR, so the unreachable-demand
  // shape is unwritable); the aggregate verbs terminate; picks are typed
  // against the anchored model (the association key alone cannot type
  // the callback through the include-value union) and resolve to columns
  // at include time — the IR stays plain data. Several demands at once:
  // return an array. Merging accumulates demands beside record branches;
  // identical demands dedupe.

  const AGGREGATE_BUILDER_VERBS = ["count", "sum", "avg", "min", "max", "pluck"];

  const aggregateBuilder = (
    chain: readonly { name: string; args: readonly unknown[] }[],
  ): any =>
    new Proxy(
      {},
      {
        get(_target, prop) {
          if (typeof prop !== "string") return undefined;
          if (AGGREGATE_BUILDER_VERBS.includes(prop))
            return (pick?: unknown, options?: unknown) => ({
              [Record_.aggKey]: [
                {
                  agg: prop,
                  ...(prop === "count" ? {} : { pick }),
                  ...(options === undefined ? {} : { options }),
                  expr: chainExpr(chain),
                },
              ],
            });
          // Anything else chains as a scope call; names validate at
          // include time (scopeCallConditions), like untyped handle
          // chains. Object-protocol names stay object protocol.
          if (prop in Object.prototype) return undefined;
          return (...args: unknown[]) =>
            aggregateBuilder([...chain, { name: prop, args }]);
        },
      },
    );

  const chainExpr = (
    chain: readonly { name: string; args: readonly unknown[] }[],
  ): unknown => {
    const calls = chain.map((call) => ({
      [Scope_.exprBrand]: { kind: "call", name: call.name, args: call.args },
    }));
    if (calls.length === 0) return null;
    if (calls.length === 1) return calls[0];
    return { [Scope_.exprBrand]: { kind: "and", exprs: calls } };
  };

  /** Demand one or more association aggregates, spelled as their access
   * chains: `Preload.aggregate(Post, (p) => p.published().count())`, or
   * `(p) => [p.count(), p.sum((x) => x.score)]` for several. SQL null
   * semantics everywhere: over an empty set `count` is 0 and every other
   * verb null. */
  export function aggregate<
    M extends Class,
    const R extends
      | Record_.SomeAggregateDemand
      | readonly [Record_.SomeAggregateDemand, ...Record_.SomeAggregateDemand[]],
  >(
    model: M,
    build: (p: Record_.AggregateBuilder<M>) => R,
  ): { readonly [Record_.aggKey]: Record_.AggregateDemandEntries<R> };
  export function aggregate(_model: Class, build: (p: any) => any): any {
    const result = build(aggregateBuilder([]));
    const demands: unknown[] = Array.isArray(result) ? result : [result];
    const entries = demands.flatMap((demand) => {
      if (
        demand === null ||
        typeof demand !== "object" ||
        !(Record_.aggKey in demand)
      )
        throw new Error(
          `Preload.aggregate: the builder must return verb results — ` +
            `(p) => p.count(), (p) => p.someScope().sum((x) => x.col), or ` +
            `an array of them. A chain without a verb demands nothing.`,
        );
      return (demand as any)[Record_.aggKey] as unknown[];
    });
    if (entries.length === 0)
      throw new Error(
        `Preload.aggregate: the builder returned no demands — return at ` +
          `least one verb result.`,
      );
    return { [Record_.aggKey]: entries };
  }

  // ----------------------------- annotations -----------------------------
  // annotations.md. A spec stores its pick UNRUN under the annotation slot;
  // resolveAnnotationSpecs runs it at include time against the resolving
  // position's model, so a spec authored at module scope beside its class
  // never reflects a target class eagerly (the Preload.aggregate precedent;
  // lower-scopes refuses mount-time reflection for the same TDZ reason).

  export namespace Annotate {
    /** CLOSED, the Scope.Options precedent: `enumerable` is core's whole
     * vocabulary here. */
    export type Options = { readonly enumerable?: boolean };
  }

  /** Demand computed members beside the records: one callback returning an
   * object, projection's pick surface (own columns, singular-path columns,
   * association aggregates, derivations over any of them). The spec sits
   * anywhere a preload spec does; `SomeModel.annotate(pick)` is sugar for
   * `includes(Preload.annotate(SomeModel, pick))`. */
  export function annotate<M extends Class, R extends ProjectionPick>(
    model: M,
    pick: (refs: WhereRefs<InstanceType<M>>) => R,
    options?: Annotate.Options,
  ): Spec<M, AnnotationTree<R>>;
  export function annotate(_model: Class, pick: (refs: any) => any, options?: Annotate.Options): any {
    return { [Record_.annotationsKey]: [{ pick, options }] };
  }

  // The demand gate shared by both Resolved forms. Scope args in a demand
  // must be literals: a dynamic argument is an independent runtime value
  // on each side, so nothing could be guaranteed loaded — such demands are
  // rejected wholesale rather than accepted vacuously. The record is the
  // accepting form (effect.md §3): a record in any preload state at or
  // above the demand is assignable, so every member the demand does not
  // serve is `V | Lazy<V>` here, where a query result types it precisely.
  type ResolvedRecord<
    M extends Class,
    I
  > = Record_.SpecArgsLiteral<I> extends true
    ? Record_.RecordType<InstanceType<M>, I, {}, "atLeast">
    : {
        "a demand requires literal scope args — a dynamic argument cannot be guaranteed loaded": I;
      };

  /** "A record with at least this preload spec resolved": the same
   * accepting type as `Model.RecordType<Inst, I>`, derived from a
   * `Preload.spec` value so callers compose demands by reference:
   * `Preload.Resolved<typeof spec>`. Demands can also be written by hand
   * in the same tree language as `includes(...)`:
   * `Preload.Resolved<typeof User, { books: {} }>` (which is
   * `Model.RecordType<User, { books: {} }>`). */
  export type Resolved<
    MOrSpec,
    I extends [MOrSpec] extends [Class]
      ? Record_.Includes<InstanceType<Extract<MOrSpec, Class>>>
      : never = never
  > = [I] extends [never]
    ? MOrSpec extends Class
      ? {
          "Resolved needs a spec: Preload.Resolved<typeof User, typeof spec> — or derive both from a Preload.spec(...) value: Preload.Resolved<typeof spec>": MOrSpec;
        }
      : MOrSpec extends { readonly [Record_.specKey]?: infer M }
      ? M extends Class
        ? ResolvedRecord<M, MOrSpec>
        : {
            "this spec names no model — build it with Preload.spec(User, ...), or pass the model explicitly: Preload.Resolved<typeof User, typeof spec>": MOrSpec;
          }
      : never
    : ResolvedRecord<Extract<MOrSpec, Class>, I>;
}

export { Preload };
export default Preload;
