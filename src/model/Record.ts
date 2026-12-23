import { Effect, Option } from "effect";
import type Adapter from "../query/Adapter.js";
import EffectPromise from "../query/EffectPromise.js";
import Execute from "../query/Execute.js";
import Failure from "../query/Failure.js";
import Matcher from "../query/Matcher.js";
import Polymorphic from "../query/Polymorphic.js";
import Query from "../query/Query.js";
import type TemporalValues from "../query/Temporal.js";
import Orm from "../Orm.js";
import type Class from "./Class.js";
import Column from "./Column.js";
import Association from "./Association.js";
import Reflect_ from "./Reflect.js";
import Scope from "./Scope.js";
import type { Serialized } from "./Serialize.js";
import type Payload from "./Payload.js";
import type { LockOptions, ValidTags } from "./Relation.js";
import Write from "./Write.js";
// Function-level runtime cycle with Relation.ts (it materializes records; our
// lazy handles compile scope chains through it). Safe: neither module touches
// the other's bindings at module-evaluation time.
import {
  aggregateServeKey,
  annotationValue,
  decodeAggregate,
  foldAggregate,
  foldIncludeArgument,
  mergeIncludes,
  resolveAggregate,
  resolveIncludes,
  rowLock,
  scopeChainConditions,
  type ColumnPick,
  type FoldIncludes,
  type IncludeTrees,
  type LinkIncludes,
  type ColumnRef,
  type NumericRef,
  type IsComparable,
  type OrderedColumnRef,
  type RefOf,
  type RelationQuery,
  type WhereRefs,
  type CanAggregateArrays,
  type PluckColumnRef,
  type PluckOptions,
  type PluckRef,
  type PluckRefused,
  type RefNameOf,
  type SomeOrderableRef,
  type derivedSym,
} from "./Relation.js";

// ============================== types ====================================

type ScopesOf<T> = T extends { readonly scopes: infer R } ? R : {};
type TableOfClass<T> = T extends { readonly table: infer Tb extends string }
  ? Tb
  : string;

/** Every non-polymorphic handle carries the native anchor: the adapter's
 * scoped surface with the association's routing (and the chain's scopes)
 * pre-applied, through the record's own executor. A chain-TERMINATING
 * member — it adds no depth to the chain type space (ChainAtCap unaffected)
 * and is identical on both loadedness branches (the surface never flips).
 * Through handles anchor too: their routing pre-applies as an `id IN
 * (join-table subquery)` condition, which native builders can't plan around
 * (they run outside statement dispatch, so no plugin sees them) — the
 * adapter compiles it inline by `query`'s own contract. The anchor's TYPE
 * speaks only the target's table; the join table rides inside the
 * condition. */
export type HandleQuery<T> = {
  readonly query: RelationQuery<Orm.DefaultAdapter, TableOfClass<T>>;
};

/** A singular handle's anchor. A first-row hasOne
 * (has-one-relation-target.md) has none, on the member and on every scope
 * call on it: its `query` reads as `never`, so any use is a compile
 * error. */
type OneQuery<T, Anchored extends boolean> = Anchored extends false ? { readonly query: never } : HandleQuery<T>;

/** Preloaded plural values are the plain array (effect.md §3). */
export type LoadedMany<R> = R[];

/** An unloaded association or aggregate value: the dual (awaitable and
 * yieldable). Records capture their adapter as a value, so R is `never`. */
export type Lazy<A> = Orm.EffectPromise<A, Orm.ReadError, never>;

/** Which preload state a record type names (effect.md §3). `"exact"` is a
 * query result: every member the include tree does not serve is the dual,
 * precisely, so `await` and `yield*` both read one type. `"atLeast"` is
 * the accepting form (`Preload.Resolved`, the type of a parameter that
 * takes a record in any state at or above a demand): every member the
 * demand does not serve is `V | Lazy<V>`, under which a more-loaded record
 * is assignable by union membership. Only the accepting form ever needs
 * `Association.load`. The mode rides every handle type below so nested
 * records agree with their root. */
export type Loadedness = "exact" | "atLeast";

/** One unloaded position under a mode: the dual over `LazyV` (a singular
 * handle's lazy value may be missing), or the union with the value `V`. */
type Unloaded<L extends Loadedness, V, LazyV = V> = L extends "atLeast"
  ? V | Lazy<LazyV>
  : Lazy<LazyV>;

/** Children of a scoped include entry (drops the scope-expression key and
 * the type-only target phantom). */
type ChildrenOf<IV> = {
  [K in keyof IV as K extends typeof Scope.scopedKey | keyof Scope.ScopedTarget<unknown>
    ? never
    : K]: IV[K];
};

// DERIVED serving matcher-filters loaded rows by the chain's FULL
// conditions, so it exists only while every chain entry is transparent (one
// opaque scope poisons the whole path) and the global setting is on.
// EXACT-identity serving (a single-and-set branch equal to the chain, or a
// full set accessed bare) never evaluates a body and is never gated —
// mirror of resolveServed.
type DerivedOk<Chain> = [Orm.MatcherServingEnabled] extends [true]
  ? Scope.AnyOpaque<Chain> extends true
    ? false
    : true
  : false;

type ChainServed<B, Chain extends readonly unknown[]> = B extends "all"
  ? Chain extends readonly []
    ? true
    : DerivedOk<Chain>
  : B extends "none"
    ? false
    : Scope.ExactServed<B, Chain> extends true
      ? true
      : DerivedOk<Chain> extends true
        ? Scope.Served<B, Chain>
        : false;

// Scope-call chains accumulate a growing tuple, which would make the handle
// type space infinitely deep — and a deep comparison that trips TypeScript's
// recursion limiter gets ASSUMED true and cached, silently breaking the
// subset-vs-full-set soundness rule for later checks. Capping the typed chain
// depth keeps every comparison finite (the runtime supports longer chains;
// past the cap the type simply stops offering further calls). When changing
// the cap, re-run the poisoning-order fixtures (tests/types) and watch
// typecheck time — the finite space deepens with it.
type ChainAtCap<Chain> = Chain extends readonly [
  unknown,
  unknown,
  unknown,
  unknown,
  unknown,
  unknown,
  unknown,
  unknown,
  ...readonly unknown[],
]
  ? true
  : false;

// ---------------------- aggregate preloads (demands) ----------------------
// aggregate-preloads.md. Aggregate demands ride include values under
// `aggKey`: an authored marker is `{ [aggKey]: entry }` (`Preload.count()`,
// `Preload.sum(Post, pick)`; `Model.scoped` folds a scope expression into
// the entry), and merging accumulates a UNION of entries — each keeps its
// own scope identity, because an aggregate is ONE value over ONE row set
// (OR-ing two scoped counts, the record-branch merge move, would compute a
// union count that serves neither component). When a merged value carries
// BOTH aggregates and a record branch, the record part moves under
// `recordsKey`: a bare `{}` already means "load the records whole", so a
// spread-together combined form would be structurally identical to a bare
// marker.
export const aggKey = Symbol("orm.preload.aggregates");
export const recordsKey = Symbol("orm.preload.records");

// `annotationsKey`: the include-tree slot for annotation specs
// (annotations.md). A spec is `{ [annotationsKey]: [{ pick, options }] }`;
// it sits at the root of a tree or under an association key beside a child
// tree, and composition APPENDS slots in order. The picks run at include
// time against the resolving position's model, and their keys fold
// last-wins in that order.
export const annotationsKey = Symbol("orm.preload.annotations");
/** The resolved tree keeps the spec list it resolved from under this key,
 * so record state can hand it back to `record.include`. */
export const specsKey = Symbol("orm.preload.annotationSpecs");

/** What a spec stores: the pick, unrun, and its options. */
export type AnnotationSpec = {
  readonly pick: (refs: any) => any;
  readonly options: { readonly enumerable?: boolean } | undefined;
};

export type AnnotationDefinition = {
  readonly value: Query.StatementOperand;
  readonly decode: (raw: unknown) => unknown;
  /** The schema the value decodes through (its column, a derivation's
   * output column, or the canonical column of an aggregate's kind): what
   * the serializer encodes it back through. */
  readonly schema: Column.Any;
  /** Per-spec visibility; undefined defers to Orm.config.annotations. */
  readonly enumerable: boolean | undefined;
};
export type AnnotationDefinitions = { readonly [key: string]: AnnotationDefinition };
export type ResolvedAnnotation = AnnotationDefinition & { readonly key: string };

/** Marks a polymorphic member's entries (polymorphic-narrowing.md): the
 * names of the targets `Preload.is` wrote, whose values sit under those
 * names as ordinary keys. An object keyed by hand has no mark and is
 * refused. */
export const entriesKey = Symbol("orm.preload.entries");
/** The name the mark holds once a whole load (`{}`) is among what was
 * merged: every target was asked for whole, so an entry's scope, merged
 * before or after, no longer filters. No model can have this name: model
 * names are identifiers, `::` paths included. */
export const everyTarget = "*";
export type EveryTarget = typeof everyTarget;

declare const annotationType: unique symbol;
/** A definition carrying its value type as a phantom (the spec's typing). */
export type AnnotationEntry<T> = AnnotationDefinition & { readonly [annotationType]?: T };

export type AnnotationsOf<I> = I extends { readonly [annotationsKey]: infer A } ? A : {};
/** The record's annotation members: one read-only property per key, typed
 * by the entry's phantom. Homomorphic over the slot so each key's type is
 * the LAST definition's (MergeIncludes folds the slot by spread). */
// Empty pieces resolve to `unknown`, never to `{}`, here and in every
// handle piece below (the scope-call surfaces, the aggregate builder):
// TypeScript's recursion limiter counts the stack entries sharing one
// recursion identity, and every empty object type shares the same one, so
// a `{}` member at each level of an include chain reaches the limit on
// three levels (Shelf, Item, Label) and the comparison is assumed related.
// `unknown` vanishes from the intersection and counts for nothing.
export type AnnotationMembers<I> = [keyof AnnotationsOf<I>] extends [never]
  ? unknown
  : {
      readonly [K in keyof AnnotationsOf<I>]: AnnotationsOf<I>[K] extends AnnotationEntry<infer T>
        ? T
        : never;
    };

/** One authored aggregate demand (a builder verb's result — see
 * AggregateBuilder): the verb; the picked column's PROPERTY name (`null`
 * for count) — the type-level demand identity, supplied by the pick's
 * refName phantom; the served value type; the scope expression the
 * builder's chain accumulated (`null` for an unscoped demand); and a
 * contravariant model anchor — `Preload.aggregate(Post, …)` is only valid
 * under an association targeting Post (Scope.Call's trick). */
export type AggMarker<A extends string, K, V, E, Inst> = {
  readonly [aggKey]: {
    readonly agg: A;
    readonly name: K;
    readonly value: V;
    readonly expr: E;
    readonly inst: (inst: Inst) => void;
  };
};

/** The authored floor of one aggregate demand — what `Preload.aggregate`'s
 * builder callback must return (a builder left mid-chain, with no verb
 * called, has no `aggKey` and is refused here). */
export type SomeAggregateDemand = { readonly [aggKey]: unknown };

/** The entry union an authored demand (or non-empty tuple of demands)
 * contributes to the include value. */
export type AggregateDemandEntries<R> = R extends readonly unknown[]
  ? R[number] extends { readonly [aggKey]: infer G }
    ? G
    : never
  : R extends { readonly [aggKey]: infer G }
    ? G
    : never;

// The scope expression a builder chain denotes — what the produced entries
// carry as their serving identity (Scope.ChainMatches reads its DNF back:
// an AND of calls is exactly one and-set, and the builder cannot spell OR,
// so the unreachable-value shape is unwritable rather than refused).
type ChainToExpr<Chain extends readonly Scope.AnyExpr[]> =
  Chain extends readonly []
    ? null
    : Chain extends readonly [infer C]
      ? C
      : Scope.And<Chain>;

type BuilderVerbs<T extends Class, E> = {
  count(): AggMarker<"count", null, number, E, InstanceType<T>>;
  sum<V extends number | null, K>(
    pick: (refs: WhereRefs<InstanceType<T>>) => ColumnRef<V, K>,
  ): AggMarker<"sum", K, number | null, E, InstanceType<T>>;
  avg<V extends number | null, K>(
    pick: (refs: WhereRefs<InstanceType<T>>) => ColumnRef<V, K>,
  ): AggMarker<"avg", K, number | null, E, InstanceType<T>>;
  min<V, K>(
    pick: (refs: WhereRefs<InstanceType<T>>) => OrderedPick<V, K>,
  ): AggMarker<"min", K, Column.Untagged<NonNullable<V>> | null, E, InstanceType<T>>;
  max<V, K>(
    pick: (refs: WhereRefs<InstanceType<T>>) => OrderedPick<V, K>,
  ): AggMarker<"max", K, Column.Untagged<NonNullable<V>> | null, E, InstanceType<T>>;
} & BuilderPluck<T, E>;

type BuilderPluck<T extends Class, E> = CanAggregateArrays extends true
  ? {
      // Two signatures, not a default for `O`: a type parameter's default is
      // what a callback inside the argument would take its parameter from.
      pluck<V, Kind, K>(
        pick: (refs: WhereRefs<InstanceType<T>>) => PluckColumnRef<V, Kind, K>,
      ): AggMarker<"pluck", PluckName<K, {}>, readonly V[], E, InstanceType<T>>;
      pluck<V, Kind, K, const O extends PluckOptions<InstanceType<T>, K, SomeOrderableRef>>(
        pick: (refs: WhereRefs<InstanceType<T>>) => PluckColumnRef<V, Kind, K>,
        options: O,
      ): AggMarker<"pluck", PluckName<K, O>, readonly V[], E, InstanceType<T>>;
    }
  : { pluck(pick: (refs: WhereRefs<InstanceType<T>>) => unknown, options?: unknown): PluckRefused };

// What a `pluck` demand reads, spelled out: the column, the order entries
// with their defaults written in, and distinct. The runtime twin is
// `ResolvedVerb.identity`. Each part distributes, so a demand whose options
// the types know only as one of several (a direction held in a variable)
// comes out as a union, and serves nothing.
type PluckName<K, O> = PluckNames<K, O> extends infer Name
  ? IsUnion<Name> extends true
    ? Dynamic
    : Name
  : never;
type Dynamic = { readonly dynamic: true };
type IsUnion<T, All = T> = [T] extends [never]
  ? true
  : T extends unknown
    ? [All] extends [T]
      ? false
      : true
    : never;
/** One option as written, `Absent` when it is not there; an option the types
 * know only as optional may be either. */
type OptionOf<O, Key extends PropertyKey, Absent> = Key extends keyof O
  ? {} extends Pick<O, Key>
    ? O[Key] | Absent
    : O[Key]
  : Absent;
type PluckNames<K, O> = K extends unknown
  ? OrderNames<OptionOf<O, "order", undefined>> extends infer Order
    ? Order extends unknown
      ? OptionOf<O, "distinct", false> extends infer Distinct
        ? Distinct extends unknown
          ? {
              readonly column: K;
              readonly order: Order;
              readonly distinct: Distinct extends true ? true : false;
            }
          : never
        : never
      : never
    : never
  : never;
type OrderNames<Order> = Order extends undefined | readonly []
  ? readonly []
  : Order extends readonly [(...args: any) => infer Ref, ...infer Rest]
    ? Prepend<OrderName<Ref, Rest>, readonly []>
    : Order extends readonly [infer First extends readonly unknown[], ...infer Rest]
      ? First extends readonly [(...args: any) => infer Ref, ...infer Options]
        ? Prepend<OrderName<Ref, Options>, OrderNames<Rest>>
        : never
      : never;
// A union of tuples, never a tuple of unions: `IsUnion` has to see it.
type Prepend<Name, Names> = Name extends unknown
  ? Names extends readonly unknown[]
    ? readonly [Name, ...Names]
    : never
  : never;
type OrderName<Ref, Rest> = RefNameOf<Ref> extends infer Name
  ? Name extends unknown
    ? Rest extends readonly [infer D, ...infer Options]
      ? D extends unknown
        ? OrderNulls<Options> extends infer Nulls
          ? Nulls extends unknown
            ? readonly [Name, D extends undefined ? "asc" : D, Nulls]
            : never
          : never
        : never
      : readonly [Name, "asc", "last"]
    : never
  : never;
type OrderNulls<Options> = Options extends readonly [{ readonly nulls: infer N }]
  ? N extends undefined
    ? "last"
    : N
  : "last";

/** The min/max pick in a demand: the column ref itself, so V infers from
 * the alias with its kind brand on and the gate reads the kind off it. The
 * gate wraps the alias rather than joining it: an intersection would
 * flatten the alias away and inference would fall back to the untagged
 * value, which carries no kind. */
type OrderedPick<V, K> = IsComparable<V> extends true ? ColumnRef<V, K> : never;

/** The demand-builder parameter of `Preload.aggregate(Model, (p) => …)`:
 * the demand reads exactly like the access site — scope calls chain
 * (accumulating the same (name, args) identity the handle chain carries),
 * the aggregate verbs terminate. Keyed off the target's `scopes` static
 * (homomorphic — scope renames propagate to demands), capped at the same
 * chain depth as handles (the type space must stay finite; the runtime
 * chain is uncapped). */
export type AggregateBuilder<
  T extends Class,
  Chain extends readonly Scope.AnyExpr[] = readonly [],
> = BuilderVerbs<T, ChainToExpr<Chain>> &
  (ChainAtCap<Chain> extends true
    ? unknown
    : [keyof ScopesOf<T>] extends [never]
    ? unknown
    : {
        [S in keyof ScopesOf<T>]: ScopesOf<T>[S] extends (
          ...args: infer P extends readonly unknown[]
        ) => { readonly [Scope.exprBrand]: any }
          ? <const A extends P>(
              ...args: A
            ) => AggregateBuilder<
              T,
              readonly [...Chain, Scope.Call<InstanceType<T>, S, A, unknown>]
            >
          : never;
      });

type AggsOfValue<V> = V extends { readonly [aggKey]: infer G } ? G : never;
export type RecordPartOfValue<V> = V extends { readonly [aggKey]: any }
  ? V extends { readonly [recordsKey]: infer R }
    ? R
    : never
  : V;

// An ARRAY include value is an inline merge — the same additive fold as
// chained includes calls, left to right. Normalization happens where a
// value meets a handle (and its runtime twin in Relation.mergeIncludes /
// resolveIncludes), so every consumer below sees single-value forms.
export type NormalizeValue<IV> = IV extends readonly unknown[] ? FoldValues<IV> : IV;
type FoldValues<Vs extends readonly unknown[]> = Vs extends readonly [infer H]
  ? H
  : Vs extends readonly [infer H, infer H2, ...infer Rest]
    ? FoldValues<readonly [MergeValueTop<H, H2>, ...Rest]>
    : never;

