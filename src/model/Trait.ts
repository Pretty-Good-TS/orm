import type Adapter from "../query/Adapter.js";
import type Association from "./Association.js";
import type Class from "./Class.js";
import type Column from "./Column.js";
import {
  type BodyInstance,
  type GenerateReturn,
  type Generated,
  type GeneratorsFit,
  type Instance as ChainInstance,
  type ModelStatics,
  type NewMembers,
  type ReservedScopeName,
  type ScopeRefs,
  refusePipedGenerator,
  relationMethods,
  reservedScopeNames,
} from "./Define.js";
import type Orm from "../Orm.js";
import type Payload from "./Payload.js";
import Payload_ from "./Payload.js";
import type * as Record_ from "./Record.js";
import * as Relation_ from "./Relation.js";
import type { FilterRelation } from "./Relation.js";
import Reflect_ from "./Reflect.js";
import Scope from "./Scope.js";
import type Write from "./Write.js";

// Model traits (docs/designing/traits.md): a trait is a model without a
// name or a table, built by the same chain in the same order
// (`columns . params . extends . associations . with . scope . generate .
// hooks . base()`), and applied to a host by copy at `.with` (Define.ts).
// This module holds the chain, its base class, the parameter types, the
// collision and override types, and the runtime metadata the application
// reads.

namespace Trait {
  // ============================ parameters =================================

  /** The base of every parameter interface: one phantom slot, `host`, the
   * model class as the chain holds it at `.with` (its instance is the
   * record so far, its statics the scope refs), which a slot type reads
   * through `Model.Trait.Instance<this["host"]>` or `this["host"]["scopes"]`.
   * Declared `unknown` so `P & { host: H }` instantiates it to `H`. */
  export interface Params {
    readonly host: unknown;
  }

  declare const defaultedKey: unique symbol;
  /** A slot with a default, and what the default needs from the host as a
   * class type (`Needs`): optional at `.with` on a host meeting the bound,
   * required otherwise. The mark is an optional phantom so a plain value
   * of `T` satisfies the slot. */
  export type Defaulted<T, N extends Class> = T & { readonly [defaultedKey]?: N };
  /** A bound as a class type: an instance need and a statics need, read
   * as plain objects; whether a host meets it is construct-signature
   * assignability. The instance need's members enter the key sets by
   * value (a column unless association-branded or a function), so a
   * default typed over the bound reads them by name like any column; the
   * bound is hand-written, never a class, so reading its values is safe. */
  export type Needs<Inst, Statics = {}> = (abstract new () => Inst &
    Record_.Keys<PlainColumnKeys<Inst>, PlainAssociationKeys<Inst>>) &
    Statics;
  type PlainColumnKeys<Inst> = {
    [K in keyof Inst]-?: Inst[K] extends { readonly [Association.brand]: true }
      ? never
      : Inst[K] extends (...args: never[]) => unknown
        ? never
        : K;
  }[keyof Inst];
  type PlainAssociationKeys<Inst> = {
    [K in keyof Inst]-?: Inst[K] extends { readonly [Association.brand]: true; readonly kind: string } ? K : never;
  }[keyof Inst];
  /** The instance of a class type through its construct signature. */
  export type Instance<C> = C extends abstract new (...args: never[]) => infer I ? I : never;
  /** The statics of a class type, `prototype` aside. */
  export type Statics<C> = { readonly [K in keyof C as K extends "prototype" ? never : K]: C[K] };
  /** Two bounds merged at the instance level: intersecting two constructor
   * types is an overload set, and a conditional reads only its last
   * signature. The instances intersect as they are (each carries its own
   * key sets, and the maps merge). */
  export type Merge<A, B> = (abstract new () => Instance<A> & Instance<B>) & Statics<A> & Statics<B>;
  /** The parameters at a host: every slot but `host`, with `this["host"]`
   * instantiated to `H` by indexing `P & { host: H }`. */
  export type At<P, H> = {
    readonly [K in keyof P as K extends "host" ? never : K]: Slot<P, H, K>;
  };
  /** One slot at a host. */
  export type Slot<P, H, K> = (P & { readonly host: H })[K & keyof P];

