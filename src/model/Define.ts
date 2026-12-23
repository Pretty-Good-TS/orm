import { type Effect, Schema } from "effect";
import type Adapter from "../query/Adapter.js";
import type TemporalValues from "../query/Temporal.js";
import Orm from "../Orm.js";
import type Association from "./Association.js";
import type Class from "./Class.js";
import Column from "./Column.js";
import type * as Naming from "./Naming.js";
import type { Includes, RecordType } from "./Record.js";
import type * as Record_ from "./Record.js";
import * as Relation_ from "./Relation.js";
import { recordRelation, type RecordedCall } from "./RelationState.js";
import type {
  ColumnRef,
  ColumnValues,
  OrderedColumnRef,
  Criteria,
  CriteriaNarrow,
  CustomWhereExpr,
  FilterRelation,
  GroupPick,
  IdOf,
  GroupedRelation,
  IdValue,
  AnnotationTree,
  FoldIncludes,
  IncludeTrees,
  LinkIncludes,
  LockOptions,
  RefusePick,
  NativeWhereExpr,
  NumericRef,
  OpaqueWhereExpr,
  ProjectedRelation,
  ProjectedValue,
  ProjectionPick,
  RefOf,
  Relation,
  SomeColumnRef,
  SomeOrderableDerivedRef,
  SomeOrderableRef,
  SomeOrderableScalarRef,
  SomeDerivedRef,
  RelationPluckOptions,
  SomeScalarRef,
  ValidId,
  ValidTags,
  WhereBuild,
  WhereRefs,
} from "./Relation.js";
import Payload_ from "./Payload.js";
import type Payload from "./Payload.js";
import Reflect_ from "./Reflect.js";
import Scope from "./Scope.js";
import Serialize from "./Serialize.js";
import Trait from "./Trait.js";
import Write from "./Write.js";

// `Model.define(name, table, columns).scope({...}).base()` in the heritage
// clause. Statics see the DERIVED class (associations, methods) only through
// a polymorphic `this` parameter, so query entry points are methods; that is
// also why scopes are calls (`User.scope1()`) rather than properties.

/** Every model exposes its scopes as referenceable values (`User.scopes.x`)
 * — branded refs used by scoped preloads and tooling. Homomorphic over the
 * scope definitions, so refs rename with the scope. `scopes` is a reserved
 * static name. */
export type ScopeRefs<Inst, Scopes extends Scope.AnyScopes> = {
  [K in keyof Scopes]: Scope.Ref<
    Inst,
    K,
    Scope.Params<Scopes[K]>,
    Scope.NarrowsOf<Scopes[K]>,
    Scope.OpaqueOf<Scopes[K]>
  >;
};

export type ModelStatics<
  Name extends string,
  Table extends string,
  Columns,
  Scopes extends Scope.AnyScopes,