/** The entries of `G` a chain access hits: same verb, and the entry's scope
 * expression is set-IDENTICAL to the chain (Scope.ChainMatches — subset
 * matching is unsound for aggregates; there are no rows to re-filter). */
type ServedAggEntries<G, A, Chain extends readonly unknown[]> = G extends {
  readonly agg: A;
  readonly expr: infer E;
}
  ? Scope.ChainMatches<E, Chain> extends true
    ? G
    : never
  : never;

/** Served picked-verb signatures: one CONCRETE overload per matching entry,
 * intersected AHEAD of the generic lazy form — the pick's refName phantom
 * selects its overload exactly when the column identity matches, and any
 * other pick falls through to the Promise signature. Concrete overloads
 * (rather than a return type conditional on the pick's inferred K) keep
 * handle-to-handle assignability decidable: relating two handles would
 * otherwise compare deferred conditionals over an abstract K, which can
 * never settle — the serves-phantom lesson. */
type ServedPickSigs<
  TI,
  Verb extends PropertyKey,
  A,
  G,
  Chain extends readonly unknown[],
> = Column.UnionToIntersection<
  ServedAggEntries<G, A, Chain> extends infer E
    ? E extends { readonly name: infer K; readonly value: infer V }
      ? {
          readonly [P in Verb]: (
            pick: (refs: WhereRefs<TI>) => ColumnPick<K>,
          ) => V;
        }
      : never
    : never
>;

/** The served signature of each `pluck` entry: its column, and every way to
 * write its order. */
type ServedPluckSigs<TI, G, Chain extends readonly unknown[]> = Column.UnionToIntersection<
  ServedAggEntries<G, "pluck", Chain> extends infer E
    ? E extends {
        readonly name: {
          readonly column: infer K;
          readonly order: infer Order extends readonly unknown[];
          readonly distinct: infer Distinct;
        };
        readonly value: infer V;
      }
      ? {
          pluck(
            pick: (refs: WhereRefs<TI>) => ColumnPick<K>,
            ...options: ServedPluckOptions<ServedOrder<TI, Order>, Distinct>
          ): V;
        }
      : never
    : never
>;
type ServedPluckOptions<Order, Distinct> = Distinct extends true
  ? [options: Order & { readonly distinct: true }]
  : {} extends Order
    ? [options?: Order & { readonly distinct?: false | undefined }]
    : [options: Order & { readonly distinct?: false | undefined }];
type ServedOrder<TI, Order extends readonly unknown[]> = Order extends readonly []
  ? { readonly order?: readonly [] | undefined }
  : Order extends readonly [infer Only]
    ? { readonly order: OrderSpelling<TI, Only> | readonly [OrderSpelling<TI, Only>] }
    : { readonly order: { readonly [I in keyof Order]: OrderSpelling<TI, Order[I]> } };
type OrderSpelling<TI, Entry> = Entry extends readonly [infer K, infer D, infer Nulls]
  ? Nulls extends "first"
    ? readonly [(refs: WhereRefs<TI>) => ColumnPick<K>, D, { readonly nulls: "first" }]
    : D extends "asc"
      ? readonly [(refs: WhereRefs<TI>) => ColumnPick<K>, "asc"?, { readonly nulls?: "last" }?]
      : readonly [(refs: WhereRefs<TI>) => ColumnPick<K>, D, { readonly nulls?: "last" }?]
  : never;

/** A handle's `pluck` that neither a demand nor loaded records serve. With
 * the records loaded it is still the form a pick or an order over a derived
 * value takes, which the database computes. */
type LazyPluck<TI, L extends Loadedness> = CanAggregateArrays extends true
  ? {
      pluck<V, Kind, K>(
        pick: (refs: WhereRefs<TI>) => PluckRef<V, Kind, K>,
        options?: PluckOptions<TI, NoInfer<K>>,
      ): Unloaded<L, readonly V[]>;
    }
  : { pluck(pick: (refs: WhereRefs<TI>) => unknown, options?: unknown): PluckRefused };

/** The lazy aggregate verbs — PluralAggregates' shapes minus the filter
 * argument (handles scope by CHAINING scope calls; a callback filter has no
 * serializable identity, so it could never be served). */
type LazyAggSigs<TI, L extends Loadedness> = {
  sum(pick: (refs: WhereRefs<TI>) => NumericRef): Unloaded<L, number | null>;
  avg(pick: (refs: WhereRefs<TI>) => NumericRef): Unloaded<L, number | null>;
  min<V, Kind>(
    pick: (refs: WhereRefs<TI>) => OrderedColumnRef<V, Kind>,
  ): Unloaded<L, Column.Untagged<NonNullable<V>> | null>;
  max<V, Kind>(
    pick: (refs: WhereRefs<TI>) => OrderedColumnRef<V, Kind>,
  ): Unloaded<L, Column.Untagged<NonNullable<V>> | null>;
};

/** When the chain's RECORDS are loaded, the in-memory fold serves every
 * aggregate on it — the generic forms themselves return the bare value. */
type FoldedAggSigs<TI> = {
  sum(pick: (refs: WhereRefs<TI>) => NumericRef): number | null;
  avg(pick: (refs: WhereRefs<TI>) => NumericRef): number | null;
  min<V, Kind>(
    pick: (refs: WhereRefs<TI>) => OrderedColumnRef<V, Kind>,
  ): Column.Untagged<NonNullable<V>> | null;
  max<V, Kind>(
    pick: (refs: WhereRefs<TI>) => OrderedColumnRef<V, Kind>,
  ): Column.Untagged<NonNullable<V>> | null;
} & (CanAggregateArrays extends true
  ? {
      pluck<V, Kind, K>(
        pick: (refs: WhereRefs<TI>) => PluckColumnRef<V, Kind, K>,
        options?: PluckOptions<TI, NoInfer<K>, ColumnOrderRef>,
      ): readonly V[];
    }
  : unknown);
type ColumnOrderRef = SomeOrderableRef & { readonly [derivedSym]?: never };

/** The aggregate verb surface of one plural handle at one chain depth:
 * count's servedness is a plain conditional (no pick, so it settles
 * concretely); the picked verbs are served overloads ahead of the generic
 * form; a record-branch load (ChainServed) flips the generic forms to the
 * bare value — the fold. A served verb is its value (effect.md §3); an
 * unserved one is the dual, or the union with it on the accepting form
 * (`Unloaded`). */
export type AggApi<T extends Class, B, Chain extends readonly unknown[], G, L extends Loadedness> = {
  count(): [ServedAggEntries<G, "count", Chain>] extends [never]
    ? ChainServed<B, Chain> extends true
      ? number
      : Unloaded<L, number>
    : number;
} & ServedPickSigs<InstanceType<T>, "sum", "sum", G, Chain> &
  ServedPickSigs<InstanceType<T>, "avg", "avg", G, Chain> &
  ServedPickSigs<InstanceType<T>, "min", "min", G, Chain> &
  ServedPickSigs<InstanceType<T>, "max", "max", G, Chain> &
  ServedPluckSigs<InstanceType<T>, G, Chain> &
  (ChainServed<B, Chain> extends true
    ? FoldedAggSigs<InstanceType<T>>
    : LazyAggSigs<InstanceType<T>, L>) &
  LazyPluck<InstanceType<T>, L>;

// Scope-call surface of an association handle. Keyed off the target class's
// `scopes` static (homomorphic over it, so scope renames propagate to access
// sites). Each call appends to the AND-chain; the sub-handle is independently
// served-or-lazy by the subset-match rule.
type ManyScopeCalls<
  T extends Class,
  B,
  Chain extends readonly unknown[],
  Children,
  NAcc,
  G,
  L extends Loadedness,
  Owner = never,
  Assoc = never,
> = ChainAtCap<Chain> extends true
  ? unknown
  : [keyof ScopesOf<T>] extends [never]
  ? unknown // no scopes: nothing to offer, and no `{}` member (see AnnotationMembers)
  : {
  [S in keyof ScopesOf<T>]: ScopesOf<T>[S] extends (
    ...args: infer P extends readonly unknown[]
  ) => { readonly [Scope.exprBrand]: { readonly n: infer SN; readonly opaque: infer SO } }
    ? <const A extends P>(
        ...args: A
      ) => ManySubHandle<T, B, [...Chain, { name: S; args: A; opaque: SO }], Children, NAcc & SN, G, L, Owner, Assoc>
    : never;
};

type ManySubHandle<
  T extends Class,
  B,
  Chain extends readonly unknown[],
  Children,
  NAcc,
  G,
  L extends Loadedness,
  Owner,
  Assoc,
> = ManyScopeCalls<T, B, Chain, Children, NAcc, G, L, Owner, Assoc> &
  HandleQuery<T> &
  AggApi<T, B, Chain, G, L> &
  Payload.HandleCreate<T, Owner, NAcc, Assoc> &
  Payload.HandleBulk<T, Owner, NAcc, Assoc> &
  (ChainServed<B, Chain> extends true
    ? LoadedMany<RecordType<InstanceType<T>, Children, NAcc, L>>
    : Unloaded<L, RecordType<InstanceType<T>, {}, NAcc, L>[]>);

type OneScopeCalls<
  T extends Class,
  B,
  Chain extends readonly unknown[],
  Children,
  NAcc,
  L extends Loadedness,
  Anchored extends boolean = true,
> = ChainAtCap<Chain> extends true
  ? unknown
  : [keyof ScopesOf<T>] extends [never]
  ? unknown
  : {
  [S in keyof ScopesOf<T>]: ScopesOf<T>[S] extends (
    ...args: infer P extends readonly unknown[]
  ) => { readonly [Scope.exprBrand]: { readonly n: infer SN; readonly opaque: infer SO } }
    ? <const A extends P>(
        ...args: A
      ) => OneSubHandle<T, B, [...Chain, { name: S; args: A; opaque: SO }], Children, NAcc & SN, L, Anchored>
    : never;
};

// A scoped singular is `| undefined` — a filter can make it absent, and the
// type says so. The scope-call surface lives inside the defined branch, never
// intersected over the union (undefined & {calls} would collapse to never).
// The lazy branch is `| undefined` too: a loaded-and-absent singular is
// undefined, and it must remain assignable to every laxer demand.
type OneSubHandle<
  T extends Class,
  B,
  Chain extends readonly unknown[],
  Children,
  NAcc,
  L extends Loadedness,
  Anchored extends boolean = true,
> = ChainServed<B, Chain> extends true
  ?
      | (RecordType<InstanceType<T>, Children, NAcc, L> &
          OneScopeCalls<T, B, Chain, Children, NAcc, L, Anchored> &
          OneQuery<T, Anchored>)
      | undefined
  : MaybeUnloaded<
      false,
      L,
      Unloaded<
        L,
        RecordType<InstanceType<T>, {}, NAcc, L>,
        RecordType<InstanceType<T>, {}, NAcc, L> | undefined
      > &
        OneScopeCalls<T, B, Chain, Children, NAcc, L, Anchored> &
        OneQuery<T, Anchored>
    >;

// Loadedness at the record level is decided by this phantom, not by the
// scope-call surface: relating two handles compares generic call signatures
// with their args left abstract, so `Served` inside them can never settle.
// The contravariant `demand` parameter encodes what the loaded branch can
// serve — `unknown` for a full-set load (serves every demand), `never` for
// unloaded (serves none), and for a scoped load the branch expression's
// serving space (below). It also fails mismatched comparisons FAST, before
// any deep structural recursion — a comparison that trips TypeScript's
// recursion limiter gets assumed true and cached, which would silently break
// the subset-vs-full-set rule.
export const servesKey = Symbol("orm.record.serves");
export type ServesPhantom<D, X = never> = {
  readonly [servesKey]?: (demand: D, exact: X) => void;
};

// The serving space of a scoped branch: its DNF as a UNION of branch
// objects keyed by scope name, so plain assignability computes the
// subset-match rule. Under contravariance the requirement is
// `DemandSpace ≤ SourceSpace`; union membership reads as "every demanded
// or-branch finds a loaded or-branch", and object width subtyping reads as
// "the loaded branch's and-set ⊆ the demanded set" — exactly the rule the
// runtime serves by. Args compare invariantly (`(x: A) => A`), and an entry
// with non-literal args encodes as `never` — such a branch serves no
// record-level demand (sound; access sites already type non-literal args as
// lazy). Branch objects build by intersection, so a duplicated scope name in
// one and-set intersects to an unsatisfiable entry rather than a union.
type ExactArgs<A extends readonly unknown[]> = Scope.LiteralArgs<A> extends true
  ? (exact: A) => A
  : never;
type BranchObject<S> = Column.UnionToIntersection<
  S extends readonly (infer E)[]
    ? E extends {
        name: infer N extends PropertyKey;
        args: infer A extends readonly unknown[];
      }
      ? { [K in N]: ExactArgs<A> }
      : never
    : never
>;
type BranchSpace<S> = S extends unknown ? BranchObject<S> : never; // distributes
type ServesSpace<D> = D extends readonly unknown[] ? BranchSpace<D[number]> : never;

// The phantom's second channel: EXACT-identity serving. One computation
// plays both roles — as the demand's X it says "this branch must be served
// exactly" (an opaque entry anywhere in a single-and-set demand, or every
// single-and-set demand when derived serving is globally off — the derived
// path would evaluate the demand's full conditions); as the source's X it
// says "this branch CAN serve exactly" (any single-and-set load; an
// OR-loaded branch holds a union, so nothing narrower is identity).
// Under the phantom's contravariance the requirement is X_demand ≤
// X_source: `branch` width-subtypes (demand keys ⊇ source keys, args
// invariant) while `size` pins the literal count, so only SET-EQUAL
// branches relate — width subtyping (the derived rule) cannot sneak an
// exact-required demand past a broader load. Deliberately FLAT (an object
// of one mapped level and a numeric literal) — an earlier encoding nested
// the branch object invariantly inside a function type, and the extra
// comparison depth inside an already-deep record relation tripped TS's
// recursion limiter, which ASSUMES TRUE and caches: the silent-unsoundness
// failure mode the serves-phantom notes warn about. A duplicated scope
// name in one and-set makes `size` overcount versus the folded branch
// object — a spurious non-match, which degrades to lazy (sound).
// Transparent demands under the default setting contribute `never` and are
// governed by the demand channel alone, which is why this is exactly
// today's behavior until an opaque scope or the setting enters.
// The alias is parameterized by the FOLDED forms, never the raw and-set
// tuple: two instantiations of one alias compare by inferred variance on
// the type ARGUMENTS, and a tuple parameter would make set equality
// order-SENSITIVE (`[weird, cards]` vs `[cards, weird]` fails positionally
// before the order-free intersection is ever expanded). The intersection
// and the size literal are already order-normalized, so the fast path and
// the intended set semantics agree.
type ExactBranch<B, Size> = {
  readonly branch: B;
  readonly size: Size;
};
type ExactSpace<D> = D extends readonly [infer S extends readonly unknown[]]
  ? [Orm.MatcherServingEnabled] extends [true]
    ? Scope.AnyOpaque<S> extends true
      ? ExactBranch<BranchObject<S>, S["length"]>
      : never
    : ExactBranch<BranchObject<S>, S["length"]>
  : never;

// The AGGREGATE demand channel — the serves-phantom lesson one level down.
// An aggregate's servedness is decided per (verb, picked column, chain)
// inside the handle's verb signatures, which is enough for an UNSCOPED
// demand (its verbs sit on the handle itself, compared as plain properties).
// A SCOPED demand's verbs sit behind the scope-CALL signature, and relating
// two handles instantiates those generic signatures with the chain left
// abstract, so the conditional inside never settles — a scoped demand was
// silently accepted by any source. Record-level subsumption therefore rides
// this phantom; the verb signatures still decide what an access site reads,
// and the two are kept in step by construction (ServedAggEntries is the
// point identity below, ChainServed is the fold space below).
export const aggServesKey = Symbol("orm.record.aggregate-serves");
export type AggServesPhantom<D> = {
  readonly [aggServesKey]?: (demand: D) => void;
};

// One formula, both roles (the `serves` shape): under contravariance the
// requirement is Space_demand ≤ Space_source, and union membership reads as
// "every demanded point is served by some point the source offers". A
// demand's own FOLD points ride along, which only ever re-states what the
// record channel already checked on the same pair.
type AggSpace<B, G> = AggPoints<G> | AggFoldSpace<B>;

// The and-set an entry's expr denotes — the chain its access site spells.
// `null` is the empty chain; an OR expression denotes no chain at all (the
// builder cannot spell one; the runtime refuses hand-built IR at resolve),
// which AggPoint encodes as a point nothing but its own twin serves.
type EntrySet<E> = [E] extends [null]
  ? readonly []
  : Scope.DNF<E> extends readonly [infer S extends readonly unknown[]]
    ? S
    : "no access path";

// One point of the space: a (verb, picked column, scope set) identity, the
// same identity the aggregate store serves by. The set compares as the
// FOLDED branch object plus its size — width subtyping alone would let a
// broader load answer a narrower demand, which is unsound for aggregates
// (one value over one row set, no rows to re-filter). `fold` carries whether
// the chain is eligible for a loaded record branch's in-memory fold —
// DerivedOk over the demanded chain, exactly as ChainServed reads it.
// A `pluck`'s name holds its column, order and distinct; one the types cannot
// tell (`Dynamic`) is a point nothing serves.
type AggPoint<A, K, S> = S extends readonly unknown[]
  ? K extends Dynamic
    ? { readonly unreachable: A }
    : {
        readonly agg: A;
        readonly name: K;
        readonly branch: BranchObject<S>;
        readonly size: S["length"];
        readonly fold: DerivedOk<S>;
      }
  : { readonly unreachable: A };

type AggPoints<G> = G extends {
  readonly agg: infer A;
  readonly name: infer K;
  readonly expr: infer E;
}
  ? AggPoint<A, K, EntrySet<E>>
  : never;

// What a loaded RECORD branch folds, as space: the two arms of ChainServed.
// A full set folds the bare chain outright and every derived one (the
// demand point's own `fold` carries the transparency-and-setting gate, so
// this arm needs no gate of its own); a scoped branch folds its exact chain,
// and derived, every superset of one of its and-sets — the same two
// encodings the record channel uses, reused verbatim.
type AggFoldSpace<B> = B extends "none"
  ? never
  : B extends "all"
    ? { readonly size: 0 } | { readonly fold: true }
    : ExactSpace<B> | AggFoldDerived<ServesSpace<B>>;

type AggFoldDerived<Space> = Space extends unknown
  ? { readonly branch: Space; readonly fold: true }
  : never;

