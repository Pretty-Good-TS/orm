import { Schema } from "effect";
import type Class from "./model/Class.js";
import Association from "./model/Association.js";
import type Column from "./model/Column.js";
import * as Define_ from "./model/Define.js";
import type * as Record_ from "./model/Record.js";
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
  /** Type twins of the value combinators, so hand-written `Preloaded` demands
   * can be spelled without a spec constant. */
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

  // ------------------------------- types ---------------------------------

  export type Relation<
    Inst,
    Scopes extends Scope_.AnyScopes,
    I = {},
    N = {},
  > = Relation_.Relation<Inst, Scopes, I, N>;

  export type RecordType<Inst, I = {}> = Record_.RecordType<Inst, I>;

  export type Includes<Inst> = Record_.Includes<Inst>;

  /** "A record of M with this include tree loaded" — the serializer-facing
   * alias. Demands are written in the same tree language as `includes(...)`;
   * the recommended idiom is sharing the spec constant
   * (`Preloaded<typeof User, typeof withBookings>`). Scope args in a demand
   * must be literals: a dynamic argument is an independent runtime value on
   * each side, so nothing could be guaranteed loaded — such demands are
   * rejected wholesale rather than accepted vacuously. */
  export type Preloaded<
    M extends Class,
    I extends Record_.Includes<InstanceType<M>>,
  > = Record_.SpecArgsLiteral<I> extends true
    ? Record_.RecordType<InstanceType<M>, I>
    : {
        "a Preloaded demand requires literal scope args — a dynamic argument cannot be guaranteed loaded": I;
      };

  export type WhereExpr = Relation_.WhereExpr;
  export type Criteria<Inst> = Relation_.Criteria<Inst>;
}

export default Model;