  /** The bound a slot declares, `never` for a slot without a default. The
   * `unknown` check tells the optional mark from any other type. */
  type BoundOf<V> = NonNullable<V> extends { readonly [defaultedKey]?: infer N }
    ? unknown extends N
      ? never
      : N
    : never;
  type DefaultedKeys<P> = {
    [K in keyof P]-?: K extends "host" ? never : [BoundOf<P[K]>] extends [never] ? never : K;
  }[keyof P];
  /** `.params`' one argument: exactly one function per defaulted slot,
   * typed over the slot's bound merged with the trait's own host. */
  export type Defaults<P, Self> = {
    readonly [K in DefaultedKeys<P>]: (host: Merge<BoundOf<P[K]>, Self>) => Slot<P, Merge<BoundOf<P[K]>, Self>, K>;
  };
  /** The slots a host still owes at `.with`: a slot declared optional
   * never, a defaulted slot whose bound the host meets never, the rest. */
  export type Required<P, H> = {
    [K in keyof P]-?: K extends "host"
      ? never
      : {} extends Pick<P, K>
        ? never
        : [BoundOf<P[K]>] extends [never]
          ? K
          : H extends BoundOf<P[K]>
            ? never
            : K;
  }[keyof P];
  /** `.with`'s second argument: a function of the host class returning the
   * owed slots, the rest optional. */
  // Both halves map over `keyof P` with an `as` filter, never over the
  // computed key unions: the slot keys in the resolver's literal rename
  // with the interface's (homomorphism, the rename gate).
  export type Resolver<P, H> = (host: H) => {
    readonly [K in keyof P as K extends Required<P, H> ? K : never]: Slot<P, H, K>;
  } & {
    readonly [K in keyof P as K extends "host" | Required<P, H> ? never : K]?: Slot<P, H, K>;
  };
  /** A host of the trait, for a trait static's generic `this`
   * (traits.md "Statics"): any class whose instance has the trait's
   * members and whose statics are a model's, the invariant `scopes` refs
   * aside. Over the trait's instance type, as `.extends<T>` is:
   * `static findBySlug<T extends Model.Trait.With<Sluggable>>(this: T, slug: string)`.
   *
   * The query entry points are retyped over the trait's view
   * ([[HostQueries]]): a model's own take their criteria and refs from
   * `InstanceType<This>`, which the body of a generic static cannot
   * resolve (a by-name refs type over a deferred instance has no known
   * keys), so the view fixes the arguments at the trait's instance and
   * keeps the result at the host's. The rest of the statics are typed
   * over no columns and any table: a host's column-shaped statics
   * (`cols`, the `instanceof` predicate) are assignable to the empty
   * shape, and its table-shaped ones (`query`, a relation's `query` and
   * `filter`) to `Adapter.UnknownTable`, at which the native surface is
   * `unknown`. */
  export type With<I> = (abstract new () => I) &
    HostQueries<I> &
    Omit<ModelStatics<string, Adapter.UnknownTable, {}, {}>, "scopes" | keyof HostQueries<any>>;
  /** The query entry points a trait static reaches through a host,
   * arguments at the trait's view and results at the host's record. A
   * refs callback cannot be here: the host's `(refs: WhereRefs<InstanceType<This>>)`
   * and the view's `(refs: WhereRefs<I>)` are unrelatable to the
   * compiler either way (probed 2026-10-28), so `order` and the
   * aggregates stay at the trait's own view (a non-generic static) and
   * the `where` builder form is the one refs door. The criteria doors
   * carry neither the `ValidTags` check nor the criteria narrowing: with
   * a generic criteria parameter, a host's own signature is not
   * assignable to the view's. */
  export interface HostQueries<I> {
    relation<This extends abstract new () => I>(this: This): Relation_.Relation<InstanceType<This>, {}, {}, {}, Adapter.UnknownTable, This>;
    where<This extends abstract new () => I, R extends Relation_.WhereExpr>(
      this: This,
      build: (refs: Relation_.WhereRefs<I>) => R,
    ): Relation_.Relation<InstanceType<This>, {}, {}, Relation_.BuildOpaqueN<R>, Adapter.UnknownTable, This>;
    where<This extends abstract new () => I>(
      this: This,
      criteria: Relation_.Criteria<I>,
    ): Relation_.Relation<InstanceType<This>, {}, {}, {}, Adapter.UnknownTable, This>;
    limit<This extends abstract new () => I>(this: This, count: number): Relation_.Relation<InstanceType<This>, {}, {}, {}, Adapter.UnknownTable, This>;
    lock<This extends abstract new () => I>(this: This, options?: Relation_.LockOptions): Relation_.Relation<InstanceType<This>, {}, {}, {}, Adapter.UnknownTable, This>;
    offset<This extends abstract new () => I>(this: This, count: number): Relation_.Relation<InstanceType<This>, {}, {}, {}, Adapter.UnknownTable, This>;
    find<This extends abstract new () => I, V extends Relation_.IdOf<I>>(
      this: This,
      id: V & Relation_.ValidId<I, V>,
    ): Orm.EffectPromise<Record_.RecordType<InstanceType<This>> | undefined, Orm.ReadError>;
    find<This extends abstract new () => I, V extends Relation_.IdOf<I>>(
      this: This,
      ...ids: readonly (V & Relation_.ValidId<I, V>)[]
    ): Orm.EffectPromise<Record_.RecordType<InstanceType<This>>[], Orm.ReadError>;
    // the narrowing is the host's own signature's at its constraint (its
    // criteria parameter is not inferred across the two signatures):
    // what makes the host's `findBy` assignable here, and nothing narrows
    findBy<This extends abstract new () => I>(
      this: This,
      criteria: Relation_.Criteria<I>,
    ): Orm.EffectPromise<
      | Record_.RecordType<
          InstanceType<This>,
          {},
          Relation_.CriteriaNarrow<InstanceType<This>, Relation_.Criteria<InstanceType<This>>>
        >
      | undefined,
      Orm.ReadError
    >;
    first<This extends abstract new () => I>(this: This): Orm.EffectPromise<Record_.RecordType<InstanceType<This>> | undefined, Orm.ReadError>;
    first<This extends abstract new () => I>(this: This, count: number): Orm.EffectPromise<Record_.RecordType<InstanceType<This>>[], Orm.ReadError>;
    last<This extends abstract new () => I>(this: This): Orm.EffectPromise<Record_.RecordType<InstanceType<This>> | undefined, Orm.ReadError>;
    last<This extends abstract new () => I>(this: This, count: number): Orm.EffectPromise<Record_.RecordType<InstanceType<This>>[], Orm.ReadError>;
    all<This extends abstract new () => I>(this: This): Orm.EffectPromise<Record_.RecordType<InstanceType<This>>[], Orm.ReadError>;
    batches<This extends abstract new () => I>(
      this: This,
      options: { readonly size: number },
    ): Orm.StreamIterable<Record_.RecordType<InstanceType<This>>[], Orm.ReadError>;
  }
  /** Whether a trait class is in a list of applied ones, by identity of
   * the class type (a structural test would take a composing trait for
   * the trait it composes). */
  export type IsApplied<T, Applied extends readonly unknown[]> = Applied extends readonly [infer H, ...infer R]
    ? Same<T, H> extends true
      ? true
      : IsApplied<T, R>
    : false;
  type Same<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;
  /** The parameter interface a trait class carries, `Params` when none. */
  export type ParamsOf<T> = T extends { readonly [traitTypes]?: { readonly params: infer P } } ? P : Params;

  // ============================ the chain ==================================

  /** The trait's instance: its required columns, its members, the
   * required members `.extends` bound, the key sets and the hook phantom
   * (the host's `BodyInstance` over the trait's view). */
  export type TraitInstance<Columns, Members, Abstract> = BodyInstance<Columns, Members> &
    Abstract & { readonly params: unknown };
  /** The trait's own host view, what its defaults and bodies see: its
   * instance (which carries its own key sets) and its scope refs. */
  export type Self<Columns, Members, Abstract, Scopes extends Scope.AnyScopes> = (abstract new () => TraitInstance<
    Columns,
    Members,
    Abstract
  >) & { readonly scopes: ScopeRefs<Column.Props<Columns>, Scopes> };
  /** The parameters as the trait's own bodies read them. */
  export type OwnParams<P, Columns, Members, Abstract, Scopes extends Scope.AnyScopes> = At<
    P,
    Self<Columns, Members, Abstract, Scopes>
  >;