// Children ride COVARIANTLY (the contravariant `serves` parameter points the
// wrong way for them): a demand's branch children must be loaded on the
// source — a full-set or broader load without the demanded branch's children
// cannot serve it. Standard record subsumption then allows over-loaded
// children.
export const childrenKey = Symbol("orm.record.children");
export type ChildrenPhantom<T extends Class, Children, L extends Loadedness> = {
  readonly [childrenKey]?: RecordType<InstanceType<T>, Children, {}, L>;
};

// The include value normalizes (array values fold to their merge), then
// splits into its record part and its aggregate entries (RecordPartOfValue
// / AggsOfValue) before the record-branch fork — an aggregate-only value
// leaves the records unloaded while the verbs serve.
/** `Owner` is the owning record's instance type and `Assoc` the member's
 * association type, what the handle's
 * `create` injects the child's key by (writes.md §2). */
export type HasManyHandle<T extends Class, IV, L extends Loadedness, Owner = never, Assoc = never> = HasManyValue<
  T,
  NormalizeValue<IV>,
  L,
  Owner,
  Assoc
>;
type HasManyValue<T extends Class, IV, L extends Loadedness, Owner, Assoc> = HasManyBranch<
  T,
  RecordPartOfValue<IV>,
  AggsOfValue<IV>,
  L,
  Owner,
  Assoc
>;

type HasManyBranch<T extends Class, IV, G, L extends Loadedness, Owner, Assoc> = [IV] extends [never]
  ? Unloaded<L, RecordType<InstanceType<T>, {}, {}, L>[]> &
      ManyScopeCalls<T, "none", [], {}, {}, G, L, Owner, Assoc> &
      AggApi<T, "none", [], G, L> &
      HandleQuery<T> &
      Payload.HandleCreate<T, Owner, {}, Assoc> &
      Payload.HandleBulk<T, Owner, {}, Assoc> &
      ServesPhantom<never> &
      AggServesPhantom<AggSpace<"none", G>> &
      ChildrenPhantom<T, {}, L>
  : IV extends { readonly [Scope.exprBrand]: any }
    ? Unloaded<L, RecordType<InstanceType<T>, {}, {}, L>[]> &
        ManyScopeCalls<T, Scope.DNF<IV>, [], {}, {}, G, L, Owner, Assoc> &
        AggApi<T, Scope.DNF<IV>, [], G, L> &
        HandleQuery<T> &
        Payload.HandleCreate<T, Owner, {}, Assoc> &
      Payload.HandleBulk<T, Owner, {}, Assoc> &
        ServesPhantom<ServesSpace<Scope.DNF<IV>>, ExactSpace<Scope.DNF<IV>>> &
        AggServesPhantom<AggSpace<Scope.DNF<IV>, G>> &
        ChildrenPhantom<T, {}, L>
    : IV extends { readonly [Scope.scopedKey]: infer E }
      ? Unloaded<L, RecordType<InstanceType<T>, {}, {}, L>[]> &
          ManyScopeCalls<T, Scope.DNF<E>, [], ChildrenOf<IV>, {}, G, L, Owner, Assoc> &
          AggApi<T, Scope.DNF<E>, [], G, L> &
          HandleQuery<T> &
          Payload.HandleCreate<T, Owner, {}, Assoc> &
      Payload.HandleBulk<T, Owner, {}, Assoc> &
          ServesPhantom<ServesSpace<Scope.DNF<E>>, ExactSpace<Scope.DNF<E>>> &
          AggServesPhantom<AggSpace<Scope.DNF<E>, G>> &
          ChildrenPhantom<T, ChildrenOf<IV>, L>
      : LoadedMany<RecordType<InstanceType<T>, IV, {}, L>> &
          ManyScopeCalls<T, "all", [], IV, {}, G, L, Owner, Assoc> &
          AggApi<T, "all", [], G, L> &
          HandleQuery<T> &
          Payload.HandleCreate<T, Owner, {}, Assoc> &
      Payload.HandleBulk<T, Owner, {}, Assoc> &
          ServesPhantom<unknown> &
          AggServesPhantom<AggSpace<"all", G>> &
          ChildrenPhantom<T, IV, L>;

// Presence (writes.md §7): an optional singular member's absence is the
// LOAD's result, so it lives inside the lazy value (`Lazy<R | undefined>`)
// and on a loaded branch as the member itself (`R | undefined`). An
// unloaded handle on an exact record is never itself undefined; only the
// accepting form's unloaded arm adds `| undefined`, since a value of that
// type may be a loaded-and-absent record. A required member (a belongsTo
// or polymorphic member over non-nullable columns,
// `Association.hasOne.required`) is the record itself: a load that finds
// no row fails as decode drift instead.
type MaybeMissing<Required extends boolean> = Required extends true ? never : undefined;
/** The loaded arm: absent is `undefined`. */
type MaybeHandle<Required extends boolean, H> = Required extends true ? H : H | undefined;
/** The unloaded arms: `undefined` outside the handle only in the accepting
 * form. */
type MaybeUnloaded<Required extends boolean, L extends Loadedness, H> = Required extends true
  ? H
  : L extends "atLeast"
    ? H | undefined
    : H;

// Array values normalize here too (two scoped singular branches OR-merge,
// exactly as chained includes would).
/** `Creatable` is the hasOne case (writes.md §2: an unloaded hasOne
 * handle creates; belongsTo and through handles do not); `Owner` the
 * owning record's instance type, whose id tag the create injects by. */
export type SingularHandle<
  T extends Class,
  IV,
  Required extends boolean,
  L extends Loadedness,
  Creatable extends boolean = false,
  Owner = never,
  Assoc = never,
  Anchored extends boolean = true,
> = SingularBranch<T, NormalizeValue<IV>, Required, L, Creatable, Owner, Assoc, Anchored>;
// Only the EXACT unloaded form creates: the accepting form (`"atLeast"`)
// may hold the loaded record, which is the record itself and has no
// `create`, and a loaded record must stay assignable to it.
type MaybeCreate<T extends Class, Creatable extends boolean, Owner, L extends Loadedness, Assoc> = Creatable extends true
  ? L extends "exact"
    ? Payload.HandleCreate<T, Owner, Association.NarrowsOf<Assoc>, Assoc>
    : unknown
  : unknown;

/** The unloaded singular position: the lazy value may be missing when the
 * member is optional (`MaybeMissing`); the accepting form adds the loaded
 * record. */
type UnloadedOne<T extends Class, Required extends boolean, L extends Loadedness> = Unloaded<
  L,
  RecordType<InstanceType<T>, {}, {}, L>,
  RecordType<InstanceType<T>, {}, {}, L> | MaybeMissing<Required>
>;

type SingularBranch<
  T extends Class,
  IV,
  Required extends boolean,
  L extends Loadedness,
  Creatable extends boolean = false,
  Owner = never,
  Assoc = never,
  Anchored extends boolean = true,
> = [IV] extends [never]
  ? MaybeUnloaded<
      Required,
      L,
      UnloadedOne<T, Required, L> &
        MaybeCreate<T, Creatable, Owner, L, Assoc> &
        OneScopeCalls<T, "none", [], {}, {}, L, Anchored> &
        OneQuery<T, Anchored> &
        ServesPhantom<never> &
        ChildrenPhantom<T, {}, L>
    >
  : IV extends { readonly [Scope.exprBrand]: any }
    ? MaybeUnloaded<
        Required,
        L,
        UnloadedOne<T, Required, L> &
          MaybeCreate<T, Creatable, Owner, L, Assoc> &
          OneScopeCalls<T, Scope.DNF<IV>, [], {}, {}, L, Anchored> &
          OneQuery<T, Anchored> &
          ServesPhantom<ServesSpace<Scope.DNF<IV>>, ExactSpace<Scope.DNF<IV>>> &
          ChildrenPhantom<T, {}, L>
      >
    : IV extends { readonly [Scope.scopedKey]: infer E }
      ? MaybeUnloaded<
          Required,
          L,
          UnloadedOne<T, Required, L> &
            MaybeCreate<T, Creatable, Owner, L, Assoc> &
            OneScopeCalls<T, Scope.DNF<E>, [], ChildrenOf<IV>, {}, L, Anchored> &
            OneQuery<T, Anchored> &
            ServesPhantom<ServesSpace<Scope.DNF<E>>, ExactSpace<Scope.DNF<E>>> &
            ChildrenPhantom<T, ChildrenOf<IV>, L>
        >
      : MaybeHandle<
          Required,
          RecordType<InstanceType<T>, IV, {}, L> &
            OneScopeCalls<T, "all", [], IV, {}, L, Anchored> &
            OneQuery<T, Anchored> &
            ServesPhantom<unknown> &
            ChildrenPhantom<T, IV, L>
        >;

// A polymorphic belongsTo member: the union of the declared targets' record
// types, each with what its own `Preload.is` entry loads. No scope-call
// surface: a scope belongs to exactly one model, and the branch's row comes
// from whichever table the type column names. `is(Target)` is the member as
// a belongsTo to one target, in every load state; a loaded value also
// narrows with `instanceof` and `Model.is`. Loadedness rides the same
// serves-phantom as every other handle.

/** The model name of a class, the key of its entry. */
export type ModelNameOf<T> = T extends { readonly modelName: infer N extends string } ? N : never;
/** What the member's include value says about one target: its entry, or a
 * whole load (`{}`) when it has none. `never` while the member is not
 * included at all. */
export type EntryOf<IV, T> = ModelNameOf<T> extends keyof IV ? IV[ModelNameOf<T>] : {};
/** The include values of a polymorphic member under which it is loaded as
 * a whole: no entry is a scope or a scoped tree. (With one, a row that
 * fails the scope was not fetched, so the member could not say whether its
 * target exists.) Tested by assignability to this pattern and not by
 * indexing the value: an index on the include tree inside the record type
 * makes two equal record types stop being identical, and cost a third more
 * instantiations when measured (2026-12-22). */
export type UnscopedEntries = {
  readonly [name: string]: {
    readonly [Scope.exprBrand]?: never;
    readonly [Scope.scopedKey]?: never;
    readonly [child: string]: unknown;
  };
};

/** `member.is(Target)`: one overload per declared target, not one generic
 * signature, so that two include states of the member compare target by
 * target (a generic one would compare unresolved conditional types, which
 * TypeScript refuses). Always `| undefined` once loaded: the row may name
 * another target. On a loaded member whose type column is pinned
 * (`PinnedTargets`), an excluded target is `undefined`. */
export type PolyIs<T extends Class, IV, L extends Loadedness, Pinned extends Class = T> = {
  readonly is: Column.UnionToIntersection<
    T extends Class
      ? (
          target: T,
        ) => ModelNameOf<T> extends ModelNameOf<Pinned> ? SingularHandle<T, EntryOf<IV, T>, false, L> : undefined
      : never
  >;
};
/** The targets a polymorphic member can name under the chain's narrowing
 * `N`: all of them, or those its type column was pinned to (criteria
 * `where({ templateType: Service.modelName })`, a scope that narrows,
 * `narrow()`). Only the type and id pair has a type column: the one the
 * member picked, else `<member>Type`, and it carries the discriminator
 * brand. A plain column of that name says nothing about the member. */
type PinnedTargets<T extends Class, Inst, K extends keyof Inst, N> = TypeColumnOf<Inst, K> extends infer C
  ? [C] extends [never]
    ? T
    : C extends keyof N
      ? T extends Class
        ? ModelNameOf<T> extends Column.Untagged<N[C]>
          ? T
          : never
        : never
      : T
  : never;
type TypeColumnOf<Inst, K extends keyof Inst> = Inst[K] extends {
  readonly key?: infer Key;
  readonly typeKey?: infer TypeKey;
}
  ? [Exclude<TypeKey, undefined>] extends [never]
    ? [Exclude<Key, undefined>] extends [never]
      ? `${K & string}Type` extends infer C extends keyof Inst
        ? Column.IsDiscriminator<Inst[C]> extends true
          ? C
          : never
        : never
      : never
    : Column.NameOf<Exclude<TypeKey, undefined>>
  : never;
type PolyRecord<T extends Class, L extends Loadedness> = T extends Class
  ? RecordType<InstanceType<T>, {}, {}, L>
  : never;
// The loaded handle distributes into a TOP-LEVEL union (not a union wrapped
// in an intersection) so instanceof narrowing can drop constituents — the
// else branch of `if (x instanceof Post)` must actually shrink.
type PolyLoaded<T extends Class, IV, L extends Loadedness, Ts extends Class, Pinned extends Class = T> = T extends Class
  ? RecordType<InstanceType<T>, EntryOf<IV, T>, {}, L> & ServesPhantom<unknown> & PolyIs<Ts, IV, L, Pinned>
  : never;
// The unloaded polymorphic handle carries the stored reference as a
// reader (`ref`, polymorphic-tags design point 4): `{ type, id }` per
// target, each arm's id that target's id, `undefined` for a null
// reference, read off the row with no load. A loaded member is the
// record union itself and has no `ref` (narrow it with `Model.is` or
// `instanceof`), so under the accepting form only the lazy arm offers it.
type PolyLazy<T extends Class, L extends Loadedness, Required extends boolean> = Lazy<
  PolyRecord<T, L> | MaybeMissing<Required>
> & { readonly ref: Association.Reference<T> | undefined };
type PolyUnloaded<T extends Class, L extends Loadedness, Required extends boolean> = L extends "atLeast"
  ? PolyRecord<T, L> | PolyLazy<T, L, Required>
  : PolyLazy<T, L, Required>;
// The accepting form adds the loaded record and, for an optional member,
// its absence outside the phantom intersection (the load's result lives
// inside the lazy value; a loaded value of that type may be absent), as
// `MaybeUnloaded` does for the singular handles.
// `T` is the targets the member can name (`PinnedTargets`) and `Ts` all of
// them, which `is` takes either way.
export type PolymorphicHandle<
  T extends Class,
  IV,
  L extends Loadedness,
  Required extends boolean,
  Ts extends Class = T,
> = PolymorphicBranch<T, NormalizeValue<IV>, L, Required, Ts>;
type PolymorphicBranch<T extends Class, IV, L extends Loadedness, Required extends boolean, Ts extends Class> = [
  IV,
] extends [never]
  ? PolymorphicUnloaded<T, IV, L, Required, Ts>
  : IV extends UnscopedEntries
    ? PolyLoaded<T, IV, L, Ts> | MaybeMissing<Required>
    : PolymorphicUnloaded<T, IV, L, Required, Ts>;
type PolymorphicUnloaded<
  T extends Class,
  IV,
  L extends Loadedness,
  Required extends boolean,
  Ts extends Class,
> = MaybeUnloaded<Required, L, PolyUnloaded<T, L, Required> & ServesPhantom<never> & PolyIs<Ts, IV, L>>;

/** The narrowing `include.keepColumns` keeps (immutable-records.md): every
 * key of N that names a column and is neither a polymorphic discriminator
 * nor an identity-tagged column (a key naming no column, the relation-level
 * opacity mark, is dropped). The association-routing columns are refetched
 * under keepColumns, so their narrowing must go: the discriminator is the
 * one criteria can narrow, told apart by its phantom brand; a foreign key
 * is never a literal union, but the explicit `narrow<>` hatch can still
 * name one, so every tagged column (a declared reference to a model's id)
 * is dropped too. The residual is an untagged foreign key or polymorphic
 * id column under `narrow<>`, which no declaration marks. A derived type
 * over N, never an authored position. */
export type KeptNarrowing<Inst, N> = {
  [K in keyof N as K extends keyof Inst
    ? Column.IsDiscriminator<Inst[K]> extends true
      ? never
      : [Column.TagOf<Inst[K]>] extends [never]
        ? K
        : never
    : never]: N[K];
};

/** One include surface: the same two doors as every include site (a tree,
 * or a tuple of trees), returning the merged tree `I & I2` with the
 * narrowing `N2` the surface keeps. `I2 & Includes<Inst>` (not bare `I2`)
 * carries the concrete contextual type into the object literal so
 * association keys rename; `const` keeps array values as tuples (a widened
 * element-union array would normalize to nothing). The result type is the
 * computed merge: scoped branches OR together, so the new record serves
 * both what the receiver served and what was asked. */
type IncludeSurface<Inst, I, N2, L extends Loadedness> = {
  <const I2 extends Includes<Inst>>(
    includes: I2 & Includes<Inst> & LinkIncludes<Inst, I2>,
  ): Orm.EffectPromise<RecordType<Inst, MergeIncludes<I, I2>, N2, L>, Orm.ReadError, never>;
  <const Trees extends readonly [Includes<Inst>, ...Includes<Inst>[]]>(
    trees: IncludeTrees<Inst, Trees>,
  ): Orm.EffectPromise<
    RecordType<Inst, MergeIncludes<I, FoldIncludes<Trees>>, N2, L>,
    Orm.ReadError,
    never
  >;
};

/** `record.include(spec)` and `record.include.keepColumns(spec)`
 * (immutable-records.md). Both return a new record of the same class and
 * leave the receiver exactly as its type says; both merge the new spec with
 * every branch the receiver has and refetch the merged demand whole, in
 * one round trip, by the receiver's id. The plain surface refetches the
 * receiver's own columns too, so a value the database no longer has never
 * rides on the new record, and the query narrowing the receiver carried is
 * gone by construction (`N = {}`). `keepColumns` keeps the receiver's
 * current column values, runtime writes included, and with them their
 * narrowing (`KeptNarrowing`), except the association-routing columns (a
 * belongsTo foreign key, a polymorphic reference's columns), which are
 * always the fetched row's so the visible key, the served branch, and a
 * lazy load from the new record agree on the target. Annotations and
 * aggregates are computed values and come from the statement on both.
 * The new record keeps the receiver's loadedness mode: on the accepting
 * form it is "at least the merged demand", which is what keeps a
 * more-loaded exact record assignable to the accepting form. */
type IncludeDoor<Inst, I, N, L extends Loadedness> = IncludeSurface<Inst, I, {}, L> & {
  readonly keepColumns: IncludeSurface<Inst, I, KeptNarrowing<Inst, N>, L>;
};

/** One list surface of `SomeModel.include` (immutable-records.md "A list of
 * records"): the record surface's two doors over a list. The include tree,
 * the narrowing and the loadedness mode are read once, from the list's
 * element type, and the result is a list of the same merge the record
 * surface returns. `Kept` picks the narrowing the surface keeps. */
type ListIncludeSurface<Kept extends boolean> = {
  <Inst, I, N, L extends Loadedness, const I2 extends Includes<Inst>>(
    records: readonly RecordType<Inst, I, N, L>[],
    includes: I2 & Includes<Inst> & LinkIncludes<Inst, I2>,
  ): Orm.EffectPromise<
    RecordType<Inst, MergeIncludes<I, I2>, ListNarrowing<Inst, N, Kept>, L>[],
    Orm.ReadError,
    never
  >;
  <Inst, I, N, L extends Loadedness, const Trees extends readonly [Includes<Inst>, ...Includes<Inst>[]]>(
    records: readonly RecordType<Inst, I, N, L>[],
    trees: IncludeTrees<Inst, Trees>,
  ): Orm.EffectPromise<
    RecordType<Inst, MergeIncludes<I, FoldIncludes<Trees>>, ListNarrowing<Inst, N, Kept>, L>[],
    Orm.ReadError,
    never
  >;
};
type ListNarrowing<Inst, N, Kept extends boolean> = Kept extends true ? KeptNarrowing<Inst, N> : {};

