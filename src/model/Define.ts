import type Adapter from "../query/Adapter.js";
import type Class from "./Class.js";
import type Column from "./Column.js";
import type { Includes, Overlay, RecordType } from "./Record.js";
import * as Relation_ from "./Relation.js";
import type {
  ColumnValues,
  Criteria,
  CriteriaNarrow,
  Relation,
  SomeColumnRef,
  WhereBuild,
  WhereRefs,
} from "./Relation.js";
import Reflect_ from "./Reflect.js";
import Scope from "./Scope.js";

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
    Scope.NarrowsOf<Scopes[K]>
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
  /** Per-model adapter override (after explicit `.on`, before the default). */
  adapter: Adapter | undefined;
  readonly scopes: ScopeRefs<Column.Props<Columns>, Scopes>;
  /** Entry point binding the chain to an explicit adapter (a transaction, a
   * tenant): `User.on(tx).where(...)`. */
  on<This extends Class>(
    this: This,
    adapter: Adapter,
  ): Relation<InstanceType<This>, Scopes>;
  relation<This extends Class>(this: This): Relation<InstanceType<This>, Scopes>;
  where<This extends Class>(
    this: This,
    build: WhereBuild<InstanceType<This>>,
  ): Relation<InstanceType<This>, Scopes>;
  where<This extends Class, const C extends Criteria<InstanceType<This>>>(
    this: This,
    criteria: C & Criteria<InstanceType<This>>,
  ): Relation<
    InstanceType<This>,
    Scopes,
    {},
    CriteriaNarrow<InstanceType<This>, C>
  >;
  includes<This extends Class, I extends Includes<InstanceType<This>>>(
    this: This,
    tree: I & Includes<InstanceType<This>>,
  ): Relation<InstanceType<This>, Scopes, I>;
  order<This extends Class>(
    this: This,
    pick: (refs: WhereRefs<InstanceType<This>>) => SomeColumnRef,
    direction?: "asc" | "desc",
  ): Relation<InstanceType<This>, Scopes>;
  limit<This extends Class>(
    this: This,
    count: number,
  ): Relation<InstanceType<This>, Scopes>;
  offset<This extends Class>(
    this: This,
    count: number,
  ): Relation<InstanceType<This>, Scopes>;
  find<This extends Class>(
    this: This,
    id: number | string,
  ): Promise<RecordType<InstanceType<This>> | undefined>;
  find<This extends Class>(
    this: This,
    ...ids: readonly (number | string)[]
  ): Promise<RecordType<InstanceType<This>>[]>;
  findBy<This extends Class, const C extends Criteria<InstanceType<This>>>(
    this: This,
    criteria: C & Criteria<InstanceType<This>>,
  ): Promise<
    | Overlay<
        RecordType<InstanceType<This>>,
        CriteriaNarrow<InstanceType<This>, C>
      >
    | undefined
  >;
  first<This extends Class>(
    this: This,
  ): Promise<RecordType<InstanceType<This>> | undefined>;
  first<This extends Class>(
    this: This,
    count: number,
  ): Promise<RecordType<InstanceType<This>>[]>;
  last<This extends Class>(
    this: This,
  ): Promise<RecordType<InstanceType<This>> | undefined>;
  last<This extends Class>(
    this: This,
    count: number,
  ): Promise<RecordType<InstanceType<This>>[]>;
  all<This extends Class>(this: This): Promise<RecordType<InstanceType<This>>[]>;
  count(): Promise<number>;
  exists(): Promise<boolean>;
  updateAll<This extends Class>(
    this: This,
    changes: Partial<ColumnValues<InstanceType<This>>>,
  ): Promise<number>;
  deleteAll(): Promise<number>;
} & {
  [K in keyof Scopes]: <This extends Class>(
    this: This,
    ...args: Scope.Params<Scopes[K]>
  ) => Relation<InstanceType<This>, Scopes, {}, Scope.NarrowsOf<Scopes[K]>>;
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
  | "scopes"
  | "adapter"
  | "modelName"
  | "table"
  | "include"
  | "then"
  | "catch"
  | "finally";

type NoReservedScopes = { readonly [K in ReservedScopeName]?: never };

export type Define<
  Name extends string,
  Table extends string,
  Columns,
  Scopes extends Scope.AnyScopes,
> = {
  scope<
    S extends Record<string, Scope.Def<Relation<Column.Props<Columns>, Scopes>>>,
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
  "order",
  "limit",
  "offset",
  "find",
  "findBy",
  "first",
  "last",
  "all",
  "count",
  "exists",
  "updateAll",
  "deleteAll",
] as const;

const reservedScopeNames = new Set<string>([
  ...relationMethods,
  "on",
  "scopes",
  "adapter",
  "modelName",
  "table",
  "include",
  "then",
  "catch",
  "finally",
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
    class Base {}
    Object.defineProperty(Base, "name", { value: name });
    (Base as any)[Reflect_.defMeta] = {
      name,
      table,
      columns,
      scopeDefs: scopes,
    } satisfies Reflect_.Definition;
    const statics: any = {
      modelName: name,
      table,
      adapter: undefined,
      scopes: Object.fromEntries(
        Object.keys(scopes).map((scopeName) => [
          scopeName,
          Scope.makeRef(scopeName, Scope.metaOf(scopes[scopeName]!)),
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
    return Base;
  },
});

export const define = <
  Name extends string,
  Table extends string,
  Columns extends Record<string, Column.Any>,
>(
  name: Name,
  table: Table,
  columns: Columns,
): Define<Name, Table, Columns, {}> => defineChain(name, table, columns, {});
