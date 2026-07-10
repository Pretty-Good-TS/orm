import { Schema } from "effect";
import { RecordTuple } from "record-tuple";
import TemporalValues from "../query/Temporal.js";
import type Adapter from "../query/Adapter.js";
import Lower from "../query/Lower.js";
import type Query from "../query/Query.js";
import Orm from "../Orm.js";
import Association from "./Association.js";
import {
  materialize,
  type Includes,
  type MergeIncludes,
  type Overlay,
  type RecordType,
  type ResolvedTree,
} from "./Record.js";
import type { ColumnsMatch } from "./Naming.js";
import Reflect_ from "./Reflect.js";
import Scope from "./Scope.js";

// The Relation is the only query builder; statics on the model class are thin
// entry points that create one. It accumulates a plain-data Query IR — nothing
// executes inside the library; terminal methods pass the IR to the resolved
// adapter and decode the returned rows.

// Phantom carrying the type parameters, so machinery (scope narrows
// extraction) can recover them without matching the full structural type.
export const relTypes = Symbol("orm.relation.types");

// ============================ where types ================================

declare const condBrand: unique symbol;
/** A self-contained predicate value from the expression builder (runtime: an
 * IR Condition). Combinators (`Model.or`/`and`/`not`) are wrappers, never
 * chainable methods, so grouping is always explicit. */
export type WhereExpr = { readonly [condBrand]: true };

declare const nativeTableKey: unique symbol;
/** What `Model.native` returns: a WhereExpr carrying the table it was
 * written against as a covariant phantom, so `where` can check it against
 * the relation's table (a literal mismatch fails; a generic `string`-table
 * context accepts any — the same degrade-to-loose as composed filters). The
 * phantom is REQUIRED so a plain WhereExpr never satisfies the native
 * `where` overload — the runtime dispatches on the value's brand. */
export type NativeWhereExpr<T extends string> = WhereExpr & {
  readonly [nativeTableKey]: T;
};

/** Runtime brand distinguishing a `Model.native` value from a criteria
 * object at the `where` argument (symbol-keyed, so no column name can
 * collide; adapters and JSON both ignore it). */
export const nativeBrand = Symbol("orm.native.where");

/**
 * A forwarded native predicate — the query-passthrough escape hatch: a
 * condition written directly against the REGISTERED adapter's own query
 * builder, riding inside an otherwise portable query.
 *
 *     heavy: (q) =>
 *       q.where(Model.native("payment_methods", (eb, sql) =>
 *         sql<SqlBool>`charges_count > failed_count * ${2}`))
 *
 * The mirror image of `relation.filter`: `.filter` exports model predicates
 * INTO hand-written native queries; `native` imports native predicates INTO
 * model queries. The callback's type comes from the adapter's `queryTypes`
 * entry for the table (the kysely adapter hands it an expression builder
 * plus its `sql` template tag — raw SQL enters through the ADAPTER's
 * surface, never as a core IR kind, so it exists exactly where an adapter
 * provides it). The table is named explicitly — a scope body cannot
 * reference its own model class (the define chain precedes it), and the
 * string is checked against the relation's table at `where`, then again at
 * runtime.
 *
 * Deliberately on the UNCHECKED side of the model ↔ schema seam (DB space,
 * snake_case), like `.query` anchors. OPAQUE everywhere else: the matcher
 * reports it unsupported (derived preload serving degrades to a lazy
 * query; exact-match serving is identity-based and unaffected), and any
 * adapter without the `nativeConditions` capability refuses the query up
 * front.
 */
export const native = <T extends Adapter.NativeTables<Orm.DefaultAdapter>>(
  table: T,
  predicate: Adapter.NativeOf<Orm.DefaultAdapter, T>,
): NativeWhereExpr<T> =>
  ({ native: predicate, table, [nativeBrand]: true }) as unknown as NativeWhereExpr<T>;

/** Native predicates execute in the scope of ONE table; this walks freshly
 * added conditions and refuses one declared for a table other than the one
 * it would filter (subquery/exists conditions switch scope to their own
 * table — a native inside a `some(...)` filter names the TARGET's table).
 * The type-level check at `where` catches direct use; this catches what the
 * types cannot see — natives nested through combinators or builders, where
 * the table phantom has been erased to WhereExpr. */
const assertNativeTables = (
  table: string,
  conditions: readonly Query.Condition[],
): void => {
  for (const c of conditions) {
    if ("or" in c) assertNativeTables(table, c.or);
    else if ("and" in c) assertNativeTables(table, c.and);
    else if ("not" in c) assertNativeTables(table, [c.not]);
    else if ("subquery" in c)
      assertNativeTables(c.subquery.table, c.subquery.conditions);
    else if ("exists" in c)
      assertNativeTables(c.exists.table, c.exists.conditions);
    else if ("native" in c && c.table !== table)
      throw new Error(
        `Model.native("${c.table}", ...) used in a query over "${table}": a ` +
          `forwarded native predicate executes in the scope of the table it ` +
          `filters — declare it for that table.`,
      );
  }
};

type IsColumnValue<V> = V extends { readonly [Association.brand]: true }
  ? false
  : V extends (...args: never[]) => unknown
    ? false
    : true;

export type ColumnValues<Inst> = {
  [K in keyof Inst as IsColumnValue<Inst[K]> extends true ? K : never]: Inst[K];
};

/** Criteria shorthand: AND of equalities (arrays mean `in`, null means
 * `is null`). Keys are object-literal keys against a homomorphic projection,
 * so they rename with the column definitions. */
export type Criteria<Inst> = {
  [K in keyof Inst as IsColumnValue<Inst[K]> extends true ? K : never]?:
    | Inst[K]
    | readonly Inst[K][]
    | null;
};

// Automatic narrowing only from criteria equality/`in`, and only where the
// column type is a union of literals — that cutoff is the soundness line: DB
// string equality (collations) doesn't match TS equality; literal unions do.
type IsLiteralUnion<T> = [T] extends [string | number | boolean]
  ? string extends T
    ? false
    : number extends T
      ? false
      : true
  : false;

export type CriteriaNarrow<Inst, C> = {
  [K in keyof C as K extends keyof Inst
    ? IsLiteralUnion<Inst[K]> extends true
      ? [C[K]] extends [null]
        ? never
        : K
      : never
    : never]: C[K] extends readonly (infer E)[] ? E : C[K];
};

// Invariance anchor for ref-vs-ref comparisons: ColumnRef is otherwise all
// methods (bivariant), so without a phantom, ColumnRef<string> would be
// assignable to ColumnRef<"card" | "bank"> through contravariance and a
// wrong-typed outer reference would typecheck. A function-typed PROPERTY
// (not a method) is checked strictly in both directions.
declare const refValue: unique symbol;

// The column's PROPERTY NAME as a covariant phantom: grouping narrows
// records by their own key value, and the property name must come from the
// ref itself — an object pick's alias never supplies it (aliases have no
// other role: group keys never become result members).
declare const refName: unique symbol;

/** A column reference of the same base value type, for correlated
 * comparisons (`pm.kind.eq(u.preferredKind)`) — nullability may differ on
 * either side; comparisons touching NULL data are SQL UNKNOWN. */
export type RefOf<V> =
  | ColumnRef<V>
  | ColumnRef<NonNullable<V>>
  | ColumnRef<NonNullable<V> | null>;

type Comparable<V> = {
  gt(value: V | RefOf<V>): WhereExpr;
  gte(value: V | RefOf<V>): WhereExpr;
  lt(value: V | RefOf<V>): WhereExpr;
  lte(value: V | RefOf<V>): WhereExpr;
};

/** A typed column reference: operators are methods, so each column type
 * determines its available operator set. Comparison operators also accept
 * another column ref of the same value type — a reference to the ENCLOSING
 * builder's columns builds a correlated condition (exactly one level out;
 * see ExistsRef). `K` carries the column's property name (see refName);
 * positions that don't need it leave the default. */
export type ColumnRef<V, K = unknown> = {
  readonly [refValue]?: (value: V) => V;
  readonly [refName]?: K;
  eq(value: V | RefOf<V>): WhereExpr;
  neq(value: V | RefOf<V>): WhereExpr;
  in(values: readonly V[]): WhereExpr;
} & (NonNullable<V> extends number
  ? Comparable<NonNullable<V>>
  : NonNullable<V> extends string
    ? Comparable<NonNullable<V>> & {
        like(pattern: string | RefOf<string>): WhereExpr;
      }
    : NonNullable<V> extends Date | TemporalValues.Any
      ? Comparable<NonNullable<V>>
      : {}) &
  (null extends V ? { isNull(): WhereExpr; isNotNull(): WhereExpr } : {});