/** `SomeModel.include(records, spec)` and
 * `SomeModel.include.keepColumns(records, spec)`: `record.include` for a
 * list, in one statement per distinct adapter and loaded state among the
 * records. The result is what calling the record surface on each input
 * would give, in input order, as new records. The records must be this
 * model's, which is checked when the call runs. */
export type ListIncludeDoor = ListIncludeSurface<false> & {
  readonly keepColumns: ListIncludeSurface<true>;
};

// The record shape a query resolves to: columns and methods pass through,
// association members become lazy handles; only what `I` includes is typed as
// loaded, and a column named by `N` (query narrowing: a scope declared with
// `narrows`, or criteria on a literal-union column) is intersected with its
// narrowed type. Homomorphic over Inst (rename invariant); the conditional
// stays per-member and lazy, never a pre-computed resolved map. Every
// member is readonly: records are immutable values (writes.md §1), and
// `update` returns a new record rather than assigning into this one.
// The key sets a chain carries on its instance (traits.md "`.associations`:
// the one home for associations"): the column names from `define` and the
// association names from `.associations`, by name. Every refs type that
// filters an instance's keys tests the key's NAME against these sets in
// its `as` clause instead of evaluating `Inst[K]`, which over a parent
// reached from a child's heritage forces the parent's has-many field type
// and cycles (probes D2 to D5). An optional symbol member, so homomorphic
// mappings (records, drafts, resolved preloads) carry it through. The sets
// are MAPS keyed by name, not unions: an intersection of two instances
// (a step's class expression inheriting the base's, a trait's instance
// merged into its host's) merges maps by key, where two unions would
// intersect to the names they share.
export declare const keysKey: unique symbol;
// Branded like an association (the hook phantom's precedent) so no
// value-reading door counts it as a column.
export type Keys<Cols extends PropertyKey, Assoc extends PropertyKey> = {
  readonly [keysKey]?: {
    readonly [Association.brand]: true;
    readonly cols: { readonly [K in Cols]: true };
    readonly assoc: { readonly [K in Assoc]: true };
  };
};
/** The key sets an instance type carries, or `never` when it carries
 * none. Read through the optional member, so the `undefined` the
 * modifier adds is stripped before the sets are indexed. */
// `any` (the instance of a generic `this` read through `ReturnType`) has
// no keys, as it had none under the value-based readers: the schema seam
// over it stays vacuous and nothing is refused.
export type KeysOf<Inst> = Adapter.IsAny<Inst> extends true
  ? { readonly cols: never; readonly assoc: never }
  : typeof keysKey extends keyof Inst
    ? Inst extends { readonly [keysKey]?: infer K }
      ? NonNullable<K> extends { readonly cols: infer C; readonly assoc: infer A }
        ? { readonly cols: keyof C; readonly assoc: keyof A }
        : never
      : never
    : never;
/** Every type built over an instance's keys refuses an instance type
 * carrying no key sets, where the type is built, instead of typing it
 * by inspecting its members (user ruling 2026-10-28, no fallback). The
 * refusal rides the mapped type itself: its `as` clause sends every key
 * to `"~orm.typeError"` and its value becomes the message, so the result
 * is `Orm.TypeError<...>` by shape. Nothing is intersected in the fine
 * case, which keeps the weak-type refusals of the criteria and include
 * doors intact, and nothing is a conditional type at the top, which a
 * contextual parameter type must not be (probed 2026-10-28: a conditional
 * contextual type is re-instantiated under the inference mapper and
 * compared structurally, which resolves every member's type and cycles
 * from a parent's heritage). Every instance a reader can receive carries
 * the sets: a model's instance, a chain body's, a trait's, and what
 * derives from them by homomorphic mapping (records, drafts, resolved
 * preloads). */
export type Refuse<Inst, K> = [KeysOf<Inst>] extends [never] ? "~orm.typeError" : K;
export type RefuseValue<Inst, V> = [KeysOf<Inst>] extends [never] ? NoKeySetsMessage : V;
type NoKeySetsMessage =
  "this instance type carries no key sets; every refs, criteria, payload and include type is built over a model's instance, a chain body's instance, or a trait's (Model.RecordType, Model.Draft, Preload.Resolved derive from those)";
/** The hook blocks a chain declared, carried on the instance as a tuple
 * in chain order (traits.md "Hooks: a chain step"): the E, R and patch
 * readers in Payload.ts fold over it. An optional branded symbol member
 * like the key sets, written fresh per `base()`. */
export declare const hooksKey: unique symbol;
export type Hooks<Blocks extends readonly unknown[]> = {
  readonly [hooksKey]?: { readonly [Association.brand]: true; readonly blocks: Blocks };
};
/** The blocks an instance type carries, `[]` when it carries none. */
export type HooksOf<Inst> = typeof hooksKey extends keyof Inst
  ? Inst extends { readonly [hooksKey]?: infer H }
    ? NonNullable<H> extends { readonly blocks: infer B extends readonly unknown[] }
      ? B
      : []
    : []
  : [];

/** The two key readers: membership by NAME in the chain-carried sets.
 * Neither reads `Inst[K]`. */
export type IsColumnKey<Inst, K> = K extends KeysOf<Inst>["cols"] ? true : false;
export type IsAssociationKey<Inst, K> = K extends KeysOf<Inst>["assoc"] ? true : false;

export type RecordType<Inst, I = {}, N = {}, L extends Loadedness = "exact"> = {
  // The template names `I` only as an alias argument: a conditional on
  // `I[K]` written here is deferred under the include tree `update`
  // returns (it depends on the change set), and two record types over
  // equal trees stop being identical (the "Strict is what a query
  // returns" pin). Alias instantiations compare by their arguments.
  readonly [K in keyof Inst]: RecordMember<Inst, I, N, L, K>;
} & {
  readonly include: IncludeDoor<Inst, I, N, L>;
  /** The JSON protocol method, typed by the include tree: columns, and
   * every branch whose bare access is served, recursively (json.md
   * grain 3). `JSON.stringify(record)` calls it. */
  toJSON(): Serialized<Inst, I>;
  /** Writes the changes to this row and returns a NEW record built from
   * the row the database returned; the receiver stays what it was
   * (writes.md §1). The new record keeps the loaded branches, annotations
   * and aggregates except those routed through a changed column, keeps
   * the narrowing for columns the change did not name, and takes the
   * change's literal types for those it did; a member named in the
   * changes comes back loaded as the payload built it (§3). An empty
   * change set is a no-op returning the receiver. Zero affected rows
   * (gone, or the lock version moved) is `Orm.StaleRecord`. */
  update<const C extends Payload.Changes<Inst>>(
    changes: C &
      Payload.Changes<Inst> &
      ValidTags<Inst, C> &
      Payload.Only<C, keyof Payload.Changes<Inst>> &
      Payload.NoDoubleReference<Inst, C> &
      Payload.NestedReferences<Inst, C>,
  ): Orm.EffectPromise<
    RecordType<
      Inst,
      Payload.UpdatedIncludes<Inst, I, C>,
      Payload.Narrowed<Inst, C, N, Payload.PatchOf<Inst, "update">>,
      L
    >,
    Payload.UpdateError<Inst> | Payload.NestedError<Inst, C>,
    Payload.UpdateRequirements<Inst> | Payload.NestedRequirements<Inst, C>
  >;
  /** Deletes this row (by id, and the lock version when declared); zero
   * affected rows is `Orm.StaleRecord`. */
  delete(): Orm.EffectPromise<void, Payload.DeleteError<Inst>, Payload.DeleteRequirements<Inst>>;
} & Unshadowed<Inst, BoundVerbs<Inst, N, L>> &
  AnnotationMembers<I> &
  Payload.RecordMark<Inst>;

/** The record verbs a model may have a name of its own for (a boolean
 * column `on`, a method `lock()`): what the model declares is kept, and
 * `Model.on(tx).find(id)` and `Model.lock().find(id)` do the same there. */
interface BoundVerbs<Inst, N, L extends Loadedness> {
  /** Reads this row again and holds it until the transaction ends
   * (row-locking.md), as a NEW record of the row's current columns: nothing
   * is loaded on it and the receiver's narrowing is gone, since another
   * transaction may have changed the row. A record loaded before the
   * transaction is read in the one the calling Effect runs in; promise code
   * names it, `record.on(tx).lock()`. The new record is the transaction's.
   * A row that is gone is `Orm.StaleRecord`. */
  lock(
    options?: { readonly mode?: LockOptions["mode"]; readonly noWait?: boolean },
  ): Orm.EffectPromise<RecordType<Inst, {}, {}>, Orm.ReadError | Orm.StaleRecord, never>;
  /** This record over another adapter, usually a transaction's:
   * `account.on(tx).update(...)`, as `Account.on(tx)` is for a query. A new
   * record with the same column values and nothing loaded; nothing is read.
   * The receiver stays bound to the adapter it was loaded over, which is
   * where a record's loads and writes run. */
  on(adapter: Adapter): RecordType<Inst, {}, N, L>;
}
type Unshadowed<Inst, Verbs> = { [K in keyof Verbs as K extends keyof Inst ? never : K]: Verbs[K] };

/** One member of the record type: a branch a WRITE built from its
 * payload is that record itself (writes.md §3) or the array of what each
 * element of a plural slot became; otherwise the member by the
 * association's kind, or the column (narrowed by `N` when named). */
type RecordMember<Inst, I, N, L extends Loadedness, K extends keyof Inst> = Payload.SlotMember<
  K extends keyof I ? I[K] : never,
  LoadedMember<Inst, I, N, L, K>
>;
type LoadedMember<Inst, I, N, L extends Loadedness, K extends keyof Inst> = Inst[K] extends {
  readonly [Association.brand]: true;
  readonly kind: "hasMany";
  readonly target: () => infer T extends Class;
}
  ? HasManyHandle<T, K extends keyof I ? NonNullable<I[K]> : never, L, Inst, Inst[K]>
  : Inst[K] extends {
        readonly [Association.brand]: true;
        readonly kind: "hasOne";
        readonly target: () => infer T extends Class;
      }
    ? SingularHandle<
        T,
        K extends keyof I ? NonNullable<I[K]> : never,
        Association.IsRequired<Inst[K], Inst, K>,
        L,
        // the first row of an ordered relation takes no `create`
        // (has-one-relation-target.md)
        Inst[K] extends { readonly first: true } ? false : true,
        Inst,
        Inst[K],
        // nor a native anchor, on the member or on a scope call on it
        Inst[K] extends { readonly first: true } ? false : true
      >
    : Inst[K] extends {
            readonly [Association.brand]: true;
            readonly kind: "belongsTo";
            readonly target: () => infer T extends Class;
          }
        ? SingularHandle<
            T,
            K extends keyof I ? NonNullable<I[K]> : never,
            Association.IsRequired<Inst[K], Inst, K>,
            L
          >
        : Inst[K] extends {
              readonly [Association.brand]: true;
              readonly kind: "hasManyThrough";
              readonly target: () => infer T extends Class;
            }
          ? // Through handles are the TARGET's surface wholesale — scope
            // calls, serving, and the native anchor (routing pre-applies as
            // an `id IN (join subquery)`; see HandleQuery).
            HasManyHandle<T, K extends keyof I ? NonNullable<I[K]> : never, L>
          : Inst[K] extends {
                readonly [Association.brand]: true;
                readonly kind: "hasOneThrough";
                readonly target: () => infer T extends Class;
              }
            ? SingularHandle<
                T,
                K extends keyof I ? NonNullable<I[K]> : never,
                Association.IsRequired<Inst[K], Inst, K>,
                L
              >
            : Inst[K] extends {
                  readonly [Association.brand]: true;
                  readonly kind: "polymorphicBelongsTo";
                  readonly targets: readonly (() => infer T extends Class)[];
                }
              ? PolymorphicHandle<
                  PinnedTargets<T, Inst, K, N>,
                  K extends keyof I ? NonNullable<I[K]> : never,
                  L,
                  Association.IsRequired<Inst[K], Inst, K>,
                  T
                >
              : K extends keyof N
                ? Inst[K] & N[K]
                : Inst[K];

// Filtering-only `as` remap: association keys survive unchanged, everything
// else is dropped. Filtering remaps keep rename/navigation; key-RENAMING
// remaps would sever it.
// The branch keys carry no refusal of their own: the `Model.scoped`
// target inference reads this type as a contextual type, and a
// conditional around the key clause (or the value) hides the branches
// from it (probed 2026-10-28). The no-key-sets refusal rides the
// symbol-keyed constituent instead, as one more optional key.
export type Includes<Inst> = {
  [K in keyof Inst as IsAssociationKey<Inst, K> extends true ? K : never]?: Inst[K] extends {
    readonly kind: "polymorphicBelongsTo";
  }
    ? PolymorphicIncludeValue<Association.PolyTargetClass<Inst[K]>>
    : IncludeValue<
        Association.Target<Inst[K]>,
        Inst[K] extends { readonly kind: "hasMany" | "hasManyThrough" } ? true : false
      >;
} & IncludeSlots<Inst>;
type IncludeSlots<Inst> = {
  readonly [K in
    | typeof annotationsKey
    | typeof Symbol.iterator
    | typeof specKey
    | typeof entriesKey
    | Refuse<Inst, never>]?: K extends typeof annotationsKey
    ? /** The annotation slot (Preload.annotate, annotations.md); never
       * authored by hand. */
      { readonly [key: string]: AnnotationEntry<unknown> }
    : K extends typeof Symbol.iterator
      ? /** A tree is never an array: the array form is every include door's
         * second overload. Said explicitly because the door's single-tree
         * parameter intersects the link walk, which is not a weak type, so
         * the weak-type check alone no longer rejects a tuple there. */
        never
      : K extends typeof entriesKey
        ? /** `Preload.is(Target, …)` is the value of a polymorphic member,
           * never a tree or a single-target member's value. */
          never
      : K extends typeof specKey
        ? /** A spec built by `Preload.spec` carries its model under `specKey`;
           * one built for another model cannot fold into this tree. The same
           * reason as the line above: the structural refusal (no property in
           * common) stopped firing once the link walk joined the parameter,
           * and the constraint's fallback hides the real argument, so the
           * refusal lives here where every door and `Preload.spec` reach it. */
          { readonly prototype: Inst }
        : RefuseValue<Inst, never>;
};

/** What a polymorphic member's include takes (polymorphic-narrowing.md):
 * `{}`, every target whole; one `Preload.is(Target, value)`; or an array
 * of either, merged. The member itself takes no scope (a scope belongs to
 * one model), no children (a child key would have to exist on every
 * target), no annotations and no aggregates (the member is singular): each
 * of those belongs to a target's entry. */
export type PolymorphicIncludeValue<T extends Class> =
  | PolymorphicDemand<T>
  | readonly [PolymorphicDemand<T>, ...PolymorphicDemand<T>[]];
type PolymorphicDemand<T extends Class> = WholeLoad | Entries<T>;
/** `{}` and nothing else: the rows whole. */
export type WholeLoad = {
  readonly [Scope.exprBrand]?: never;
  readonly [Scope.scopedKey]?: never;
  readonly [aggKey]?: never;
  readonly [recordsKey]?: never;
  readonly [annotationsKey]?: never;
  readonly [entriesKey]?: never;
  readonly [key: string]: never;
};
/** The entries of any of the targets, by model name: what `Preload.is`
 * returns and what merging several gives. The mark names the targets the
 * entries are for, so an entry of a model that is not a target fails
 * there. */
type Entries<T extends Class> = {
  readonly [entriesKey]: readonly (ModelNameOf<T> | EveryTarget)[];
} & {
  readonly [C in T as ModelNameOf<C>]?: SingleIncludeValue<InstanceType<C>, false>;
};
/** One target's entry (`Preload.Is`). */
export type EntryFor<M extends Class, V> = { readonly [K in ModelNameOf<M>]: V } & {
  readonly [entriesKey]: readonly ModelNameOf<M>[];
};

/** The gate an authored marker's entries pass at the include site: the
 * entry's model anchor must accept the association's target (contravariant
 * `inst`, like Scope.Call), and its scope expression must be the target's. */
type AggEntryFor<TI> = {
  readonly agg: Query.Aggregate.Verb;
  /** The picked column's property name (null for count), or a pluck's
   * `PluckName`. */
  readonly name: PropertyKey | object | null;
  readonly value: unknown;
  readonly expr: Scope.ExprFor<TI> | null;
  readonly inst: (inst: TI) => void;
};

/** A record branch: a plain child tree, a bare scope expression, or
 * `Model.scoped(expr, children)`. The optional-`never` aggregate keys keep
 * markers out of SINGULAR includes (a bare marker carries only symbol keys,
 * so it would otherwise satisfy the child-tree arm structurally). */
type RecordIncludeValue<TI> =
  | Scope.ExprFor<TI>
  | ({
      readonly [Scope.scopedKey]?: Scope.ExprFor<TI>;
      readonly [aggKey]?: never;
      readonly [recordsKey]?: never;
    } & Scope.ScopedTarget<TI> &
      Includes<TI>);

/** The scoped half of a record branch alone: a scope expression, or
 * `Model.scoped(expr, children)`. */
export type ScopedIncludeValue<TI> =
  | Scope.ExprFor<TI>
  | ({ readonly [Scope.scopedKey]: Scope.ExprFor<TI> } & Scope.ScopedTarget<TI> & Includes<TI>);

/** A child tree and nothing else, for a parameter that takes one beside an
 * overload for the scoped half: a scope or a marker carries only symbol
 * keys, so it would satisfy `Includes` structurally. */
export type PlainTree = {
  readonly [Scope.exprBrand]?: never;
  readonly [Scope.scopedKey]?: never;
  readonly [aggKey]?: never;
  readonly [recordsKey]?: never;
};

/** One demand. Plural members additionally take aggregate demands —
 * `Preload.aggregate(Target, (p) => p.someScope().count())` — or the
 * merged combined form carrying a record branch under `recordsKey`. */
export type SingleIncludeValue<TI, Plural extends boolean> =
  | RecordIncludeValue<TI>
  | (Plural extends true
      ? {
          readonly [aggKey]: AggEntryFor<TI>;
          readonly [recordsKey]?: RecordIncludeValue<TI>;
        }
      : never);

/** A branch value: one demand, or a non-empty ARRAY of demands — the
 * single-literal spelling of what chained includes calls merge (record
 * branches OR together, aggregate entries accumulate). */
