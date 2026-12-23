import type Adapter from "./query/Adapter.js";
import type Class from "./model/Class.js";
import * as Define_ from "./model/Define.js";
// A value import (aggKey — the aggregate-demand symbol, for scoped's
// rows-only guard); safe: Record.ts never imports back into Model.ts.
import Payload_ from "./model/Payload.js";
import * as Record_ from "./model/Record.js";
import type * as Relation_ from "./model/Relation.js";
import type * as Serialize_ from "./model/Serialize.js";
import Reflect_ from "./model/Reflect.js";
import Scope_ from "./model/Scope.js";
import * as Self_ from "./model/Self.js";
import Trait_ from "./model/Trait.js";
import Write_ from "./model/Write.js";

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

  /** The model being defined, for column sites that name a model by class
   * thunk when the class is its own target: `Column.foreignKey(Model.self)`, and
   * `Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Model.self, User])`.
   * One token, no per-site sugar. */
  export const self: Self_.Self = Self_.self;

  // ------------------------------- traits --------------------------------

  /** The start of a trait chain (traits.md): a model without a name or a
   * table, its required columns as the one argument, applied to a host
   * by `.with(T)`. `class SoftDelete extends Model.trait({ ... }).scope({ ... }).base() { ... }`. */
  export const trait: typeof Trait_.trait = Trait_.trait;

  /** The traits a model applied, for tooling (`Model.traits(Photo)`);
   * `record instanceof SoftDelete` asks the same table. */
  export const traits = (model: Class): ReadonlySet<Class> => Trait_.applied(model);

  export namespace Trait {
    /** The base of a trait's parameter interface (traits.md "Parameters"):
     * `interface P extends Model.Trait.Params { ... }`, slots reading the
     * host through `Model.Trait.Instance<this["host"]>` and
     * `this["host"]["scopes"]`. */
    export type Params = Trait_.Params;
    /** A slot with a default and the bound its default needs. */
    export type Defaulted<T, N extends Class> = Trait_.Defaulted<T, N>;
    /** A bound as a class type: `Needs<{ title: string }>`,
     * `Needs<{}, { scopes: { published: Scope.Ref<...> } }>`. */
    export type Needs<Inst, Statics = {}> = Trait_.Needs<Inst, Statics>;
    /** The instance of a class type (the host's record so far). */
    export type Instance<C> = Trait_.Instance<C>;
    /** Two bounds merged at the instance level. */
    export type Merge<A, B> = Trait_.Merge<A, B>;
    /** A host of the trait, for a trait static's generic `this`. */
    export type With<T> = Trait_.With<T>;
  }

  // ----------------------------- scopes ----------------------------------

  /** Tag a scope with metadata (and/or a `narrows` contract). A plain
   * function stays valid; tagging changes nothing at the type level. */
  export const scope: typeof Scope_.scope = Scope_.scope;

  /** Enumerate a model's scopes for data-driven tooling:
   * `Model.scopes(User)` → `[{ name, params, meta }, ...]`. */
  export const scopes: typeof Reflect_.scopes = Reflect_.scopes;

  // --------------------------- generation --------------------------------

  /** Tag a `.generate` entry with options (`{ onUpdate: true }`), the
   * `Model.scope` precedent: `position: Model.generate((draft, q) => ...,
   * { onUpdate: true })`. A plain function stays valid (writes.md §5). */
  export const generate: typeof Write_.tagGenerator = Write_.tagGenerator;

  /** Enumerate a model's `.generate` blocks in chain order, for tooling. */
  export const generators: typeof Reflect_.generators = Reflect_.generators;

  /** Reads the brand off a `Target.values(...)` or `Target.changes(...)`
   * object: its kind and class, or undefined for a plain object. */
  export const payloadOf = (
    value: unknown,
  ): { readonly kind: Payload_.PayloadKind; readonly target: Class } | undefined =>
    typeof value === "object" && value !== null
      ? ((value as { [Payload_.payloadMark]?: { kind: Payload_.PayloadKind; target: Class } })[
          Payload_.payloadMark
        ] ?? undefined)
      : undefined;

  // ------------------------------- hooks ---------------------------------

  /** Enumerate the hooks a model declares (writes.md §6), for tooling. */
  export const hooks: typeof Reflect_.hooks = Reflect_.hooks;

  /** Lifts `this` in an instance method to the record type, so
   * `Model.record(this).paymentMethods` reads as a handle rather than the
   * association descriptor (writes.md §6). An identity at runtime; a
   * before-hook's draft is refused at the type level (it has no row). */
  export const record = <T extends object>(self: T & Payload_.NotDraft): RecordType<T> => self as never;

  /** The would-be row a before-hook or `validate` sees as `this`
   * (writes.md §6): the columns (those `create` may leave out possibly
   * undefined), the class's methods, and `patch`. */
  export type Draft<T> = [T] extends [Payload_.WithPhantom] ? Payload_.Draft<T> : never;
  export namespace Draft {
    /** The would-be row's columns alone, as a `.generate` entry sees them
     * (writes.md §5): every column, the ones `create` may leave out
     * possibly `undefined`. A hook's draft is assignable to it, so a
     * function over this type serves generators and hooks alike. */
    export type Columns<T> = Payload_.DraftColumns<T>;
  }
  /** The update-side hooks' context: `tx`, `previous`, and the resolved
   * `changes` (writes.md §6). */
  export type Update<T extends Payload_.WithPhantom> = Payload_.Update<T>;
  export namespace Hook {
    /** Every hook's context: the transaction adapter. */
    export type Context<T> = Payload_.Hook.Context<T>;
    /** `validate`'s context: the update pair, or neither on create. */
    export type Validate<T extends Payload_.WithPhantom> = Payload_.Hook.Validate<T>;
  }
  /** A `.hooks` block typed outside the chain (traits.md "Hooks: a chain
   * step"): `const block: Model.HookBlock<Ticket> = { beforeCreate: (draft) => ... }`. */
  export type HookBlock<T extends Payload_.WithPhantom> = Payload_.HookBlock<T>;

  /** Enumerate a model's columns for data-driven tooling:
   * `Model.columns(User)` → `[{ name, column, kind, nullable, meta }, ...]`
   * — the property name, database column name, and declared Column
   * metadata (`Column.Info`: `nullable: true` for a `Column.Nullable`
   * column, absent otherwise). */
  export const columns: typeof Reflect_.columns = Reflect_.columns;

  /** Attach a nested include tree to a scoped preload branch. RECORD
   * branches only — `Model.scoped(expr, X)` always means rows. An
   * aggregate demand carries its own scope in its chain instead
   * (`Preload.aggregate(Target, (p) => p.someScope().count())`), so
   * nothing scope-shaped in a spec is ambiguous about whether it loads
   * records. */
  // `TI` is the branch's target, inferred from the include site's
  // contextual type through the `ScopedTarget` phantom (never from the
  // arguments); it types the children like `includes` types its tree, so
  // the keys rename and an unknown key is refused here. Standalone (no
  // contextual target) the children are an open object, checked at the
  // include site as before. `NoInfer` keeps an omitted `children` from
  // taking the whole contextual arm as C.
  export function scoped<
    E extends Scope_.AnyExpr,
    const C extends (unknown extends TI ? object : Record_.Includes<TI>) = {},
    TI = unknown,
  >(
    expr: E,
    // The link walk rides here, not the include door's descent: this call
    // owns the children's contextual type (the target is inferred from the
    // include position), and a walk from the door would resolve it first.
    children?: C &
      (unknown extends TI ? object : Record_.Includes<TI> & Relation_.LinkIncludes<TI, C>) & {
        readonly [Record_.aggKey]?: never;
      },
  ): Scope_.Scoped<E, NoInfer<C>> & Scope_.ScopedTarget<TI>;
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
  export function or<Cs extends readonly Relation_.WhereExpr[]>(
    ...conditions: Cs
  ): Relation_.CombinedWhere<Cs>;
  export function or(...parts: readonly any[]): any {
    return Scope_.isExpr(parts[0])
      ? { [Scope_.exprBrand]: { kind: "or", exprs: parts } }
      : { or: parts };
  }

  export function and<
    Es extends readonly [Scope_.AnyExpr, ...Scope_.AnyExpr[]]
  >(...exprs: Es): Scope_.And<Es>;
  export function and<Cs extends readonly Relation_.WhereExpr[]>(
    ...conditions: Cs
  ): Relation_.CombinedWhere<Cs>;
  export function and(...parts: readonly any[]): any {
    return Scope_.isExpr(parts[0])
      ? { [Scope_.exprBrand]: { kind: "and", exprs: parts } }
      : { and: parts };
  }

  export const not = <C extends Relation_.WhereExpr>(
    condition: C,
  ): Relation_.CombinedWhere<readonly [C]> => ({ not: condition } as any);

  // Condition authoring beyond the criteria grammar (native forwarded
  // predicates today; the designed custom-condition door when built) is its
  // OWN public namespace — `import { Condition }` — like Column and
  // Association: used directly, never forwarded from here. See
  // src/model/Condition.ts.

  // ----------------------------- narrowing -------------------------------

  /** Type-aware `instanceof` for polymorphic values: filters a union of
   * record types down to (and away from) the given model's records, both
   * branches. Plain `instanceof` narrows by CLASS DERIVATION, which
   * structural record types fail — it can offer the model's columns on the
   * true branch (a declared `[Symbol.hasInstance]` predicate) but can never
   * shrink the else branch; this guard is the precise form. The predicate
   * names the accepting record form (effect.md §3): a value whose preload
   * state is unknown here may carry loaded members, so the narrowed type
   * must admit both states, and a union of records narrows honestly in
   * both branches. */
  export const is = <T extends Class>(
    record: unknown,
    model: T
  ): record is RecordType<InstanceType<T>> => record instanceof model;

  // ------------------------------- types ---------------------------------

  /** What `lock()` takes on a relation (row-locking.md). */
  export type LockOptions = Relation_.LockOptions;

  export type Relation<
    Inst,
    Scopes extends Scope_.AnyScopes,
    I = {},
    N = {},
    Table extends string = Adapter.UnknownTable,
    /** The model class the relation was built from. A relation that
     * carries it can be the target of `Association.hasOne`
     * (has-one-relation-target.md); every relation a model class builds
     * does. */
    Cls = unknown,
    /** Whether `order` was called on it. */
    Ordered extends boolean = false
  > = Relation_.Relation<Inst, Scopes, I, N, Table, Cls, Ordered>;

  /** A record of the model with at least `I` loaded, narrowed by `N`: the
   * type of a parameter that takes a record in any preload state at or
   * above the demand (effect.md §3). Every member the demand does not
   * serve is `V | Lazy<V>` here (`Association.load` lifts it for
   * `yield*`), so a more-loaded record is assignable by union membership.
   * What a query returns is the exact state, inferred and never spelled
   * by hand: there every unserved member is precisely the dual. */
  export type RecordType<Inst, I = {}, N = {}> = Record_.RecordType<Inst, I, N, "atLeast">;
  export namespace RecordType {
    /** What a query returns: a record with exactly `I` loaded, narrowed by
     * `N`, every other member precisely the dual (`Lazy<V>`), so `yield*`
     * works on it directly. Inferred from every terminal; spelled by hand
     * for a pin, a `satisfies`, or a parameter that wants a fresh result
     * and refuses a more-loaded one (which the plain `RecordType` accepts). */
    export type Strict<Inst, I = {}, N = {}> = Record_.RecordType<Inst, I, N, "exact">;
  }

  /** What `record.toJSON()` returns for a record loaded with `I`: columns
   * with Temporal and bigint values as strings, loaded branches recursed,
   * nothing else. `Model.Serialized<User, { posts: {} }>`. */
  export type Serialized<Inst, I = {}> = Serialize_.Serialized<Inst, I>;

  /** What `create` takes for a model: every column, required unless
   * nullable, database-generated, app-generated, defaulted or the lock
   * version (writes.md §3). */
  export type Values<Inst> = Payload_.Values<Inst>;
  /** What `update` takes for a model: every column optional, except
   * database-generated, immutable and lock-version columns, which are
   * absent (writes.md §3). */
  export type Changes<Inst> = Payload_.Changes<Inst>;

  export type Includes<Inst> = Record_.Includes<Inst>;

  // Preload (specs, fn, aggregate demands, Resolved) is its OWN public
  // namespace — `import { Preload } from "@pretty-good/orm"` — like Column and
  // Association: a definition vocabulary, used directly, never forwarded
  // from here. See src/model/Preload.ts.

  export type WhereExpr = Relation_.WhereExpr;
  export type Criteria<Inst> = Relation_.Criteria<Inst>;
}

export { Model };
export default Model;
