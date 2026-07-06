import { Schema } from "effect";
import type Class from "./model/Class.js";
import Association from "./model/Association.js";
import type Column from "./model/Column.js";
import * as Define_ from "./model/Define.js";
import type * as Record_ from "./model/Record.js";
import { mergeIncludes } from "./model/Relation.js";
import type * as Relation_ from "./model/Relation.js";
import Reflect_ from "./model/Reflect.js";
import Scope_ from "./model/Scope.js";

// The single public namespace; the module split behind it is internal.
// Models are class declarations whose heritage clause carries the fluent
// definition chain (columns, scopes) and whose members carry associations —
// see src/model/Association.ts and docs/inverse-associations.md for why.
namespace Model {
  // ------------------------------ defining -------------------------------
  // Re-exports carry explicit `typeof` annotations so declaration emit names
  // the alias instead of expanding types that reach non-exported internals.

  export const define: typeof Define_.define = Define_.define;

  export const hasMany: typeof Association.hasMany = Association.hasMany;
  export const hasOne: typeof Association.hasOne = Association.hasOne;
  export const belongsTo: typeof Association.belongsTo = Association.belongsTo;

  export type HasMany<
    T extends Class,
    Inv extends PropertyKey = never,
  > = Association.HasMany<T, Inv>;
  export type HasOne<
    T extends Class,
    Inv extends PropertyKey = never,
  > = Association.HasOne<T, Inv>;
  export type BelongsTo<
    T extends Class,
    Inv extends PropertyKey = never,
  > = Association.BelongsTo<T, Inv>;
  /** `Model.belongsTo([() => Post, () => Photo])` — see Association. */
  export type PolymorphicBelongsTo<Ts extends readonly Class[]> =
    Association.PolymorphicBelongsTo<Ts>;
  /** `Model.hasMany(Organization, { through: Membership })` — many-to-many
   * (and AR's `has_many :through`); see Association. */
  export type HasManyThrough<
    T extends Class,
    J extends Class,
  > = Association.HasManyThrough<T, J>;
  export type HasOneThrough<
    T extends Class,
    J extends Class,
  > = Association.HasOneThrough<T, J>;

  // ------------------------------- columns -------------------------------

  export const Number: typeof Schema.Number = Schema.Number;
  export const String: typeof Schema.String = Schema.String;
  export const Boolean: typeof Schema.Boolean = Schema.Boolean;
  export const Date: typeof Schema.Date = Schema.Date;
  /** A literal-union column — the ones criteria equality narrows on. */
  export const Literal = <
    const L extends readonly (string | number | boolean)[],
  >(
    ...literals: L
  ): Schema.Literals<L> => Schema.Literals(literals);
  export const Nullable = <S extends Schema.Top>(schema: S): Schema.NullOr<S> =>
    Schema.NullOr(schema);

  // ----------------------------- scopes ----------------------------------

  /** Tag a scope with metadata (and/or a `narrows` contract). A plain
   * function stays valid; tagging changes nothing at the type level. */
  export const scope: typeof Scope_.scope = Scope_.scope;

  /** Enumerate a model's scopes for data-driven tooling:
   * `Model.scopes(User)` → `[{ name, params, meta }, ...]`. */
  export const scopes: typeof Reflect_.scopes = Reflect_.scopes;

  /** Attach a nested include tree to a scoped preload branch. */
  export const scoped: typeof Scope_.scoped = Scope_.scoped;

  export type Scoped<E extends Scope_.AnyExpr, Children = {}> = Scope_.Scoped<
    E,
    Children
  >;
  /** Type twins of the value combinators, so hand-written `Preload.Resolved`
   * trees can be spelled without a spec constant. */
  export type Or<Es extends readonly Scope_.AnyExpr[]> = Scope_.Or<Es>;
  export type And<Es extends readonly Scope_.AnyExpr[]> = Scope_.And<Es>;

  // --------------------------- combinators -------------------------------

  // The same variadic combinators serve both domains: predicate expressions
  // inside `where`, and scope expressions inside preload specs. Never
  // chainable — the argument list is the explicit group.

  export function or<Es extends readonly [Scope_.AnyExpr, ...Scope_.AnyExpr[]]>(
    ...exprs: Es
  ): Scope_.Or<Es>;
  export function or(
    ...conditions: readonly Relation_.WhereExpr[]
  ): Relation_.WhereExpr;
  export function or(...parts: readonly any[]): any {
    return Scope_.isExpr(parts[0])
      ? { [Scope_.exprBrand]: { kind: "or", exprs: parts } }
      : { or: parts };
  }

  export function and<Es extends readonly [Scope_.AnyExpr, ...Scope_.AnyExpr[]]>(
    ...exprs: Es
  ): Scope_.And<Es>;
  export function and(
    ...conditions: readonly Relation_.WhereExpr[]
  ): Relation_.WhereExpr;
  export function and(...parts: readonly any[]): any {
    return Scope_.isExpr(parts[0])
      ? { [Scope_.exprBrand]: { kind: "and", exprs: parts } }
      : { and: parts };
  }

