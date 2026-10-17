import { Schema } from "effect";
import type * as Brand from "effect/Brand";
import type Adapter from "../query/Adapter.js";
import type TemporalValues from "../query/Temporal.js";
import Orm from "../Orm.js";
import type Class from "./Class.js";
import Column from "./Column.js";
import type * as Naming from "./Naming.js";
import type { Includes, Overlay, RecordType } from "./Record.js";
import * as Relation_ from "./Relation.js";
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
  SomeScalarRef,
  ValidTags,
  WhereBuild,
  WhereRefs,
} from "./Relation.js";
import Reflect_ from "./Reflect.js";
import Scope from "./Scope.js";
import Serialize from "./Serialize.js";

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
  /** Per-model adapter override (after explicit `.on`, before the default). */
  adapter: Adapter | undefined;
  /** The adapter's NATIVE query surface anchored at this model's table (for
   * the kysely adapter: select/insert/update/delete builders) — the escape
   * hatch for queries the IR doesn't speak. Typed through the registered
   * adapter ([[Registry]]); resolves like queries do (per-model override,
   * then the default). Resolution is AMBIENT: inside `Orm.transaction`, use
   * `tx.query(User)` instead, or the statement escapes the transaction. */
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
  /** Entry point binding the chain to an explicit adapter (a transaction, a
   * tenant): `User.on(tx).where(...)`. */
  on<This extends Class>(
    this: This,
    adapter: Adapter,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table>;
  relation<This extends Class>(
    this: This,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table>;
  where<This extends Class>(
    this: This,
    expr: NativeWhereExpr<Table>,
  ): Relation<InstanceType<This>, Scopes, {}, Scope.OpaqueN, Table>;
  where<This extends Class>(
    this: This,
    expr: CustomWhereExpr & OpaqueWhereExpr,
  ): Relation<InstanceType<This>, Scopes, {}, Scope.OpaqueN, Table>;
  where<This extends Class>(
    this: This,
    expr: CustomWhereExpr,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table>;
  where<This extends Class, R extends Relation_.WhereExpr>(
    this: This,
    build: (refs: WhereRefs<InstanceType<This>>) => R,
  ): Relation<InstanceType<This>, Scopes, {}, Relation_.BuildOpaqueN<R>, Table>;
  where<This extends Class, const C extends Criteria<InstanceType<This>>>(
    this: This,
    criteria: C & Criteria<InstanceType<This>> & ValidTags<InstanceType<This>, C>,
  ): Relation<
    InstanceType<This>,
    Scopes,
    {},
    CriteriaNarrow<InstanceType<This>, C>,
    Table
  >;
  includes<This extends Class, const I extends Includes<InstanceType<This>>>(
    this: This,
    tree: I & Includes<InstanceType<This>> & LinkIncludes<InstanceType<This>, I>,
  ): Relation<InstanceType<This>, Scopes, I, {}, Table>;
  includes<
    This extends Class,
    const Trees extends readonly [Includes<InstanceType<This>>, ...Includes<InstanceType<This>>[]],
  >(
    this: This,
    trees: IncludeTrees<InstanceType<This>, Trees>,
  ): Relation<InstanceType<This>, Scopes, FoldIncludes<Trees>, {}, Table>;
  annotate<This extends Class, R extends ProjectionPick>(
    this: This,
    pick: (refs: WhereRefs<InstanceType<This>>) => R & RefusePick<InstanceType<This>, R>,
    options?: { readonly enumerable?: boolean },
  ): Relation<InstanceType<This>, Scopes, AnnotationTree<R>, {}, Table>;
  order<This extends Class>(
    this: This,
    pick: (
      refs: WhereRefs<InstanceType<This>>,
    ) => SomeOrderableRef | SomeOrderableDerivedRef | SomeOrderableScalarRef,
    direction?: "asc" | "desc",
    options?: { readonly nulls?: "first" | "last" },
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table>;
  limit<This extends Class>(
    this: This,
    count: number,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table>;
  offset<This extends Class>(
    this: This,
    count: number,
  ): Relation<InstanceType<This>, Scopes, {}, {}, Table>;
  find<This extends Class>(
    this: This,
    id: IdOf<InstanceType<This>>,
  ): Orm.EffectPromise<RecordType<InstanceType<This>> | undefined, Orm.ReadError>;
  find<This extends Class>(
    this: This,
    ...ids: readonly IdOf<InstanceType<This>>[]
  ): Orm.EffectPromise<RecordType<InstanceType<This>>[], Orm.ReadError>;
  findBy<This extends Class, const C extends Criteria<InstanceType<This>>>(
    this: This,
    criteria: C & Criteria<InstanceType<This>> & ValidTags<InstanceType<This>, C>,
  ): Orm.EffectPromise<
    | Overlay<
        RecordType<InstanceType<This>>,
        CriteriaNarrow<InstanceType<This>, C>
      >
    | undefined,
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
  ): Orm.EffectPromise<ProjectedValue<{}, E>[], Orm.ReadError>;
  ids<This extends Class>(this: This): Orm.EffectPromise<IdValue<InstanceType<This>, {}>[], Orm.ReadError>;
  exists(): Orm.EffectPromise<boolean, Orm.Failure>;
  updateAll<This extends Class, const C extends Partial<ColumnValues<InstanceType<This>>>>(
    this: This,
    changes: C & Partial<ColumnValues<InstanceType<This>>> & ValidTags<InstanceType<This>, C>,
  ): Orm.EffectPromise<number, Orm.WriteError>;
  deleteAll(): Orm.EffectPromise<number, Orm.WriteError>;
} & {
  [K in keyof Scopes]: <This extends Class>(
    this: This,
    ...args: Scope.Params<Scopes[K]>
  ) => Relation<
    InstanceType<This>,
    Scopes,
    {},
    Scope.NarrowsOf<Scopes[K]> & Scope.OpaqueNOf<Scopes[K]>,
    Table
  >;
};

export type ModelClass<
  Name extends string,
  Table extends string,
  Columns,
  Scopes extends Scope.AnyScopes,
> = (new () => Column.Props<Columns>) & ModelStatics<Name, Table, Columns, Scopes>;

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
  | "adapter"
  | "modelName"
  | "table"
  | "include"
  | "then"
  | "catch"
  | "finally"
  | "pipe"
  | "asEffect";

type NoReservedScopes = { readonly [K in ReservedScopeName]?: never };

export type Define<
  Name extends string,
  Table extends string,
  Columns,
  Scopes extends Scope.AnyScopes,
> = {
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
      Scope.Def<FilterRelation<Column.Props<Columns>, Scopes, {}, Table>>
    >,
  >(
    scopes: S & NoReservedScopes,
  ): Define<Name, Table, Columns, Scopes & S>;
  base(): ModelClass<Name, Table, Columns, Scopes>;
};

const relationMethods = [
  "relation",
  "where",
  "narrow",
  "includes",
  "annotate",
  "order",
  "limit",
  "offset",
  "find",
  "findBy",
  "first",
  "last",
  "all",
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
] as const;

const reservedScopeNames = new Set<string>([
  ...relationMethods,
  "on",
  "query",
  "filter",
  "filterAs",
  "cols",
  "alias",
  "scopes",
  "adapter",
  "modelName",
  "table",
  "include",
  // the thenable protocol on lazy handles
  "then",
  "catch",
  "finally",
  // the Effect protocol on lazy handles
  "pipe",
  "asEffect",
]);

const defineChain = (
  name: string,
  table: string,
  columns: { readonly [prop: string]: Column.Any },
  scopes: Scope.AnyScopes,
): any => ({
  scope: (next: Scope.AnyScopes) => {
    for (const scopeName of Object.keys(next))
      if (reservedScopeNames.has(scopeName))
        throw new Error(
          `Scope "${scopeName}" on model ${name} collides with a built-in ` +
            `relation/static member and would silently replace it; rename the scope.`,
        );
    return defineChain(name, table, columns, { ...scopes, ...next });
  },
  base: () => {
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
    (Base as any)[Reflect_.defMeta] = {
      name,
      table,
      columns,
      scopeDefs: scopes,
    } satisfies Reflect_.Definition;
    const columnRefs = (qualifier: string) =>
      Object.fromEntries(
        Object.keys(columns).map((prop) => [
          prop,
          `${qualifier}.${Reflect_.snakeCase(prop)}`,
        ]),
      );
    const statics: any = {
      modelName: name,
      table,
      adapter: undefined,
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
    };
    for (const method of relationMethods)
      statics[method] = function (this: any, ...args: unknown[]) {
        const relation = Relation_.create(this);
        return method === "relation" ? relation : relation[method](...args);
      };
    for (const scopeName of Object.keys(scopes))
      statics[scopeName] = function (this: any, ...args: unknown[]) {
        return Relation_.create(this)[scopeName](...args);
      };
    Object.assign(Base, statics);
    // A getter, resolved per access: the adapter can be (re)configured after
    // the model is defined, and native builders are single-use values.
    Object.defineProperty(Base, "query", {
      get(this: any) {
        const adapter: Adapter = this.adapter ?? Orm.adapter();
        if (!adapter.query)
          throw new Error(
            `Model.query on ${name}: the resolved adapter exposes no native ` +
              `query surface (no \`query\` capability). Reach it through a ` +
              `database-backed adapter, or use the portable relation API.`,
          );
        return adapter.query(table);
      },
    });
    return Base;
  },
});

/** define()'s ownership pass over the columns type, mirroring the runtime
 * pass in `define`: the `id` column's type carries `${Name}.id` (see
 * Column.tag), and a column tagged `Column.tag(Model.self)` carries it too
 * (the `orm/self` sentinel stays, excluded from `TagOf` like every `orm/`
 * brand). Applied on the columns type, so `Column.Props` and everything
 * mapped from it inherit the tags with no extra machinery; a redundant
 * manual tag on id intersects with the automatic one, harmless. A
 * `Nullable` column is rebuilt around its member so null survives. */
export type Owned<Name extends string, Columns> = {
  [K in keyof Columns]: K extends "id"
    ? Columns[K] extends Schema.Top
      ? Schema.brand<Columns[K]["Rebuild"], `${Name}.id`>
      : Columns[K]
    : OwnSelf<Name, Columns[K]>;
};

type OwnSelf<Name extends string, C> = C extends Schema.Top
  ? [NonNullable<C["Type"]>] extends [Brand.Brand<"orm/self">]
    ? C extends Schema.NullOr<infer I extends Schema.Top>
      ? Schema.NullOr<Schema.brand<I["Rebuild"], `${Name}.id`>>
      : Schema.brand<C["Rebuild"], `${Name}.id`>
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

export const define = <
  Name extends string,
  Table extends string,
  Columns extends Record<string, Column.Any>,
>(
  name: Name,
  table: Table,
  columns: Columns,
): Define<Name, Table, Owned<Name, Columns>, {}> => {
  // The primary-key GATE (the metadata is carried either way — this keeps a
  // declaration the runtime would silently ignore from existing). The
  // runtime currently fixes identity to the `id` property: the query IR's
  // include/anchor contract keys parents and children by the `id` column.
  // Honoring arbitrary (or composite) primary keys is future work; until
  // then, `Column.primaryKey` anywhere else fails at the definition.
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
  // The ownership pass (Owned): the self sentinel becomes this model's id
  // tag, then the id schema carries the automatic tag, so introspection
  // (Column.info(...).tags) agrees with the type.
  const idTag = `${name}.id`;
  const owned: { [prop: string]: Column.Any } = Object.fromEntries(
    Object.entries(columns).map(([prop, column]) => [prop, Column.ownSelf(column, name)]),
  );
  // The runtime tag is the `orm/tags` annotation (the type-level brand is
  // the Owned mapped type's; effect 4 keeps a brand off the AST).
  const tagged =
    owned["id"] !== undefined && !(Column.info(owned["id"]).tags ?? []).includes(idTag)
      ? { ...owned, id: Column.withTag(owned["id"], idTag) }
      : owned;
  return defineChain(name, table, tagged, {});
};