  type NoReservedScopes = { readonly [K in ReservedScopeName | "params"]?: never };
  /** A trait scope body: the filter relation and the parameters. */
  type ScopeDef<Rel, P> = (relation: Rel, params: P) => Scope.BodyReturn | ((...args: never[]) => Scope.BodyReturn);
  type GenerateEntry<C, Draft, Rel, P> = ((draft: Draft, q: Rel, params: P) => GenerateReturn<C>) & {
    readonly [Write.generateOptionsKey]?: Write.GenerateOptions;
  };
  type GenerateBlock<Columns, Members, Scopes extends Scope.AnyScopes, P> = {
    readonly [K in keyof Columns]?: GenerateEntry<
      Columns[K],
      Payload.DraftColumns<ChainInstance<Columns, Members>>,
      Relation_.Relation<ChainInstance<Columns, Members>, Scopes, {}, {}, Adapter.UnknownTable>,
      P
    >;
  };
  type NoExcessKeys<G, Columns> = { readonly [K in Exclude<keyof G, keyof Columns>]: never };

  /** The fixed steps (traits.md "One vocabulary"): `.params`, `.extends`
   * and `.associations`, in that order, each unavailable once a later
   * step ran. `Hooks` and the rest ride through. */
  export type Chain<
    Columns,
    P extends Params,
    Abstract,
    Members,
    Scopes extends Scope.AnyScopes,
    Hooks extends readonly unknown[],
    Declared = Columns,
    Composed extends readonly unknown[] = [],
    Statics = {},
  > = {
    /** Binds the parameter interface and declares the defaults, one per
     * `Defaulted` slot, each typed over the slot's bound merged with the
     * trait's own host. */
    params<P2 extends Params>(
      defaults: Defaults<P2, Self<Columns, {}, Abstract, {}>>,
    ): Omit<Chain<Columns, P2, Abstract, Members, Scopes, Hooks, Declared, Composed, Statics>, "params">;
  } & ExtendsStep<Columns, P, Abstract, Members, Scopes, Hooks, Declared, Composed, Statics>;
  export type ExtendsStep<
    Columns,
    P extends Params,
    Abstract,
    Members,
    Scopes extends Scope.AnyScopes,
    Hooks extends readonly unknown[],
    Declared,
    Composed extends readonly unknown[],
    Statics,
  > = {
    /** Binds the required members, declared once as an abstract class
     * under the trait's namespace and named here as a type (its instance:
     * `.extends<Purchasable.Abstract>()`); type-only, the runtime records
     * nothing. The trait's body calls them typed; a host omitting one is
     * refused at its own declaration. */
    extends<A extends object>(): AssociationsStep<Columns, P, A, Members, Scopes, Hooks, Declared, Composed, Statics>;
  } & AssociationsStep<Columns, P, Abstract, Members, Scopes, Hooks, Declared, Composed, Statics>;
  export type AssociationsStep<
    Columns,
    P extends Params,
    Abstract,
    Members,
    Scopes extends Scope.AnyScopes,
    Hooks extends readonly unknown[],
    Declared,
    Composed extends readonly unknown[],
    Statics,
  > = {
    /** The trait's associations, a class expression over the trait's base
     * (the model step's shape), applied to a host as a layer. */
    associations<M extends Class>(
      factory: (Base: Base<Columns, P, Abstract, Members, Scopes, Hooks, Declared, Composed, Statics>) => M,
    ): AssociationsStep<
      Columns,
      P,
      Abstract,
      Members & NewMembers<M, Columns, Members, Instances<Composed>>,
      Scopes,
      Hooks,
      Declared,
      Composed,
      Statics
    >;
  } & FreeSteps<Columns, P, Abstract, Members, Scopes, Hooks, Declared, Composed, Statics>;
  export type FreeSteps<
    Columns,
    P extends Params,
    Abstract,
    Members,
    Scopes extends Scope.AnyScopes,
    Hooks extends readonly unknown[],
    Declared,
    Composed extends readonly unknown[],
    Statics,
  > = {
    /** Composes another trait (traits.md "Composition"): its requirements,
     * scopes, associations, generators, hooks and members ride along, a
     * host applying this trait applies it once, and this trait's body may
     * `override` its members with the compiler's own check. */
    with<C extends AnyClass>(
      trait: C,
      ...resolver: ResolverArgs<ParamsOf<C>, Self<Columns, Members, Abstract, Scopes>>
    ): FreeSteps<
      Columns & ColumnsOf<C>,
      P,
      Abstract,
      Members,
      Omit<Scopes, keyof ScopesOf<C>> & BoundScopes<ScopesOf<C>>,
      [...Hooks, ...HooksOf<C>],
      Declared & DeclaredOf<C>,
      [...Composed, C, ...ComposedOf<C>],
      Omit<Statics, keyof OwnStatics<C> | keyof StaticsOf<C>> & OwnStatics<C> & StaticsOf<C>
    >;
    /** Scopes, each body taking the parameters second. */
    scope<
      S extends Record<
        string,
        ScopeDef<
          FilterRelation<ChainInstance<Columns, Members, Instances<Composed>> & Abstract, Scopes, {}, Adapter.UnknownTable>,
          OwnParams<P, Columns, Members, Abstract, Scopes>
        >
      >,
    >(
      scopes: S & NoReservedScopes,
    ): FreeSteps<Columns, P, Abstract, Members, Scopes & S, Hooks, Declared, Composed, Statics>;
    /** Generators over the trait's required columns, each entry taking
     * the parameters third. */
    generate<
      G extends GenerateBlock<Columns, Members, Scopes, OwnParams<P, Columns, Members, Abstract, Scopes>> &
        GeneratorsFit<G, Columns>,
    >(
      block: G &
        GenerateBlock<Columns, Members, Scopes, OwnParams<P, Columns, Members, Abstract, Scopes>> &
        NoExcessKeys<G, Columns> &
        NoPipedGenerator<G, Columns>,
    ): FreeSteps<Generated<Columns, G>, P, Abstract, Members, Scopes, Hooks, Declared, Composed, Statics>;
    /** Hook blocks, each function taking the parameters third. */
    hooks<
      B extends Payload.HookBlock<
        BodyInstance<Columns, Members, Instances<Composed>> & Abstract,
        OwnParams<P, Columns, Members, Abstract, Scopes>
      >,
    >(
      block: B &
        Payload.HookBlock<BodyInstance<Columns, Members, Instances<Composed>> & Abstract, OwnParams<P, Columns, Members, Abstract, Scopes>> &
        Payload.NoExcessHooks<B>,
    ): FreeSteps<Columns, P, Abstract, Members, Scopes, [...Hooks, B], Declared, Composed, Statics>;
    base(): Base<Columns, P, Abstract, Members, Scopes, Hooks, Declared, Composed, Statics>;
  };