export type IncludeValue<TI, Plural extends boolean = boolean> =
  | SingleIncludeValue<TI, Plural>
  | readonly [SingleIncludeValue<TI, Plural>, ...SingleIncludeValue<TI, Plural>[]];

// Type-level twin of the runtime merge (Relation.mergeIncludes) — merging is
// ADDITIVE everywhere: children of overlapping branches merge, a plain entry
// absorbs a scoped one (the full set serves every subset), and two SCOPED
// entries OR together — the union loads once and serves both components, the
// same set semantics as an authored Model.or. Identical branch expressions
// dedupe (diamond composition folds the same spec in twice). Deliberately
// NON-homomorphic: this is a derived type for merge RESULTS, never an
// authored literal position, so rename linking is not load-bearing here.
type Scopedish =
  | { readonly [Scope.exprBrand]: any }
  | { readonly [Scope.scopedKey]: any };
type ExprOfValue<V> = V extends { readonly [Scope.scopedKey]: infer E } ? E : V;
type ChildrenOfValue<V> = V extends { readonly [Scope.scopedKey]: any }
  ? ChildrenOf<V>
  : V extends { readonly [Scope.exprBrand]: any }
    ? {}
    : V;

type OrOf<EA, EB> = {
  readonly [Scope.exprBrand]: { readonly kind: "or"; readonly exprs: [EA, EB] };
};
type MergeExprs<EA, EB> = [EA] extends [EB]
  ? [EB] extends [EA]
    ? EA // identical branches dedupe
    : OrOf<EA, EB>
  : OrOf<EA, EB>;

type MergeScopedPair<
  A,
  B,
  E = MergeExprs<ExprOfValue<A>, ExprOfValue<B>>,
  C = MergeIncludes<ChildrenOfValue<A>, ChildrenOfValue<B>>,
> = [keyof C] extends [never] ? E : { readonly [Scope.scopedKey]: E } & C;

type MergeValue<A, B> = A extends Scopedish
  ? B extends Scopedish
    ? MergeScopedPair<A, B>
    : MergeIncludes<ChildrenOfValue<A>, B> // plain B absorbs scoped A
  : B extends Scopedish
    ? MergeIncludes<A, ChildrenOfValue<B>> // plain A absorbs scoped B
    : typeof entriesKey extends keyof A | keyof B
      ? MergeEntries<A, B>
      : MergeIncludes<A, B>;

// A polymorphic member's values. A whole load on either side asked for
// every target whole, so it absorbs each entry's scope, as a plain entry
// absorbs a scoped one of the same target.
type EntryNames<V> = V extends { readonly [entriesKey]: readonly (infer N)[] } ? N : EveryTarget;
type MergeEntries<A, B> = EveryTarget extends EntryNames<A> | EntryNames<B>
  ? WholeEntries<MergeIncludes<A, B>, EntryNames<A> | EntryNames<B>>
  : MergeIncludes<A, B> & { readonly [entriesKey]: readonly (EntryNames<A> | EntryNames<B>)[] };
type WholeEntries<M, N> = {
  readonly [K in Exclude<keyof M, typeof entriesKey>]: MergeValueTop<{}, M[K]>;
} & { readonly [entriesKey]: readonly N[] };

// Aggregate entries merge by UNION (never OR — each entry is its own value
// over its own row set), record parts by the record rules above; a combined
// result carries the record part under recordsKey. Identical entries dedupe
// as identical union members.
type MergeRecordParts<RA, RB> = [RA] extends [never]
  ? RB
  : [RB] extends [never]
    ? RA
    : MergeValue<RA, RB>;
type ComposeValue<R, G> = [R] extends [never]
  ? { readonly [aggKey]: G }
  : { readonly [recordsKey]: R; readonly [aggKey]: G };
type MergeValueTop<A, B> = [AggsOfValue<A> | AggsOfValue<B>] extends [never]
  ? MergeValue<A, B>
  : ComposeValue<
      MergeRecordParts<RecordPartOfValue<A>, RecordPartOfValue<B>>,
      AggsOfValue<A> | AggsOfValue<B>
    >;

export type MergeIncludes<A, B> = {
  // the mark of a polymorphic member's entries is `MergeEntries`' to merge
  [K in Exclude<keyof A | keyof B, typeof specKey | typeof annotationsKey | typeof entriesKey>]: K extends keyof A
    ? K extends keyof B
      ? MergeValueTop<NormalizeValue<NonNullable<A[K]>>, NormalizeValue<NonNullable<B[K]>>>
      : A[K]
    : K extends keyof B
      ? B[K]
      : never;
} & ([keyof AnnotationsOf<A> | keyof AnnotationsOf<B>] extends [never]
  ? {}
  : {
      // The annotation slot folds by OBJECT SPREAD (last wins), never by the
      // branch merge (annotations.md "Conflicts").
      readonly [annotationsKey]: Omit<AnnotationsOf<A>, keyof AnnotationsOf<B>> &
        AnnotationsOf<B>;
    });

// Specs built by `Preload.spec` carry their model as a phantom, so the
// demand side can be derived from the spec alone (`Preloaded<typeof spec>`).
// The key is optional and value-less at runtime — every consumer of a spec
// (merge, RecordType lookups, includes) ignores it structurally; only
// SpecArgsLiteral has to skip it explicitly (it maps every key).
export const specKey = Symbol("orm.preload.model");
export type PreloadSpec<M, I> = I & { readonly [specKey]?: M };

// Every scope arg in a spec is a literal. This is the demand-side gate for
// `Preload.Resolved`: the serves-phantom encodes non-literal SOURCE branches
// as unsatisfiable, but a non-literal DEMAND entry (`never`-typed) would be
// accepted by any same-named source even though the runtime args are
// independent values — so demands with dynamic args are rejected wholesale.
type AggEntryArgsLiteral<G> = G extends { readonly expr: infer E }
  ? [E] extends [null]
    ? true
    : Scope.DNFArgsLiteral<Scope.DNF<E>>
  : false;

type IncludeValuesArgsLiteral<Vs> = Vs extends readonly [infer H, ...infer R]
  ? IncludeValueArgsLiteral<H> extends true
    ? IncludeValuesArgsLiteral<R>
    : false
  : true;

type IncludeValueArgsLiteral<V> = V extends readonly unknown[]
  ? IncludeValuesArgsLiteral<V>
  : V extends { readonly [aggKey]: infer G }
    ? false extends AggEntryArgsLiteral<G> // distributes over the entry union
      ? false
      : V extends { readonly [recordsKey]: infer R }
        ? IncludeValueArgsLiteral<R>
        : true
    : V extends {
          readonly [Scope.exprBrand]: any;
        }
      ? Scope.DNFArgsLiteral<Scope.DNF<V>>
      : V extends { readonly [Scope.scopedKey]: infer E }
        ? Scope.DNFArgsLiteral<Scope.DNF<E>> extends true
          ? SpecArgsLiteral<ChildrenOf<V>>
          : false
        : SpecArgsLiteral<V>;

export type SpecArgsLiteral<I> = [keyof I] extends [never]
  ? true
  : {
        // The model phantom, the annotation slot (annotations.md) and the
        // mark of a polymorphic member's entries are not branches: all
        // skip. An annotation carries no scope args.
        [K in keyof I]-?: K extends typeof specKey | typeof annotationsKey | typeof entriesKey
          ? true
          : IncludeValueArgsLiteral<NonNullable<I[K]>>;
      }[keyof I] extends true
    ? true
    : false;

// ============================== runtime ==================================

export const $state = Symbol("orm.record.state");

/** One resolved aggregate demand of a branch: its include node (the batched
 * scalar), the serving identity handle verbs look up, the row key the
 * adapter attached the raw value under, and the decoder (count → number,
 * sum/avg → number|null, min/max through the column's own codec). */
export type ResolvedAggregate = {
  readonly agg: Query.Aggregate.Verb;
  /** Normalized (verb, what it reads, scope-set) identity — see aggregateServeKey. */
  readonly serveKey: string;
  readonly alias: string;
  readonly node: Query.IncludeNode;
  readonly decode: (raw: unknown) => unknown;
};

/** What one target's rows load under an include: the class they become,
 * the scope they were filtered by (null for the whole set) and the tree
 * attached to each. */
export type ResolvedBranch = {
  readonly target: any;
  readonly dnf: Scope.RuntimeDNF | null;
  readonly children: ResolvedTree;
};

/** One include entry, resolved. A single-target entry is itself the branch
 * of its target; a polymorphic one has a branch per target in
 * `targetsByType`, no `target` and no `children` of its own, and a `dnf`
 * that is null when every target loads whole and empty (no set serves the
 * member read as a whole) when any is scoped. */
export type ResolvedInclude = ResolvedBranch & {
  readonly association: Association.Any;
  /** Polymorphic branch only: type-column value → that target's branch. */
  readonly targetsByType?: ReadonlyMap<string, ResolvedBranch>;
  /** The record branch's node — absent for an aggregate-only include. */
  readonly node?: Query.IncludeNode;
  /** The raw spec value this entry resolved from — kept so record.include can
   * merge new demands with what is already loaded. */
  readonly raw: unknown;
  /** Through branch only: the descent keys from a first-hop join row down to
   * a target row (the node tree is path-shaped; extraction happens at store
   * time). Alternating steps: even indexes are belongsTo hops (pluck one),
   * odd indexes are hasMany hops (flatten arrays). */
  readonly through?: { readonly path: readonly string[] };
  /** Aggregate demands riding this branch (aggregate-preloads.md). */
  readonly aggregates?: readonly ResolvedAggregate[];
};
export type ResolvedTree = {
  readonly [key: string]: ResolvedInclude;
  readonly [annotationsKey]?: readonly ResolvedAnnotation[];
  readonly [specsKey]?: readonly AnnotationSpec[];
};

/** A resolved tree's include nodes, in key order: each branch's record
 * node (absent for an aggregate-only branch) plus one aggregate node per
 * resolved demand. (Object.values skips the symbol-keyed slots.) */
export const includeNodesOf = (tree: ResolvedTree): Query.IncludeNode[] =>
  (Object.values(tree) as ResolvedInclude[]).flatMap((entry) => [
    ...(entry.node === undefined ? [] : [entry.node]),
    ...(entry.aggregates ?? []).map((aggregate) => aggregate.node),
  ]);

export type PreloadBranch = {
  readonly dnf: Scope.RuntimeDNF | "all";
  readonly target: any;
  readonly children: ResolvedTree;
  /** A singular branch a WRITE built (writes.md §3): the member is the
   * record itself, by reference, not a view over it (its type is the
   * record's own, with no scope-call surface). A polymorphic member is the
   * one exception: a view that adds `is(Target)`, made for this parent
   * alone, since the program may pass one record to parents of different
   * models. */
  readonly bare?: true;
  /** Materialized target records: array for hasMany, record|null otherwise. */
  readonly value: unknown;
  /** A polymorphic branch an include loaded: each target's own branch, by
   * the type value that names it, which `member.is(Target)` is served
   * from. */
  readonly targetsByType?: ReadonlyMap<string, ResolvedBranch>;
};

export type RecordState = {
  readonly cls: any;
  readonly adapter: Adapter;
  readonly row: Adapter.Row;
  readonly preloads: Map<string, PreloadBranch>;
  /** Preloaded aggregate values, per association then per serveKey (the
   * normalized (verb, column, scope-set) identity) — DECODED at store time.
   * Serving is exact-identity only: there are no rows to re-filter, so the
   * subset rule that powers record serving has no analogue here. */
  readonly aggregates: Map<string, Map<string, unknown>>;
  /** The raw spec value each stored branch resolved from — what
   * record.include merges new demands against (covers aggregate-only
   * branches, which store no PreloadBranch). */
  readonly rawIncludes: Map<string, unknown>;
  /** Memoized handles, per association then per scope chain (two-level so
   * keys never need a delimiter and a branch refresh is one delete) —
   * identity stability. */
  readonly chains: Map<string, Map<string, unknown>>;
  /** Memoized lazy loads per association then per scope chain:
   * `Effect.cached` effects, so both views share one run per record
   * (effect.md §2), in flight and settled alike, failures included. */
  readonly lazy: Map<string, Map<string, Effect.Effect<unknown, Orm.ReadError>>>;
  /** Memoized lazy aggregate statements, per association then per serve
   * identity (verb, column, scope set), the same two-level shape. */
  readonly lazyAggregates: Map<string, Map<string, Effect.Effect<unknown, Orm.ReadError>>>;
  /** The served singular views over THIS record, per association key then
   * per chain key: the proxy a parent hands out when this record is its
   * served belongsTo or polymorphic belongsTo child. Memoized here, on the
   * child, so every parent that shares the record (one row object under
   * several parents, immutable-records.md) hands out the same view and
   * `charges[0].paymentMethod === charges[1].paymentMethod` holds. The view
   * captures the FIRST parent that served it. That is safe for exactly
   * those two kinds, and oneHandle memoizes here for no other: a belongsTo
   * anchor and its lazy chains depend on the parent only through the
   * foreign-key value and the adapter, and every sharing parent's foreign
   * key is this record's id, loaded by the same statement on the same
   * adapter, so the first parent's conditions are every parent's. A
   * hasOne or hasOneThrough target can be shared too (a through path's
   * last hop is a belongsTo node), but its anchor routes by the PARENT's
   * id, so those views stay per parent (the parent's `chains` memo). */
  readonly views: Map<string, Map<string, unknown>>;
  /** The stored polymorphic references read off the row (`handle.ref`),
   * per member key: parsed once per record, so two reads are one object. */
  readonly refs: Map<string, { readonly type: string; readonly id: unknown } | undefined>;
  /** Decoded annotation values by member name (annotations.md), with the
   * resolved entry beside each (the serializer encodes through its
   * schema). */
  readonly annotations: Map<string, { readonly value: unknown; readonly entry: ResolvedAnnotation }>;
  /** The specs the stored values resolved from; record.include re-runs
   * them merged with the new demand. */
  readonly rawAnnotations: readonly AnnotationSpec[];
};

/** The per-chain memo map for one association, created on first use. */
const memoFor = <V>(maps: Map<string, Map<string, V>>, key: string) => {
  const existing = maps.get(key);
  if (existing) return existing;
  const created = new Map<string, V>();
  maps.set(key, created);
  return created;
};

export const stateOf = (record: any): RecordState => record[$state];

const matcherFor = (
  adapter: Adapter,
  columns?: Matcher.Extension["columns"],
): Matcher.Instance =>
  Matcher.forAdapter(adapter, Orm.config.matcher, { columns });

/** The `columns` hook for serving a scope chain over a loaded branch: the
 * branch target's columns, plus those of its directly reachable association
 * targets (every target of a polymorphic member) — the one level a correlated `exists` inside the chain can reach.
 * Resolution is side-effect-free (`peekTarget`); an unresolved target is
 * simply unknown, which degrades comparison to the primitives' order. */
const chainColumns = (target: any): Matcher.Extension["columns"] => {
  const root = Reflect_.of(target);
  return (table) => {
    if (table === root.table) return root.columnsByName;
    for (const association of root.associations.values()) {
      const targets =
        association.kind === "polymorphicBelongsTo"
          ? (Association.peekPolymorphicTargets(association) ?? [])
          : [Association.peekTarget(association as Association.Targeted)];
      for (const cls of targets) {
        if (cls === undefined) continue;
        const meta = Reflect_.of(cls);
        if (meta.table === table) return meta.columnsByName;
      }
    }
    return undefined;
  };
};

/** One load's record memo (immutable-records.md "Record sharing per row
 * object"): the adapter's row object to the record built over it, so a
 * row the adapter attached under several parents materializes as one
 * record instance reachable from every parent. Created once per statement
 * (a relation read, a lazy load, an include call) and threaded through
 * every nested materialization; never module state. The key is the row
 * object and never the id: a row object comes from exactly one statement
 * under exactly one include node, so class, children tree, and annotations
 * are the same at every hit and the memo never merges two loadednesses. */
export type MaterializeMemo = WeakMap<Adapter.Row, unknown>;

export const materialize = (
  cls: any,
  row: Adapter.Row,
  adapter: Adapter,
  tree: ResolvedTree,
  memo: MaterializeMemo,
): any => {
  const shared = memo.get(row);
  if (shared !== undefined) return shared;
  const meta = Reflect_.of(cls);
  const record: any = new cls();
  const state: RecordState = {
    cls,
    adapter,
    row,
    preloads: new Map(),
    aggregates: new Map(),
    rawIncludes: new Map(),
    chains: new Map(),
    lazy: new Map(),
    lazyAggregates: new Map(),
    views: new Map(),
    refs: new Map(),
    annotations: new Map(),
    rawAnnotations: tree[specsKey] ?? [],
  };
  Object.defineProperty(record, $state, { value: state });
  memo.set(row, record);
  // Everything this row decodes (its columns, its nested preloads, its
  // aggregate and annotation values) names this model on failure: nested
  // include rows decode through here too, and stamp their own.
  try {
    const decoded = meta.decode(row);
    for (const prop of meta.columnNames.keys()) record[prop] = decoded[prop];
    for (const [key, entry] of Object.entries(tree)) storePreload(record, key, entry, row, memo);
    storeAnnotations(record, tree[annotationsKey] ?? [], row);
  } catch (error) {
    throw Failure.fromModel(error, meta.name);
  }

  for (const key of meta.associations.keys())
    Object.defineProperty(record, key, {
      configurable: true,
      // The class field this replaces was enumerable; a handle is not data,
      // so keys, spread, and the JSON protocol see columns only.
      enumerable: false,
      get: () => handleFor(record, key, []),
    });

  // The write verbs (writes.md §1): own, non-enumerable, so keys, spread
  // and the JSON protocol see columns only, like the handles.
  Object.defineProperty(record, "update", {
    configurable: true,
    value: (changes: unknown) =>
      EffectPromise.make(() => Write.update(record, changes as { readonly [prop: string]: unknown })),
  });
  Object.defineProperty(record, "delete", {
    configurable: true,
    value: () => EffectPromise.make(() => Write.delete_(record)),
  });
  // What the model itself declares under either name stays, a column, an
  // association or a method (`BoundVerbs`).
  if (!("on" in record)) Object.defineProperty(record, "on", {
    configurable: true,
    value: (to: Adapter) => {
      const bound = materialize(cls, row, to, {}, new WeakMap());
      // what this record shows, which is not its row after `keepColumns`:
      // the lock version it was read at above all
      for (const prop of meta.columnNames.keys()) bound[prop] = record[prop];
      return bound;
    },
  });
  if (!("lock" in record)) Object.defineProperty(record, "lock", {
    configurable: true,
    value: (options?: LockOptions) => {
      const lock = rowLock(options, `lock on a ${meta.name} record`);
      if (lock.onLocked === "skip")
        throw new Error(
          `lock on a ${meta.name} record takes no skipLocked: a skipped row would read as a missing one. ` +
            `Use ${meta.name}.lock({ skipLocked: true }).find(id).`,
        );
      return EffectPromise.make(() => lockRecord(record, lock));
    },
  });

  // The door is built on first access and then replaces this getter, so a
  // record that never calls include pays one closure, as before.
  Object.defineProperty(record, "include", {
    configurable: true,
    get: () => {
      const door = Object.assign(
        (includes: unknown) => EffectPromise.make(() => includeInto(record, includes, false)),
        {
          keepColumns: (includes: unknown) =>
            EffectPromise.make(() => includeInto(record, includes, true)),
        },
      );
      Object.defineProperty(record, "include", { configurable: true, value: door });
      return door;
    },
  });

  return record;
};