/** What an `order` pick must return: any column ref (contravariant floor of
 * every ColumnRef — do not use ColumnRef<any>, whose conditionals collapse). */
export type SomeColumnRef = { eq(value: never): WhereExpr };

/** Association members in the expression builder: existence filters.
 * `some(...)` — at least one associated row exists, optionally matching a
 * target-side filter (a scope expression, `PaymentMethod.scopes.ok`, or a
 * nested builder, `(pm) => pm.status.eq("ok")`); `none(...)` — no such row
 * (for belongsTo, a NULL foreign key counts as none). Compiles to an
 * uncorrelated semi-join (`id IN (subquery)`, see Query.Subquery); through
 * associations nest one subquery per hop. Adapters that can't compile the
 * subquery inline mount the lower-uncorrelated-subqueries plugin (`@repo/orm/lower-uncorrelated-subqueries`), which
 * splits it client-side. */
export type ExistsRef<TI> = {
  some(filter?: Scope.ExprFor<TI> | WhereBuild<TI>): WhereExpr;
  none(filter?: Scope.ExprFor<TI> | WhereBuild<TI>): WhereExpr;
};

/** The expression-builder callback parameter: a homomorphic column-ref
 * projection (property accesses, never strings — they rename), plus
 * existence filters for the single-target association members (polymorphic
 * members span several tables and are excluded — filter per target model). */
export type WhereRefs<Inst> = {
  [K in keyof Inst as IsColumnValue<Inst[K]> extends true ? K : never]: ColumnRef<
    Inst[K],
    K
  >;
} & {
  [K in keyof Inst as [Association.Target<Inst[K]>] extends [never]
    ? never
    : K]: ExistsRef<Association.Target<Inst[K]>>;
};

export type WhereBuild<Inst> = (refs: WhereRefs<Inst>) => WhereExpr;

// Include-tree merging (chained includes, record.include, Preload.spec) is
// ADDITIVE — see MergeIncludes in Record.ts and mergeIncludes below.

/** The scoped native anchor a relation's `.query` hands out: the adapter's
 * `relation` entry from its `queryTypes` map. Error types (unregistered,
 * unknown table) pass through from `QueryEntry`. The relation's pre-applied
 * conditions cross the model ↔ schema seam UNCHECKED here — they carry the
 * same trust as executing the relation itself (`.all()`); the seam check
 * (`ColumnsMatch`) guards the filter surfaces (`adapter.filter`,
 * `relation.filter`/`.filterAs`). */
export type RelationQuery<A, T extends string> = Adapter.QueryEntry<
  A,
  T
> extends {
  readonly relation: infer Q;
}
  ? Q
  : Adapter.QueryEntry<A, T>;

/** `relation.filter` / `relation.filterAs`: the adapter's composed-predicate
 * types from its `queryTypes` map (`filter` / `filterAs` entries). Error
 * types (unregistered, unknown table) pass through from `QueryEntry`. Unlike
 * `.query`, the model ↔ schema column seam IS checked here — a filter
 * carries model-space conditions into hand-written native queries, so the
 * adapter publishes the table's read row type on the entry (`row`) and the
 * model's columns are compared against it in snake space, mirroring the
 * check `adapter.filter` applies at its argument. */
export type RelationFilter<A, T extends string, Inst> = Adapter.QueryEntry<
  A,
  T
> extends {
  readonly filter: infer F;
}
  ? ColumnsChecked<A, T, Inst, F>
  : Adapter.QueryEntry<A, T>;

export type RelationFilterAs<A, T extends string, Inst> = Adapter.QueryEntry<
  A,
  T
> extends {
  readonly filterAs: infer F;
}
  ? ColumnsChecked<A, T, Inst, F>
  : Adapter.QueryEntry<A, T>;

type ColumnsChecked<A, T extends string, Inst, F> = Adapter.QueryEntry<
  A,
  T
> extends {
  readonly row: infer Row;
}
  ? unknown extends ColumnsMatch<ColumnValues<Inst>, Row>
    ? F
    : ColumnsMatch<ColumnValues<Inst>, Row>
  : F;

// =========================== the Relation ================================

type Result<Inst, I, N> = Overlay<RecordType<Inst, I>, N>;

// ============================ aggregation ================================
// aggregation.md: three grains. Whole-relation verbs (sum/avg/min/max) are
// chain-terminating like count(); groupBy alone returns BUCKETS of records
// (a client-side reshape — zero new IR); `aggregate` is the world switch to
// group rows (the `group` statement). Every grouping returns a
// RecordTuple.Map, structurally keyed via RecordTuple.deep over the pick's
// shape (bare/tuple/object).

declare const aggValue: unique symbol;
declare const havingBrand: unique symbol;

/** A self-contained aggregate comparison from a `having` builder (runtime:
 * an IR GroupHaving). Like WhereExpr, never chainable — one comparison per
 * builder call. */
export type HavingExpr = { readonly [havingBrand]: true };

/** A typed aggregate reference: an entry value inside
 * `aggregate((g) => ({ ... }))`, and — through its comparison methods — a
 * `having` operand. A null aggregate (empty group's sum) fails every
 * comparison, matching SQL's UNKNOWN. */
export type AggRef<T> = {
  readonly [aggValue]?: (value: T) => T;
  eq(value: NonNullable<T>): HavingExpr;
  neq(value: NonNullable<T>): HavingExpr;
  gt(value: NonNullable<T>): HavingExpr;
  gte(value: NonNullable<T>): HavingExpr;
  lt(value: NonNullable<T>): HavingExpr;
  lte(value: NonNullable<T>): HavingExpr;
  in(values: readonly NonNullable<T>[]): HavingExpr;
};

/** The aggregate builder's callback parameter. `sum`/`avg` picks are
 * constrained numeric; `min`/`max` return values FROM the column's domain
 * (`| null` for the empty group); `count` alone is never null. */
export type AggRefs<Inst> = {
  count(): AggRef<number>;
  sum(pick: (refs: WhereRefs<Inst>) => RefOf<number>): AggRef<number | null>;
  avg(pick: (refs: WhereRefs<Inst>) => RefOf<number>): AggRef<number | null>;
  min<V extends string | number | Date | TemporalValues.Any | null>(
    pick: (refs: WhereRefs<Inst>) => ColumnRef<V, any>,
  ): AggRef<NonNullable<V> | null>;
  max<V extends string | number | Date | TemporalValues.Any | null>(
    pick: (refs: WhereRefs<Inst>) => ColumnRef<V, any>,
  ): AggRef<NonNullable<V> | null>;
};

/** What a groupBy pick may return: one column ref (bare key), a tuple of
 * refs (positional composite key), or an object of refs (the named form —
 * same-typed tuple components can transpose silently at a `get` site; the
 * object pick is for when that matters). */
export type GroupPick =
  | SomeColumnRef
  | readonly SomeColumnRef[]
  | { readonly [alias: string]: SomeColumnRef };

type RefValueOf<R> = R extends {
  readonly [refValue]?: (value: infer V) => any;
}
  ? V
  : never;
type RefNameOf<R> = R extends { readonly [refName]?: infer K } ? K : never;

type UnionToIntersection<U> = (
  U extends unknown ? (member: U) => void : never
) extends (member: infer I) => void
  ? I
  : never;
type LastOf<U> =
  UnionToIntersection<U extends unknown ? () => U : never> extends () => infer L
    ? L
    : never;

type NarrowByKey<Inst, K, V> = { [P in K & keyof Inst]: V };

// Buckets distribute a literal key's declared union, pairing each key with
// records narrowed by their own decoded value — the criteria-narrowing
// overlay, keyed by the partition instead of a `where`. The same soundness
// cutoff applies (IsLiteralUnion): non-literal keys collapse to one uniform
// pair, no narrowing.
type BareEntries<Inst, I, N, V, K> = IsLiteralUnion<V> extends true
  ? V extends unknown
    ? [V, Result<Inst, I, N & NarrowByKey<Inst, K, V>>[]]
    : never
  : [V, Result<Inst, I, N>[]];

type TupleEntries<
  Inst,
  I,
  N,
  R,
  KeyAcc extends readonly unknown[] = readonly [],
  NAcc = {},
> = R extends readonly [infer H, ...infer Rest]
  ? RefValueOf<H> extends infer V
    ? IsLiteralUnion<V> extends true
      ? V extends unknown
        ? TupleEntries<
            Inst,
            I,
            N,
            Rest,
            readonly [...KeyAcc, V],
            NAcc & NarrowByKey<Inst, RefNameOf<H>, V>
          >
        : never
      : TupleEntries<Inst, I, N, Rest, readonly [...KeyAcc, V], NAcc>
    : never
  : [KeyAcc, Result<Inst, I, N & NAcc>[]];