  // ============================== the base =================================

  declare const traitTypes: unique symbol;
  /** The type-level carrier `.with` reads off a trait class. */
  // A phantom: no constraint on `Scopes`, whose defs take the parameters
  // second and so are not `Scope.AnyDef`s (an `infer` into a constrained
  // slot fails silently, reading `{}`).
  export type Types<
    Columns,
    P extends Params,
    Abstract,
    Members,
    Scopes,
    Hooks,
    Declared = Columns,
    Composed extends readonly unknown[] = [],
    Statics = {},
  > = {
    readonly columns: Columns;
    readonly params: P;
    readonly abstract: Abstract;
    readonly members: Members;
    readonly scopes: Scopes;
    readonly hooks: Hooks;
    readonly declared: Declared;
    readonly composed: Composed;
    readonly statics: Statics;
  };
  export type TypesOf<T> = T extends { readonly [traitTypes]?: infer M } ? NonNullable<M> : never;
  // Per-field readers, since a conditional type cannot be indexed while the
  // trait class is still a type parameter.
  export type ColumnsOf<T> = T extends { readonly [traitTypes]?: Types<infer C, any, any, any, any, any, any, any, any> } ? C : {};
  export type ScopesOf<T> = T extends { readonly [traitTypes]?: Types<any, any, any, any, infer S, any, any, any, any> } ? S : {};
  export type HooksOf<T> = T extends {
    readonly [traitTypes]?: Types<any, any, any, any, any, infer H extends readonly unknown[], any, any, any>;
  }
    ? H
    : [];
  /** The columns as declared (the `columns` static's type). */
  export type DeclaredOf<T> = T extends { readonly [traitTypes]?: Types<any, any, any, any, any, any, infer D, any, any> } ? D : {};
  /** The instances of the traits this trait composed. */
  export type ComposedOf<T> = T extends {
    readonly [traitTypes]?: Types<any, any, any, any, any, any, any, infer C extends readonly unknown[], any>;
  }
    ? C
    : [];
  /** The instances of a list of traits, intersected (never `Instance` of
   * an intersection of constructors, whose last signature would win). */
  export type Instances<Cs extends readonly unknown[]> =
    UnionToIntersection<Instance<Cs[number]>> extends infer I ? ([I] extends [never] ? {} : I) : {};
  type UnionToIntersection<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;
  /** The statics the composed traits contribute. */
  export type StaticsOf<T> = T extends { readonly [traitTypes]?: Types<any, any, any, any, any, any, any, any, infer S> } ? S : {};

  /** What a trait class extends: an abstract constructor of the trait's
   * instance, the model statics typed at the trait's view (`this.where`
   * in a static is a real query over the host at runtime), the columns
   * object for spreading, the scope refs, and `params`. */
  export type Base<
    Columns,
    P extends Params,
    Abstract,
    Members,
    Scopes extends Scope.AnyScopes,
    Hooks extends readonly unknown[],
    Declared = Columns,
    Composed extends readonly unknown[] = [],
    Statics = {},
  > = (abstract new () => BodyInstance<Columns, Members, Instances<Composed>> &
    Abstract & { readonly params: OwnParams<P, Columns, Members, Abstract, Scopes> }) &
    ModelStatics<string, Adapter.UnknownTable, Columns, Scopes> &
    Statics & {
      /** The required columns as declared, without the trait's own
       * generate marks, for `...T.columns` in a host's `define`: the
       * requirement is the column, the generator is the trait's. */
      readonly columns: Declared;
      /** The parameters at the trait's own host, for statics (`super.params`). */
      readonly params: OwnParams<P, Columns, Members, Abstract, Scopes>;
      readonly [traitTypes]?: Types<Columns, P, Abstract, Members, Scopes, Hooks, Declared, Composed, Statics>;
      readonly [meta]: Meta;
    };
  /** Any trait class, for `.with`'s parameter. */
  export type AnyClass = Class & { readonly [meta]: Meta };

  // ============================ application ================================

  /** The value-type rule at `.with` (renamable-references.md): for each
   * required column, present on the host by name, of the same kind, and
   * of the same decoded value with the ownership stamps stripped; a trait
   * column naming `Model.self` matches the host's own id tag. The keys
   * that fail, each with its reason. */
  export type ColumnsMismatch<TraitColumns, HostColumns, Name extends string> = {
    [K in keyof TraitColumns]-?: K extends keyof HostColumns
      ? ColumnAgrees<TraitColumns[K], HostColumns[K], Name> extends true
        ? never
        : `"${K & string}" is declared with a different column: the trait requires ${KindName<TraitColumns[K]>}, the host declares ${KindName<HostColumns[K]>}`
      : `"${K & string}" is required by the trait and the host does not declare it`;
  }[keyof TraitColumns];
  /** A column's kind as a refusal names it, an array's with its element's:
   * two columns are declared alike only when their names are the same. */
  type KindName<C> = C extends Column.Any
    ? Column.KindOf<NonNullable<C["Type"]>> extends infer K
      ? K extends "array"
        ? `an array of ${Column.KindOf<Column.ElementOf<C["Type"]>> & string}`
        : K & string
      : never
    : "a column";
  type ColumnAgrees<T, H, Name extends string> = T extends Column.Any
    ? H extends Column.Any
      ? [KindName<T>] extends [KindName<H>]
        ? [KindName<H>] extends [KindName<T>]
          ? "orm/self" extends Column.BrandKeys<NonNullable<T["Type"]>>
            ? `${Name}.id` extends Column.TagOf<NonNullable<H["Type"]>>
              ? true
              : false
            : [Column.Untagged<T["Type"]>] extends [Column.Untagged<H["Type"]>]
              ? [Column.Untagged<H["Type"]>] extends [Column.Untagged<T["Type"]>]
                ? true
                : false
              : false
          : false
        : false
      : false
    : false;