  export const not = (condition: Relation_.WhereExpr): Relation_.WhereExpr =>
    ({ not: condition }) as any;

  // ----------------------------- narrowing -------------------------------

  /** Type-aware `instanceof` for polymorphic values: filters a union of
   * record types down to (and away from) the given model's records, both
   * branches. Plain `instanceof` narrows by CLASS DERIVATION, which
   * structural record types fail — it can offer the model's columns on the
   * true branch (a declared `[Symbol.hasInstance]` predicate) but can never
   * shrink the else branch; this guard is the precise form. */
  export const is = <T extends Class>(
    record: unknown,
    model: T,
  ): record is Record_.RecordType<InstanceType<T>> => record instanceof model;

  // ------------------------------- types ---------------------------------

  export type Relation<
    Inst,
    Scopes extends Scope_.AnyScopes,
    I = {},
    N = {},
    Table extends string = string,
  > = Relation_.Relation<Inst, Scopes, I, N, Table>;

  export type RecordType<Inst, I = {}> = Record_.RecordType<Inst, I>;

  export type Includes<Inst> = Record_.Includes<Inst>;


  /**
   * Preload specs as values. `spec` takes one or more trees/specs: one
   * validates it and brands it with its model (so demands derive from the
   * spec alone: `Preload.Resolved<typeof spec>`); more DEEP-MERGE — a caller
   * folds its callees' demands in by REFERENCE, never by knowing their
   * contents: `Model.Preload.spec(User, { paymentMethods: {} }, cardSpec)`.
   * Children of overlapping branches merge, a plain entry absorbs a scoped
   * one (the full set serves every subset), and two scoped entries for one
   * association OR together — the union loads once and serves both
   * components (identical branches dedupe, so diamond composition is free).
   * Merging is monotone, so the result satisfies every component's demand.
   * (The model is an explicit argument, like `Model.scopes(User)` — statics
   * only see the derived class through `this` parameters, which a nested
   * namespace property cannot carry.)
   */
  export namespace Preload {
    /** A spec built by `Preload.spec`: the include tree, phantom-branded
     * with its model so `Preload.Resolved<typeof spec>` can derive the demand. */
    export type Spec<M extends Class, I> = Record_.PreloadSpec<M, I>;

    // Left fold of the runtime reduce, so the declared type IS the merge the
    // value performs.
    type MergeAll<Specs extends readonly unknown[]> = Specs extends readonly [
      infer H,
    ]
      ? H
      : Specs extends readonly [infer H, infer H2, ...infer T]
        ? MergeAll<[Record_.MergeIncludes<H, H2>, ...T]>
        : {};

    export function spec<
      M extends Class,
      const Specs extends readonly [
        Record_.Includes<InstanceType<M>>,
        ...Record_.Includes<InstanceType<M>>[],
      ],
    >(
      model: M,
      ...specs: { [K in keyof Specs]: Specs[K] & Record_.Includes<InstanceType<M>> }
    ): Spec<M, MergeAll<Specs>>;
    export function spec(_model: Class, ...specs: unknown[]): any {
      return specs.length === 1
        ? specs[0]
        : specs.reduce((acc, spec) => mergeIncludes(acc, spec), {});
    }

    // The demand gate shared by both Resolved forms. Scope args in a demand
    // must be literals: a dynamic argument is an independent runtime value
    // on each side, so nothing could be guaranteed loaded — such demands are
    // rejected wholesale rather than accepted vacuously.
    type ResolvedRecord<M extends Class, I> =
      Record_.SpecArgsLiteral<I> extends true
        ? Record_.RecordType<InstanceType<M>, I>
        : {
            "a demand requires literal scope args — a dynamic argument cannot be guaranteed loaded": I;
          };

    /** "A record with this preload spec resolved" — the serializer-facing
     * alias (associations are `Promise`s until preloading resolves them; this
     * names the after state, like `Awaited`). The recommended form derives
     * everything from a `Preload.spec` value:
     * `Preload.Resolved<typeof spec>`. Demands can also be written by hand
     * in the same tree language as `includes(...)`:
     * `Preload.Resolved<typeof User, { books: {} }>`. */
    export type Resolved<
      MOrSpec,
      I extends [MOrSpec] extends [Class]
        ? Record_.Includes<InstanceType<Extract<MOrSpec, Class>>>
        : never = never,
    > = [I] extends [never]
      ? MOrSpec extends Class
        ? {
            "Resolved needs a spec: Preload.Resolved<typeof User, typeof spec> — or derive both from a Preload.spec(...) value: Preload.Resolved<typeof spec>": MOrSpec;
          }
        : MOrSpec extends { readonly [Record_.specKey]?: infer M }
          ? M extends Class
            ? ResolvedRecord<M, MOrSpec>
            : {
                "this spec names no model — build it with Model.Preload.spec(User, ...), or pass the model explicitly: Preload.Resolved<typeof User, typeof spec>": MOrSpec;
              }
          : never
      : ResolvedRecord<Extract<MOrSpec, Class>, I>;
  }

  export type WhereExpr = Relation_.WhereExpr;
  export type Criteria<Inst> = Relation_.Criteria<Inst>;
}

export default Model;