// Object picks distribute one alias at a time (LastOf peels the key union);
// each literal component contributes its alias to the KEY and its column
// name (from the ref) to the NARROW.
type ObjectEntries<Inst, I, N, O, KeyAcc = {}, NAcc = {}> = [
  keyof O,
] extends [never]
  ? [{ [P in keyof KeyAcc]: KeyAcc[P] }, Result<Inst, I, N & NAcc>[]]
  : LastOf<keyof O> extends infer A extends keyof O
    ? RefValueOf<O[A]> extends infer V
      ? IsLiteralUnion<V> extends true
        ? V extends unknown
          ? ObjectEntries<
              Inst,
              I,
              N,
              Omit<O, A>,
              KeyAcc & { [P in A]: V },
              NAcc & NarrowByKey<Inst, RefNameOf<O[A]>, V>
            >
          : never
        : ObjectEntries<Inst, I, N, Omit<O, A>, KeyAcc & { [P in A]: V }, NAcc>
      : never
    : never;

/** The entry-pair union of the bucket form — what makes
 * `groups.get("a")` come back NARROWED (the lookup typing is
 * RecordTuple.Map's own contract; the ORM only constructs the union). */
export type BucketEntries<Inst, I, N, R> = R extends readonly unknown[]
  ? TupleEntries<Inst, I, N, R>
  : R extends SomeColumnRef
    ? BareEntries<Inst, I, N, RefValueOf<R>, RefNameOf<R>>
    : ObjectEntries<Inst, I, N, R>;

/** The key type of the AGGREGATE form: one pair, the plain union — group
 * rows are the same shape for every key, so nothing distributes. */
export type GroupKeyOf<R> = R extends readonly unknown[]
  ? { readonly [P in keyof R]: RefValueOf<R[P]> }
  : R extends SomeColumnRef
    ? RefValueOf<R>
    : { [A in keyof R]: RefValueOf<R[A]> };

export type AggValues<A> = {
  [K in keyof A]: A[K] extends {
    readonly [aggValue]?: (value: infer T) => any;
  }
    ? T
    : never;
};

/** `groupBy(pick)` names the intent; what's asked next decides execution.
 * `.all()` — buckets of full records (the relation's ordinary select runs;
 * the ORM partitions client-side — zero new IR, includes/annotations
 * compose). `.aggregate(...)` — the world switch: rows collapse to typed
 * group rows via the `group` statement; the record verbs are absent because
 * a group row is not a record. */
export interface GroupedRelation<Inst, I, N, R> {
  all(): Promise<RecordTuple.Map<BucketEntries<Inst, I, N, R>>>;
  aggregate<A extends { readonly [alias: string]: AggRef<any> }>(
    build: (g: AggRefs<Inst>) => A,
  ): AggregatedRelation<Inst, GroupKeyOf<R>, AggValues<A>>;
}

/** The collapsed world: aggregates only. `having` belongs here (never to
 * the bucket form) and chains; entries AND together. */
export interface AggregatedRelation<Inst, K, V> {
  having(build: (g: AggRefs<Inst>) => HavingExpr): AggregatedRelation<Inst, K, V>;
  all(): Promise<RecordTuple.Map<[K, V]>>;
}

interface RelationBase<Inst, Scopes extends Scope.AnyScopes, I, N, T extends string> {
  /** A forwarded native predicate (`Model.native`), checked against this
   * relation's table. Never narrows — its meaning is the adapter's. */
  where(expr: NativeWhereExpr<T>): Relation<Inst, Scopes, I, N, T>;
  where(build: WhereBuild<Inst>): Relation<Inst, Scopes, I, N, T>;
  where<const C extends Criteria<Inst>>(
    criteria: C & Criteria<Inst>,
  ): Relation<Inst, Scopes, I, N & CriteriaNarrow<Inst, C>, T>;
  /** Explicit, subtype-checked narrowing escape hatch (the expression builder
   * never narrows automatically). */
  narrow<N2 extends Partial<ColumnValues<Inst>>>(): Relation<
    Inst,
    Scopes,
    I,
    N & N2,
    T
  >;
  includes<I2 extends Includes<Inst>>(
    tree: I2 & Includes<Inst>,
  ): Relation<Inst, Scopes, MergeIncludes<I, I2>, N, T>;
  order(
    pick: (refs: WhereRefs<Inst>) => SomeColumnRef,
    direction?: "asc" | "desc",
  ): Relation<Inst, Scopes, I, N, T>;
  limit(count: number): Relation<Inst, Scopes, I, N, T>;
  offset(count: number): Relation<Inst, Scopes, I, N, T>;
  /** The adapter's native surface with this relation's WHERE pre-applied —
   * `User.admins().query.update.set(...)`. Statement kinds a row filter
   * cannot scope (insert) are absent; includes/order/limit stay behind (add
   * them on the native builder). Resolves the relation's adapter, so
   * `User.on(tx).admins().query` stays inside the transaction. */
  readonly query: RelationQuery<Orm.DefaultAdapter, T>;
  /** This relation's WHERE compiled into a predicate for a hand-written
   * native query — `db.selectFrom("users").where(User.admins().filter)`.
   * Columns come out qualified with the model's table so joins stay
   * unambiguous. Pure (nothing executes, so ambient adapter resolution has
   * no transaction hazard) and seam-checked (see `RelationFilter`). */
  readonly filter: RelationFilter<Orm.DefaultAdapter, T, Inst>;
  /** The aliased form of `.filter`, for queries that bind the table under
   * another name (self-joins, aliased joins, CTEs):
   * `db.selectFrom("users as u").where(User.admins().filterAs("u"))`
   * qualifies the conditions with `u` instead of the table. */
  readonly filterAs: RelationFilterAs<Orm.DefaultAdapter, T, Inst>;
  find(id: number | string): Promise<Result<Inst, I, N> | undefined>;
  find(...ids: readonly (number | string)[]): Promise<Result<Inst, I, N>[]>;
  findBy<const C extends Criteria<Inst>>(
    criteria: C & Criteria<Inst>,
  ): Promise<Result<Inst, I, N & CriteriaNarrow<Inst, C>> | undefined>;
  first(): Promise<Result<Inst, I, N> | undefined>;
  first(count: number): Promise<Result<Inst, I, N>[]>;
  last(): Promise<Result<Inst, I, N> | undefined>;
  last(count: number): Promise<Result<Inst, I, N>[]>;
  all(): Promise<Result<Inst, I, N>[]>;
  count(): Promise<number>;
  /** Whole-relation aggregates — chain-terminating like `count()`, with
   * SQL's semantics in every executor: over an empty relation they are null
   * (`count()` alone stays a plain number), and NULL data never
   * contributes. `sum`/`avg` picks are constrained numeric; `min`/`max`
   * return values from the column's own domain. */
  sum(pick: (refs: WhereRefs<Inst>) => RefOf<number>): Promise<number | null>;
  avg(pick: (refs: WhereRefs<Inst>) => RefOf<number>): Promise<number | null>;
  min<V extends string | number | Date | TemporalValues.Any | null>(
    pick: (refs: WhereRefs<Inst>) => ColumnRef<V, any>,
  ): Promise<NonNullable<V> | null>;
  max<V extends string | number | Date | TemporalValues.Any | null>(
    pick: (refs: WhereRefs<Inst>) => ColumnRef<V, any>,
  ): Promise<NonNullable<V> | null>;
  /** Group these — a bare, tuple, or object pick of own columns keys the
   * result (structurally: RecordTuple.deep). What's asked next decides what
   * runs: `.all()` keeps records (buckets), `.aggregate(...)` collapses. */
  groupBy<const R extends GroupPick>(
    pick: (refs: WhereRefs<Inst>) => R,
  ): GroupedRelation<Inst, I, N, R>;
  exists(): Promise<boolean>;
  /** Write paths ignore `N`: the filter constrains reads, not writes. */
  updateAll(changes: Partial<ColumnValues<Inst>>): Promise<number>;
  deleteAll(): Promise<number>;
}

export type Relation<
  Inst,
  Scopes extends Scope.AnyScopes,
  I = {},
  N = {},
  T extends string = string,
> = { readonly [relTypes]?: { inst: Inst; i: I; n: N; table: T } } & {
  [K in keyof Scopes]: (
    ...args: Scope.Params<Scopes[K]>
  ) => Relation<Inst, Scopes, I, N & Scope.NarrowsOf<Scopes[K]>, T>;
} & RelationBase<Inst, Scopes, I, N, T>;

/** The relation's table name as a type-level literal (from the phantom) —
 * what lets an adapter type a composed filter against its own schema.
 * `string` when the relation was built in a generic context; `never` when the
 * value is not a relation at all. */