  /** The trait's scopes as the host's accumulator holds them: the
   * parameters bound away, the definition options kept. */
  export type BoundScopes<S> = {
    [K in keyof S]: (S[K] extends (q: infer Q, params: never) => infer R ? (q: Q) => R : never) &
      (S[K] extends { readonly [Scope.optionsKey]: infer O } ? { readonly [Scope.optionsKey]: O } : {});
  };
  /** The host's columns with the trait's own generate marks carried over;
   * the columns as they were when the trait generates nothing. */
  export type WithGenerated<HostColumns, T> = [OwnGeneratedKeys<T>] extends [never]
    ? HostColumns
    : Marked<HostColumns, ColumnsOf<T>, OwnGeneratedKeys<T>>;
  // The brand readers take a column's VALUE type (`C["Type"]`), as the
  // payload types read them off an instance.
  type ValueOf<C> = C extends Column.Any ? C["Type"] : never;
  /** The columns the trait's own `.generate` steps fill
   * (`Column.IsGenerateBlock`). A generator piped on a required column
   * (`Column.generate`) is stored on the column schema, so spreading
   * `...T.columns` copies it into the host's column; it is not one of the
   * trait's generators. Counted as one, the trait collided with the
   * host's copy of its own column. */
  export type OwnGeneratedKeys<T> = BlockGeneratedKeys<ColumnsOf<T>>;
  type BlockGeneratedKeys<Columns> = {
    [K in keyof Columns]-?: Column.IsGenerateBlock<ValueOf<Columns[K]>> extends true ? K : never;
  }[keyof Columns];
  type Marked<HostColumns, TraitColumns, Own> = {
    [K in keyof HostColumns]: K extends keyof TraitColumns
      ? K extends Own
        ? HostColumns[K] extends Column.Any
          ? Column.Marked<
              Column.Generate<
                HostColumns[K],
                Column.GeneratorOf<ValueOf<TraitColumns[K]>>["e"],
                Column.GeneratorOf<ValueOf<TraitColumns[K]>>["r"],
                Column.IsRowUpdateGenerated<ValueOf<TraitColumns[K]>>
              >,
              "orm/generateBlock"
            >
          : HostColumns[K]
        : HostColumns[K]
      : HostColumns[K];
  };
  /** The statics a trait's body declared, which copy onto the host: the
   * trait class's statics less the base's. */
  // The trait's scope statics (typed at the trait's view) are not its own:
  // the host rebuilds them from its own `Scopes`, and a copy would ride
  // along as a later overload (`ReturnType` reads the last one).
  export type OwnStatics<T> = {
    readonly [K in keyof T as K extends BaseStaticKeys | keyof ScopesOf<T> ? never : K]: T[K];
  };
  // `Abstract` is the namespace member a requirement is declared in
  // (`Purchasable.Abstract`), merged onto the class as a static: never a
  // body static, never copied, never a collision.
  type BaseStaticKeys =
    | keyof ModelStatics<string, string, {}, {}>
    | "columns"
    | "params"
    | "prototype"
    | "Abstract"
    | typeof traitTypes
    | typeof meta;
  /** The members `.extends` bound, by name (`never` when none). */
  export type AbstractOf<T> = T extends { readonly [traitTypes]?: Types<any, any, infer A, any, any, any, any, any, any> } ? A : {};
  /** The keys a trait's body contributes to a host's instance: its instance
   * keys less its required columns, the base's members and the keys it
   * requires rather than provides. */
  // `Instance<T>`, never `InstanceType<T & Class>`: an intersection of
  // constructor types is an overload set whose last signature wins.
  export type BodyKeys<T> = Exclude<
    keyof Instance<T>,
    keyof ColumnsOf<T> | keyof AbstractOf<T> | keyof Instances<ComposedOf<T>> | BaseInstanceKeys
  >;
  type BaseInstanceKeys = typeof Payload_.hookTypesKey | typeof Record_.keysKey | typeof Record_.hooksKey | "params" | "toJSON";
  /** The columns a `.generate` step already fills. A later generator for
   * one of them is refused unless marked as an override (user ruling
   * 2026-10-27). */
  export type GeneratedColumns<Columns> = BlockGeneratedKeys<Columns>;
  /** The columns with a generator piped on the column itself
   * (`Column.generate`). A column's generator is declared in one place
   * (user ruling 2026-12-22, writes.md §5), so a `.generate` entry for
   * one of these is refused at every step, override included. */
  export type PipedGeneratedKeys<Columns> = {
    [K in keyof Columns]-?: Column.IsGenerate<ValueOf<Columns[K]>> extends true
      ? Column.IsGenerateBlock<ValueOf<Columns[K]>> extends true
        ? never
        : K
      : never;
  }[keyof Columns];
  /** The named error for such an entry. */
  export type PipedGeneratorRefusal<K> =
    Orm.TypeError<`"${K & string}" has a generator piped on its column (Column.generate); a column's generator is declared in one place`>;
  /** The trait step's check: no entry over a piped generator. The host's
   * step filters keys instead (`NoGenerateCollision`); here a column's
   * type may depend on a type parameter, where a filter never resolves,
   * so the check is a value over brand keys read by index. A column whose
   * whole schema type is unresolved (`Column.Literal(prefix)`) leaves the
   * keys unresolved too, and `Column.UngeneratedFits` decides it. */
  type NoPipedGenerator<G, Columns> = {
    readonly [K in keyof G as K extends keyof Columns ? K : never]: "orm/generate" extends Column.OwnBrandKeys<
      (Columns[K & keyof Columns] & Column.Any)["Type"]
    >
      ? "orm/generateBlock" extends Column.OwnBrandKeys<(Columns[K & keyof Columns] & Column.Any)["Type"]>
        ? unknown
        : Column.UngeneratedFits<(Columns[K & keyof Columns] & Column.Any)["Type"], Column.GeneratorValue<G[K]>, PipedGeneratorRefusal<K>>
      : unknown;
  };

  // ============================ collisions =================================
  // traits.md "Collisions": `.with(B)` computes the collision set against
  // the earlier layers by NAME, never by member types. With none it returns
  // the chain; with any it returns a pending value whose only member is
  // `.override`, whose picker is typed over the collisions.