> = {
  readonly modelName: Name;
  readonly table: Table;
  /** Materialized records really are instances of their model class, so
   * `record instanceof User` narrows a polymorphic union at the type level
   * too. The predicate is the bare COLUMNS shape: instanceof narrowing cannot
   * see the derived class (a generic `this` parameter is not instantiated
   * here), and narrowing filters by the SUBTYPE relation, which method-ful
   * record types fail — plain data properties pass it. A union constituent
   * that passes is kept whole, associations and all; the else branch drops
   * it. Runtime is the inherited prototype-chain check. */
  [Symbol.hasInstance](value: unknown): value is Column.Props<Columns>;
  /** The adapter's NATIVE query surface anchored at this model's table (for
   * the kysely adapter: select/insert/update/delete builders) — the escape
   * hatch for queries the IR doesn't speak. Typed through the registered
   * adapter ([[Registry]]); resolves to the configured default. Resolution
   * is AMBIENT: inside `Orm.transaction`, use `tx.query(User)` instead, or
   * the statement escapes the transaction. */
  readonly query: Adapter.QueryOf<Orm.DefaultAdapter, Table>;
  /** Qualified column references in MODEL space (`User.cols.chargesCount`
   * evaluates to `"users.charges_count"`, typed as that literal): the
   * rename-safe, autocompleted way to reference columns in hand-written
   * native queries — property accesses co-rename with the column
   * definitions, raw strings don't. Pure; no adapter involved. */
  readonly cols: Naming.ColumnRefs<Table, Column.Props<Columns>>;
  /** One aliased occurrence of this model's table, for self-joins and
   * aliased joins/CTEs: `User.alias("u")` gives `{ from: "users as u",
   * name: "u", cols: { id: "u.id", ... } }` — pair with
   * `relation.filterAs(alias)` for the predicate side. */
  alias<A extends string>(alias: A): Naming.Alias<Table, A, Column.Props<Columns>>;
  readonly scopes: ScopeRefs<Column.Props<Columns>, Scopes>;
  /** `record.include` for a list of this model's records
   * (immutable-records.md "A list of records"):
   * `SomeModel.include(records, { children: true })` returns new records in
   * input order, in one statement when the list came from one query.
   * `SomeModel.include.keepColumns(records, spec)` keeps each record's own
   * column values and their narrowing. `SomeModel.includes(spec)` is the
   * relation builder. */
  readonly include: Record_.ListIncludeDoor;
  /** The parameters of an applied trait at this model (traits.md
   * "Parameters"): `Photo.params(Sluggable).maxLength`. Resolved once per
   * model and trait, by the first reader. */
  params<This extends Class, T extends Trait.AnyClass>(this: This, trait: T): Trait.At<Trait.ParamsOf<T>, This>;
  /** Entry point binding the chain to an explicit adapter (a transaction, a
   * tenant): `User.on(tx).where(...)`. */
  on<This extends Class>(
    this: This,
    adapter: Adapter,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table, This>;
  relation<This extends Class>(
    this: This,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table, This>;
  where<This extends Class>(
    this: This,
    expr: NativeWhereExpr<Table>,
  ): Relation<InstanceType<This>, Scopes, {}, Scope.OpaqueN, Table, This>;
  where<This extends Class>(
    this: This,
    expr: CustomWhereExpr & OpaqueWhereExpr,
  ): Relation<InstanceType<This>, Scopes, {}, Scope.OpaqueN, Table, This>;
  where<This extends Class>(
    this: This,
    expr: CustomWhereExpr,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table, This>;
  where<This extends Class, R extends Relation_.WhereExpr>(
    this: This,
    build: (refs: WhereRefs<InstanceType<This>>) => R,
  ): Relation<InstanceType<This>, Scopes, {}, Relation_.BuildOpaqueN<R>, Table, This>;
  where<This extends Class, const C extends Criteria<InstanceType<This>>>(
    this: This,
    criteria: C & Criteria<InstanceType<This>> & ValidTags<InstanceType<This>, C>,
  ): Relation<
    InstanceType<This>,
    Scopes,
    {},
    CriteriaNarrow<InstanceType<This>, C>,
    Table,
    This
  >;
  includes<This extends Class, const I extends Includes<InstanceType<This>>>(
    this: This,
    tree: I & Includes<InstanceType<This>> & LinkIncludes<InstanceType<This>, I>,
  ): Relation<InstanceType<This>, Scopes, I, {}, Table, This>;
  includes<
    This extends Class,
    const Trees extends readonly [Includes<InstanceType<This>>, ...Includes<InstanceType<This>>[]],
  >(
    this: This,
    trees: IncludeTrees<InstanceType<This>, Trees>,
  ): Relation<InstanceType<This>, Scopes, FoldIncludes<Trees>, {}, Table, This>;
  annotate<This extends Class, R extends ProjectionPick>(
    this: This,
    pick: (refs: WhereRefs<InstanceType<This>>) => R & RefusePick<InstanceType<This>, R>,
    options?: { readonly enumerable?: boolean },
  ): Relation<InstanceType<This>, Scopes, AnnotationTree<R>, {}, Table, This>;
  order<This extends Class>(
    this: This,
    pick: (
      refs: WhereRefs<InstanceType<This>>,
    ) => SomeOrderableRef | SomeOrderableDerivedRef | SomeOrderableScalarRef,
    direction?: "asc" | "desc",
    options?: { readonly nulls?: "first" | "last" },
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table, This, true>;
  limit<This extends Class>(
    this: This,
    count: number,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table, This>;
  /** Holds the rows a read returns until the transaction ends:
   * `User.lock().find(id)` (see `relation.lock`). */
  lock<This extends Class>(
    this: This,
    options?: LockOptions,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table, This>;
  offset<This extends Class>(
    this: This,
    count: number,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table, This>;
  find<This extends Class, V extends IdOf<InstanceType<This>>>(
    this: This,
    id: V & ValidId<InstanceType<This>, V>,
  ): Orm.EffectPromise<RecordType<InstanceType<This>> | undefined, Orm.ReadError>;
  find<This extends Class, V extends IdOf<InstanceType<This>>>(
    this: This,
    ...ids: readonly (V & ValidId<InstanceType<This>, V>)[]
  ): Orm.EffectPromise<RecordType<InstanceType<This>>[], Orm.ReadError>;
  findBy<This extends Class, const C extends Criteria<InstanceType<This>>>(
    this: This,
    criteria: C & Criteria<InstanceType<This>> & ValidTags<InstanceType<This>, C>,
  ): Orm.EffectPromise<
    RecordType<InstanceType<This>, {}, CriteriaNarrow<InstanceType<This>, C>> | undefined,
    Orm.ReadError
  >;
  first<This extends Class>(
    this: This,
  ): Orm.EffectPromise<RecordType<InstanceType<This>> | undefined, Orm.ReadError>;
  first<This extends Class>(
    this: This,
    count: number,
  ): Orm.EffectPromise<RecordType<InstanceType<This>>[], Orm.ReadError>;
  last<This extends Class>(
    this: This,
  ): Orm.EffectPromise<RecordType<InstanceType<This>> | undefined, Orm.ReadError>;
  last<This extends Class>(
    this: This,
    count: number,
  ): Orm.EffectPromise<RecordType<InstanceType<This>>[], Orm.ReadError>;
  all<This extends Class>(this: This): Orm.EffectPromise<RecordType<InstanceType<This>>[], Orm.ReadError>;
  batches<This extends Class>(
    this: This,
    options: { readonly size: number },
  ): Orm.StreamIterable<RecordType<InstanceType<This>>[], Orm.ReadError>;
  count(): Orm.EffectPromise<number, Orm.Failure>;
  sum<This extends Class>(
    this: This,
    pick: (refs: WhereRefs<InstanceType<This>>) => NumericRef,
  ): Orm.EffectPromise<number | null, Orm.ReadError>;
  avg<This extends Class>(
    this: This,
    pick: (refs: WhereRefs<InstanceType<This>>) => NumericRef,
  ): Orm.EffectPromise<number | null, Orm.ReadError>;
  min<This extends Class, V, Kind>(
    this: This,
    pick: (refs: WhereRefs<InstanceType<This>>) => OrderedColumnRef<V, Kind>,
  ): Orm.EffectPromise<Column.Untagged<NonNullable<V>> | null, Orm.ReadError>;
  max<This extends Class, V, Kind>(
    this: This,
    pick: (refs: WhereRefs<InstanceType<This>>) => OrderedColumnRef<V, Kind>,
  ): Orm.EffectPromise<Column.Untagged<NonNullable<V>> | null, Orm.ReadError>;
  groupBy<This extends Class, const R extends GroupPick>(
    this: This,
    pick: (refs: WhereRefs<InstanceType<This>>) => R,
  ): GroupedRelation<InstanceType<This>, {}, {}, R>;
  select<This extends Class, R extends ProjectionPick>(
    this: This,
    pick: (refs: WhereRefs<InstanceType<This>>) => R,
  ): ProjectedRelation<InstanceType<This>, {}, R>;
  pluck<This extends Class, E extends SomeColumnRef | SomeScalarRef | SomeDerivedRef>(
    this: This,
    pick: (refs: WhereRefs<InstanceType<This>>) => E,
    options?: RelationPluckOptions<InstanceType<This>, NoInfer<E>>,
  ): Orm.EffectPromise<ProjectedValue<{}, E>[], Orm.ReadError>;
  ids<This extends Class>(this: This): Orm.EffectPromise<IdValue<InstanceType<This>, {}>[], Orm.ReadError>;
  exists(): Orm.EffectPromise<boolean, Orm.Failure>;
  updateAll<This extends Class, const C extends Payload.Changes<InstanceType<This>>>(
    this: This,
    changes: C &
      Payload.Changes<InstanceType<This>> &
      ValidTags<InstanceType<This>, C> &
      Payload.BulkGenerators<InstanceType<This>, C> &
      Payload.OnlyColumns<InstanceType<This>, C>,
  ): Orm.EffectPromise<
    number,
    Payload.BulkError<InstanceType<This>>,
    Payload.UpsertRequirements<InstanceType<This>>
  >;
  deleteAll(): Orm.EffectPromise<number, Orm.Failure>;
  /** Inserts one row and returns the record the database holds, loaded
   * as far as the payload built (writes.md §2). Payload literals narrow
   * the result's columns. */
  create<This extends Class, const C extends Payload.Values<InstanceType<This>>>(
    this: This,
    values: C &
      Payload.Values<InstanceType<This>> &
      ValidTags<InstanceType<This>, C> &
      Payload.Only<C, keyof Payload.Values<InstanceType<This>>> &
      Payload.RequiredReferences<InstanceType<This>, C> &
      Payload.NoDoubleReference<InstanceType<This>, C> &
      Payload.NestedReferences<InstanceType<This>, C>,
  ): Orm.EffectPromise<
    RecordType<
      InstanceType<This>,
      Payload.IncludesOf<InstanceType<This>, C>,
      Payload.Narrowed<InstanceType<This>, C, {}, Payload.PatchOf<InstanceType<This>, "create">>,
      "exact"
    >,
    Payload.CreateError<InstanceType<This>> | Payload.NestedError<InstanceType<This>, C>,
    Payload.CreateRequirements<InstanceType<This>> | Payload.NestedRequirements<InstanceType<This>, C>
  >;
  /** The array form: one statement, every row, the records back in order. */
  create<This extends Class, const C extends Payload.Values<InstanceType<This>>>(
    this: This,
    values: readonly (C &
      Payload.Values<InstanceType<This>> &
      ValidTags<InstanceType<This>, C> &
      Payload.Only<C, keyof Payload.Values<InstanceType<This>>> &
      Payload.RequiredReferences<InstanceType<This>, C> &
      Payload.NoDoubleReference<InstanceType<This>, C> &
      Payload.NestedReferences<InstanceType<This>, C>)[],
  ): Orm.EffectPromise<
    RecordType<
      InstanceType<This>,
      Payload.IncludesOf<InstanceType<This>, C>,
      Payload.Narrowed<InstanceType<This>, C, {}, Payload.PatchOf<InstanceType<This>, "create">>,
      "exact"
    >[],
    Payload.CreateError<InstanceType<This>> | Payload.NestedError<InstanceType<This>, C>,
    Payload.CreateRequirements<InstanceType<This>> | Payload.NestedRequirements<InstanceType<This>, C>
  >;
  /** The inline insert that names its class (writes.md §3): the spelling
   * a polymorphic slot needs, optional elsewhere. The object comes back
   * branded and otherwise as given. */
  values<This extends Class, const V extends Payload.Values<InstanceType<This>>>(
    this: This,
    values: V &
      Payload.Values<InstanceType<This>> &
      ValidTags<InstanceType<This>, V> &
      Payload.Only<V, keyof Payload.Values<InstanceType<This>>> &
      Payload.NoDoubleReference<InstanceType<This>, V> &
      Payload.NestedReferences<InstanceType<This>, V>,
  ): V & Payload.Marked<This, "values">;
  /** The patch for the one row an association reaches (writes.md §3):
   * `update` only, singular members only. */
  changes<This extends Class, const V extends Payload.Changes<InstanceType<This>>>(
    this: This,
    changes: V &
      Payload.Changes<InstanceType<This>> &
      ValidTags<InstanceType<This>, V> &
      Payload.Only<V, keyof Payload.Changes<InstanceType<This>>> &
      Payload.NoDoubleReference<InstanceType<This>, V> &
      Payload.NestedReferences<InstanceType<This>, V>,
  ): V & Payload.Marked<This, "changes">;
  /** Bulk insert: a count back, no hooks, generation per row;
   * `{ onConflict: "skip" }` leaves rows already present alone
   * (writes.md §2). */
  insertAll<This extends Class, const C extends Payload.RowValues<InstanceType<This>>>(
    this: This,
    rows: readonly (C & Payload.RowValues<InstanceType<This>> & ValidTags<InstanceType<This>, C> & Payload.OnlyColumns<InstanceType<This>, C>)[],
    options?: Payload.InsertAllOptions,
  ): Orm.EffectPromise<
    number,
    Payload.BulkError<InstanceType<This>>,
    Payload.UpsertRequirements<InstanceType<This>>
  >;
  upsert<This extends Class, const C extends Payload.RowValues<InstanceType<This>, {}>>(
    this: This,
    values: C &
      Payload.RowValues<InstanceType<This>, {}> &
      ValidTags<InstanceType<This>, C> &
      Payload.OnlyColumns<InstanceType<This>, C> &
      Payload.BulkGenerators<InstanceType<This>, C> & Payload.IdRequired<C>,
  ): Orm.EffectPromise<RecordType<InstanceType<This>, {}, Payload.UpsertNarrowed<InstanceType<This>, C, {}, Payload.NoPick, Payload.NoPick>, "exact">, Payload.UpsertError<InstanceType<This>>, Payload.UpsertRequirements<InstanceType<This>>>;
  upsert<This extends Class, const C extends Payload.RowValues<InstanceType<This>, {}>, U extends Payload.Picks | Payload.NoPick>(
    this: This,
    values: C &
      Payload.RowValues<InstanceType<This>, {}> &
      ValidTags<InstanceType<This>, C> &
      Payload.OnlyColumns<InstanceType<This>, C> &
      Payload.BulkGenerators<InstanceType<This>, C> & Payload.IdRequired<C>,
    options: Payload.UpdateOnlyOptions<InstanceType<This>, U>,
  ): Payload.UpsertResult<InstanceType<This>, C, Payload.NoPick, U, RecordType<InstanceType<This>, {}, Payload.UpsertNarrowed<InstanceType<This>, C, {}, Payload.NoPick, U>, "exact">, Payload.UpsertError<InstanceType<This>>, Payload.UpsertRequirements<InstanceType<This>>>;
  upsert<
    This extends Class,
    const C extends Payload.RowValues<InstanceType<This>, {}>,
    T extends Payload.Picks | Payload.NoPick,
    U extends Payload.Picks | Payload.NoPick = Payload.NoPick,
  >(
    this: This,
    values: C &
      Payload.RowValues<InstanceType<This>, {}> &
      ValidTags<InstanceType<This>, C> &
      Payload.OnlyColumns<InstanceType<This>, C> &
      Payload.BulkGenerators<InstanceType<This>, C>,
    options: Payload.ConflictOptions<InstanceType<This>, T, U>,
  ): Payload.UpsertResult<InstanceType<This>, C, T, U, RecordType<InstanceType<This>, {}, Payload.UpsertNarrowed<InstanceType<This>, C, {}, T, U>, "exact">, Payload.UpsertError<InstanceType<This>>, Payload.UpsertRequirements<InstanceType<This>>>;
  upsertAll<This extends Class, const C extends Payload.RowValues<InstanceType<This>, {}>>(
    this: This,
    rows: readonly (C &
      Payload.RowValues<InstanceType<This>, {}> &
      ValidTags<InstanceType<This>, C> &
      Payload.OnlyColumns<InstanceType<This>, C> &
      Payload.BulkGenerators<InstanceType<This>, C>)[] & Payload.IdRequired<C>,
  ): Orm.EffectPromise<number, Payload.BulkError<InstanceType<This>>, Payload.UpsertRequirements<InstanceType<This>>>;
  upsertAll<This extends Class, const C extends Payload.RowValues<InstanceType<This>, {}>, U extends Payload.Picks | Payload.NoPick>(
    this: This,
    rows: readonly (C &
      Payload.RowValues<InstanceType<This>, {}> &
      ValidTags<InstanceType<This>, C> &
      Payload.OnlyColumns<InstanceType<This>, C> &
      Payload.BulkGenerators<InstanceType<This>, C>)[] & Payload.IdRequired<C>,
    options: Payload.UpdateOnlyOptions<InstanceType<This>, U>,
  ): Payload.UpsertResult<InstanceType<This>, C, Payload.NoPick, U, number, Payload.BulkError<InstanceType<This>>, Payload.UpsertRequirements<InstanceType<This>>>;
  upsertAll<
    This extends Class,
    const C extends Payload.RowValues<InstanceType<This>, {}>,
    T extends Payload.Picks | Payload.NoPick,
    U extends Payload.Picks | Payload.NoPick = Payload.NoPick,
  >(
    this: This,
    rows: readonly (C &
      Payload.RowValues<InstanceType<This>, {}> &
      ValidTags<InstanceType<This>, C> &
      Payload.OnlyColumns<InstanceType<This>, C> &
      Payload.BulkGenerators<InstanceType<This>, C>)[],
    options: Payload.ConflictOptions<InstanceType<This>, T, U>,
  ): Payload.UpsertResult<InstanceType<This>, C, T, U, number, Payload.BulkError<InstanceType<This>>, Payload.UpsertRequirements<InstanceType<This>>>;
  findOrCreateBy<
    This extends Class,
    const K extends Payload.FindCriteria<InstanceType<This>>,
    const X extends Partial<Payload.RowValues<InstanceType<This>>> = {},
  >(
    this: This,
    criteria: K &
      Payload.FindCriteria<InstanceType<This>> &
      ValidTags<InstanceType<This>, K> &
      Payload.OnlyColumns<InstanceType<This>, K> &
      Payload.Covers<InstanceType<This>, {}, K, X>,
    extra?: X &
      Partial<Payload.RowValues<InstanceType<This>>> &
      ValidTags<InstanceType<This>, X> &
      Payload.OnlyColumns<InstanceType<This>, X>,
  ): Orm.EffectPromise<
    RecordType<InstanceType<This>, {}, Payload.Narrowed<InstanceType<This>, K, {}>, "exact">,
    Payload.CreateError<InstanceType<This>>,
    Payload.CreateRequirements<InstanceType<This>>
  >;
} & {
  [K in keyof Scopes]: <This extends Class>(
    this: This,
    ...args: Scope.Params<Scopes[K]>
  ) => Relation<
    InstanceType<This>,
    Scopes,
    {},
    Scope.NarrowsOf<Scopes[K]> & Scope.OpaqueNOf<Scopes[K]>,
    Table,
    This
  >;
};

/** The instance a chain step's body sees: the columns, the members the
 * `.associations` steps so far declared, the applied traits' instances,
 * and the key-set phantom (Record_.Keys; traits.md "`.associations`")
 * written from the columns and the members; a trait's instance carries
 * its own key sets, and the maps merge. `Traits` is its own slot so a
 * trait's methods and columns never read as association names. */
export type Instance<Columns, Members, Traits = {}> = Column.Props<Columns> &
  Members &
  Traits &
  Record_.Keys<keyof Columns, keyof Members>;

/** The instance a `.hooks` block is typed over: the chain's instance with
 * the hook phantom (`Draft` and the contexts read through it). */
// The phantom comes FIRST: an applied trait's instance carries its own
// (for `Model.Draft<T>` at the trait's view), and the intersection's
// `patch` is an overload set in order of appearance, so the host's door
// must be the first overload for a patch literal to link to the host's
// columns (the rename gate) and to be checked against them.
export type BodyInstance<Columns, Members, Traits = {}> = Payload.HookTypes<Instance<Columns, Members, Traits>> &
  Instance<Columns, Members, Traits>;

export type ModelClass<
  Name extends string,
  Table extends string,
  Columns,
  Scopes extends Scope.AnyScopes,
  Members = {},
  Hooks extends readonly unknown[] = [],
  Statics = {},
  Traits = {},
> = (new () => BodyInstance<Columns, Members, Traits> & Record_.Hooks<Hooks>) &
  ModelStatics<Name, Table, Columns, Scopes> &
  Statics;

// ---- the .associations chain step (traits.md) ------------------------------

/** The instance members a `.associations` class expression adds: the
 * keys not already on the base, by name subtraction (a homomorphic
 * mapping with a filtering `as` clause, so the members rename). */
// The phantoms the base's instance carries (the key sets, the hooks tuple,
// the hook types) are inherited by the class expression and subtracted
// here by name: each is written fresh on every `base()`, never
// intersected with an inherited copy (an inherited copy meeting the new
// one collapses the set to `never`).
export type NewMembers<M extends Class, Columns, Members, Traits = {}> = {
  [K in keyof InstanceType<M> as K extends
    | keyof Instance<Columns, Members>
    | keyof Payload.HookTypes<unknown>
    | typeof Record_.hooksKey
    | "toJSON"
    | "params"
    ? never
    : K]: InstanceType<M>[K];
};

/** Names a scope may not take: it would silently replace a built-in static /
 * relation method (`count` returning a Relation instead of a number), the
 * reserved statics, or the thenable protocol on association handles. */
export type ReservedScopeName =
  | (typeof relationMethods)[number]
  | "on"
  | "query"
  | "filter"
  | "filterAs"
  | "cols"
  | "alias"
  | "scopes"
  | "modelName"
  | "table"
  | "include"
  | "params"
  | "values"
  | "changes"
  | "is"
  | "then"
  | "catch"
  | "finally"
  | "pipe"
  | "asEffect";

type NoReservedScopes = { readonly [K in ReservedScopeName]?: never };

// ---- the .generate chain step (writes.md §5) --------------------------------

/** What one `.generate` entry may return, as its contextual type: the
 * column's decoded type (untagged) or an Effect of it, with any E and R,
 * and an open arm (`{} | null | undefined`). `GeneratorsFit` is the
 * check; this type only types the entry. Its literal members keep a
 * returned literal from widening (`() => "draft"` on a literal column);
 * the open arm leaves the decision to the check, which decides also when
 * the column's type depends on a type parameter (a column built inside a
 * trait factory), where `Untagged` does not resolve and a return checked
 * against it alone would be refused. The column is read by intersection,
 * not by a conditional, for the same reason. Shared by the model's step
 * and the trait's. */
export type GenerateReturn<C> =
  | Column.Untagged<(C & Column.Any)["Type"]>
  | Effect.Effect<Column.Untagged<(C & Column.Any)["Type"]>, any, any>
  | {}
  | null
  | undefined;
/** The `.generate` step's return check, per entry: the entry's value
 * (`Column.GeneratorValue`) must be its column's decoded type
 * (`Column.GeneratorFits`), else a named error at the entry.
 *
 * It rides the block's type parameter as its constraint
 * (`G extends GenerateBlock<...> & GeneratorsFit<G, Columns>`), never the
 * parameter's type: a conditional over `G[K]` in the parameter's type is
 * consulted while the untyped parameters of an entry (`(draft) => ...`)
 * are typed, which fixes `G` to its constraint before it is inferred
 * (probed 2026-12-21). As a constraint it is checked once `G` is
 * inferred; an entry that fails it makes the compiler check the block
 * against the constraint, so the named error lands on that entry. */
export type GeneratorsFit<G, Columns> = {
  readonly [K in keyof G as K extends keyof Columns ? K : never]: Column.GeneratorFits<
    (Columns[K & keyof Columns] & Column.Any)["Type"],
    Column.GeneratorValue<G[K]>,
    `.generate: the entry for "${K & string}" does not return its column's type`
  >;
};
/** One entry: `(draft, q) => value`, or `Model.generate(fn, options)`. */
type GenerateEntry<C, Draft, Rel> = ((draft: Draft, q: Rel) => GenerateReturn<C>) & {
  readonly [Write.generateOptionsKey]?: Write.GenerateOptions;
};
/** A block: entries keyed by column name (homomorphic over the columns,
 * so a key renames with its column); `draft` is the would-be row, `q` the
 * model's relation with the scopes of EARLIER blocks. */
type GenerateBlock<Columns, Scopes extends Scope.AnyScopes, Table extends string, Members, Traits> = {
  readonly [K in keyof Columns]?: GenerateEntry<
    Columns[K],
    Payload.DraftColumns<Instance<Columns, Members, Traits>>,
    Relation_.Relation<Instance<Columns, Members, Traits>, Scopes, {}, {}, Table>
  >;
};
/** Excess keys refused by name: a key that names no column. */
type NoExcessKeys<G, Columns> = { readonly [K in Exclude<keyof G, keyof Columns>]: never };
type EntryEffect<D> = D extends (...args: never[]) => infer Ret
  ? Extract<Ret, Effect.Effect<any, any, any>>
  : never;
// A plain-value entry has no Effect arm: its `EntryEffect` is `never`,
// which a non-distributive `extends` would match with `unknown` inferred,
// so the empty case is tested first.
type EntryE<D> = [EntryEffect<D>] extends [never]
  ? never
  : EntryEffect<D> extends Effect.Effect<any, infer E, any>
    ? E
    : never;
type EntryR<D> = [EntryEffect<D>] extends [never]
  ? never
  : EntryEffect<D> extends Effect.Effect<any, any, infer R>
    ? R
    : never;
/** The columns type after a `.generate` block: the named columns carry
 * the `orm/generate` brand and the entry's E and R, exactly as
 * `Column.generate` would mark them, so `Model.Values` makes them optional
 * and the E and R readers see them, plus `orm/generateBlock`, which the
 * collision checks read (`Column.IsGenerateBlock`). */
export type Generated<Columns, G> = {
  [K in keyof Columns]: K extends keyof G
    ? Columns[K] extends Column.Any
      ? Column.Marked<Column.Generate<Columns[K], EntryE<G[K]>, EntryR<G[K]>, EntryOnUpdate<G[K]>>, "orm/generateBlock">
      : Columns[K]
    : Columns[K];
};
type EntryOnUpdate<D> = D extends {
  readonly [Write.generateOptionsKey]: { readonly onUpdate: true };
}
  ? true
  : false;

export type Define<
  Name extends string,
  Table extends string,
  Columns,
  Scopes extends Scope.AnyScopes,
  Members = {},
  Hooks extends readonly unknown[] = [],
  Statics = {},
  Traits = {},
  Required extends PropertyKey = never,
  AppliedTraits extends readonly unknown[] = [],
> = {
  /**
   * Declares associations (traits.md "`.associations`: the one home for
   * associations"): a class expression over the chain's base, so an
   * inverse selector is evaluated at the class boundary that breaks the
   * cycles and an own-side picker reads `() => this.userId` with the
   * columns on `this`. Before every `.scope`, so scope bodies see the
   * members; the class body may not declare an association (reflection
   * refuses it, naming this step), and this step may declare nothing but
   * associations (reflection refuses the member, naming the body). Both
   * refusals are runtime ones: a type-level check of the step's members
   * would read their types while the base is being resolved, which
   * cycles when two models each name the other in their steps, the
   * topology the step exists for. Repeatable: a later step sees the
   * earlier one's members.
   */
  associations<M extends Class>(
    factory: (
      Base: ModelClass<Name, Table, Columns, Scopes, Members, Hooks, Statics, Traits>,
    ) => M,
  ): Define<Name, Table, Columns, Scopes, Members & NewMembers<M, Columns, Members, Traits>, Hooks, Statics, Traits, Required, AppliedTraits>;
} & FreeSteps<Name, Table, Columns, Scopes, Members, Hooks, Statics, Traits, Required, AppliedTraits>;

/** The steps that interleave freely after the fixed ones (traits.md "One
 * vocabulary"): `.scope`, `.generate`, `.hooks` and `.base()`. Each returns
 * this shape, so `.associations` cannot follow them. */
/** What `.with(T)` returns (traits.md "Application", "Collisions"): the
 * chain with the trait merged in; the pending value when the trait's
 * members, scopes, statics or generators collide with an earlier layer's;
 * the refusal where the chain would be when a required column is missing
 * or declared differently, or a trait member is named like a host column. */
export type Applied<
  Name extends string,
  Table extends string,
  Columns,
  Scopes extends Scope.AnyScopes,
  Members,
  Hooks extends readonly unknown[],
  Statics,
  Traits,
  Required extends PropertyKey,
  AppliedTraits extends readonly unknown[],
  T extends Trait.AnyClass,
> = Trait.IsApplied<T, AppliedTraits> extends true
  ? // applied already, directly or through a composing trait: once
    FreeSteps<Name, Table, Columns, Scopes, Members, Hooks, Statics, Traits, Required, AppliedTraits>
  : [Trait.ColumnsMismatch<Trait.ColumnsOf<T>, Columns, Name>] extends [never]
    ? [Trait.MemberOverColumn<T, Columns>] extends [never]
      ? [Extract<Trait.OwnGeneratedKeys<T>, Trait.PipedGeneratedKeys<Columns>>] extends [never]
        ? [Trait.Collisions<T, Columns, Members, Traits, Scopes, Statics, Required>] extends [never]
          ? Merged<Name, Table, Columns, Scopes, Members, Hooks, Statics, Traits, Required, AppliedTraits, T>
          : Pending<Name, Table, Columns, Scopes, Members, Hooks, Statics, Traits, Required, AppliedTraits, T>
        : Trait.PipedGeneratorRefusal<Extract<Trait.OwnGeneratedKeys<T>, Trait.PipedGeneratedKeys<Columns>>>
      : Orm.TypeError<`"${Trait.MemberOverColumn<T, Columns> & string}" on the trait is named like a column of model ${Name}; a member cannot shadow a column`>
    : Orm.TypeError<Trait.ColumnsMismatch<Trait.ColumnsOf<T>, Columns, Name>>;

/** The chain after a trait merged in, the trait first in the instance
 * (an ordered intersection: callers of a doubly declared member resolve
 * to the later trait's signature, method semantics kept). */
type Merged<
  Name extends string,
  Table extends string,
  Columns,
  Scopes extends Scope.AnyScopes,
  Members,
  Hooks extends readonly unknown[],
  Statics,
  Traits,
  Required extends PropertyKey,
  AppliedTraits extends readonly unknown[],
  T extends Trait.AnyClass,
> = FreeSteps<
  Name,
  Table,
  Trait.WithGenerated<Columns, T>,
  Omit<Scopes, keyof Trait.ScopesOf<T>> & Trait.BoundScopes<Trait.ScopesOf<T>>,
  Members,
  [...Hooks, ...Trait.HooksOf<T>],
  Omit<Statics, keyof Trait.OwnStatics<T> | keyof Trait.StaticsOf<T>> & Trait.OwnStatics<T> & Trait.StaticsOf<T>,
  InstanceType<T> & Traits,
  Required | (keyof Trait.AbstractOf<T> & PropertyKey),
  [...AppliedTraits, T, ...Trait.ComposedOf<T>]
>;

/** The pending value a colliding `.with` returns: `collisions` names them,
 * and `.override(picker)` is the one member, the picker typed over the
 * collisions (traits.md "Collisions", trait versus trait). Every chain
 * step is absent from the type and throws at runtime naming the cure. */
export type Pending<
  Name extends string,
  Table extends string,
  Columns,
  Scopes extends Scope.AnyScopes,
  Members,
  Hooks extends readonly unknown[],
  Statics,
  Traits,
  Required extends PropertyKey,
  AppliedTraits extends readonly unknown[],
  T extends Trait.AnyClass,
> = {
  readonly collisions: readonly Trait.Collisions<T, Columns, Members, Traits, Scopes, Statics, Required>[];
  override<const Ks extends readonly Trait.Tag<string, PropertyKey>[]>(
    pick: (
      picker: Trait.Picker<T, Columns, Members, Traits, Scopes, Statics, Required>,
    ) => Ks & Trait.Complete<Trait.Collisions<T, Columns, Members, Traits, Scopes, Statics, Required>, Ks>,
  ): Merged<Name, Table, Columns, Scopes, Members, Hooks, Statics, Traits, Required, AppliedTraits, T>;
};

/** A host scope named like an applied trait's is refused unless the
 * host's definition carries `{ override: true }` (traits.md "Scopes and
 * generators"). */
// Keyed through `Extract`, never `keyof S & ...`: a mapped type over `keyof S`
// is reverse-inferred from the argument, which collapses `S` to its constraint.
type NoScopeCollision<S, Scopes> = {
  readonly [K in Extract<keyof S, keyof Scopes>]: S[K] extends { readonly [Scope.optionsKey]: { readonly override: true } }
    ? unknown
    : Orm.TypeError<`scope "${K & string}" is already declared, by an earlier .scope block or an applied trait; mark the later definition with Model.scope(body, { override: true }) to replace it`>;
};
/** A host generator for a column an earlier block already generates is
 * refused unless the entry carries `{ override: true }`; one for a column
 * with a generator piped on it is refused either way. */
type NoGenerateCollision<G, Columns> = {
  readonly [K in keyof G as K extends Trait.GeneratedColumns<Columns> | Trait.PipedGeneratedKeys<Columns>
    ? K
    : never]: K extends Trait.PipedGeneratedKeys<Columns>
    ? Trait.PipedGeneratorRefusal<K>
    : G[K] extends {
          readonly [Write.generateOptionsKey]: { readonly override: true };
        }
      ? unknown
      : Orm.TypeError<`"${K & string}" is already generated by an earlier block; mark the host's entry with Model.generate(fn, { override: true }) to replace it`>;
};

export type FreeSteps<
  Name extends string,
  Table extends string,
  Columns,
  Scopes extends Scope.AnyScopes,
  Members,
  Hooks extends readonly unknown[],
  Statics = {},
  Traits = {},
  Required extends PropertyKey = never,
  AppliedTraits extends readonly unknown[] = [],
> = {
  /**
   * Applies a trait (traits.md "Application"): checks its required
   * columns by the value-type rule, takes its parameters through the
   * resolver (required exactly when a slot is owed), and merges its
   * scopes, generators, associations, hooks and members into the chain
   * at this position. Chain order is the order: a trait's hooks and
   * generators run where its `.with` sits, and a later `.with` wins.
   */
  with<T extends Trait.AnyClass>(
    trait: T,
    ...resolver: Trait.ResolverArgs<
      Trait.ParamsOf<T>,
      ModelClass<Name, Table, Columns, Scopes, Members, Hooks, Statics, Traits>
    >
  ): Applied<Name, Table, Columns, Scopes, Members, Hooks, Statics, Traits, Required, AppliedTraits, T>;
  /**
   * Adds scopes. Bodies receive `q` typed with the scopes of EARLIER
   * `.scope` blocks (`Scopes`, not `Scopes & S`) — a scope building on
   * another goes in a later block, so the block order states the
   * dependency order where the checker can verify it:
   *
   *     .scope({ paid: (q) => q.where({ state: "paid" }) })
   *     .scope({ paidRecent: (q) => q.paid().where(...) })
   *
   * A SAME-block sibling call is a type error by necessity, not choice:
   * every body is context-sensitive (unannotated `q`), so `S` cannot
   * appear in its own members' contextual types with precise results —
   * `ThisType<S>` resolves siblings to the loose constraint (probed;
   * see the plan doc). Runtime would resolve it (relations attach ALL
   * scopes), which is exactly why an `as any` here is a trap: it runs,
   * and silently forfeits typing and narrows.
   *
   * `q` is the FILTER-SHAPED relation (`FilterRelation`): `where` (every
   * arm), `narrow`, and earlier-block scopes — a scope body may move
   * conditions and nothing else (the conditions-only contract,
   * forwarded-scopes.md), so the refused states are unwritable here and
   * the first-application probe enforces the rest at runtime.
   */
  scope<
    S extends Record<
      string,
      Scope.Def<FilterRelation<Instance<Columns, Members, Traits>, Scopes, {}, Table>>
    >,
  >(
    scopes: S & NoReservedScopes & NoScopeCollision<S, Scopes>,
  ): FreeSteps<Name, Table, Columns, Omit<Scopes, keyof S> & S, Members, Hooks, Statics, Traits, Required, AppliedTraits>;
  /**
   * Adds row-aware generators (writes.md §5): `{ slug: (draft) =>
   * slugify(draft.title) }`, or `Model.generate(fn, { onUpdate: true })`
   * for the options. Keys are column names, each entry returns the
   * column's decoded type or an Effect of it, `draft` is the would-be row
   * (columns `create` may leave out possibly `undefined`), and `q` is the
   * model's relation typed with the scopes of EARLIER blocks (the
   * `.scope` rule, so a generator may query without the class naming
   * itself inside its own heritage). Semantics are `Column.generate`'s:
   * fill when absent, an explicit value wins, `onUpdate` opt-in. Column
   * generators run first, then blocks in chain order; a block sees the
   * draft as the earlier blocks left it. The step marks its columns
   * `orm/generate`, so `Model.Values` makes them optional and their E and
   * R reach the write's terminal. Repeatable.
   */
  generate<G extends GenerateBlock<Columns, Scopes, Table, Members, Traits> & GeneratorsFit<G, Columns>>(
    // the block type rides the argument too (the `where` door's shape), so
    // the literal's keys are contextually linked to the columns for rename
    block: G & GenerateBlock<Columns, Scopes, Table, Members, Traits> & NoExcessKeys<G, Columns> & NoGenerateCollision<G, Columns>,
  ): FreeSteps<Name, Table, Generated<Columns, G>, Scopes, Members, Hooks, Statics, Traits, Required, AppliedTraits>;
  /**
   * Adds a block of hooks (traits.md "Hooks: a chain step"): `{ beforeCreate:
   * (draft, { tx }) => draft.patch({...}), afterUpdate: (record, { previous,
   * changes, tx }) => ... }`. The draft or record is the first argument,
   * the context second; a before-hook returns a patch (or nothing, or an
   * Effect or promise of either), the rest return nothing. Blocks run in
   * chain order, each before-hook seeing the draft as earlier blocks left
   * it; `validate` runs every block and concatenates the issues, every
   * other hook stops at the first failure. E and R union onto the
   * terminals. A key that is not a hook name is refused. Repeatable.
   */
  hooks<B extends Payload.HookBlock<BodyInstance<Columns, Members, Traits>>>(
    // the block type rides the argument too, so each function's parameters
    // are contextually typed and the patch literal's keys rename
    block: B & Payload.HookBlock<BodyInstance<Columns, Members, Traits>> & Payload.NoExcessHooks<B>,
  ): FreeSteps<Name, Table, Columns, Scopes, Members, [...Hooks, B], Statics, Traits, Required, AppliedTraits>;
  base(): ModelClass<Name, Table, Columns, Scopes, Members, Hooks, Statics, Traits>;
};

export const relationMethods = [
  "relation",
  "where",
  "narrow",
  "includes",
  "annotate",
  "order",
  "limit",
  "offset",
  "lock",
  "find",
  "findBy",
  "first",
  "last",
  "all",
  "batches",
  "count",
  "sum",
  "avg",
  "min",
  "max",
  "groupBy",
  "select",
  "pluck",
  "ids",
  "exists",
  "updateAll",
  "deleteAll",
  // the write verbs (writes.md §2)
  "create",
  "insertAll",
  "upsert",
  "upsertAll",
  "findOrCreateBy",
] as const;

/** The statics that start a relation and return one: what a hasOne
 * target written as a query may begin with (scopes do too). */
const chainStarts: ReadonlySet<string> = new Set<(typeof relationMethods)[number]>([
  "relation",
  "where",
  "narrow",
  "includes",
  "annotate",
  "order",
  "limit",
  "offset",
  "lock",
]);

export const reservedScopeNames = new Set<string>([
  ...relationMethods,
  "on",
  "query",
  "filter",
  "filterAs",
  "cols",
  "alias",
  "scopes",
  "modelName",
  "table",
  "include",
  "params",
  // the branded payload statics (writes.md §3)
  "values",
  "changes",
  // a polymorphic member's `is(Target)`
  "is",
  // the thenable protocol on lazy handles
  "then",
  "catch",
  "finally",
  // the Effect protocol on lazy handles
  "pipe",
  "asEffect",
]);

const hookNames: ReadonlySet<string> = new Set<string>(Payload_.hookNames);

/** The chain's accumulator, one value per step, immutable: each step
 * returns a new chain over an extended state. */
type ChainState = {
  readonly name: string;
  readonly table: string;
  readonly columns: { readonly [prop: string]: Column.Any };
  readonly scopes: Scope.AnyScopes;
  readonly generators: readonly Write.GenerateBlock[];
  readonly steps: readonly Reflect_.Step[];
  readonly hooks: readonly Reflect_.HookEntry[];
  /** What the applied traits contributed so far, by name: the collision
   * sets of a later `.with` (traits.md "Collisions"). */
  readonly contributed: { readonly members: ReadonlySet<PropertyKey>; readonly statics: ReadonlySet<PropertyKey> };
  /** The columns a `.generate` block already fills, each with the trait
   * block filling it (none for the host's own), for the generator
   * collision and the host's `{ override: true }` hatch. */
  readonly generated: ReadonlyMap<string, object | undefined>;
  /** The traits applied so far, composed ones included: a second `.with`
   * of any of them is the same once. */
  readonly applied: ReadonlySet<Trait.AnyClass>;
  /** The resolvers the host gave, by trait: the host's wins over a
   * composing trait's for the same trait, whichever `.with` came first. */
  readonly resolvers: ReadonlyMap<Trait.AnyClass, (host: any) => object>;
};

/** The picker's argument at runtime: one tag per collision, members at the
 * top level, scopes, statics and generators under their keys. */
type RuntimeCollisions = {
  readonly members: readonly PropertyKey[];
  readonly scopes: readonly string[];
  readonly statics: readonly PropertyKey[];
  readonly generate: readonly string[];
};
const collisionNames = (collisions: RuntimeCollisions): string[] =>
  [
    ...collisions.members.map((name) => `member "${String(name)}"`),
    ...collisions.scopes.map((name) => `scope "${name}"`),
    ...collisions.statics.map((name) => `static "${String(name)}"`),
    ...collisions.generate.map((name) => `generator "${name}"`),
  ];
const collisionCount = (collisions: RuntimeCollisions): number =>
  collisions.members.length + collisions.scopes.length + collisions.statics.length + collisions.generate.length;

// `Abstract` is the requirement namespace merged onto the class, not a
// body static (traits.md "Members").
const ownStaticKeys = (trait: Trait.AnyClass): PropertyKey[] =>
  Reflect.ownKeys(trait).filter((key) => key !== "length" && key !== "name" && key !== "prototype" && key !== "Abstract");
const ownMemberKeys = (trait: Trait.AnyClass): PropertyKey[] =>
  Reflect.ownKeys(trait.prototype).filter((key) => key !== "constructor");
/** The trait whose hook or generator block this is: a composed trait's,
 * when a composing trait carries it (its parameters are the composed
 * trait's cell on the host). */
const ownerOf = (trait: Trait.AnyClass, block: unknown, list: (meta: Trait.Meta) => readonly unknown[]): Trait.AnyClass => {
  for (const composed of trait[Trait.meta].composed)
    if (list(composed[Trait.meta]).includes(block)) return ownerOf(composed, block, list);
  return trait;
};
/** The trait whose scope definition this is, likewise, by identity. */
const scopeOwner = (trait: Trait.AnyClass, scopeName: string): Trait.AnyClass => {
  const def = trait[Trait.meta].scopeDefs[scopeName];
  for (const composed of trait[Trait.meta].composed)
    if (composed[Trait.meta].scopeDefs[scopeName] === def) return scopeOwner(composed, scopeName);
  return trait;
};
/** The trait's definition a bound scope wraps: a composed trait's scope
 * met again through its composer is the same one. */
const scopeSource = Symbol("orm.define.scopeSource");
/** The traits a trait composed, transitively. */
const composedOf = (trait: Trait.AnyClass): Trait.AnyClass[] =>
  trait[Trait.meta].composed.flatMap((composed) => [composed, ...composedOf(composed)]);
/** A member of the trait that overrides one of its own composed traits'
 * is the designed override (compiler-checked), not a collision. */
const composedMemberKeys = (trait: Trait.AnyClass): Set<PropertyKey> => new Set(composedOf(trait).flatMap(ownMemberKeys));

const defineChain = (state: ChainState): any => {
  const { name, table, columns } = state;
  /** The chain after a trait is applied, its collisions resolved. */
  const applied = (
    trait: Trait.AnyClass,
    resolver: ((host: any) => object) | undefined,
    overridden: RuntimeCollisions,
  ): any => {
    const traitMeta = trait[Trait.meta];
    // The trait's scopes and generators, their parameters bound to this
    // model, resolved by the relation they run over (whose model is the
    // real class).
    const bound: Scope.AnyScopes = Object.fromEntries(
      Object.entries(traitMeta.scopeDefs).map(([scopeName, def]) => {
        const owner = scopeOwner(trait, scopeName);
        const wrapped = (q: any) => def(q, Trait.force(Relation_.stateOf(q)?.model, owner));
        const options = Scope.optionsOf(def as never);
        if (options !== undefined) (wrapped as any)[Scope.optionsKey] = options;
        (wrapped as any)[scopeSource] = def;
        return [scopeName, wrapped];
      }),
    );
    const generated: Write.GenerateBlock[] = traitMeta.generators.map((block) => {
      const owner = ownerOf(trait, block, (m) => m.generators);
      return Object.fromEntries(
        Object.entries(block).map(([prop, generator]) => {
          const wrapped = (draft: any, q: any) => generator(draft, q, Trait.force(Relation_.stateOf(q)?.model, owner));
          const options = (generator as { readonly [Write.generateOptionsKey]?: Write.GenerateOptions })[Write.generateOptionsKey];
          if (options !== undefined) (wrapped as any)[Write.generateOptionsKey] = options;
          return [prop, wrapped];
        }),
      );
    });
    const traitGenerated = generated.flatMap((block, i) =>
      Object.keys(block).map((prop): [string, object] => [prop, traitMeta.generators[i]!]),
    );
    return defineChain({
      ...state,
      scopes: { ...state.scopes, ...bound },
      // an overridden generator drops the earlier one entirely
      generators: [...dropGenerators(state.generators, overridden.generate), ...generated],
      steps: [...state.steps, { kind: "with", trait, resolver }],
      hooks: [...state.hooks, ...traitMeta.hooks.map((block) => ({ block, trait: ownerOf(trait, block, (m) => m.hooks) }))],
      contributed: {
        members: new Set([...state.contributed.members, ...ownMemberKeys(trait), ...composedOf(trait).flatMap(ownMemberKeys)]),
        statics: new Set([...state.contributed.statics, ...ownStaticKeys(trait), ...composedOf(trait).flatMap(ownStaticKeys)]),
      },
      generated: new Map([...state.generated, ...traitGenerated]),
      applied: new Set([...state.applied, trait, ...composedOf(trait)]),
      resolvers: resolver === undefined ? state.resolvers : new Map([...state.resolvers, [trait, resolver]]),
    });
  };
  /** The pending value a colliding `.with` returns: `.override(picker)` is
   * the one step that works; every other throws naming the collisions. */
  const pending = (trait: Trait.AnyClass, resolver: ((host: any) => object) | undefined, collisions: RuntimeCollisions): any => {
    const refusal = () =>
      new Error(
        `.with(${trait.name}) on model ${name} collides with an earlier layer on ` +
          `${collisionNames(collisions).join(", ")}; list each in .override((t) => [...]) to let ${trait.name} win, ` +
          `or reorder the .with calls.`,
      );
    const tag = (kind: string, key: PropertyKey) => ({ kind, name: key });
    const pendingValue: { [step: string]: unknown } = {
      collisions: [...collisions.members, ...collisions.scopes, ...collisions.statics, ...collisions.generate],
      override: (pick: (picker: unknown) => readonly { readonly kind: string; readonly name: PropertyKey }[]) => {
        const picker: { [key: PropertyKey]: unknown } = {
          scopes: Object.fromEntries(collisions.scopes.map((key) => [key, tag("scope", key)])),
          statics: Object.fromEntries(collisions.statics.map((key) => [key, tag("static", key)])),
          generate: Object.fromEntries(collisions.generate.map((key) => [key, tag("generate", key)])),
        };
        for (const key of collisions.members) picker[key] = tag("member", key);
        const picked = pick(picker);
        if (!Array.isArray(picked)) throw new Error(`.override on model ${name}: the picker must return an array of the picked collisions.`);
        const listed = new Set(picked.map((entry) => `${entry.kind}:${String(entry.name)}`));
        const expected = [
          ...collisions.members.map((key) => `member:${String(key)}`),
          ...collisions.scopes.map((key) => `scope:${key}`),
          ...collisions.statics.map((key) => `static:${String(key)}`),
          ...collisions.generate.map((key) => `generate:${key}`),
        ];
        const unresolved = expected.filter((entry) => !listed.has(entry));
        if (unresolved.length > 0)
          throw new Error(`.override(${trait.name}) on model ${name} leaves ${unresolved.join(", ")} unresolved; list every collision.`);
        return applied(trait, resolver, collisions);
      },
    };
    for (const step of ["with", "scope", "generate", "hooks", "base", "associations"])
      pendingValue[step] = () => {
        throw refusal();
      };
    return pendingValue;
  };
  return {
    with: (trait: unknown, resolver?: (host: any) => object) => {
      if (!Trait.isTrait(trait))
        throw new Error(`.with on model ${name}: the argument is not a trait class (one extending Model.trait(...).base()).`);
      if (resolver !== undefined && typeof resolver !== "function")
        throw new Error(`.with(${trait.name}) on model ${name}: the second argument is not a function; a resolver is (host) => ({ ... }).`);
      const traitMeta = trait[Trait.meta];
      for (const prop of Object.keys(traitMeta.columns))
        if (!Object.hasOwn(columns, prop))
          throw new Error(
            `${trait.name} requires the column "${prop}", which model ${name} does not declare; ` +
              `spread it into define (...${trait.name}.columns) or declare it with the same constructor.`,
          );
      for (const owner of [trait, ...composedOf(trait)])
        for (const key of ownMemberKeys(owner))
          if (typeof key === "string" && Object.hasOwn(columns, key))
            throw new Error(
              `"${key}" on trait ${owner.name}${owner === trait ? "" : ` (composed by ${trait.name})`} is named like a ` +
                `column of model ${name}; a member cannot shadow a column.`,
            );
      // applied already, directly or through a composing trait: once; a
      // resolver given here still binds (the host's wins)
      if (state.applied.has(trait))
        return defineChain(
          resolver === undefined ? state : { ...state, resolvers: new Map([...state.resolvers, [trait, resolver]]) },
        );
      for (const block of traitMeta.generators)
        for (const prop of Object.keys(block)) refusePipedGenerator(columns[prop]!, prop, `.with(${trait.name}) on model ${name}`);
      const overridesOwn = composedMemberKeys(trait);
      // a composed trait's scope or generator met again through its
      // composer is the same definition, by identity
      const collisions: RuntimeCollisions = {
        members: ownMemberKeys(trait).filter((key) => state.contributed.members.has(key) && !overridesOwn.has(key)),
        scopes: Object.keys(traitMeta.scopeDefs).filter(
          (scopeName) =>
            Object.hasOwn(state.scopes, scopeName) && (state.scopes[scopeName] as any)[scopeSource] !== traitMeta.scopeDefs[scopeName],
        ),
        statics: ownStaticKeys(trait).filter((key) => state.contributed.statics.has(key)),
        generate: traitMeta.generators.flatMap((block) =>
          Object.keys(block).filter((prop) => state.generated.has(prop) && state.generated.get(prop) !== block),
        ),
      };
      return collisionCount(collisions) === 0
        ? applied(trait, resolver, { members: [], scopes: [], statics: [], generate: [] })
        : pending(trait, resolver, collisions);
    },
    hooks: (block: { readonly [name: string]: unknown }) => {
      for (const [hookName, fn] of Object.entries(block)) {
        if (!hookNames.has(hookName))
          throw new Error(
            `.hooks on model ${name}: "${hookName}" is not a hook name; the hooks are ` +
              `${[...hookNames].join(", ")}.`,
          );
        // an entry set to undefined is absent, the optional-property reading
        if (fn !== undefined && typeof fn !== "function")
          throw new Error(
            `.hooks on model ${name}: the entry for "${hookName}" is not a function; ` +
              `a hook is (subject, context) => outcome.`,
          );
      }
      return defineChain({ ...state, hooks: [...state.hooks, { block: block as never }] });
    },
    associations: (factory: Reflect_.Layer) => {
      if (typeof factory !== "function")
        throw new Error(
          `.associations on model ${name}: the argument is not a function; ` +
            `the step takes (Base) => class extends Base { ... }.`,
        );
      return defineChain({ ...state, steps: [...state.steps, { kind: "associations", factory }] });
    },
    scope: (next: Scope.AnyScopes) => {
      for (const scopeName of Object.keys(next)) {
        if (reservedScopeNames.has(scopeName))
          throw new Error(
            `Scope "${scopeName}" on model ${name} collides with a built-in ` +
              `relation/static member and would silently replace it; rename the scope.`,
          );
        // the host's hatch over a trait's scope
        if (Object.hasOwn(state.scopes, scopeName) && Scope.optionsOf(next[scopeName]!)?.override !== true)
          throw new Error(
            `Scope "${scopeName}" on model ${name} is already declared, by an earlier .scope block or an applied trait; mark the later definition ` +
              `with Model.scope(body, { override: true }) to replace it.`,
          );
      }
      return defineChain({ ...state, scopes: { ...state.scopes, ...next } });
    },
    generate: (block: Write.GenerateBlock) => {
      const overridden: string[] = [];
      for (const [prop, generator] of Object.entries(block)) {
        if (!(prop in columns))
          throw new Error(
            `.generate on model ${name}: "${prop}" is not a declared column of ${name}; ` +
              `a generator fills a column of the row.`,
          );
        if (typeof generator !== "function")
          throw new Error(
            `.generate on model ${name}: the entry for "${prop}" is not a function; ` +
              `an entry is (draft, q) => value, or Model.generate(fn, options).`,
          );
        refusePipedGenerator(columns[prop]!, prop, `.generate on model ${name}`);
        if (state.generated.has(prop)) {
          if (generator[Write.generateOptionsKey]?.override !== true)
            throw new Error(
              `.generate on model ${name}: "${prop}" is already generated by an earlier block; mark the ` +
                `host's entry with Model.generate(fn, { override: true }) to replace it.`,
            );
          overridden.push(prop);
        }
      }
      return defineChain({
        ...state,
        generators: [...dropGenerators(state.generators, overridden), block],
        generated: new Map([...state.generated, ...Object.keys(block).map((prop): [string, undefined] => [prop, undefined])]),
      });
    },
    base: () => buildBase(state),
  };
};

/** Refuses a `.generate` entry for a column with a generator piped on it.
 * A column's own generator runs before every block and fills the column,
 * so the entry would never run; the generator is declared in one place
 * (user ruling 2026-12-22, writes.md §5). */
export const refusePipedGenerator = (column: Column.Any, prop: string, step: string): void => {
  if (Column.info(column).generate !== undefined)
    throw new Error(
      `${step}: "${prop}" has a generator piped on its column (Column.generate); a column's generator is ` +
        `declared in one place: remove the .generate entry, or the Column.generate.`,
    );
};

/** The blocks with the named columns' entries removed: an override drops
 * the earlier generator entirely. */
const dropGenerators = (blocks: readonly Write.GenerateBlock[], props: readonly string[]): Write.GenerateBlock[] =>
  props.length === 0
    ? [...blocks]
    : blocks
        .map((block) => Object.fromEntries(Object.entries(block).filter(([prop]) => !props.includes(prop))))
        .filter((block) => Object.keys(block).length > 0);

const buildBase = (state: ChainState): any => {
  const { name, table, columns, scopes, generators, steps, hooks } = state;
  // The JSON protocol method (json.md grain 3): what synchronous access
  // gives you, columns and served branches only. Typed per record on
  // RecordType (the include tree decides the shape), not here.
  class Base {
    constructor() {
      // The reflection instance's column properties echo their names, so
      // an own-model picker (`foreignKey: () => this.userId`) reads a key
      // when reflection calls it (Reflect_.echoing). Records never see
      // this: materialization constructs outside reflection.
      if (Reflect_.echoing())
        for (const prop of Object.keys(columns))
          Object.defineProperty(this, prop, { value: prop, configurable: true, writable: true });
    }
    toJSON(): { [key: string]: unknown } {
      return Serialize.record(this);
    }
  }
  Object.defineProperty(Base, "name", { value: name });
  const columnRefs = (qualifier: string) =>
    Object.fromEntries(
      Object.keys(columns).map((prop) => [
        prop,
        `${qualifier}.${Reflect_.columnName(prop, columns[prop])}`,
      ]),
    );
  const statics: any = {
    modelName: name,
    table,
    cols: columnRefs(table),
    alias: (alias: string) => ({
      from: `${table} as ${alias}`,
      name: alias,
      cols: columnRefs(alias),
    }),
    scopes: Object.fromEntries(
      Object.keys(scopes).map((scopeName) => [
        scopeName,
        Scope.makeRef(scopeName, Scope.optionsOf(scopes[scopeName]!)),
      ]),
    ),
    on(this: any, adapter: Adapter) {
      return Relation_.create(this, { adapter });
    },
    params(this: any, trait: Trait.AnyClass) {
      return Trait.force(this, trait);
    },
    // The branded payload forms (writes.md §3): a copy of the object with
    // the symbol-keyed mark, which Object.keys and JSON never see.
    values(this: any, values: object) {
      return Object.defineProperty({ ...values }, Payload_.payloadMark, {
        value: { kind: "values", target: this },
        enumerable: false,
      });
    },
    changes(this: any, changes: object) {
      return Object.defineProperty({ ...changes }, Payload_.payloadMark, {
        value: { kind: "changes", target: this },
        enumerable: false,
      });
    },
  };
  // Inside an `.associations` step's field initializers, which run under
  // reflection only (`Reflect_.inStep`), a query is a hasOne target and
  // is not built (RelationState.ts): the statics that start a relation
  // (`relation`, `where`, `order`, …, and every scope) record the chain,
  // to be replayed when the member is used. Every other static (a
  // terminal such as `count` or `find`, a write such as `create`) has no
  // meaning in a declaration and is refused by name there, rather than
  // run a statement while a model is being reflected.
  const replay = (cls: any) => (calls: readonly RecordedCall[]) => {
    let relation: any = Relation_.create(cls);
    for (const [method, args] of calls) {
      if (method === "relation") continue;
      if (typeof relation?.[method] !== "function")
        throw new Error(
          `A hasOne target on model ${name}: ".${method}(...)" is not something a relation of ${name} offers.`,
        );
      relation = relation[method](...args);
    }
    return relation;
  };
  const standIn = (cls: any, method: string, args: readonly unknown[]): unknown =>
    recordRelation(cls, replay(cls), [[method, args]]);
  for (const method of relationMethods)
    statics[method] = function (this: any, ...args: unknown[]) {
      if (Reflect_.inStep()) {
        if (!chainStarts.has(method))
          throw new Error(
            `${name}.${method}(...) was called inside an .associations step. A step declares ` +
              `associations; a query there is a hasOne target, which takes scope calls, where ` +
              `and order. Run ${method} outside the step.`,
          );
        return standIn(this, method, args);
      }
      const relation = Relation_.create(this);
      return method === "relation" ? relation : relation[method](...args);
    };
  for (const scopeName of Object.keys(scopes))
    statics[scopeName] = function (this: any, ...args: unknown[]) {
      if (Reflect_.inStep()) return standIn(this, scopeName, args);
      return Relation_.create(this)[scopeName](...args);
    };
  Object.assign(Base, statics);
  // A getter, so the door binds the class it was read from (a subclass,
  // not this base) for both of its surfaces.
  Object.defineProperty(Base, "include", {
    get(this: any) {
      const cls = this;
      return Object.assign(
        (records: readonly unknown[], includes: unknown) => Relation_.includeList(cls, records, includes, false),
        {
          keepColumns: (records: readonly unknown[], includes: unknown) =>
            Relation_.includeList(cls, records, includes, true),
        },
      );
    },
  });
  // A getter, resolved per access: the adapter can be (re)configured after
  // the model is defined, and native builders are single-use values.
  Object.defineProperty(Base, "query", {
    get(this: any) {
      const adapter: Adapter = Orm.adapter();
      if (!adapter.query)
        throw new Error(
          `Model.query on ${name}: the resolved adapter exposes no native ` +
            `query surface (no \`query\` capability). Reach it through a ` +
            `database-backed adapter, or use the portable relation API.`,
        );
      return adapter.query(table);
    },
  });
  // The `.associations` layers, each a class expression over the previous
  // one, so the host's prototype chain is Base, the layers in chain
  // order, then the host class. Each layer is wrapped by a class whose
  // constructor, under reflection, snapshots the instance's own entries
  // as that layer left them (Reflect_.snapshot): reflection reads the
  // snapshots to refuse a member declared twice across steps and an
  // association the class body declares over a step's. The metadata
  // stays on Base (static inheritance reaches it from every layer) and
  // names the outermost layer.
  const notAFactory = () =>
    new Error(
      `.associations on model ${name}: the factory must return a class ` +
        `extending its argument (class extends Base { ... }).`,
    );
  const layerOf = (cls: any, factory: Reflect_.Layer): any => {
    let next: any;
    try {
      next = factory(cls);
    } catch (error) {
      // a class passed in place of a factory cannot be called
      if (error instanceof TypeError) throw notAFactory();
      throw error;
    }
    if (typeof next !== "function" || !(next.prototype instanceof cls)) throw notAFactory();
    Object.defineProperty(next, "name", { value: name });
    class Layer extends next {
      constructor() {
        // A record (materialization, a write's draft) does not run the
        // step's field initializers at all: association members are read
        // off the reflection instance only, and a record's are handles
        // installed by name. The layers beneath are constructed directly,
        // with the final class's prototype, and that object is the
        // instance (a derived constructor may return one in place of
        // calling `super()`). So no record allocates a descriptor, and a
        // hasOne target written as a query is evaluated for reflection
        // only.
        if (!Reflect_.echoing()) return Reflect.construct(cls, [], new.target) as never;
        // Reflection: the step's field initializers run inside this
        // `super()`, which is the window `Reflect_.inStep` names.
        const previous = Reflect_.enterStep();
        try {
          super();
        } finally {
          Reflect_.leaveStep(previous);
        }
        Reflect_.snapshot(this);
      }
    }
    Object.defineProperty(Layer, "name", { value: name });
    return Layer;
  };
  // A trait's application (traits.md "Application: layering by copy"):
  // its own `.associations` layers, then one layer carrying its body's
  // methods, accessors and statics by property descriptor, its instance
  // fields constructed per record, and its parameter cell. A trait
  // applied twice, directly or through another, is applied once.
  const applied = new Set<Trait.AnyClass>();
  const applyTrait = (cls: any, trait: Trait.AnyClass, resolver: ((host: any) => object) | undefined): any => {
    if (applied.has(trait)) return cls;
    applied.add(trait);
    const traitMeta = trait[Trait.meta];
    let current = cls;
    for (const composed of traitMeta.composed)
      current = applyTrait(current, composed, state.resolvers.get(composed) ?? traitMeta.resolvers.get(composed));
    for (const factory of traitMeta.layers) current = layerOf(current, factory);
    Trait.installParams(trait);
    const parent = current;
    class Layer extends parent {
      constructor() {
        super();
        // under reflection the echo instance carries no trait fields (a
        // field may read the parameters, resolved after the class
        // reflects); records built later carry them. (The step window,
        // `Reflect_.inStep`, exists under reflection only, so a trait's
        // fields are never built inside one.)
        if (!Reflect_.echoing()) Trait.construct(trait, this, new.target, name);
        if (Reflect_.echoing()) Reflect_.snapshot(this);
      }
    }
    Object.defineProperty(Layer, "name", { value: name });
    for (const key of ownMemberKeys(trait))
      Object.defineProperty(Layer.prototype, key, Object.getOwnPropertyDescriptor(trait.prototype, key)!);
    for (const key of ownStaticKeys(trait)) Object.defineProperty(Layer, key, Object.getOwnPropertyDescriptor(trait, key)!);
    // `record.params` answers for a one-trait host; with several applied
    // the record cannot tell which trait's cell a reader means (the
    // getter is the outermost layer's), so it refuses naming the readers
    // that can: `Host.params(T)` and `super.params` in the trait's body.
    Object.defineProperty(Layer.prototype, "params", {
      get(this: any) {
        const count = Trait.applied(this.constructor).size;
        if (count > 1)
          throw new Error(
            `record.params is ambiguous on model ${name}, which applies ${count} traits; read ` +
              `${name}.params(T) for the trait you mean, or super.params inside the trait's body.`,
          );
        return Trait.force(this.constructor, trait);
      },
      configurable: true,
    });
    Trait.register(Layer, trait, resolver);
    Reflect_.traitLayers.add(Layer);
    return Layer;
  };
  const layered = steps.reduce<any>(
    (cls, step) =>
      step.kind === "associations"
        ? layerOf(cls, step.factory)
        : applyTrait(cls, step.trait, state.resolvers.get(step.trait) ?? step.resolver),
    Base,
  );
  const definition: Reflect_.Definition = {
    name,
    table,
    columns,
    scopeDefs: scopes,
    generators,
    steps,
    hooks,
    base: Base,
    layered,
  };
  (Base as any)[Reflect_.defMeta] = definition;
  return layered;
};

/** define()'s ownership pass over the columns type, mirroring the runtime
 * pass in `define`: the `id` column's type carries `${Name}.id` (see
 * Column.foreignKey), a column tagged `Column.foreignKey(Model.self)` (alone
 * or in a list) has the sentinel replaced by it, and every tagged column,
 * the id included, is stamped with its own property name (`Column.Named`,
 * the key-name stamp the payload types read to find a picked foreign key
 * by name, so a belongsTo picking `() => this.id`, a shared primary key,
 * has a named key). Applied on the columns type, so `Column.Props` and
 * everything mapped from it inherit the tags with no extra machinery; a
 * redundant manual tag on id intersects with the automatic one, harmless.
 * A `Nullable` column is rebuilt around its member so null survives. */
export type Owned<Name extends string, Columns> = {
  [K in keyof Columns]: K extends "id"
    ? Columns[K] extends Schema.Top
      ? Column.Named<Schema.brand<Columns[K]["Rebuild"], `${Name}.id`>, "id">
      : Columns[K]
    : Column.Named<OwnSelf<Name, Columns[K]>, K & string>;
};

// The self-tagged column rebranded with the model's id tag (`Column.OwnSelf`
// walks the brands, through `Nullable` here); a discriminator naming
// Model.self is rewritten below.
type OwnSelf<Name extends string, C> = C extends Schema.Top
  ? "orm/self" extends Column.BrandKeys<NonNullable<C["Type"]>>
    ? C extends Schema.NullOr<infer I extends Schema.Top>
      ? Schema.NullOr<Column.OwnSelf<I, `${Name}.id`>>
      : Column.OwnSelf<C, `${Name}.id`>
    : OwnSelfLiteral<Name, C>
  : C;

// A discriminator whose target thunk named Model.self carries the literal
// sentinel "orm/self" in its union; the mapped type rewrites it to Name,
// rebuilding the preset (through Nullable) with the sentinel replaced.
type Names<S extends Schema.Top> = Column.Untagged<NonNullable<S["Type"]>> & string;
type SelfName<Name extends string, N> = N extends "orm/self" ? Name : N;
type OwnSelfLiteral<Name extends string, C extends Schema.Top> = C extends Schema.NullOr<
  infer I extends Schema.Top
>
  ? [Extract<Names<I>, "orm/self">] extends [never]
    ? C
    : Schema.NullOr<Column.PolymorphicRef.Discriminator<SelfName<Name, Names<I>>>>
  : [Extract<Names<C>, "orm/self">] extends [never]
    ? C
    : Column.PolymorphicRef.Discriminator<SelfName<Name, Names<C>>>;

/** The value-type rule for a column naming `Model.self` (alone or in a
 * list, through `Nullable`): `Column.foreignKey` cannot compare it (a
 * column cannot read its own model's id during its own definition), so
 * `define` compares it with the `id` column's value type and refuses by
 * name at the declaration, as the combinator does for a class target. A
 * model without an `id` column compares nothing. */
export type SelfIdAgrees<Name extends string, Columns> = "id" extends keyof Columns
  ? Columns["id"] extends Column.Any
    ? {
        readonly [K in keyof Columns as Columns[K] extends Column.Any
          ? "orm/self" extends Column.BrandKeys<NonNullable<Columns[K]["Type"]>>
            ? [Column.RefusedFor<Columns[K], Name, NonNullable<Columns["id"]["Type"]>>] extends [never]
              ? never
              : K
            : never
          : never]: Columns[K] extends Column.Any
          ? Column.RefusedFor<Columns[K], Name, NonNullable<Columns["id"]["Type"]>>
          : never;
      }
    : unknown
  : unknown;

export const define = <
  Name extends string,
  Table extends string,
  Columns extends Record<string, Column.Any>,
>(
  name: Name,
  table: Table,
  columns: Columns & SelfIdAgrees<Name, Columns>,
): Define<Name, Table, Owned<Name, Columns>, {}> => {
  // The primary-key GATE (the metadata is carried either way — this keeps a
  // declaration the runtime would silently ignore from existing). The
  // runtime currently fixes identity to the `id` property: the query IR's
  // include/anchor contract keys parents and children by the `id` column.
  // Honoring arbitrary (or composite) primary keys is future work; until
  // then, `Column.primaryKey` anywhere else fails at the definition.
  for (const prop of Object.keys(columns))
    if (Reflect_.reservedMemberNames.has(prop))
      throw new Error(
        `Column "${prop}" on model ${name} collides with a built-in record ` +
          `member or hook name and would silently shadow it; rename the column.`,
      );
  const primaryKeys = Object.keys(columns).filter(
    (prop) => Column.info(columns[prop]!).primaryKey,
  );
  if (primaryKeys.length > 1)
    throw new Error(
      `Model ${name} marks a composite primary key ` +
        `[${primaryKeys.join(", ")}]; composite keys are not supported.`,
    );
  if (primaryKeys.length === 1 && primaryKeys[0] !== "id")
    throw new Error(
      `Model ${name} marks "${primaryKeys[0]}" as the primary key, but the ` +
        `runtime currently fixes identity to the "id" column (the query ` +
        `IR's include/anchor contract assumes it). Name the property "id", ` +
        `or drop the Column.primaryKey annotation.`,
    );
  // The same contract fixes the identity COLUMN to "id" (includes, belongsTo
  // loads, record dedupe and the MySQL returning emulation address it by
  // that name), so `Column.name` may not move `id` off it, nor put another
  // property on it.
  for (const [prop, column] of Object.entries(columns)) {
    const stated = Column.info(column).columnName;
    if (prop === "id" && stated !== undefined && stated !== "id")
      throw new Error(
        `Model ${name} states the column name "${stated}" for "id", but the runtime ` +
          `currently fixes identity to the "id" column. Drop the Column.name on "id".`,
      );
    if (prop !== "id" && stated === "id")
      throw new Error(
        `Model ${name} states the column name "id" for "${prop}", but the "id" column ` +
          `is the identity, which only the "id" property may hold.`,
      );
  }
  // The ownership pass (Owned): the self sentinel becomes this model's id
  // tag and a tag list learns the owner's name, then the id schema carries
  // the automatic tag, so introspection (Column.info(...).tags) agrees
  // with the type.
  const idTag = `${name}.id`;
  const owned: { [prop: string]: Column.Any } = Object.fromEntries(
    Object.entries(columns).map(([prop, column]) => [prop, Column.own(column, name)]),
  );
  // The runtime tag is the `orm/tags` annotation (the type-level brand is
  // the Owned mapped type's; effect 4 keeps a brand off the AST).
  const tagged =
    owned["id"] !== undefined && !(Column.info(owned["id"]).tags ?? []).includes(idTag)
      ? { ...owned, id: Column.withTag(owned["id"], idTag) }
      : owned;
  return defineChain({
    name,
    table,
    columns: tagged,
    scopes: {},
    generators: [],
    steps: [],
    hooks: [],
    contributed: { members: new Set(), statics: new Set() },
    generated: new Map(),
    applied: new Set(),
    resolvers: new Map(),
  });
};