export type TableOf<R> = R extends { readonly [relTypes]?: infer P }
  ? P extends { table: infer T extends string }
    ? T
    : never
  : never;

/** The relation's instance type (from the phantom) — lets an adapter check
 * the model's columns against its own schema at a composition site. */
export type InstOf<R> = R extends { readonly [relTypes]?: infer P }
  ? P extends { inst: infer Inst }
    ? Inst
    : never
  : never;

// ============================== runtime ==================================

const relState = Symbol("orm.relation.state");

export type State = {
  readonly model: any;
  readonly adapter: Adapter | undefined;
  readonly conditions: readonly Query.Condition[];
  readonly order: readonly Query.OrderEntry[];
  readonly limit: number | undefined;
  readonly offset: number | undefined;
  /** The raw, unresolved include spec (values may hold scope expressions). */
  readonly includes: { readonly [key: string]: unknown };
};

/** Package-internal reader for adapters composing with a relation's built-up
 * IR (e.g. the kysely adapter's `filter`). Not part of the public entry —
 * the IR itself is the public contract, not this accessor. */
export const stateOf = (relation: unknown): State | undefined =>
  (relation as any)?.[relState];

const columnSym = Symbol("orm.columnRef");
const propSym = Symbol("orm.columnRef.prop");
const scopeSym = Symbol("orm.columnRef.scope");

/** Identity of one expression-builder invocation: which scope a ref came
 * from, and the table outer references to it are qualified with. */
type RefScope = { readonly token: object; readonly table: string };

// -------------------------- existence filters ----------------------------

/** The target-side filter of some/none, as subquery conditions: a scope
 * expression evaluates through the target's scope definitions (same
 * machinery as scoped preloads — or/and trees welcome), a function is a
 * nested expression builder over the target. The nested builder's PARENT is
 * the enclosing builder's scope, so refs closed over from there become
 * correlated conditions. */
const existsFilterConditions = (
  target: any,
  filter: unknown,
  parent: RefScope,
): Query.Condition[] => {
  if (filter === undefined) return [];
  if (Scope.isExpr(filter)) {
    const condition = dnfCondition(target, Scope.dnfOf(filter));
    return condition === undefined ? [] : [condition];
  }
  if (typeof filter === "function")
    return [
      (filter as (refs: any) => Query.Condition)(whereRefs(target, parent)),
    ];
  throw new Error(
    `some/none take a scope expression (Model.scopes.x) or a builder ` +
      `callback, got ${JSON.stringify(filter)}.`,
  );
};

/** Whether any condition (at any depth) references the given enclosing
 * table — the correlated-vs-uncorrelated fork for some/none emission. */
const hasOuterRefs = (
  conditions: readonly Query.Condition[],
  table: string,
): boolean =>
  conditions.some((c) =>
    "or" in c
      ? hasOuterRefs(c.or, table)
      : "and" in c
        ? hasOuterRefs(c.and, table)
        : "not" in c
          ? hasOuterRefs([c.not], table)
          : "exists" in c
            ? hasOuterRefs(c.exists.conditions, table)
            : "subquery" in c
              ? hasOuterRefs(c.subquery.conditions, table)
              : "outerColumn" in c && c.outerTable === table,
  );

/** Runtime of ExistsRef: builds the semi-join condition from the
 * association's routing — the same foreign-key resolution handles use.
 * Synchronous by design (conditions are plain data): code-split targets must
 * have settled, like the native-anchor path. UNCORRELATED filters emit the
 * `subquery` (IN) form, which every adapter can run (Lower splits it);
 * filters referencing the enclosing builder's columns emit the correlated
 * `exists` form, which adapters must execute themselves. */
const existsRef = (
  model: any,
  key: string,
  association: Association.Any,
  scope: RefScope,
) => {
  const some = (filter?: unknown): Query.Condition => {
    const ownerName = Reflect_.of(model).name;
    if (association.kind === "polymorphicBelongsTo")
      throw new Error(
        `"${key}".some on ${ownerName}: a polymorphic member spans several ` +
          `tables — existence filters need a single target.`,
      );
    const target = Association.syncTarget(association);
    if (!target)
      throw new Error(
        `"${key}".some on ${ownerName}: the association's code-split target ` +
          `has not resolved yet — await any query touching it once, then ` +
          `filter.`,
      );
    const targetMeta = Reflect_.of(target);
    const inner = existsFilterConditions(target, filter, scope);
    const correlated = hasOuterRefs(inner, scope.table);
    // The IR carries no aliases, so a correlated reference to a table that
    // appears again inside the subquery chain would resolve to the INNER
    // occurrence in SQL (innermost scope wins) — silently wrong. Refuse.
    const chainTables = (...joins: readonly any[]) => [
      targetMeta.table,
      ...joins.map((join) => Reflect_.of(join).table),
    ];
    const refuseShadow = (...joins: readonly any[]) => {
      if (correlated && chainTables(...joins).includes(scope.table))
        throw new Error(
          `"${key}".some on ${ownerName}: a correlated reference to ` +
            `"${scope.table}" would be shadowed — the same table appears ` +
            `inside the subquery, and the IR carries no aliases to ` +
            `disambiguate. Use the native anchor for self-referential ` +
            `correlation.`,
        );
    };
    if (association.kind === "belongsTo") {
      const foreignKey = Reflect_.belongsToForeignKey(key, association);
      if (correlated) {
        refuseShadow();
        return {
          exists: {
            model: targetMeta.name,
            table: targetMeta.table,
            conditions: [
              {
                column: "id",
                op: "eq",
                outerColumn: foreignKey,
                outerTable: scope.table,
              },
              ...inner,
            ],
          },
        };
      }
      return {
        column: foreignKey,
        op: "in",
        subquery: {
          model: targetMeta.name,
          table: targetMeta.table,
          select: "id",
          conditions: inner,
        },
      };
    }
    if (
      association.kind === "hasManyThrough" ||
      association.kind === "hasOneThrough"
    ) {
      const hopClasses = Association.syncHops(association);
      if (!hopClasses)
        throw new Error(
          `"${key}".some on ${ownerName}: a code-split join model on the ` +
            `association's path has not resolved yet — await any query ` +
            `touching the association once, then filter.`,
        );
      const hops = Reflect_.throughHops(model, key, association, hopClasses, target);
      if (correlated) {
        // Every hop becomes an exists level. The inner filter's outer refs
        // skip every hop and name the owner's table directly, and each
        // hop's entry ref names its immediate parent (SQL scoping resolves
        // through every enclosing level; the matcher's scope stack mirrors
        // it) — so the owner's table must not reappear anywhere in the
        // chain, and no two ADJACENT levels may bind the same table.
        refuseShadow(...hops.map((hop) => hop.cls));
        const levels = [scope.table, ...hops.map((hop) => hop.table)];
        if (levels.some((table, index) => table === levels[index + 1]))
          throw new Error(
            `"${key}".some on ${ownerName}: adjacent hops of this path bind ` +
              `the same table, so the entry reference between them would be ` +
              `shadowed — the IR carries no aliases to disambiguate. Use ` +
              `the native anchor for self-referential correlation.`,
          );
        const last = hops[hops.length - 1]!;
        let existsCondition: Query.Condition = {
          exists: {
            model: targetMeta.name,
            table: targetMeta.table,
            conditions: [
              {
                column: "id",
                op: "eq",
                outerColumn: last.outFk,
                outerTable: last.table,
              },
              ...inner,
            ],
          },
        };
        for (let index = hops.length - 1; index >= 1; index -= 1) {
          const hop = hops[index]!;
          const previous = hops[index - 1]!;
          existsCondition = {
            exists: {
              model: hop.model,
              table: hop.table,
              conditions: [
                {
                  column: hop.inFk,
                  op: "eq",
                  outerColumn: previous.outFk,
                  outerTable: previous.table,
                },
                existsCondition,
              ],
            },
          };
        }
        return {
          exists: {
            model: hops[0]!.model,
            table: hops[0]!.table,
            conditions: [
              {
                column: hops[0]!.inFk,
                op: "eq",
                outerColumn: "id",
                outerTable: scope.table,
              },
              existsCondition,
            ],
          },
        };
      }
      // One subquery per hop, innermost first; the target-level one keeps
      // target-row existence honest (a dangling exit fk matches nothing,
      // like the loads).
      let subquery: Query.Subquery = {
        model: targetMeta.name,
        table: targetMeta.table,
        select: "id",
        conditions: inner,
      };
      for (let index = hops.length - 1; index >= 0; index -= 1) {
        const hop = hops[index]!;
        subquery = {
          model: hop.model,
          table: hop.table,
          select: hop.inFk,
          conditions: [{ column: hop.outFk, op: "in", subquery }],
        };
      }
      return { column: "id", op: "in", subquery };
    }
    const routing = Reflect_.asRouting(model, association, target);
    if (routing?.via)
      throw new Error(
        `"${key}".some on ${ownerName}: this association rides a ` +
          `single-column polymorphic layout ("${routing.via.ref.layout}"), ` +
          `whose ref values are computed — not expressible as a semi-join ` +
          `over a raw column.`,
      );
    const foreignKey =
      routing?.foreignKey ??
      Reflect_.hasForeignKey(model, key, association, target);
    const typeConditions =
      routing?.typeCondition === undefined ? [] : [routing.typeCondition];
    if (correlated) {
      refuseShadow();
      return {
        exists: {
          model: targetMeta.name,
          table: targetMeta.table,
          conditions: [
            {
              column: foreignKey,
              op: "eq",
              outerColumn: "id",
              outerTable: scope.table,
            },
            ...typeConditions,
            ...inner,
          ],
        },
      };
    }
    return {
      column: "id",
      op: "in",
      subquery: {
        model: targetMeta.name,
        table: targetMeta.table,
        select: foreignKey,
        conditions: [...typeConditions, ...inner],
      },
    };
  };
  const none = (filter?: unknown): Query.Condition => {
    const condition = some(filter);
    // belongsTo: plain NOT would 3VL-drop NULL-fk rows (`NULL IN (...)` is
    // UNKNOWN in SQL and the matcher alike), but "no associated row"
    // plainly includes them — the IS NULL arm says so explicitly.
    return association.kind === "belongsTo"
      ? {
          or: [
            {
              column: Reflect_.belongsToForeignKey(key, association),
              op: "isNull",
              value: null,
            },
            { not: condition },
          ],
        }
      : { not: condition };
  };
  return { some, none };
};