  /** A trait member named like a host column is refused outright: it
   * would shadow the column on records, and no override can mean that. */
  // A composed trait's member counts too: the host installs it the same way.
  export type MemberOverColumn<T, Columns> = Extract<BodyKeys<T> | ComposedBodyKeys<ComposedOf<T>[number]>, keyof Columns>;
  type ComposedBodyKeys<C> = C extends unknown ? BodyKeys<C> : never;
  export type MemberCollisions<T, Members, Traits, Required extends PropertyKey> = Exclude<
    Extract<BodyKeys<T>, keyof Members | Exclude<keyof Traits, BaseInstanceKeys>>,
    Required
  >;
  // The composed traits' own scopes, statics and generators are theirs,
  // not this trait's: they collide only through their own `.with`. The
  // key readers distribute over the composed list, so none composed
  // (`never`) contributes no keys.
  type ComposedScopeKeys<C> = C extends unknown ? keyof ScopesOf<C> : never;
  type ComposedStaticKeys<C> = C extends unknown ? keyof OwnStatics<C> : never;
  type ComposedGeneratedKeys<C> = C extends unknown ? OwnGeneratedKeys<C> : never;
  export type ScopeCollisions<T, Scopes> = Exclude<
    Extract<keyof ScopesOf<T>, keyof Scopes>,
    ComposedScopeKeys<ComposedOf<T>[number]>
  >;
  export type StaticCollisions<T, Statics> = Exclude<
    Extract<keyof OwnStatics<T>, keyof Statics>,
    ComposedStaticKeys<ComposedOf<T>[number]>
  >;
  export type GenerateCollisions<T, Columns> = Exclude<
    Extract<OwnGeneratedKeys<T>, GeneratedColumns<Columns>>,
    ComposedGeneratedKeys<ComposedOf<T>[number]>
  >;
  export type Collisions<T, Columns, Members, Traits, Scopes, Statics, Required extends PropertyKey> =
    | MemberCollisions<T, Members, Traits, Required>
    | ScopeCollisions<T, Scopes>
    | StaticCollisions<T, Statics>
    | GenerateCollisions<T, Columns>;

  /** One picked override, as the picker's properties produce them. */
  export type Tag<Kind extends string, K extends PropertyKey> = { readonly kind: Kind; readonly name: K };
  /** The override gate: a listed member must be a valid override of the
   * earlier one, compared as function types (strict variance), not as
   * methods (bivariant); accessors and values compare as types. */
  type Fn<X> = X extends (...args: infer A) => infer R ? (...args: A) => R : X;
  export type ValidOverride<Later, Earlier> = [Fn<Later>] extends [Fn<Earlier>] ? true : false;
  /** What the picker receives: each colliding member as a tag, or the
   * refusal when the later member is not a valid override; the colliding
   * scopes, statics and generators under their own keys. */
  // Each map walks the trait's own keys with an `as` filter to the
  // collisions, so a picked tag renames with the trait's declaration.
  export type Picker<T, Columns, Members, Traits, Scopes, Statics, Required extends PropertyKey> = {
    readonly [K in keyof Instance<T> as K extends MemberCollisions<T, Members, Traits, Required> ? K : never]: ValidOverride<
      Instance<T>[K],
      (Members & Traits)[K & keyof (Members & Traits)]
    > extends true
      ? Tag<"member", K>
      : {
          readonly notAValidOverride: K;
          readonly required: (Members & Traits)[K & keyof (Members & Traits)];
          readonly got: Instance<T>[K];
        };
  } & {
    readonly scopes: { readonly [K in keyof ScopesOf<T> as K extends ScopeCollisions<T, Scopes> ? K : never]: Tag<"scope", K> };
    readonly statics: {
      readonly [K in keyof OwnStatics<T> as K extends StaticCollisions<T, Statics> ? K : never]: Tag<"static", K>;
    };
    readonly generate: {
      readonly [K in keyof ColumnsOf<T> as K extends GenerateCollisions<T, Columns> ? K : never]: Tag<"generate", K>;
    };
  };
  /** Every collision must be listed; the refusal names the rest. */
  export type Complete<C extends PropertyKey, Ks extends readonly unknown[]> = [
    Exclude<C, Ks[number] extends { readonly name: infer N } ? N : never>,
  ] extends [never]
    ? unknown
    : { readonly unresolved: Exclude<C, Ks[number] extends { readonly name: infer N } ? N : never> };
  /** `.with`'s resolver argument: optional exactly when nothing is owed. */
  export type ResolverArgs<P, H> = [Required<P, H>] extends [never]
    ? [resolver?: Resolver<P, H>]
    : [resolver: Resolver<P, H>];

  // ============================== runtime ==================================

  export const meta = Symbol("orm.trait.meta");

  /** What a trait class carries for its application (Define.ts). */
  export type Meta = {
    readonly columns: { readonly [prop: string]: Column.Any };
    readonly scopeDefs: { readonly [name: string]: (relation: any, params: unknown) => unknown };
    readonly generators: readonly { readonly [prop: string]: (draft: any, q: any, params: unknown) => unknown }[];
    readonly hooks: readonly Payload.HookBlock<any, any>[];
    readonly layers: readonly Reflect_.Layer[];
    readonly defaults: { readonly [slot: string]: (host: any) => unknown };
    readonly composed: readonly AnyClass[];
    /** The resolvers this trait's `.with(C, resolver)` gave its composed
     * traits, applied by the host unless it resolves `C` itself. */
    readonly resolvers: ReadonlyMap<AnyClass, (host: any) => object>;
  };

  /** The parameter cell of one trait on one host layer: created
   * unresolved at `.with`, resolved once by the first reader, over the
   * real model class (traits.md "Parameters"). */
  export type Cell =
    | { readonly resolved: false; readonly trait: AnyClass; readonly resolver: ((host: any) => object) | undefined }
    | { readonly resolved: true; readonly values: { readonly [slot: string]: unknown } };
  const cells = new WeakMap<object, Map<AnyClass, Cell>>();

  /** Registers a trait's cell on a host layer (Define.ts, at `base()`). */
  export const register = (layer: object, trait: AnyClass, resolver: ((host: any) => object) | undefined): void => {
    const byTrait = cells.get(layer) ?? new Map<AnyClass, Cell>();
    byTrait.set(trait, { resolved: false, trait, resolver });
    cells.set(layer, byTrait);
  };

  /** The traits a class applied, in chain order, by walking its prototype
   * chain of layers; a class that applied none has an empty set. */
  export const applied = (cls: unknown): ReadonlySet<AnyClass> => {
    const layers: AnyClass[][] = [];
    for (let ctor = cls; typeof ctor === "function"; ctor = Object.getPrototypeOf(ctor))
      layers.push([...(cells.get(ctor)?.keys() ?? [])]);
    return new Set(layers.reverse().flat());
  };