/** The record `update` returns inherits the receiver's loaded state
 * (writes.md §1): every preloaded branch, its raw spec, its aggregates,
 * and the annotations, except the branches named in `dropped` (those
 * routed through a changed column). Annotation members are defined on the
 * new record the way `storeAnnotations` defines them. The new record was
 * materialized from the returned row with no tree, so its state is
 * empty before this. */
export const inheritState = (from: any, to: any, dropped: ReadonlySet<string>): void => {
  const source = stateOf(from);
  const target = stateOf(to);
  for (const [key, branch] of source.preloads) if (!dropped.has(key)) target.preloads.set(key, branch);
  for (const [key, raw] of source.rawIncludes) if (!dropped.has(key)) target.rawIncludes.set(key, raw);
  for (const [key, values] of source.aggregates) if (!dropped.has(key)) target.aggregates.set(key, values);
  for (const [key, stored] of source.annotations) {
    target.annotations.set(key, stored);
    const enumerable = stored.entry.enumerable ?? Orm.config.annotations?.enumerable ?? true;
    Object.defineProperty(
      to,
      key,
      enumerable
        ? { value: stored.value, enumerable: true, writable: false, configurable: true }
        : { get: () => target.annotations.get(key)?.value, enumerable: false, configurable: true },
    );
  }
  (target as { rawAnnotations: readonly AnnotationSpec[] }).rawAnnotations = source.rawAnnotations;
};

/** Construction only (a record's loadedness never changes after
 * materialize): decodes each entry from its positional alias into state
 * and defines the member: an own read-only data property when enumerable
 * (spreads, keys, snapshots see it; assignment throws in strict mode), else
 * a hidden getter reading state, the association-handle shape. A missing
 * alias is refused by name (annotationValue): an adapter may never return
 * rows without the arm. */
const storeAnnotations = (
  record: any,
  entries: readonly ResolvedAnnotation[],
  row: Adapter.Row,
): void => {
  const state = stateOf(record);
  const what = `includes on model ${Reflect_.of(state.cls).name}`;
  entries.forEach((entry, index) => {
    const value = entry.decode(annotationValue(row, index, what));
    state.annotations.set(entry.key, { value, entry });
    const enumerable = entry.enumerable ?? Orm.config.annotations?.enumerable ?? true;
    Object.defineProperty(
      record,
      entry.key,
      enumerable
        ? { value, enumerable: true, writable: false, configurable: true }
        : {
            get: () => state.annotations.get(entry.key)?.value,
            enumerable: false,
            configurable: true,
          },
    );
  });
};

/** The preloaded value of a singular branch. `branch` is undefined for a
 * polymorphic row with no reference: a child attached under one is the
 * adapter's contract violation (not drift), a defect. */
const materializeOne = (
  branch: ResolvedBranch | undefined,
  key: string,
  raw: unknown,
  state: { readonly cls: any; readonly adapter: Adapter },
  memo: MaterializeMemo,
): unknown => {
  if (raw === null || raw === undefined) return null;
  if (branch === undefined)
    throw new Error(
      `A child row was attached under "${key}" on ${Reflect_.of(state.cls).name}, but the row holds ` +
        `no polymorphic reference to resolve its class; the adapter's rows ` +
        `violate the include contract.`,
    );
  return materialize(branch.target, raw as Adapter.Row, state.adapter, branch.children, memo);
};

// A polymorphic row's class comes from the PARENT row's stored reference:
// undefined when the row holds no reference. A stored type the program
// does not declare is database drift under a correct program, so it is the
// typed decode failure on the parent's model, whether or not a child row
// was attached (the lazy read fails the same way).
const polymorphicBranchOf = (
  entry: ResolvedInclude,
  parentRow: Adapter.Row,
  parentName: string,
): ResolvedBranch | undefined => {
  // Polymorphic branches always carry their node (they cannot be
  // aggregate-only — resolveIncludes refuses markers there).
  const node = entry.node! as Extract<
    Query.IncludeNode,
    { kind: "polymorphicBelongsTo" }
  >;
  const parsed = Polymorphic.read(node.ref, parentRow);
  if (parsed === null) return undefined;
  const branch = entry.targetsByType!.get(parsed.type);
  if (!branch)
    throw new Failure.DecodeFailed({
      model: parentName,
      cause: new Failure.DecodeFailed.UnknownPolymorphicType({
        model: parentName,
        key: node.key,
        type: parsed.type,
        declared: [...entry.targetsByType!.keys()],
      }),
    });
  return branch;
};

// A through branch's adapter rows are first-hop JOIN rows with the rest of
// the path nested inside; extraction walks the descent keys (belongsTo steps
// pluck, hasMany steps flatten) and dedupes by target id — the lazy path
// loads via `id IN (nested hop subqueries)`, which returns each target once,
// so duplicate join rows must not duplicate targets here either
// (preload ≡ lazy ≡ matcher).
const extractThrough = (
  raw: unknown,
  path: readonly string[],
): Adapter.Row[] => {
  let rows: Adapter.Row[] = Array.isArray(raw) ? (raw as Adapter.Row[]) : [];
  path.forEach((step, index) => {
    rows =
      index % 2 === 0
        ? (rows
            .map((row) => row[step])
            .filter(
              (value) => value !== null && value !== undefined,
            ) as Adapter.Row[])
        : rows.flatMap((row) =>
            Array.isArray(row[step]) ? (row[step] as Adapter.Row[]) : [],
          );
  });
  const picked: Adapter.Row[] = [];
  const seen = new Set<unknown>();
  for (const row of rows) {
    const id = row["id"];
    const dedupeKey = id === undefined ? row : id;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    picked.push(row);
  }
  return picked;
};

/** Construction only, like storeAnnotations: one branch of the resolved
 * tree into state, its children materialized. */
const storePreload = (
  record: any,
  key: string,
  entry: ResolvedInclude,
  row: Adapter.Row,
  memo: MaterializeMemo,
) => {
  const state = stateOf(record);
  state.rawIncludes.set(key, entry.raw);
  if (entry.aggregates !== undefined) {
    const values = new Map<string, unknown>();
    for (const aggregate of entry.aggregates)
      values.set(aggregate.serveKey, aggregate.decode(row[aggregate.alias]));
    state.aggregates.set(key, values);
  }
  // Aggregate-only branch: no record rows to store.
  if (entry.node === undefined) return;
  const raw = row[key];
  // The branch a singular value is built from: the entry itself, or the one
  // of the target the row's reference names. It is read before the null
  // check so an undeclared type fails the row even when no child row was
  // attached.
  const branch =
    entry.targetsByType === undefined
      ? entry
      : polymorphicBranchOf(entry, row, Reflect_.of(state.cls).name);
  const value = entry.through
    ? (() => {
        const rows = extractThrough(raw, entry.through.path);
        return entry.association.kind === "hasManyThrough"
          ? rows.map((r) =>
              materialize(entry.target, r, state.adapter, entry.children, memo),
            )
          : rows[0]
            ? materialize(entry.target, rows[0], state.adapter, entry.children, memo)
            : null;
      })()
    : entry.association.kind === "hasMany"
      ? (Array.isArray(raw) ? raw : []).map((r) =>
          materialize(entry.target, r as Adapter.Row, state.adapter, entry.children, memo),
        )
      : materializeOne(branch, key, raw, state, memo);
  // A required singular member with no row on a PLAIN branch is drift
  // (writes.md §7); a scoped branch may be absent by its filter.
  if (value === null && (branch?.dnf ?? null) === null && Reflect_.required(state.cls, key, entry.association))
    throw missingRequired(state.cls, key, entry.association, row);
  state.preloads.set(key, {
    dnf: entry.dnf ?? "all",
    target: entry.target,
    children: entry.children,
    value,
    ...(entry.targetsByType === undefined ? {} : { targetsByType: entry.targetsByType }),
  });
};

/** The drift failure for a required member that found no row: the key
 * value is what the lookup used (the foreign key, the polymorphic id, the
 * owner's own id for a has side), read from the owner's row. */
const missingRequired = (
  cls: any,
  key: string,
  association: Association.Any,
  row: Adapter.Row,
): Failure.DecodeFailed => {
  const model = Reflect_.of(cls).name;
  const id =
    association.kind === "belongsTo"
      ? row[Reflect_.belongsToForeignKey(cls, key, association)]
      : association.kind === "polymorphicBelongsTo"
        ? Polymorphic.read(Reflect_.polymorphicRef(cls, key, association), row)?.id
        : row["id"];
  return new Failure.DecodeFailed({
    model,
    cause: new Failure.DecodeFailed.MissingRequiredAssociation({ model, key, id }),
  });
};

/** A hasOne that is the first row of an ordered relation
 * (has-one-relation-target.md) takes no writes and has no native anchor:
 * the refusal each of those doors raises, by name. */
const firstRowRefusal = (cls: any, key: string, what: string, instead: string): Error =>
  new Error(
    `"${key}" on ${Reflect_.of(cls).name} is the first row of an ordered relation: ${what}. ${instead}`,
  );
const isFirstRow = (association: Association.Any): boolean =>
  association.kind === "hasOne" && association.first;

/** The key a handle's memos are kept under. `narrowed` is the target class
 * of a polymorphic member read through `is(Target)`, a handle of its own
 * beside the member's: everywhere below, a polymorphic association with
 * `narrowed` behaves as a belongsTo to that class, and without it as the
 * member that spans every target (`spans`). */
const memoKey = (key: string, narrowed: any): string =>
  narrowed === undefined ? key : `${key}.is(${Reflect_.of(narrowed).name})`;

/** Whether the handle stands for rows of several tables, so it has no
 * scope calls, no native anchor, and an `is`. */
const spans = (association: Association.Any, narrowed: any): boolean =>
  association.kind === "polymorphicBelongsTo" && narrowed === undefined;

/** `member.is(Target)` on a record's polymorphic member. */
const narrowHandle =
  (record: any, key: string, association: Association.PolymorphicBelongsTo<any>) =>
  (target: unknown): any =>
    handleFor(record, key, [], Reflect_.narrowedTarget(stateOf(record).cls, key, association, target));

const handleFor = (
  record: any,
  key: string,
  chain: readonly Scope.RuntimeEntry[],
  narrowed?: any,
): any => {
  const state = stateOf(record);
  const chains = memoFor(state.chains, memoKey(key, narrowed));
  const chainKey = Scope.chainKey(chain);
  if (chains.has(chainKey)) return chains.get(chainKey);
  const association = Reflect_.of(state.cls).associations.get(key)!;
  const handle =
    association.kind === "hasMany" || association.kind === "hasManyThrough"
      ? manyHandle(record, key, association, chain)
      : oneHandle(record, key, association, chain, narrowed);
  chains.set(chainKey, handle);
  return handle;
};

type ServedResult = { served: true; value: unknown } | { served: false };

/** The loaded branch a handle reads: the member's own, or for
 * `member.is(Target)` that target's part of it. The row the part holds is
 * the member's when it is a Target, and none otherwise. */
const branchFor = (state: RecordState, key: string, narrowed: any): PreloadBranch | undefined => {
  const branch = state.preloads.get(key);
  if (branch === undefined || narrowed === undefined) return branch;
  const part = branch.targetsByType?.get(Reflect_.of(narrowed).name);
  return {
    dnf: part?.dnf ?? "all",
    target: narrowed,
    children: part?.children ?? {},
    value: branch.value !== null && stateOf(branch.value).cls === narrowed ? branch.value : null,
  };
};

// The subset-match rule, runtime side. Exact-match access returns the stored
// rows with no matcher involved (so even a scope with in-memory-unevaluable
// conditions serves its own exact path); derived paths matcher-filter the
// stored union by the requested chain's FULL conditions (the subset check
// only guarantees containment).
const resolveServed = (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
  narrowed?: any,
): ServedResult => {
  const state = stateOf(record);
  const branch = branchFor(state, key, narrowed);
  if (!branch) return { served: false };
  if (chain.length === 0)
    return branch.dnf === "all"
      ? { served: true, value: branch.value }
      : { served: false };
  const exact =
    branch.dnf !== "all" &&
    branch.dnf.length === 1 &&
    Scope.setEqual(branch.dnf[0]!, chain);
  if (exact) return { served: true, value: branch.value };
  // The global switch over the matcher's one implicit use: with derived
  // serving disabled, every non-exact chain goes back to the database. The
  // exact and bare paths above never used the matcher and stay on; explicit
  // uses (FakeAdapter evaluation, registered ops) are not governed. The
  // config FIELD is typed as the Registry-declared literal (the configure-
  // site coherence check); this internal read is a plain boolean.
  if (
    (Orm.config.matcher as { enabled?: boolean } | undefined)?.enabled === false
  )
    return { served: false };
  if (branch.dnf !== "all" && !Scope.servedBy(branch.dnf, chain))
    return { served: false };
  const conditions = scopeChainConditions(branch.target, chain);
  const matcher = matcherFor(state.adapter, chainColumns(branch.target));
  // Degrade, never throw, when a derived subset needs an evaluator this
  // matcher lacks (subquery conditions without table access): fall back to a
  // lazy query — sound, and property access must not crash.
  if (!matcher.supports(conditions)) return { served: false };
  const targetMeta = Reflect_.of(branch.target);
  const matches = (target: any) =>
    matcher.evaluateAll(conditions, targetMeta.rowOf(target), targetMeta.table);
  return association.kind === "hasMany" || association.kind === "hasManyThrough"
    ? { served: true, value: (branch.value as any[]).filter(matches) }
    : {
        served: true,
        value:
          branch.value !== null && matches(branch.value) ? branch.value : null,
      };
};

/** The id a polymorphic member's stored reference holds, as `target`'s id
 * column holds it, when the reference names `target`; undefined when it
 * names another model or none. */
const narrowedId = (
  record: any,
  key: string,
  association: Association.PolymorphicBelongsTo<any>,
  target: any,
): unknown => {
  const state = stateOf(record);
  const meta = Reflect_.of(target);
  const ref = Reflect_.polymorphicRef(state.cls, key, association);
  return Failure.decodingSync(Reflect_.of(state.cls).name, () => {
    const parsed = Polymorphic.read(ref, state.row);
    return parsed?.type === meta.name
      ? Polymorphic.targetId(ref, parsed, Reflect_.referenceIdKind(target, ref))
      : undefined;
  });
};

/** The target-side conditions a handle denotes (foreign key or polymorphic routing
 * plus the chained scope calls), shared by lazy loads and the native `.query`
 * anchor. The target class must already be resolved. A belongsTo whose
 * foreign key is null denotes NO rows: the anchor cannot short-circuit the
 * way a lazy load does, so it gets an always-false condition (`in []`). */
export const handleConditions = (
  record: any,
  key: string,
  association: Exclude<Association.Any, Association.Through>,
  target: any,
  chain: readonly Scope.RuntimeEntry[],
  action: string,
): Query.Condition[] => {
  const state = stateOf(record);
  const conditions: Query.Condition[] = [];
  if (association.kind === "belongsTo" || association.kind === "polymorphicBelongsTo") {
    // A polymorphic member reaches here narrowed to `target`: the id its
    // reference holds, when the reference names that target.
    const foreignValue =
      association.kind === "belongsTo"
        ? state.row[Reflect_.belongsToForeignKey(state.cls, key, association)]
        : narrowedId(record, key, association, target);
    conditions.push(
      foreignValue === null || foreignValue === undefined
        ? { operand: { column: "id" }, op: "in", value: [] }
        : { operand: { column: "id" }, op: "eq", value: foreignValue },
    );
  } else {
    const id = record.id;
    if (id === undefined)
      throw new Error(
        `Cannot ${action} "${key}" on ${Reflect_.of(state.cls).name}: the ` +
          `record has no "id" column value.`,
      );
    const routing = Reflect_.polymorphicRouting(state.cls, key, association, target);
    if (routing) conditions.push(...routing.ownerConditions(id));
    else
      conditions.push({
        operand: {
          column: Reflect_.hasForeignKey(state.cls, key, association, target),
        },
        op: "eq",
        value: id,
      });
    // A relation target's own conditions say which of the owner's rows
    // belong to the member (has-one-relation-target.md).
    const related = Reflect_.relationTarget(state.cls, key, association);
    conditions.push(...(related?.conditions ?? []));
    // A scope call on a first-row member is "the first row, if it is in
    // the scope": the scope applies to that one row, not to the rows the
    // first is taken from. The row is named by id, through the scalar
    // that reads the first row's id for this owner.
    if (related?.first !== undefined && chain.length > 0) {
      const targetMeta = Reflect_.of(target);
      return [
        {
          operand: {
            scalar: {
              model: targetMeta.name,
              table: targetMeta.table,
              first: related.first,
              select: { operand: { column: "id" } },
              conditions,
            },
          },
          op: "eq",
          outerColumn: "id",
          outerTable: targetMeta.table,
        },
        ...scopeChainConditions(target, chain),
      ];
    }
  }
  conditions.push(...scopeChainConditions(target, chain));
  return conditions;
};

/** The routing condition of a through association: membership in the path's
 * exit-fk projection for this owner — one nested semi-join condition per
 * hop, innermost first:
 * `id IN (SELECT <exit fk> FROM <hop n> WHERE <entry fk> IN ( … WHERE
 * <hop 0 entry fk> = <owner id>))`.
 * Shared by lazy loads (where the executing stack picks the plan: inline SQL or a
 * client-side split, recursively) and the native anchor (where the adapter
 * must inline it — see handleQuery's capability demand). All hop classes
 * must already be resolved. DISTINCT by target id by construction: `IN`
 * returns each target once, however many join rows point at it. */
export const throughCondition = (
  ownerCls: any,
  key: string,
  association: Association.Through,
  hopClasses: readonly any[],
  target: any,
  ownerId: unknown,
): Query.Condition => {
  const hops = Reflect_.throughHops(
    ownerCls,
    key,
    association,
    hopClasses,
    target,
  );
  const [first, ...rest] = hops;
  let subquery: Query.Subquery = {
    model: first!.model,
    table: first!.table,
    select: first!.outFk,
    conditions: [{ operand: { column: first!.inFk }, op: "eq", value: ownerId }],
  };
  for (const hop of rest)
    subquery = {
      model: hop.model,
      table: hop.table,
      select: hop.outFk,
      conditions: [{ operand: { column: hop.inFk }, op: "in", subquery }],
    };
  return { operand: { column: "id" }, op: "in", subquery };
};