const whereRefs = (model: any, parent?: RefScope): any => {
  const token: RefScope["token"] = {};
  const table = Reflect_.of(model).table;
  // Classifies a ref handed to an operator: refs from THIS builder are a
  // same-scope column comparison (unsupported — no IR form yet), refs from
  // the immediately ENCLOSING builder become correlated outer references,
  // anything further out (or from an unrelated builder) is refused —
  // correlation reaches exactly one level.
  const outerRef = (
    value: unknown,
  ): { outerColumn: string; outerTable: string } | undefined => {
    if (value === null || typeof value !== "object") return undefined;
    if (!(columnSym in value)) return undefined;
    const refToken = (value as any)[scopeSym];
    if (refToken === token)
      throw new Error(
        `Comparing two columns of the same builder isn't supported — column ` +
          `refs compose with values, or with the ENCLOSING builder's columns ` +
          `inside some/none (correlated filters).`,
      );
    if (parent !== undefined && refToken === parent.token)
      return {
        outerColumn: (value as any)[columnSym],
        outerTable: parent.table,
      };
    throw new Error(
      `This column ref belongs to an unrelated builder scope — correlated ` +
        `references reach exactly ONE level out (the immediately enclosing ` +
        `some/none builder).`,
    );
  };
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        const association = Reflect_.of(model).associations.get(prop);
        if (association)
          return existsRef(model, prop, association, { token, table });
        const column = Reflect_.snakeCase(prop);
        const op =
          (op: Query.Op) =>
          (value: unknown = null): Query.Condition => {
            const outer = outerRef(value);
            return outer ? { column, op, ...outer } : { column, op, value };
          };
        return {
          [columnSym]: column,
          [propSym]: prop,
          [scopeSym]: token,
          // eq/neq with null normalize to the `isNull` op HERE, at build
          // time — SQL `= NULL` is never true, which is never what the
          // caller meant. This is the IR's ONLY IS NULL form: executors
          // apply no eq-null rewrite, so a hand-authored eq-null keeps SQL's
          // UNKNOWN semantics. (Ref arguments are checked first; ref
          // comparisons follow SQL null semantics.)
          eq: (value: unknown = null): Query.Condition => {
            const outer = outerRef(value);
            if (outer) return { column, op: "eq", ...outer };
            return value === null
              ? { column, op: "isNull", value: null }
              : { column, op: "eq", value };
          },
          neq: (value: unknown = null): Query.Condition => {
            const outer = outerRef(value);
            if (outer) return { column, op: "neq", ...outer };
            return value === null
              ? { not: { column, op: "isNull", value: null } }
              : { column, op: "neq", value };
          },
          gt: op("gt"),
          gte: op("gte"),
          lt: op("lt"),
          lte: op("lte"),
          in: op("in"),
          like: op("like"),
          isNull: () => ({ column, op: "isNull", value: null }),
          isNotNull: () => ({ not: { column, op: "isNull", value: null } }),
        };
      },
    },
  );
};

const criteriaConditions = (criteria: {
  [prop: string]: unknown;
}): Query.Condition[] =>
  Object.entries(criteria)
    // An explicitly-undefined value means "not provided" (optional request
    // params), never `= undefined` — the entry contributes no filter. null
    // means IS NULL.
    .filter(([, value]) => value !== undefined)
    .map(([prop, value]) => {
      const column = Reflect_.snakeCase(prop);
      if (value === null) return { column, op: "isNull", value: null };
      if (Array.isArray(value)) return { column, op: "in", value };
      return { column, op: "eq", value };
    });

const whereConditions = (model: any, argument: unknown): Query.Condition[] => {
  const conditions =
    typeof argument === "function"
      ? [argument(whereRefs(model)) as Query.Condition]
      : typeof argument === "object" &&
          argument !== null &&
          nativeBrand in argument
        ? [argument as unknown as Query.Condition]
        : criteriaConditions(argument as { [prop: string]: unknown });
  // Builders can nest natives through combinators, where the table phantom
  // has been erased — validate every entry point uniformly.
  assertNativeTables(Reflect_.of(model).table, conditions);
  return conditions;
};

const isScopedValue = (value: unknown): boolean =>
  Scope.isExpr(value) ||
  (typeof value === "object" && value !== null && Scope.scopedKey in value);

const scopedChildren = (value: any): object => {
  if (Scope.isExpr(value)) return {};
  const children = { ...value };
  delete children[Scope.scopedKey];
  return children;
};

const exprOf = (value: any): any =>
  Scope.isExpr(value) ? value : value[Scope.scopedKey];

export const mergeIncludes = (base: any, extra: any): any => {
  const merged: any = { ...base };
  for (const key of Object.keys(extra ?? {})) {
    const previous = merged[key];
    const next = extra[key];
    if (previous === undefined) {
      merged[key] = next;
      continue;
    }
    const previousScoped = isScopedValue(previous);
    const nextScoped = isScopedValue(next);
    if (previousScoped && nextScoped) {
      // Scoped + scoped: OR the branches — the union loads once and serves
      // both components (the same set semantics as an authored Model.or).
      // Identical expressions dedupe, so diamond composition (one spec
      // folded in along two paths) stays a single branch.
      const previousExpr = exprOf(previous);
      const nextExpr = exprOf(next);
      const expr = Scope.exprEqual(previousExpr, nextExpr)
        ? previousExpr
        : { [Scope.exprBrand]: { kind: "or", exprs: [previousExpr, nextExpr] } };
      const children = mergeIncludes(
        scopedChildren(previous),
        scopedChildren(next),
      );
      merged[key] =
        Object.keys(children).length === 0
          ? expr
          : { [Scope.scopedKey]: expr, ...children };
      continue;
    }
    if (previousScoped || nextScoped) {
      // Full-set + scoped: the full set serves every subset, so keep the
      // plain (broader) entry and fold the scoped entry's children in.
      const scoped = previousScoped ? previous : next;
      const plain = previousScoped ? next : previous;
      merged[key] = mergeIncludes(plain, scopedChildren(scoped));
    } else merged[key] = mergeIncludes(previous, next);
  }
  return merged;
};

// ------------------------ scope → conditions -----------------------------

/** Conditions a scope call implies: apply the definition to a fresh relation
 * of the target and read off what it accumulated. (Order/limit a scope sets
 * are deliberately ignored here — not preload concepts.) */
const scopeCallConditions = (
  target: any,
  entry: Scope.RuntimeEntry,
): readonly Query.Condition[] => {
  const def = Reflect_.scopeDefs(target)[entry.name];
  if (!def)
    throw new Error(
      `Unknown scope "${entry.name}" on model ${Reflect_.of(target).name}.`,
    );
  const applied = def(create(target));
  const relation =
    typeof applied === "function" ? applied(...entry.args) : applied;
  const state: State | undefined = relation?.[relState];
  if (!state)
    throw new Error(
      `Scope "${entry.name}" on model ${Reflect_.of(target).name} did not ` +
        `return a relation.`,
    );
  return state.conditions;
};

