import type Class from "./model/Class.js";
import * as Define_ from "./model/Define.js";
// A value import (aggKey — the aggregate-demand symbol, for scoped's
// rows-only guard); safe: Record.ts never imports back into Model.ts.
import * as Record_ from "./model/Record.js";
import { native as native_ } from "./model/Relation.js";
import type * as Relation_ from "./model/Relation.js";
import Reflect_ from "./model/Reflect.js";
import Scope_ from "./model/Scope.js";

// The behavior namespace. Models are class declarations whose heritage
// clause carries the fluent definition chain (columns, scopes) and whose
// members carry associations — see src/model/Association.ts and
// docs/implemented/inverse-associations.md for why. The DEFINITION vocabularies are
// their own public namespaces, used directly rather than forwarded from
// here: `Column` (column schemas + metadata) and `Association`
// (hasMany/hasOne/belongsTo/via + member types).
namespace Model {
  // ------------------------------ defining -------------------------------
  // Re-exports carry explicit `typeof` annotations so declaration emit names
  // the alias instead of expanding types that reach non-exported internals.

  export const define: typeof Define_.define = Define_.define;

  // ----------------------------- scopes ----------------------------------

  /** Tag a scope with metadata (and/or a `narrows` contract). A plain
   * function stays valid; tagging changes nothing at the type level. */
  export const scope: typeof Scope_.scope = Scope_.scope;

  /** Enumerate a model's scopes for data-driven tooling:
   * `Model.scopes(User)` → `[{ name, params, meta }, ...]`. */
  export const scopes: typeof Reflect_.scopes = Reflect_.scopes;

  /** Enumerate a model's columns for data-driven tooling:
   * `Model.columns(User)` → `[{ name, column, meta }, ...]` — the property
   * name, database column name, and declared Column metadata. */
  export const columns: typeof Reflect_.columns = Reflect_.columns;

  /** Attach a nested include tree to a scoped preload branch. RECORD
   * branches only — `Model.scoped(expr, X)` always means rows. An
   * aggregate demand carries its own scope in its chain instead
   * (`Preload.aggregate(Target, (p) => p.someScope().count())`), so
   * nothing scope-shaped in a spec is ambiguous about whether it loads
   * records. */
  export function scoped<E extends Scope_.AnyExpr, const C extends object = {}>(
    expr: E,
    children?: C & { readonly [Record_.aggKey]?: never },
  ): Scope_.Scoped<E, C>;
  export function scoped(expr: any, children?: any): any {
    if (
      children !== null &&
      (typeof children === "object" || typeof children === "function") &&
      Record_.aggKey in children
    )
      throw new Error(
        `Model.scoped scopes RECORD branches — it always means rows. Scope ` +
          `an aggregate demand in its own chain instead: ` +
          `Preload.aggregate(Target, (p) => p.someScope().count()).`,
      );
    return Scope_.scoped(expr, children);
  }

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

  export function and<
    Es extends readonly [Scope_.AnyExpr, ...Scope_.AnyExpr[]]
  >(...exprs: Es): Scope_.And<Es>;
  export function and(
    ...conditions: readonly Relation_.WhereExpr[]
  ): Relation_.WhereExpr;
  export function and(...parts: readonly any[]): any {
    return Scope_.isExpr(parts[0])
      ? { [Scope_.exprBrand]: { kind: "and", exprs: parts } }
      : { and: parts };
  }

  export const not = (condition: Relation_.WhereExpr): Relation_.WhereExpr =>
    ({ not: condition } as any);

  // --------------------------- escape hatch -------------------------------

  /** A forwarded native predicate — a condition written against the
   * REGISTERED adapter's own query builder, riding inside an otherwise
   * portable query: `q.where(Model.native("payment_methods", (eb, sql) =>
   * ...))`. Raw SQL enters through the adapter's surface (the kysely
   * adapter passes its `sql` template tag), never as a core IR kind — so it
   * exists exactly when the adapter provides it. Opaque and non-portable by
   * design; see Relation.native. */
  export const native: typeof native_ = native_;
  export type NativeWhereExpr<T extends string> = Relation_.NativeWhereExpr<T>;

  // ----------------------------- narrowing -------------------------------

  /** Type-aware `instanceof` for polymorphic values: filters a union of
   * record types down to (and away from) the given model's records, both
   * branches. Plain `instanceof` narrows by CLASS DERIVATION, which
   * structural record types fail — it can offer the model's columns on the
   * true branch (a declared `[Symbol.hasInstance]` predicate) but can never
   * shrink the else branch; this guard is the precise form. */
  export const is = <T extends Class>(
    record: unknown,
    model: T
  ): record is Record_.RecordType<InstanceType<T>> => record instanceof model;

  // ------------------------------- types ---------------------------------

  export type Relation<
    Inst,
    Scopes extends Scope_.AnyScopes,
    I = {},
    N = {},
    Table extends string = string
  > = Relation_.Relation<Inst, Scopes, I, N, Table>;

  export type RecordType<Inst, I = {}> = Record_.RecordType<Inst, I>;

  export type Includes<Inst> = Record_.Includes<Inst>;

  /** The aggregate preload vocabulary — namespaced so the name says what
   * it covers: `Model.Aggregate.Loaded` is for AGGREGATE demands (the
   * count/sum/avg/min/max verbs) only; loaded records and collections keep
   * their direct value∩Promise intersections. */
  export namespace Aggregate {
    /** A served aggregate preload: awaiting yields the bare value;
     * `.value` is the sync door, typed exactly when preloaded. */
    export type Loaded<T> = Record_.Aggregate.Loaded<T>;
  }

  // Preload (specs, fn, aggregate demands, Resolved) is its OWN public
  // namespace — `import { Preload } from "@repo/orm"` — like Column and
  // Association: a definition vocabulary, used directly, never forwarded
  // from here. See src/model/Preload.ts.

  export type WhereExpr = Relation_.WhereExpr;
  export type Criteria<Inst> = Relation_.Criteria<Inst>;
}

export { Model };
export default Model;