/** The native anchor for a handle: the association's routing conditions plus
 * the chain, pre-applied through the record's OWN executor — a record loaded
 * inside a transaction anchors on the transaction. A polymorphic belongsTo
 * has no single table to anchor and reaches here only narrowed to a target.
 * A through handle anchors
 * on the TARGET table with its semi-join condition pre-applied — native
 * builders execute later, outside statement dispatch (no plugin sees them),
 * so the adapter compiles subqueries inline by `query`'s own contract. */
const handleQuery = (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
  narrowed?: any,
): unknown => {
  const state = stateOf(record);
  const owner = Reflect_.of(state.cls).name;
  if (!state.adapter.query)
    throw new Error(
      `"${key}".query on ${owner}: the record's adapter exposes no native ` +
        `query surface (no \`query\` capability). Reach it through a ` +
        `database-backed adapter, or use the portable relation API.`,
    );
  // The anchor's builders carry the member's WHERE, which for a first-row
  // member admits every row the first is taken from: an update or delete
  // built on it would not be confined to the first row.
  if (isFirstRow(association))
    throw firstRowRefusal(
      state.cls,
      key,
      "it has no native .query anchor (the anchor's WHERE would cover every row the first is taken from)",
      "Anchor on the target model, or load the member and write the record.",
    );
  // Callers guard the kind at the proxy layer (a member that spans its
  // targets falls through to the record); the cast records that guarantee.
  const target = narrowed ?? Association.syncTarget(association as Association.Targeted);
  if (!target)
    throw new Error(
      `"${key}".query on ${owner}: the association's code-split target has ` +
        `not resolved yet — await the association (or any query touching ` +
        `it) once, then anchor.`,
    );
  if (
    association.kind === "hasManyThrough" ||
    association.kind === "hasOneThrough"
  ) {
    // The pre-applied `id IN (<join table>)` subquery goes to the native
    // surface INLINE — a native builder runs later, outside statement
    // dispatch, so no plugin can split it. That is `query`'s contract:
    // exposing the anchor means accepting the full condition IR.
    const hopClasses = Association.syncHops(association);
    if (!hopClasses)
      throw new Error(
        `"${key}".query on ${owner}: a code-split join model on the ` +
          `association's path has not resolved yet — await the association ` +
          `(or any query touching it) once, then anchor.`,
      );
    const id = record.id;
    if (id === undefined)
      throw new Error(
        `Cannot anchor "${key}" on ${owner}: the record has no "id" column value.`,
      );
    return state.adapter.query(Reflect_.of(target).table, [
      throughCondition(state.cls, key, association, hopClasses, target, id),
      ...scopeChainConditions(target, chain),
    ]);
  }
  const conditions = handleConditions(
    record,
    key,
    association,
    target,
    chain,
    "anchor",
  );
  return state.adapter.query(Reflect_.of(target).table, conditions);
};

/** Scope-call chaining for handle property access. Scope-name lookup uses
 * own-property checks (never prototype-ful `in`/index access, which would
 * turn `hasOwnProperty`/`valueOf` into bogus chains). When the target class
 * is not yet synchronously known (a code-split dynamic import still in flight
 * on an UNLOADED association), chaining stays optimistic — except for
 * object-protocol names, so coercion and inspection of a handle behave — and
 * the chain is validated when it executes. */
const chainProp = (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
  prop: string | symbol,
  narrowed?: any,
): unknown => {
  if (typeof prop !== "string") return undefined;
  // No scope calls on a handle over several models: a scope belongs to one.
  if (spans(association, narrowed)) return undefined;
  const chained = (...args: unknown[]) =>
    handleFor(record, key, [...chain, { name: prop, args }], narrowed);
  const target = narrowed ?? Association.syncTarget(association as Association.Targeted);
  if (target)
    return Object.hasOwn(Reflect_.scopeDefs(target), prop)
      ? chained
      : undefined;
  return prop in Object.prototype ? undefined : chained;
};

/** One memoized run shared by both views: `Effect.cached` memoizes the
 * first Exit, in flight included, failures included (what the stored
 * promise did). The one `runSync` in the library: `cached` only builds the
 * memo, it runs nothing. */
const memoized = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
  Effect.runSync(Effect.cached(effect));

/** The two protocols a lazy handle answers from the dual value itself,
 * never from a scope chain: the thenable one and the Effect one. */
const HANDLE_RESERVED = new Set(["then", "catch", "finally", "pipe", "asEffect"]);

/** A lazy handle: a Proxy over the dual value, so `await`, `yield*` and
 * `pipe` reach the EffectPromise while scope chains, `query` and the
 * aggregate verbs stay the handle's. Symbols (`Symbol.iterator`), the
 * runtime's own `~effect/` string keys (the type ids, the evaluate key),
 * and the reserved names go to the real instance, bound to it, so
 * `this.make` reads off the instance and not through the trap; nothing of
 * the fiber's protocol can reach the optimistic scope chaining a not yet
 * resolved code-split target falls back to. */