export const scopeChainConditions = (
  target: any,
  chain: readonly Scope.RuntimeEntry[],
): Query.Condition[] =>
  chain.flatMap((entry) => [...scopeCallConditions(target, entry)]);

const dnfCondition = (
  target: any,
  dnf: Scope.RuntimeDNF,
): Query.Condition | undefined => {
  const branches = dnf.map((andSet) => {
    const conditions = andSet.flatMap((entry) => [
      ...scopeCallConditions(target, entry),
    ]);
    return conditions.length === 1 ? conditions[0]! : { and: conditions };
  });
  return branches.length === 1 ? branches[0] : { or: branches };
};

// --------------------------- include resolve ----------------------------

// The async resolve pass: awaits all (possibly code-split) association
// targets up front so IR construction itself stays synchronous.
export const resolveIncludes = async (
  model: any,
  includes: unknown,
): Promise<ResolvedTree> => {
  const meta = Reflect_.of(model);
  const tree: { [key: string]: any } = {};
  for (const [key, raw] of Object.entries(
    (includes ?? {}) as { [key: string]: unknown },
  )) {
    const association = meta.associations.get(key);
    if (!association)
      throw new Error(
        `Unknown association "${key}" on model ${meta.name} in includes(...).`,
      );
    if (association.kind === "polymorphicBelongsTo") {
      // Whole-branch loads only: a scope belongs to exactly one model, and a
      // child key would have to exist on every target — both rejected at the
      // type level; this is the same rule for dynamic (untyped) specs.
      if (isScopedValue(raw) || Object.keys((raw ?? {}) as object).length > 0)
        throw new Error(
          `Polymorphic association "${key}" on model ${meta.name} can only ` +
            `be included whole ({ ${key}: {} }): scopes and children are ` +
            `per-model, and this branch spans ${meta.name}'s declared targets.`,
        );
      const targets = await Association.resolvePolymorphicTargets(association);
      const targetsByType = new Map(
        targets.map((cls) => [Reflect_.of(cls).name, cls]),
      );
      const node: Query.IncludeNode = {
        key,
        kind: "polymorphicBelongsTo",
        ref: Reflect_.polymorphicRef(key, association),
        targets: targets.map((cls) => ({
          type: Reflect_.of(cls).name,
          model: Reflect_.of(cls).name,
          table: Reflect_.of(cls).table,
          idKind: Reflect_.idKind(cls),
        })),
      };
      tree[key] = {
        association,
        target: undefined,
        targetsByType,
        dnf: null,
        children: {},
        node,
        raw,
      };
      continue;
    }
    const target = await Association.resolveTarget(association);
    const expr = Scope.isExpr(raw)
      ? raw
      : typeof raw === "object" && raw !== null && Scope.scopedKey in raw
        ? (raw as any)[Scope.scopedKey]
        : null;
    const childrenRaw = expr === null ? raw : scopedChildren(raw);
    const children = await resolveIncludes(target, childrenRaw);
    const dnf = expr === null ? null : Scope.dnfOf(expr);
    const scopeCondition = dnf === null ? undefined : dnfCondition(target, dnf);
    const targetMeta = Reflect_.of(target);
    if (
      association.kind === "hasManyThrough" ||
      association.kind === "hasOneThrough"
    ) {
      // The through path encodes as ORDINARY nested nodes — so every adapter
      // batches it with machinery it already has; the IR gains nothing new.
      // Each hop contributes a hasMany over its join table (entered by the
      // entry fk) plus a belongsTo to the class its exit door targets: for
      // middle hops that is the shared node class (queried here, unlike the
      // pure fk-chain of the semi-join loads — nesting joins through pks,
      // which is what IncludeNode speaks), for the last hop the target.
      // Scope conditions and children ride the LAST node (target-space);
      // every outer node is bare routing. The outermost node is `hasMany`
      // even for hasOneThrough: a hasOne hop would attach ONE arbitrary join
      // row, and a scoped include could then read null while the lazy path
      // (which scans all join rows) finds a match — extraction to a
      // singular value happens in the preload store, walking `path`.
      const hopClasses = await Association.resolveHops(association);
      const hops = Reflect_.throughHops(
        model,
        key,
        association,
        hopClasses,
        target,
      );
      const last = hops[hops.length - 1]!;
      // Innermost node: the target, reached by the last hop's exit door.
      let child: Query.IncludeNode = {
        key: last.outKey,
        kind: "belongsTo",
        model: targetMeta.name,
        table: targetMeta.table,
        foreignKey: last.outFk,
        scope: expr === null ? null : Scope.toScopeExpr(expr),
        conditions: scopeCondition === undefined ? [] : [scopeCondition],
        children: Object.values(children).map((c: any) => c.node),
      };
      const path: string[] = [last.outKey];
      for (let index = hops.length - 2; index >= 0; index -= 1) {
        const hop = hops[index]!;
        const next = hops[index + 1]!;
        const middle = await Association.resolveTarget(hop.outMember);
        const middleMeta = Reflect_.of(middle);
        // The shared-node class's rows carry the next hop's join rows under
        // the join TABLE's name (there may be no member to borrow a name
        // from; extraction reads `path`, adapters nest verbatim).
        child = {
          key: hop.outKey,
          kind: "belongsTo",
          model: middleMeta.name,
          table: middleMeta.table,
          foreignKey: hop.outFk,
          scope: null,
          conditions: [],
          children: [
            {
              key: next.table,
              kind: "hasMany",
              model: next.model,
              table: next.table,
              foreignKey: next.inFk,
              scope: null,
              conditions: [],
              children: [child],
            },
          ],
        };
        path.unshift(hop.outKey, next.table);
      }
      const node: Query.IncludeNode = {
        key,
        kind: "hasMany",
        model: hops[0]!.model,
        table: hops[0]!.table,
        foreignKey: hops[0]!.inFk,
        scope: null,
        conditions: [],
        children: [child],
      };
      tree[key] = {
        association,
        target,
        dnf,
        children,
        node,
        raw,
        through: { path },
      };
      continue;
    }
    // An `as`-declared association rides through a polymorphic member on the
    // target. Under the two-column layout the type filter is an ordinary
    // condition; under a single-column layout the node carries `via` and
    // adapters batch by computed refs. Scopes, children, and serving behave
    // like any single-target branch either way.
    const routing =
      association.kind === "belongsTo"
        ? undefined
        : Reflect_.asRouting(model, association, target);
    const node: Query.IncludeNode = {
      key,
      kind: association.kind,
      model: targetMeta.name,
      table: targetMeta.table,
      foreignKey:
        association.kind === "belongsTo"
          ? Reflect_.belongsToForeignKey(key, association)
          : routing?.foreignKey ??
            Reflect_.hasForeignKey(model, key, association, target),
      scope: expr === null ? null : Scope.toScopeExpr(expr),
      conditions: [
        ...(scopeCondition === undefined ? [] : [scopeCondition]),
        ...(routing?.typeCondition === undefined ? [] : [routing.typeCondition]),
      ],
      children: Object.values(children).map((child: any) => child.node),
      ...(routing?.via === undefined ? {} : { via: routing.via }),
    };
    tree[key] = { association, target, dnf, children, node, raw };
  }
  return tree;
};

// --------------------------- aggregation runtime -------------------------

const aggSym = Symbol("orm.aggRef");
const aggPropSym = Symbol("orm.aggRef.prop");
const havingSym = Symbol("orm.having");

/** Decodes ONE column value through the column's own schema — group keys
 * and min/max results come from the column's domain, so they get the
 * column's codec (never the whole-row decode; only this value was
 * fetched). */
const columnDecoder = (model: any, prop: string): ((value: unknown) => unknown) => {
  const schema = Reflect_.of(model).columns[prop];
  if (!schema)
    throw new Error(
      `Unknown column property "${prop}" on model ${Reflect_.of(model).name}.`,
    );
  const decode = Schema.decodeUnknownSync(schema as any);
  return (value) => decode(value);
};

/** The entry-codec table for aggregate values (projection.md): `count`
 * decodes through a fixed integer codec, `sum`/`avg` through a fixed
 * numeric codec (`number | null` — the domain widens; pg returns numeric
 * sums as strings), `min`/`max` through the COLUMN's own codec `| null`
 * (the value comes from the column's domain). Never bolted onto column
 * schemas. */
const decodeAggregate = (
  model: any,
  agg: Query.GroupAggregate,
  prop: string | undefined,
  raw: unknown,
): unknown => {
  if (agg.agg === "count") return Number(raw ?? 0);
  if (raw === null || raw === undefined) return null;
  if (agg.agg === "sum" || agg.agg === "avg") return Number(raw);
  return columnDecoder(model, prop!)(raw);
};