  /** Forces and reads the trait's parameters for a class: walks the
   * class's prototype chain to the layer holding the cell and resolves it
   * once, running the defaults then the resolver over `cls`, the resolver
   * winning. Forcing never reflects. */
  export const force = (cls: any, trait: AnyClass): { readonly [slot: string]: unknown } => {
    for (let ctor = cls; typeof ctor === "function"; ctor = Object.getPrototypeOf(ctor)) {
      const byTrait = cells.get(ctor);
      const cell = byTrait?.get(trait);
      if (byTrait === undefined || cell === undefined) continue;
      if (cell.resolved) return cell.values;
      const traitMeta = (trait as any)[meta] as Meta;
      const values: { [slot: string]: unknown } = {};
      try {
        for (const [slot, make] of Object.entries(traitMeta.defaults)) values[slot] = make(cls);
        const resolved = cell.resolver?.(cls);
        if (resolved !== undefined) Object.assign(values, resolved);
      } catch (error) {
        throw new Error(
          `Resolving the parameters of trait ${trait.name} on model ${cls.name} failed: ` +
            `${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      byTrait.set(trait, { resolved: true, values });
      return values;
    }
    throw new Error(
      `${trait.name} is not applied by ${cls?.name ?? String(cls)}: its parameters have no cell to read. ` +
        `Apply the trait with .with(${trait.name}) on the model's chain.`,
    );
  };

  // Whether a trait declares instance fields, detected once per trait
  // (traits.md "Application": a cost paid only by traits that declare
  // them). Unknown until the first construction over a host layer.
  const fieldful = new WeakMap<AnyClass, boolean>();
  /** The trait's own instance fields for one host record: the trait
   * constructed with the record's class as `new.target`, so a field
   * initializer reading `super.params` resolves through the host; the own
   * properties are copied onto the record. Skipped once a trait is known
   * to declare none. An arrow-function field is refused: it cannot use
   * `super` and would shadow a method's override semantics. */
  export const construct = (trait: AnyClass, record: object, newTarget: Class, modelName: string): void => {
    if (fieldful.get(trait) === false) return;
    const own = Reflect.construct(trait as unknown as new () => object, [], newTarget);
    const descriptors = Object.getOwnPropertyDescriptors(own);
    const keys = Reflect.ownKeys(descriptors);
    if (fieldful.get(trait) === undefined) {
      for (const key of keys) {
        const descriptor = descriptors[key as string]!;
        if (typeof descriptor.value === "function")
          throw new Error(
            `"${String(key)}" on trait ${trait.name} (applied by model ${modelName}) is an arrow-function ` +
              `field; it cannot use super and would shadow a method's override, so declare a method.`,
          );
      }
      fieldful.set(trait, keys.length > 0);
    }
    for (const key of keys) Object.defineProperty(record, key, descriptors[key as string]!);
  };

  /** The parameters' getter, installed on the trait base's prototype and
   * on the base class itself: `super.params` in a method or a field
   * initializer resolves through the record's class, in a static through
   * the class. */
  const paramsGetter = (trait: AnyClass) =>
    function (this: any) {
      const cls = typeof this === "function" ? this : this?.constructor;
      return force(cls, trait);
    };

  const noHost = (name: string, method: string) =>
    new Error(
      `${name}.${method}: a trait has no host of its own; call the model that applies it ` +
        `(Photo.${method}(...)), or inside a trait static use \`this\`, which is the host class at runtime.`,
    );

  /** Builds the trait's base class at `base()`. */
  /** The prototype chain under a trait's base: one layer per composed
   * trait carrying that trait's own members and statics by descriptor,
   * so the composing trait's `super.member()` and `super.static()` reach
   * the composed trait's (traits.md "Composition"). The host installs
   * the composed traits' members through its own layers; this chain is
   * the trait class's own lexical `super`. */
  const composedBase = (composed: readonly AnyClass[], root: any = class {}): abstract new () => object => {
    let parent: any = root;
    for (const trait of composed) {
      parent = composedBase(trait[meta].composed, parent);
      const layer = class extends parent {};
      for (const key of Reflect.ownKeys(trait.prototype))
        if (key !== "constructor") Object.defineProperty(layer.prototype, key, Object.getOwnPropertyDescriptor(trait.prototype, key)!);
      for (const key of Reflect.ownKeys(trait))
        if (key !== "length" && key !== "name" && key !== "prototype" && key !== meta && key !== Symbol.hasInstance)
          Object.defineProperty(layer, key, Object.getOwnPropertyDescriptor(trait, key)!);
      parent = layer;
    }
    return parent;
  };

  const buildBase = (state: State): any => {
    abstract class TraitBase extends composedBase(state.composed) {
      static readonly columns = state.columns;
      static readonly [meta]: Meta = {
        columns: state.columns,
        scopeDefs: state.scopes,
        generators: state.generators,
        hooks: state.hooks,
        layers: state.layers,
        defaults: state.defaults,
        composed: state.composed,
        resolvers: state.resolvers,
      };
      /** Applied traits make `record instanceof T` true on host records. */
      static override [Symbol.hasInstance](value: unknown): boolean {
        if (typeof value !== "object" || value === null) return false;
        // the trait class itself (the user's class extends this base) is
        // what applications register; `this` is it when called on it
        return applied((value as object).constructor).has(this as never);
      }
    }
    const scopes = Object.fromEntries(
      Object.keys(state.scopes).map((scopeName) => [
        scopeName,
        Scope.makeRef(scopeName, Scope.optionsOf(state.scopes[scopeName] as never)),
      ]),
    );
    Object.defineProperty(TraitBase, "scopes", { value: scopes, enumerable: true });
    // The model statics at the trait's view: a real query on a host, a
    // refusal on the trait class itself.
    const statics: { [name: string]: unknown } = {};
    for (const method of relationMethods)
      statics[method] = function (this: any, ...args: unknown[]) {
        if (!(Reflect_.defMeta in this)) throw noHost(this.name, method);
        const relation = Relation_.create(this);
        return method === "relation" ? relation : relation[method](...args);
      };
    for (const scopeName of Object.keys(state.scopes))
      statics[scopeName] = function (this: any, ...args: unknown[]) {
        if (!(Reflect_.defMeta in this)) throw noHost(this.name, scopeName);
        return Relation_.create(this)[scopeName](...args);
      };
    statics["on"] = function (this: any, adapter: unknown) {
      if (!(Reflect_.defMeta in this)) throw noHost(this.name, "on");
      return Relation_.create(this, { adapter: adapter as never });
    };
    Object.assign(TraitBase, statics);
    return TraitBase;
  };

  type State = {
    readonly columns: { readonly [prop: string]: Column.Any };
    readonly scopes: { readonly [name: string]: (relation: any, params: unknown) => unknown };
    readonly generators: readonly { readonly [prop: string]: (draft: any, q: any, params: unknown) => unknown }[];
    readonly hooks: readonly Payload.HookBlock<any, any>[];
    readonly layers: readonly Reflect_.Layer[];
    readonly defaults: { readonly [slot: string]: (host: any) => unknown };
    readonly composed: readonly AnyClass[];
    readonly resolvers: ReadonlyMap<AnyClass, (host: any) => object>;
  };

  const chain = (state: State): any => ({
    with: (trait: unknown, resolver?: unknown) => {
      if (!isTrait(trait))
        throw new Error(`.with on a trait: the argument is not a trait class (one extending Model.trait(...).base()).`);
      if (resolver !== undefined && typeof resolver !== "function")
        throw new Error(`.with(${trait.name}) on a trait: the second argument is not a function; a resolver is (host) => ({ ... }).`);
      // The composed trait's requirements ride along; its layers, members
      // and parameters are applied by the host through `composed`, its
      // scopes, generators and hooks through this trait's own lists (the
      // host dedupes a block it meets twice by identity).
      const traitMeta = trait[meta];
      return chain({
        ...state,
        columns: { ...traitMeta.columns, ...state.columns },
        scopes: { ...state.scopes, ...traitMeta.scopeDefs },
        generators: [...state.generators, ...traitMeta.generators],
        hooks: [...state.hooks, ...traitMeta.hooks],
        composed: [...state.composed, trait],
        resolvers:
          resolver === undefined
            ? state.resolvers
            : new Map([...state.resolvers, [trait, resolver as (host: any) => object]]),
      });
    },
    params: (defaults: { readonly [slot: string]: unknown }) => {
      for (const [slot, make] of Object.entries(defaults))
        if (typeof make !== "function")
          throw new Error(`.params: the default for "${slot}" is not a function; a default is (host) => value.`);
      return chain({ ...state, defaults: defaults as State["defaults"] });
    },
    extends: () => chain(state),
    associations: (factory: Reflect_.Layer) => {
      if (typeof factory !== "function")
        throw new Error(`.associations on a trait: the argument is not a function; the step takes (Base) => class extends Base { ... }.`);
      return chain({ ...state, layers: [...state.layers, factory] });
    },
    scope: (next: { readonly [name: string]: (relation: any, params: unknown) => unknown }) => {
      for (const scopeName of Object.keys(next))
        if (reservedScopeNames.has(scopeName) || scopeName === "params")
          throw new Error(
            `Scope "${scopeName}" on a trait collides with a built-in relation/static member ` +
              `and would silently replace it; rename the scope.`,
          );
      return chain({ ...state, scopes: { ...state.scopes, ...next } });
    },
    generate: (block: { readonly [prop: string]: unknown }) => {
      for (const [prop, generator] of Object.entries(block)) {
        if (!Object.hasOwn(state.columns, prop))
          throw new Error(`.generate on a trait: "${prop}" is not one of the trait's required columns; a trait's generator fills only its own.`);
        if (typeof generator !== "function")
          throw new Error(`.generate on a trait: the entry for "${prop}" is not a function; an entry is (draft, q, params) => value.`);
        refusePipedGenerator(state.columns[prop] as Column.Any, prop, ".generate on a trait");
      }
      return chain({ ...state, generators: [...state.generators, block as never] });
    },
    hooks: (block: { readonly [name: string]: unknown }) => {
      for (const [hookName, fn] of Object.entries(block)) {
        if (!(Payload_.hookNames as readonly string[]).includes(hookName))
          throw new Error(`.hooks on a trait: "${hookName}" is not a hook name; the hooks are ${Payload_.hookNames.join(", ")}.`);
        if (fn !== undefined && typeof fn !== "function")
          throw new Error(`.hooks on a trait: the entry for "${hookName}" is not a function; a hook is (subject, context, params) => outcome.`);
      }
      return chain({ ...state, hooks: [...state.hooks, block as never] });
    },
    base: () => buildBase(state),
  });

  /** `Model.trait(columns)`: the start of a trait chain. */
  export const trait = <Columns extends Record<string, Column.Any> = {}>(
    columns?: Columns,
  ): Chain<Columns, Params, {}, {}, {}, []> => {
    for (const prop of Object.keys(columns ?? {}))
      if (Reflect_.reservedMemberNames.has(prop) || prop === "params")
        throw new Error(`Column "${prop}" on a trait collides with a built-in record member; rename the column.`);
    return chain({
      columns: columns ?? {},
      scopes: {},
      generators: [],
      hooks: [],
      layers: [],
      defaults: {},
      composed: [],
      resolvers: new Map(),
    });
  };

  /** Installs the `params` getter the trait base exposes on its prototype
   * and on itself, keyed to the trait class the user declared: called by
   * the application (Define.ts) the first time it meets a trait class,
   * since the base cannot know which subclass is "the trait". */
  export const installParams = (trait: AnyClass): void => {
    const base = baseOf(trait);
    if (Object.getOwnPropertyDescriptor(base.prototype, "params") !== undefined) return;
    Object.defineProperty(base.prototype, "params", { get: paramsGetter(trait), configurable: true });
    Object.defineProperty(base, "params", { get: paramsGetter(trait), configurable: true });
  };
  /** The trait base (the class `buildBase` made) under a trait class. */
  export const baseOf = (trait: AnyClass): any => {
    let ctor: any = trait;
    while (ctor !== null && !Object.hasOwn(ctor, meta)) ctor = Object.getPrototypeOf(ctor);
    if (ctor === null) throw new Error(`${trait.name} is not a trait class (it does not extend Model.trait(...).base()).`);
    return ctor;
  };
  export const isTrait = (value: unknown): value is AnyClass =>
    typeof value === "function" && meta in value;
}

export default Trait;