const lazyHandle = (
  pending: EffectPromise<unknown, Orm.ReadError, never>,
  get: (prop: string) => unknown,
): any =>
  new Proxy(pending, {
    get(target, prop) {
      if (typeof prop === "symbol" || prop.startsWith("~effect/"))
        return Reflect.get(target, prop, target);
      if (HANDLE_RESERVED.has(prop)) {
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
      const own = get(prop);
      if (own !== undefined) return own;
      // Fall through to the instance (Object.prototype included) so
      // String(handle), inspection and the like behave.
      return Reflect.get(target, prop, target);
    },
  });

// ----------------------- aggregate verbs (runtime) ------------------------

const AGGREGATE_VERBS = ["count", "sum", "avg", "min", "max", "pluck"] as const;
type AggregateVerb = (typeof AGGREGATE_VERBS)[number];

/** The lazy aggregate statement: the handle's routing conditions plus the
 * chain, collapsed by the adapter — `count` through the dedicated count
 * method, everything else as a zero-key `group` (exactly one row by
 * contract, empty relation included), decoded through the entry codecs. */
const lazyAggregate = Effect.fn("orm.Record.aggregate")(function* (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
  agg: AggregateVerb,
  pick: unknown,
  options: unknown,
  what: string,
) {
  const state = stateOf(record);
  const target = yield* Effect.promise(() =>
    Association.resolveTarget(association as Association.Targeted),
  );
  const { spec, prop } = resolveAggregate(target, agg, pick, options, what);
  const conditions: Query.Condition[] = [];
  if (
    association.kind === "hasManyThrough" ||
    association.kind === "hasOneThrough"
  ) {
    const hopClasses = yield* Effect.promise(() => Association.resolveHops(association));
    // Validates the chain's scopes before any round trip.
    const chainConditions = scopeChainConditions(target, chain);
    const id = record.id;
    if (id === undefined)
      throw new Error(
        `Cannot aggregate "${key}" on ${Reflect_.of(state.cls).name}: the ` +
          `record has no "id" column value.`,
      );
    conditions.push(
      throughCondition(state.cls, key, association, hopClasses, target, id),
      ...chainConditions,
    );
  } else
    conditions.push(
      ...handleConditions(
        record,
        key,
        association as Exclude<Association.Targeted, Association.Through>,
        target,
        chain,
        "aggregate",
      ),
    );
  const targetMeta = Reflect_.of(target);
  if (agg === "count")
    return yield* Execute.count(state.adapter, {
      type: "select",
      model: targetMeta.name,
      table: targetMeta.table,
      conditions,
      order: [],
      includes: [],
    });
  const rows = yield* Execute.group(state.adapter, {
    type: "group",
    model: targetMeta.name,
    table: targetMeta.table,
    conditions,
    keys: [],
    aggregates: { value: spec },
    having: [],
  });
  return yield* Failure.decoding(targetMeta.name, () =>
    decodeAggregate(target, spec, prop, rows[0]?.["value"]),
  );
});

/** One aggregate verb call on a plural handle. Serving order: the aggregate
 * store (exact (verb, column, scope-set) identity, decoded at preload
 * time), then the record branch (the in-memory fold over the served rows —
 * matcher-filtered for derived subsets by resolveServed), then the lazy
 * statement. A served value is returned bare; the lazy statement is the
 * dual, memoized per record by serve identity ("records always", effect.md
 * §2) when the pick has a column identity. Picks resolve against the
 * target's refs like the where-side verbs; a code-split target still in
 * flight cannot have been preloaded (resolveIncludes awaits targets), so
 * it goes straight to the lazy path, which awaits it, uncached (nothing to
 * resolve the pick against yet). */
const aggregateCall =
  (
    record: any,
    key: string,
    association: Association.Any,
    chain: readonly Scope.RuntimeEntry[],
    agg: AggregateVerb,
  ) =>
  (pick?: unknown, options?: unknown) => {
    const state = stateOf(record);
    const what = `"${key}".${agg}(...) on ${Reflect_.of(state.cls).name}`;
    const target = Association.syncTarget(association as Association.Targeted);
    let cacheKey: string | undefined;
    if (target) {
      const { spec, prop, identity } = resolveAggregate(target, agg, pick, options, what);
      // A derived pick is never served: serving identity is a column name
      // (derived-values.md), so it goes straight to the lazy statement.
      if (identity !== undefined) {
        const serveKey = aggregateServeKey(agg, identity, chain);
        const served = state.aggregates.get(key);
        if (served !== undefined && served.has(serveKey)) return served.get(serveKey);
        const branch = resolveServed(record, key, association, chain);
        // An adapter with no `arrayAggregates` refuses a pluck in every load
        // state, below, by name.
        const refused = agg === "pluck" && state.adapter.capabilities?.arrayAggregates !== true;
        if (branch.served && !refused) {
          const records = branch.value as readonly any[];
          const targetMeta = Reflect_.of(target);
          // The database's own steps over the rows the records came from:
          // order, distinct, then decode.
          if (spec.agg === "pluck")
            return decodeAggregate(
              target,
              spec,
              prop,
              matcherFor(state.adapter, chainColumns(target)).aggregate(
                spec,
                records.map((loaded) => stateOf(loaded).row),
                targetMeta.table,
              ),
            );
          const column = prop === undefined ? undefined : targetMeta.columns[prop];
          return foldAggregate(
            spec.agg,
            records,
            prop,
            column,
            // min and max of text: by the adapter's collation, or the column's own
            agg === "min" || agg === "max" ? matcherFor(state.adapter).collationOf(column) : undefined,
          );
        }
        cacheKey = serveKey;
      }
    }
    const run = () => lazyAggregate(record, key, association, chain, agg, pick, options, what);
    // Memoized per returned value at least (what the old lazy thenable did);
    // per record too when the serve identity is known.
    if (cacheKey === undefined) {
      const once = memoized(run());
      return EffectPromise.make(() => once);
    }
    const cache = memoFor(state.lazyAggregates, key);
    let effect = cache.get(cacheKey);
    if (effect === undefined) {
      effect = memoized(run());
      cache.set(cacheKey, effect);
    }
    const cached = effect;
    return EffectPromise.make(() => cached);
  };

const manyHandle = (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
): any => {
  const served = resolveServed(record, key, association, chain);
  if (served.served) {
    const records = served.value as unknown[];
    // A loaded handle is the plain array (effect.md §3): no thenable
    // protocol, so `await` returns the proxy itself and `yield*` is a
    // compile error on this arm.
    return new Proxy(records, {
      get(target, prop, receiver) {
        // A loaded handle's `.query` is still the DATABASE anchor (fresh
        // native builders), never the in-memory set — the surface and its
        // meaning must not flip with preload state.
        if (prop === "query")
          return handleQuery(record, key, association, chain);
        // `create` on a hasMany handle in every state (writes.md §2): the
        // array you hold does not grow; the new child is the return value.
        if (prop === "create" && association.kind === "hasMany")
          return handleCreate(record, key, association, chain);
        // the bulk verbs, routed like `create`; the array you hold does
        // not change either
        if (typeof prop === "string" && isBulkVerb(prop, association))
          return handleBulk(record, key, association, chain, prop);
        // The aggregate verbs are RESERVED names (Model.define refuses
        // colliding scope names), so this never shadows a chain.
        if (
          typeof prop === "string" &&
          (AGGREGATE_VERBS as readonly string[]).includes(prop)
        )
          return aggregateCall(record, key, association, chain, prop as AggregateVerb);
        // Scope calls win over same-named Array members — the surface must
        // not flip with preload state (a scope named `filter` chains whether
        // or not the set is loaded; the array method stays reachable via
        // spread or await).
        const chained = chainProp(record, key, association, chain, prop);
        if (chained) return chained;
        if (prop in target) return Reflect.get(target, prop, receiver);
        return undefined;
      },
    });
  }
  return lazyHandle(
    EffectPromise.make(() => lazyLoad(record, key, association, chain)),
    (prop) => {
      if (prop === "query") return handleQuery(record, key, association, chain);
      if (prop === "create" && association.kind === "hasMany")
        return handleCreate(record, key, association, chain);
      if (isBulkVerb(prop, association)) return handleBulk(record, key, association, chain, prop);
      if ((AGGREGATE_VERBS as readonly string[]).includes(prop))
        return aggregateCall(record, key, association, chain, prop as AggregateVerb);
      return chainProp(record, key, association, chain, prop);
    },
  );
};

/** The bulk verbs a plural handle carries (writes.md §2): `updateAll` and
 * `deleteAll` on hasMany and through handles, `insertAll` on hasMany
 * handles only (a through member has no join row to insert). Reserved
 * names (relation methods), so they never shadow a scope chain. */
const isBulkVerb = (prop: string, association: Association.Any): prop is "updateAll" | "deleteAll" | "insertAll" =>
  prop === "updateAll" || prop === "deleteAll"
    ? association.kind === "hasMany" || association.kind === "hasManyThrough"
    : prop === "insertAll" && association.kind === "hasMany";
const handleBulk =
  (
    record: any,
    key: string,
    association: Association.Any,
    chain: readonly Scope.RuntimeEntry[],
    verb: "updateAll" | "deleteAll" | "insertAll",
  ) =>
  (...args: unknown[]) =>
    EffectPromise.make(() =>
      Write.bulkThrough(
        record,
        key,
        association as Association.HasMany<any> | Association.HasManyThrough<any>,
        chain,
        verb,
        args,
      ),
    );

/** `create` on a handle (writes.md §2): the child's values with the
 * handle's routing (the foreign key, the polymorphic pair, the chain's
 * equalities) as defaults, run through the target's create pipeline over
 * the receiver's adapter. */
const handleCreate =
  (record: any, key: string, association: Association.HasMany<any> | Association.HasOne<any>, chain: readonly Scope.RuntimeEntry[]) =>
  (values: unknown) =>
    EffectPromise.make(() => Write.createThrough(record, key, association, chain, values as { readonly [prop: string]: unknown }));

const oneHandle = (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
  narrowed?: any,
): any => {
  const served = resolveServed(record, key, association, chain, narrowed);
  if (served.served) {
    const target = served.value;
    if (target === null || target === undefined) return undefined;
    const bare = stateOf(record).preloads.get(key)?.bare === true;
    if (bare && chain.length === 0 && association.kind !== "polymorphicBelongsTo") return target;
    // One view per (association key, chain) per target record, memoized on
    // the target (RecordState.views) for the kinds whose anchor depends on
    // the parent only through the foreign key, so a shared child is the
    // same handle under every parent. A has-side view routes by the
    // parent's id and stays per parent; so does a view over a record a
    // write was passed, whose other parents may be of another model or on
    // another adapter.
    const shared =
      !bare && (association.kind === "belongsTo" || association.kind === "polymorphicBelongsTo");
    const views = shared ? memoFor(stateOf(target).views, memoKey(key, narrowed)) : undefined;
    const chainKey = Scope.chainKey(chain);
    if (views?.has(chainKey)) return views.get(chainKey);
    // A proxy over the target record: property access is direct, and the
    // value is the record itself (no thenable protocol, effect.md §3).
    const view = new Proxy(target as object, {
      get(t, prop, receiver) {
        // The native anchor — before the record's own properties, so the
        // surface doesn't flip with preload state (a target column literally
        // named `query` stays reachable on the awaited record, the same
        // regime as the aggregate verbs). A polymorphic member has no single
        // table to anchor until `is(Target)` picks one; the name falls
        // through to the record.
        if (prop === "query" && !spans(association, narrowed))
          return handleQuery(record, key, association, chain, narrowed);
        // `is(Target)`, in every load state, before the record's own members
        // (no column, association or scope may take the name).
        if (prop === "is" && association.kind === "polymorphicBelongsTo" && narrowed === undefined)
          return narrowHandle(record, key, association);
        // Same precedence rule as plural handles: scope calls first, so the
        // surface doesn't flip with preload state.
        const chained = chainProp(record, key, association, chain, prop, narrowed);
        if (chained) return chained;
        if (prop in t) return Reflect.get(t, prop, receiver);
        return undefined;
      },
    });
    views?.set(chainKey, view);
    return view;
  }
  return lazyHandle(
    EffectPromise.make(() => lazyLoad(record, key, association, chain, narrowed)),
    (prop) => {
      if (prop === "query" && !spans(association, narrowed))
        return handleQuery(record, key, association, chain, narrowed);
      // An unloaded hasOne handle creates (writes.md §2); belongsTo,
      // polymorphic and through handles do not.
      if (prop === "create" && association.kind === "hasOne" && chain.length === 0)
        return association.first
          ? () => {
              throw firstRowRefusal(
                stateOf(record).cls,
                key,
                "it takes no create (a created row is the member only if it also sorts first)",
                "Create the row through the hasMany over the same table, or on the target model.",
              );
            }
          : handleCreate(record, key, association, chain);
      if (association.kind === "polymorphicBelongsTo" && narrowed === undefined) {
        if (prop === "ref") return polymorphicReference(record, key, association);
        if (prop === "is") return narrowHandle(record, key, association);
      }
      return chainProp(record, key, association, chain, prop, narrowed);
    },
  );
};

/** The unloaded polymorphic handle's `ref`: the stored reference parsed
 * off the row and its id as the matched target's id column would hold
 * it: under the pair layout decoded through the owner's id column (a
 * Postgres int8 arrives as text, `note.subjectId` decodes it, so does
 * `ref.id`; that column's value type equals every target's id type, the
 * value-type rule, so the type reads the target's id), under the
 * single-column layouts restored through the matched target's id kind,
 * as the load reads it. No statement runs; parsed once per record and member
 * (`RecordState.refs`). A malformed ref, an unreadable id or a type no
 * declared target claims is the same `DecodeFailed` the load raises,
 * thrown here since a reader has no effect to fail; the type is resolved
 * through the declared-targets checks the load runs
 * (`Reflect_.peekPolymorphicTargets`), whose refusals are thrown as they
 * are. The targets must be known without starting an import (a class, or
 * a split import that has settled): before that, a non-null reference is
 * refused by name, the load being the cure; a null one names no target
 * and reads `undefined` regardless. */
const polymorphicReference = (
  record: any,
  key: string,
  association: Association.PolymorphicBelongsTo<Class[]>,
): { readonly type: string; readonly id: unknown } | undefined => {
  const state = stateOf(record);
  if (state.refs.has(key)) return state.refs.get(key);
  const meta = Reflect_.of(state.cls);
  const model = meta.name;
  const ref = Reflect_.polymorphicRef(state.cls, key, association);
  const idProp = ref.layout === "columns" ? meta.propNames.get(ref.idColumn)! : undefined;
  // a null reference names no target, so it reads before the targets settle
  const parsed = Failure.decodingSync(model, () => Polymorphic.read(ref, state.row));
  if (parsed === null) {
    state.refs.set(key, undefined);
    return undefined;
  }
  const targets = Reflect_.peekPolymorphicTargets(state.cls, key, association);
  if (targets === undefined)
    throw new Error(
      `"${key}" on ${model}: ref was read before the member's split targets settled; ` +
        `await the member once and read ref after.`,
    );
  const reference = Failure.decodingSync(model, () => {
    const target = targets.find((cls) => Reflect_.of(cls).name === parsed.type);
    if (target === undefined)
      throw new Failure.DecodeFailed({
        model,
        cause: new Failure.DecodeFailed.UnknownPolymorphicType({
          model,
          key,
          type: parsed.type,
          declared: targets.map((cls) => Reflect_.of(cls).name),
        }),
      });
    // The id as the TARGET's id column decodes it (its type, writes.md
    // §15): the pair layout's id column is the owner's, whose value type
    // the value-type rule makes the target's; a single-column layout
    // restores the stored text or JSON by the target's id kind, then runs
    // it through the target's own id column, so a codec id decodes.
    return {
      type: parsed.type,
      id:
        idProp === undefined
          ? Column.decode(
              Reflect_.of(target).columns["id"]!,
              Polymorphic.targetId(ref, parsed, Reflect_.referenceIdKind(target, ref)),
            )
          : Column.decode(meta.columns[idProp]!, parsed.id),
    };
  });
  state.refs.set(key, reference);
  return reference;
};

const lazyLoad = (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
  narrowed?: any,
): Effect.Effect<unknown, Orm.ReadError> => {
  const state = stateOf(record);
  const lazy = memoFor(state.lazy, memoKey(key, narrowed));
  const chainKey = Scope.chainKey(chain);
  const pending = lazy.get(chainKey);
  if (pending) return pending;
  const effect = memoized(loadStatement(record, key, association, chain, narrowed));
  lazy.set(chainKey, effect);
  return effect;
};

/** The lazy-load statement itself (one per association and chain, memoized
 * by `lazyLoad`). */
const loadStatement = Effect.fn("orm.Record.lazyLoad")(function* (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
  narrowed: any,
) {
    const state = stateOf(record);
    let target: any;
    const conditions: Query.Condition[] = [];
    if (association.kind === "polymorphicBelongsTo") {
      const ref = Reflect_.polymorphicRef(state.cls, key, association);
      const model = Reflect_.of(state.cls).name;
      // Both drift cases are the typed decode failure on this row's model,
      // as on the preload path: a malformed ref (through `decoding`) and a
      // stored type the program does not declare.
      const parsed = yield* Failure.decoding(model, () => Polymorphic.read(ref, state.row));
      if (parsed === null) return undefined;
      const targets = yield* Effect.promise(() =>
        Reflect_.polymorphicTargets(state.cls, key, association),
      );
      // Checked again now the targets have settled: `is(Target)` may have
      // been called while a split one was still loading.
      if (narrowed !== undefined) Reflect_.narrowedTarget(state.cls, key, association, narrowed);
      target = targets.find((cls) => Reflect_.of(cls).name === parsed.type);
      if (!target)
        return yield* Effect.fail(
          new Failure.DecodeFailed({
            model,
            cause: new Failure.DecodeFailed.UnknownPolymorphicType({
              model,
              key,
              type: parsed.type,
              declared: targets.map((cls) => Reflect_.of(cls).name),
            }),
          }),
        );
      // The row names another model than the one asked for: no statement.
      if (narrowed !== undefined && target !== narrowed) return undefined;
      // The id as the target's id column holds it (by layout and id kind),
      // so the condition compares identically in SQL and the in-memory
      // matcher.
      const id = yield* Failure.decoding(model, () =>
        Polymorphic.targetId(ref, parsed, Reflect_.referenceIdKind(target, ref)),
      );
      conditions.push({ operand: { column: "id" }, op: "eq", value: id });
    } else if (
      association.kind === "hasManyThrough" ||
      association.kind === "hasOneThrough"
    ) {
      // One statement — `id IN (nested hop subqueries)`: adapters run the
      // semi-join inline (one round trip); one that can't mounts the
      // lower-uncorrelated-subqueries plugin, which splits it, innermost first, into one round
      // trip per hop + `id IN (literal fks)`. Identical rows either way,
      // and DISTINCT by target id by construction (preload extraction
      // dedupes to agree).
      target = yield* Effect.promise(() => Association.resolveTarget(association));
      const hopClasses = yield* Effect.promise(() => Association.resolveHops(association));
      // Validates the chain's scopes before any round trip.
      const chainConditions = scopeChainConditions(target, chain);
      const id = record.id;
      if (id === undefined)
        throw new Error(
          `Cannot lazy-load "${key}" on ${Reflect_.of(state.cls).name}: the ` +
            `record has no "id" column value.`,
        );
      conditions.push(
        throughCondition(state.cls, key, association, hopClasses, target, id),
        ...chainConditions,
      );
    } else {
      target = yield* Effect.promise(() => Association.resolveTarget(association));
      if (association.kind === "belongsTo") {
        const foreignKey = Reflect_.belongsToForeignKey(state.cls, key, association);
        const foreignValue = state.row[foreignKey];
        if (foreignValue === null || foreignValue === undefined)
          return undefined;
      }
      conditions.push(
        ...handleConditions(record, key, association, target, chain, "lazy-load"),
      );
    }
    const targetMeta = Reflect_.of(target);
    if (association.kind === "polymorphicBelongsTo")
      conditions.push(...scopeChainConditions(target, chain));
    const plural =
      association.kind === "hasMany" || association.kind === "hasManyThrough";
    // A first-row hasOne is its first row under the relation's order
    // (has-one-relation-target.md): an ordinary ordered select, limit 1.
    // (Under a scope call the conditions already name that one row.)
    // An ordered hasMany loads in its order, under a scope call too
    // (ordered-has-many.md).
    const related = Reflect_.relationTarget(state.cls, key, association);
    const first = chain.length === 0 ? related?.first : undefined;
    const rows = yield* Execute.select(state.adapter, {
      type: "select",
      model: targetMeta.name,
      table: targetMeta.table,
      conditions,
      order: first?.order ?? related?.order ?? [],
      includes: [],
      ...(plural ? {} : { limit: 1 }),
    });
    const memo: MaterializeMemo = new WeakMap();
    const records = yield* Failure.decoding(targetMeta.name, () =>
      rows.map((row) => materialize(target, row, state.adapter, {}, memo)),
    );
    // A required singular member with no row is drift (writes.md §7) on
    // the plain handle; a scoped sub-handle may be absent by its filter.
    if (
      !plural &&
      records[0] === undefined &&
      chain.length === 0 &&
      Reflect_.required(state.cls, key, association)
    )
      return yield* Effect.fail(missingRequired(state.cls, key, association, state.row));
    return plural ? records : records[0];
});

/** The one builder behind `record.include(spec)` and
 * `record.include.keepColumns(spec)` (immutable-records.md): after-the-fact
 * preloading in one adapter round trip that returns a new record and never
 * touches the receiver (its state, properties, caches, and handles stay as
 * they are). The new spec is merged with every branch and annotation spec
 * the receiver resolved from and the merged demand is refetched whole, by
 * the receiver's id (the type contract is `I & I2`, so the new record must
 * serve both); the merge is Relation.mergeIncludes, the same one
 * relation.includes chaining and Preload.spec use: additive, same-key
 * scoped branches OR together. The new record is materialized from the
 * fetched row, so its branches, polymorphic classes, annotations,
 * aggregates, and the stored row lazy loads read keys from all agree. Then
 * the plain surface leaves it as decoded (a value the database no longer
 * has never rides on it, and the receiver's query narrowing is gone by
 * construction); `keepColumns` overwrites its column properties with the
 * receiver's current values, runtime writes included, except the
 * association-routing columns (`Reflect_.routingColumns`), which stay the
 * fetched row's so the visible key, the served branch, and a lazy load
 * agree on the target. */
const includeInto = Effect.fn("orm.Record.include")(function* (
  record: any,
  includes: unknown,
  keepColumns: boolean,
) {
  const state = stateOf(record);
  const meta = Reflect_.of(state.cls);
  const id = record.id;
  if (id === undefined)
    throw new Error(
      `Cannot include(...) on a ${meta.name} record with no "id" column value.`,
    );
  // The reflection read happens before the round trip: a routing column
  // that cannot be resolved never follows a statement.
  const routing = keepColumns ? Reflect_.routingColumns(state.cls) : undefined;
  const loaded: { [key: string]: unknown; [annotationsKey]?: readonly AnnotationSpec[] } = {};
  for (const [key, raw] of state.rawIncludes) loaded[key] = raw;
  // Annotation specs already loaded ride along, so the merged demand is
  // re-resolved whole: earlier members refresh, new ones are added, and
  // last-wins folds in composition order (annotations.md).
  if (state.rawAnnotations.length > 0) loaded[annotationsKey] = state.rawAnnotations;
  const tree = yield* resolveIncludes(state.cls, foldIncludeArgument(state.cls, loaded, includes));
  const annotations = tree[annotationsKey] ?? [];
  const rows = yield* Execute.select(state.adapter, {
    type: "select",
    model: meta.name,
    table: meta.table,
    conditions: [{ operand: { column: "id" }, op: "eq", value: id }],
    order: [],
    limit: 1,
    includes: includeNodesOf(tree),
    ...(annotations.length === 0
      ? {}
      : { annotations: { entries: annotations.map((entry) => entry.value) } }),
  });
  const row = rows[0];
  if (!row)
    throw new Error(
      `include(...) failed: the underlying ${meta.name} row (id ${String(id)}) no longer exists.`,
    );
  const memo: MaterializeMemo = new WeakMap();
  const next = yield* Failure.decoding(meta.name, () =>
    materialize(state.cls, row, state.adapter, tree, memo),
  );
  if (routing !== undefined)
    for (const [prop, column] of meta.columnNames)
      if (!routing.has(column)) next[prop] = record[prop];
  return next;
});

/** The builder behind `record.lock()` (row-locking.md): one locked read of
 * the receiver's row, in the caller's transaction. */
const lockRecord = Effect.fn("orm.Record.lock")(function* (record: any, lock: Query.RowLock) {
  const state = stateOf(record);
  const meta = Reflect_.of(state.cls);
  const id = record.id;
  if (id === undefined) throw new Error(`Cannot lock a ${meta.name} record with no "id" column value.`);
  // The record's own transaction while it is open; else the one the caller
  // is in, when it is over the record's own database. A record is usually
  // loaded before the transaction that locks it.
  const ambient = Option.getOrUndefined(yield* Effect.serviceOption(Orm.Adapter)) as Adapter | undefined;
  const current = ambient?.inTransaction === true ? ambient : undefined;
  const adapter =
    state.adapter.inTransaction !== true && current !== undefined && Orm.sameSource(current, state.adapter)
      ? current
      : state.adapter;
  if (adapter.inTransaction !== true)
    throw new Error(
      `lock on a ${meta.name} record: a row lock lasts until its transaction ends, and ` +
        (current === undefined
          ? `there is no transaction here. Lock inside Orm.transaction; in its promise form, name the ` +
            `transaction: record.on(tx).lock().`
          : `this record was loaded over another adapter than the transaction here was opened over. To read it ` +
            `in this one all the same, name it: record.on(tx).lock().`),
    );
  const [row] = yield* Execute.select(adapter, {
    type: "select",
    model: meta.name,
    table: meta.table,
    conditions: [{ operand: { column: "id" }, op: "eq", value: id }],
    order: [],
    limit: 1,
    includes: [],
    lock,
  });
  if (row === undefined) return yield* Effect.fail(new Failure.StaleRecord({ model: meta.name, id }));
  return yield* Failure.decoding(meta.name, () => materialize(state.cls, row, adapter, {}, new WeakMap()));
});

/** Whether two raw spec values are the same demand: the same value, or
 * two plain trees (objects with string keys only) equal key by key. A
 * scoped value, an array or anything carrying a symbol key is compared by
 * identity alone, so a scope expression is never judged equal by shape. */
const sameRawSpec = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  const plain = (value: unknown): value is { readonly [key: string]: unknown } =>
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.getOwnPropertySymbols(value).length === 0;
  if (!plain(a) || !plain(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && sameRawSpec(a[key], b[key]));
};

/** Whether two records resolved from the same loaded state: the same raw
 * spec value under every branch key (`sameRawSpec`) and the same
 * annotation specs, by identity. Records of one query share their spec
 * values, and plain trees compare by shape, so bare records and records
 * loaded with the same plain includes are equal wherever they came from.
 * Scoped branches and annotations spelled separately count as different
 * states, which costs a statement and never a wrong branch. */
const sameLoadedState = (a: RecordState, b: RecordState): boolean => {
  if (a.rawIncludes.size !== b.rawIncludes.size) return false;
  for (const [key, raw] of a.rawIncludes)
    if (!b.rawIncludes.has(key) || !sameRawSpec(b.rawIncludes.get(key), raw)) return false;
  return (
    a.rawAnnotations.length === b.rawAnnotations.length &&
    a.rawAnnotations.every((spec, index) => spec === b.rawAnnotations[index])
  );
};

/** The builder behind `SomeModel.include(records, spec)` and its
 * `keepColumns` variant (immutable-records.md "A list of records"):
 * `includeInto` for a list. The records are grouped by adapter and loaded
 * state, and each group runs one statement, `id in (...)` with the group's
 * merged include nodes, so a record never gains a branch from another
 * record's loaded state. Within a statement a row materializes once: on
 * the plain surface two inputs with one id share one output. Under
 * `keepColumns` every input gets its own output, since each keeps its own
 * column values. The outputs come back in input order. */
export const includeMany = Effect.fn("orm.Record.includeMany")(function* (
  cls: any,
  records: readonly unknown[],
  includes: unknown,
  keepColumns: boolean,
) {
  const meta = Reflect_.of(cls);
  const what = `${meta.name}.include${keepColumns ? ".keepColumns" : ""}(records, ...)`;
  if (!Array.isArray(records)) throw new Error(`${what} takes an array of ${meta.name} records.`);
  const idColumn = meta.columns["id"];
  const wireId = (id: unknown) => Column.encode(idColumn, id);
  type Group = { readonly state: RecordState; readonly members: { readonly index: number; readonly record: any }[] };
  const groups: Group[] = [];
  records.forEach((record, index) => {
    const state =
      typeof record === "object" && record !== null ? ((record as any)[$state] as RecordState | undefined) : undefined;
    if (state === undefined)
      throw new Error(`${what}: element ${index} is not a record. Pass records a query returned.`);
    if (state.cls !== cls)
      throw new Error(
        `${what}: element ${index} is a ${Reflect_.of(state.cls).name} record. ` +
          `Call ${Reflect_.of(state.cls).name}.include for it.`,
      );
    if ((record as any).id === undefined)
      throw new Error(`${what}: element ${index} has no "id" column value.`);
    const group = groups.find((g) => g.state.adapter === state.adapter && sameLoadedState(g.state, state));
    if (group) group.members.push({ index, record });
    else groups.push({ state, members: [{ index, record }] });
  });
  // The reflection read happens before any round trip, as in includeInto.
  const routing = keepColumns ? Reflect_.routingColumns(cls) : undefined;
  // An empty list runs no statement, and its spec is still checked.
  if (records.length === 0) yield* resolveIncludes(cls, foldIncludeArgument(cls, {}, includes));
  const out: unknown[] = new Array(records.length);
  const missing: unknown[] = [];
  for (const { state, members } of groups) {
    const loaded: { [key: string]: unknown; [annotationsKey]?: readonly AnnotationSpec[] } = {};
    for (const [key, raw] of state.rawIncludes) loaded[key] = raw;
    if (state.rawAnnotations.length > 0) loaded[annotationsKey] = state.rawAnnotations;
    const tree = yield* resolveIncludes(cls, foldIncludeArgument(cls, loaded, includes));
    const annotations = tree[annotationsKey] ?? [];
    const ids = [...new Set(members.map(({ record }) => wireId(record.id)))];
    const rows = yield* Execute.select(state.adapter, {
      type: "select",
      model: meta.name,
      table: meta.table,
      conditions: [{ operand: { column: "id" }, op: "in", value: ids }],
      order: [],
      includes: includeNodesOf(tree),
      ...(annotations.length === 0
        ? {}
        : { annotations: { entries: annotations.map((entry) => entry.value) } }),
    });
    const memo: MaterializeMemo = new WeakMap();
    yield* Failure.decoding(meta.name, () => {
      // Rows are matched to inputs through the decoded id's wire form, so
      // a driver that returns the key in another spelling still matches.
      const byId = new Map<unknown, { readonly row: Adapter.Row; readonly record: any; used: boolean }>();
      for (const row of rows) {
        const record = materialize(cls, row, state.adapter, tree, memo);
        byId.set(wireId(record.id), { row, record, used: false });
      }
      for (const { index, record } of members) {
        const found = byId.get(wireId(record.id));
        if (found === undefined) {
          missing.push(record.id);
          continue;
        }
        if (routing === undefined) {
          out[index] = found.record;
          continue;
        }
        // A copy of the root row is a new record over the same child rows,
        // which the memo still shares.
        const next = found.used ? materialize(cls, { ...found.row }, state.adapter, tree, memo) : found.record;
        found.used = true;
        for (const [prop, column] of meta.columnNames) if (!routing.has(column)) next[prop] = record[prop];
        out[index] = next;
      }
    });
  }
  if (missing.length > 0)
    throw new Error(
      `include(...) failed: the underlying ${meta.name} rows (ids ${missing.map(String).join(", ")}) no longer exist.`,
    );
  return out;
});