/** Whether the installed record-tuple interns Temporal values (canonical
 * instances surviving RecordTuple.deep). Probed once against the package
 * itself, so the gate below lifts automatically the moment a
 * Temporal-aware record-tuple is installed — no version sniffing. */
let temporalKeysProbe: boolean | undefined;
const temporalKeysSupported = (): boolean => {
  if (temporalKeysProbe === undefined) {
    const probe = (
      RecordTuple.deep([Temporal.PlainDate.from("2000-01-01")]) as readonly unknown[]
    )[0];
    temporalKeysProbe = TemporalValues.is(probe);
  }
  return temporalKeysProbe;
};

/** RecordTuple.deep interns a PLAIN object by its enumerable entries, and
 * Dates/Temporal values keep their state in internal slots — entry-wise
 * interning reads them all as `{}`, so every distinct instant would
 * silently share one bucket. Temporal keys are allowed exactly when the
 * installed record-tuple interns them (probed above); Dates are refused
 * outright — the column vocabulary is Temporal now, and a raw Date has no
 * structural identity to offer. */
const assertGroupKeyValue = (value: unknown): unknown => {
  if (TemporalValues.is(value)) {
    if (!temporalKeysSupported())
      throw new Error(
        `groupBy: this record-tuple version cannot intern Temporal values ` +
          `structurally (RecordTuple.deep would read them as empty objects, ` +
          `silently sharing one bucket) — upgrade record-tuple to a release ` +
          `with Temporal support to group by this key.`,
      );
    return value;
  }
  if (value instanceof Date)
    throw new Error(
      `groupBy: a Date cannot key a group — structural interning ` +
        `(RecordTuple.deep) sees an empty object, so distinct instants ` +
        `would silently share a bucket. Declare the column as a Temporal ` +
        `type (Column.Instant/PlainDate/...), or bucket by a derived value ` +
        `via the native anchor's date_trunc.`,
    );
  if (Array.isArray(value)) value.forEach(assertGroupKeyValue);
  else if (value !== null && typeof value === "object")
    Object.values(value).forEach(assertGroupKeyValue);
  return value;
};

type ResolvedGroupPick = {
  readonly shape: "bare" | "tuple" | "object";
  readonly entries: readonly {
    readonly alias: string | undefined;
    readonly prop: string;
    readonly column: string;
  }[];
};

/** Classifies a groupBy pick's runtime shape. The shape is a client-side
 * reshape concern only — the IR carries the ordered column names and
 * nothing else. */
const resolveGroupPick = (model: any, pick: (refs: any) => any): ResolvedGroupPick => {
  const picked = pick(whereRefs(model));
  const entry = (ref: any, alias: string | undefined) => {
    if (ref === null || typeof ref !== "object" || !(columnSym in ref))
      throw new Error(
        `groupBy on model ${Reflect_.of(model).name}: group keys are own ` +
          `column references (association members and computed values ` +
          `cannot key a group).`,
      );
    return { alias, prop: ref[propSym] as string, column: ref[columnSym] as string };
  };
  if (Array.isArray(picked)) {
    if (picked.length === 0)
      throw new Error(
        `groupBy on model ${Reflect_.of(model).name}: an empty tuple pick ` +
          `groups nothing — pick at least one column.`,
      );
    return { shape: "tuple", entries: picked.map((ref) => entry(ref, undefined)) };
  }
  if (columnSym in picked) return { shape: "bare", entries: [entry(picked, undefined)] };
  const entries = Object.entries(picked).map(([alias, ref]) => entry(ref, alias));
  if (entries.length === 0)
    throw new Error(
      `groupBy on model ${Reflect_.of(model).name}: an empty object pick ` +
        `groups nothing — pick at least one column.`,
    );
  return { shape: "object", entries };
};

/** The plain key shape for one group, from the values aligned with the
 * pick's entries. The container interns it (RecordTuple.Map resolves plain
 * shapes through RecordTuple.deep), so this never touches record-tuple
 * directly. */
const groupKeyOf = (pick: ResolvedGroupPick, values: readonly unknown[]): unknown => {
  if (pick.shape === "bare") return values[0];
  if (pick.shape === "tuple") return [...values];
  return Object.fromEntries(pick.entries.map((e, i) => [e.alias!, values[i]]));
};

/** Runtime of AggRefs: each verb resolves its pick to a column and returns
 * an aggregate ref — usable as an `aggregate` entry (aggSym carries the IR
 * fragment) and as a `having` operand (comparison methods build GroupHaving
 * conditions). */
const aggRefsFor = (model: any) => {
  const refs = whereRefs(model);
  const make = (agg: Query.GroupAggregate["agg"], column?: string, prop?: string) => {
    const spec: Query.GroupAggregate =
      column === undefined ? { agg } : { agg, column };
    const cmp =
      (op: Query.Op) =>
      (value: unknown): unknown => ({ ...spec, op, value, [havingSym]: true });
    return {
      [aggSym]: spec,
      [aggPropSym]: prop,
      eq: cmp("eq"),
      neq: cmp("neq"),
      gt: cmp("gt"),
      gte: cmp("gte"),
      lt: cmp("lt"),
      lte: cmp("lte"),
      in: cmp("in"),
    };
  };
  const pickColumn = (pick: unknown, verb: string) => {
    if (typeof pick !== "function")
      throw new Error(`${verb} takes a column pick, got ${JSON.stringify(pick)}.`);
    const ref = (pick as (refs: any) => any)(refs);
    if (ref === null || typeof ref !== "object" || !(columnSym in ref))
      throw new Error(
        `${verb} on model ${Reflect_.of(model).name} must pick a column ` +
          `reference (association members cannot aggregate).`,
      );
    return ref;
  };
  return {
    count: () => make("count"),
    sum: (pick: unknown) => {
      const ref = pickColumn(pick, "sum");
      return make("sum", ref[columnSym], ref[propSym]);
    },
    avg: (pick: unknown) => {
      const ref = pickColumn(pick, "avg");
      return make("avg", ref[columnSym], ref[propSym]);
    },
    min: (pick: unknown) => {
      const ref = pickColumn(pick, "min");
      return make("min", ref[columnSym], ref[propSym]);
    },
    max: (pick: unknown) => {
      const ref = pickColumn(pick, "max");
      return make("max", ref[columnSym], ref[propSym]);
    },
  };
};

// ------------------------------ execution -------------------------------

const resolveAdapter = (state: State): Adapter =>
  state.adapter ?? state.model.adapter ?? Orm.adapter();

const buildSelect = (
  state: State,
  tree: ResolvedTree,
  overrides?: Partial<Pick<Query.Select, "order" | "limit">>,
): Query.Select => {
  const meta = Reflect_.of(state.model);
  const limit = overrides?.limit ?? state.limit;
  return {
    type: "select",
    model: meta.name,
    table: meta.table,
    conditions: state.conditions,
    order: overrides?.order ?? state.order,
    ...(limit === undefined ? {} : { limit }),
    ...(state.offset === undefined ? {} : { offset: state.offset }),
    includes: Object.values(tree).map((entry) => entry.node),
  };
};

const runAll = async (
  state: State,
  overrides?: Partial<Pick<Query.Select, "order" | "limit">>,
): Promise<any[]> => {
  const adapter = resolveAdapter(state);
  const tree = await resolveIncludes(state.model, state.includes);
  const rows = await Lower.select(adapter, buildSelect(state, tree, overrides));
  return rows.map((row) => materialize(state.model, row, adapter, tree));
};

const invert = (order: readonly Query.OrderEntry[]): Query.OrderEntry[] =>
  order.map(({ column, direction }) => ({
    column,
    direction: direction === "asc" ? "desc" : "asc",
  }));

export const create = (model: any, seed?: Partial<State>): any => {
  const state: State = {
    model,
    adapter: undefined,
    conditions: [],
    order: [],
    limit: undefined,
    offset: undefined,
    includes: {},
    ...seed,
  };
  const chain = (delta: Partial<State>) => create(model, { ...state, ...delta });
  // `filter`/`filterAs` are pure (they compile conditions; nothing executes),
  // but compiling is adapter-specific — demand the capability like `query`.
  const composeAdapter = (): Adapter => {
    const adapter = resolveAdapter(state);
    if (!adapter.filter)
      throw new Error(
        `relation.filter on model ${Reflect_.of(model).name}: the resolved ` +
          `adapter exposes no composed-filter surface (no \`filter\` ` +
          `capability). Compose through a database-backed adapter, or use ` +
          `the portable relation API.`,
      );
    return adapter;
  };
  // `first`/`last` need a deterministic row when no order was given; primary
  // key order is the ActiveRecord convention.
  const defaultedOrder = (): readonly Query.OrderEntry[] =>
    state.order.length > 0 ? state.order : [{ column: "id", direction: "asc" }];

  const groupQuery = (
    keys: readonly string[],
    aggregates: Query.Group["aggregates"],
    having: readonly Query.GroupHaving[],
  ): Query.Group => {
    const meta = Reflect_.of(model);
    return {
      type: "group",
      model: meta.name,
      table: meta.table,
      conditions: state.conditions,
      keys,
      aggregates,
      having,
    };
  };

  const wholeAggregate = async (
    agg: Query.GroupAggregate["agg"],
    pick: unknown,
  ): Promise<unknown> => {
    const ref = (aggRefsFor(model) as any)[agg](pick);
    const spec: Query.GroupAggregate = ref[aggSym];
    const rows = await Lower.group(
      resolveAdapter(state),
      groupQuery([], { value: spec }, []),
    );
    // Zero keys means exactly one row by contract, empty relation included.
    return decodeAggregate(model, spec, ref[aggPropSym], rows[0]?.["value"]);
  };

  const grouped = (pick: ResolvedGroupPick) => ({
    // Buckets: the relation's ordinary select runs (records, preloads and
    // all) and the partition happens here — exactly the rows the ungrouped
    // .all() would load, reshaped. SQL GROUP BY never runs for this form.
    all: async () => {
      const records = await runAll(state);
      const map = new RecordTuple.Map<any>();
      for (const record of records) {
        const key = groupKeyOf(
          pick,
          pick.entries.map((e) => assertGroupKeyValue(record[e.prop])),
        );
        const bucket = map.get(key);
        if (bucket) bucket.push(record);
        else map.set(key, [record]);
      }
      return map;
    },
    // The world switch: collapse via the group statement. Group rows are
    // NOT records — no identity, no handles, never materialized — but they
    // are typed data, reshaped into the same structurally-keyed container.
    aggregate: (build: (g: any) => any) => {
      if (typeof build !== "function")
        throw new Error(`aggregate takes a builder callback ((g) => ({ ... })).`);
      const spec = build(aggRefsFor(model));
      const aggregates: { [alias: string]: Query.GroupAggregate } = {};
      const aggProps: { [alias: string]: string | undefined } = {};
      for (const [alias, ref] of Object.entries(spec ?? {})) {
        if (ref === null || typeof ref !== "object" || !(aggSym in ref))
          throw new Error(
            `aggregate entry "${alias}" is not an aggregate ref — build ` +
              `entries from the callback's builder (g.count(), g.sum(...), ...).`,
          );
        // Result rows are flat (key columns by name + aggregates by alias),
        // so an alias shadowing a key column would be ambiguous. Refuse.
        if (pick.entries.some((e) => e.column === alias))
          throw new Error(
            `aggregate alias "${alias}" collides with group-key column ` +
              `"${alias}" — result rows carry key columns by name and ` +
              `aggregates by alias in one flat row; pick another alias.`,
          );
        aggregates[alias] = (ref as any)[aggSym];
        aggProps[alias] = (ref as any)[aggPropSym];
      }
      if (Object.keys(aggregates).length === 0)
        throw new Error(
          `aggregate needs at least one entry — an empty collapse computes ` +
            `nothing (use groupBy(...).all() for the buckets themselves).`,
        );
      const aggregated = (having: readonly Query.GroupHaving[]): any => ({
        having: (buildHaving: (g: any) => any) => {
          const expr = buildHaving(aggRefsFor(model));
          if (expr === null || typeof expr !== "object" || !(havingSym in expr))
            throw new Error(
              `having takes a comparison built from the callback's builder ` +
                `(e.g. (g) => g.count().gte(2)).`,
            );
          const { agg, column, op, value } = expr as any;
          return aggregated([
            ...having,
            { agg, ...(column === undefined ? {} : { column }), op, value },
          ]);
        },
        all: async () => {
          const rows = await Lower.group(
            resolveAdapter(state),
            groupQuery(
              pick.entries.map((e) => e.column),
              aggregates,
              having,
            ),
          );
          const decoders = pick.entries.map((e) => columnDecoder(model, e.prop));
          const map = new RecordTuple.Map<any>();
          for (const row of rows) {
            const key = groupKeyOf(
              pick,
              pick.entries.map((e, i) =>
                assertGroupKeyValue(decoders[i]!(row[e.column])),
              ),
            );
            const value: { [alias: string]: unknown } = {};
            for (const [alias, aggSpec] of Object.entries(aggregates))
              value[alias] = decodeAggregate(model, aggSpec, aggProps[alias], row[alias]);
            map.set(key, value);
          }
          return map;
        },
      });
      return aggregated([]);
    },
  });

  const relation: any = {
    [relState]: state,
    get query() {
      const adapter = resolveAdapter(state);
      if (!adapter.query)
        throw new Error(
          `relation.query on model ${Reflect_.of(model).name}: the resolved ` +
            `adapter exposes no native query surface (no \`query\` ` +
            `capability). Reach it through a database-backed adapter, or ` +
            `use the portable relation API.`,
        );
      return adapter.query(Reflect_.of(model).table, state.conditions);
    },
    get filter() {
      return composeAdapter().filter!(relation);
    },
    filterAs: (alias: string) => composeAdapter().filter!(relation, alias),
    where: (argument: unknown) =>
      chain({
        conditions: [...state.conditions, ...whereConditions(model, argument)],
      }),
    narrow: () => relation,
    includes: (tree: unknown) =>
      chain({ includes: mergeIncludes(state.includes, tree) }),
    order: (pick: (refs: any) => any, direction: "asc" | "desc" = "asc") =>
      chain({
        order: [
          ...state.order,
          { column: pick(whereRefs(model))[columnSym], direction },
        ],
      }),
    limit: (count: number) => chain({ limit: count }),
    offset: (count: number) => chain({ offset: count }),

    find: (...ids: readonly (number | string)[]) =>
      // A spread of an empty array means "find nothing", not `id = undefined`.
      ids.length === 0
        ? Promise.resolve([])
        : ids.length === 1
        ? runAll(
            {
              ...state,
              conditions: [
                ...state.conditions,
                { column: "id", op: "eq", value: ids[0] },
              ],
            },
            { limit: 1 },
          ).then((records) => records[0])
        : runAll({
            ...state,
            conditions: [
              ...state.conditions,
              { column: "id", op: "in", value: ids },
            ],
          }),
    findBy: (criteria: object) => relation.where(criteria).first(),
    first: (count?: number) =>
      count === undefined
        ? runAll(state, { order: defaultedOrder(), limit: 1 }).then(
            (records) => records[0],
          )
        : runAll(state, { order: defaultedOrder(), limit: count }),
    last: (count?: number) =>
      count === undefined
        ? runAll(state, { order: invert(defaultedOrder()), limit: 1 }).then(
            (records) => records[0],
          )
        : runAll(state, { order: invert(defaultedOrder()), limit: count }),
    all: () => runAll(state),
    count: () =>
      Lower.count(resolveAdapter(state), buildSelect(state, {}, { order: [] })),
    // Whole-relation aggregates: a grouping with ZERO keys — SQL returns
    // exactly one row for an aggregate query without GROUP BY, empty input
    // included — so this is the group statement at key count 0, the same
    // adapter method as groupBy().aggregate(). (`count()` above keeps its
    // dedicated method — it predates this design; see aggregation.md.)
    sum: (pick: unknown) => wholeAggregate("sum", pick),
    avg: (pick: unknown) => wholeAggregate("avg", pick),
    min: (pick: unknown) => wholeAggregate("min", pick),
    max: (pick: unknown) => wholeAggregate("max", pick),
    groupBy: (pick: (refs: any) => any) => grouped(resolveGroupPick(model, pick)),
    exists: async () =>
      (
        await Lower.select(
          resolveAdapter(state),
          buildSelect(state, {}, { order: [], limit: 1 }),
        )
      ).length > 0,
    updateAll: (changes: { [prop: string]: unknown }) =>
      Lower.update(resolveAdapter(state), {
        type: "update",
        model: Reflect_.of(model).name,
        table: Reflect_.of(model).table,
        conditions: state.conditions,
        changes: Object.fromEntries(
          Object.entries(changes).map(([prop, value]) => [
            Reflect_.snakeCase(prop),
            value,
          ]),
        ),
      }),
    deleteAll: () =>
      Lower.delete_(resolveAdapter(state), {
        type: "delete",
        model: Reflect_.of(model).name,
        table: Reflect_.of(model).table,
        conditions: state.conditions,
      }),
  };

  for (const [name, def] of Object.entries(Reflect_.scopeDefs(model)))
    relation[name] = (...args: unknown[]) => {
      const applied = def(relation);
      return typeof applied === "function" ? applied(...args) : applied;
    };

  return relation;
};
