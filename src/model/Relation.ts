import type Adapter from "../query/Adapter.js";
import type Query from "../query/Query.js";
import Orm from "../Orm.js";
import Association from "./Association.js";
import {
  materialize,
  type Includes,
  type NoRescope,
  type Overlay,
  type RecordType,
  type ResolvedTree,
} from "./Record.js";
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

type Comparable<V> = {
  gt(value: V): WhereExpr;
  gte(value: V): WhereExpr;
  lt(value: V): WhereExpr;
  lte(value: V): WhereExpr;
};

/** A typed column reference: operators are methods, so each column type
 * determines its available operator set. */
export type ColumnRef<V> = {
  eq(value: V): WhereExpr;
  neq(value: V): WhereExpr;
  in(values: readonly V[]): WhereExpr;
} & (NonNullable<V> extends number
  ? Comparable<NonNullable<V>>
  : NonNullable<V> extends string
    ? Comparable<NonNullable<V>> & { like(pattern: string): WhereExpr }
    : NonNullable<V> extends Date
      ? Comparable<NonNullable<V>>
      : {}) &
  (null extends V ? { isNull(): WhereExpr; isNotNull(): WhereExpr } : {});

/** What an `order` pick must return: any column ref (contravariant floor of
 * every ColumnRef — do not use ColumnRef<any>, whose conditionals collapse). */
export type SomeColumnRef = { eq(value: never): WhereExpr };

/** The expression-builder callback parameter: a homomorphic column-ref
 * projection (property accesses, never strings — they rename). */
export type WhereRefs<Inst> = {
  [K in keyof Inst as IsColumnValue<Inst[K]> extends true ? K : never]: ColumnRef<
    Inst[K]
  >;
};

export type WhereBuild<Inst> = (refs: WhereRefs<Inst>) => WhereExpr;

// One scoped entry per association per chain — NoRescope lives in Record.ts
// (shared with record.include).

// =========================== the Relation ================================

type Result<Inst, I, N> = Overlay<RecordType<Inst, I>, N>;

interface RelationBase<Inst, Scopes extends Scope.AnyScopes, I, N> {
  where(build: WhereBuild<Inst>): Relation<Inst, Scopes, I, N>;
  where<const C extends Criteria<Inst>>(
    criteria: C & Criteria<Inst>,
  ): Relation<Inst, Scopes, I, N & CriteriaNarrow<Inst, C>>;
  /** Explicit, subtype-checked narrowing escape hatch (the expression builder
   * never narrows automatically). */
  narrow<N2 extends Partial<ColumnValues<Inst>>>(): Relation<
    Inst,
    Scopes,
    I,
    N & N2
  >;
  includes<I2 extends Includes<Inst>>(
    tree: I2 & Includes<Inst> & NoRescope<I>,
  ): Relation<Inst, Scopes, I & I2, N>;
  order(
    pick: (refs: WhereRefs<Inst>) => SomeColumnRef,
    direction?: "asc" | "desc",
  ): Relation<Inst, Scopes, I, N>;
  limit(count: number): Relation<Inst, Scopes, I, N>;
  offset(count: number): Relation<Inst, Scopes, I, N>;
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
> = { readonly [relTypes]?: { inst: Inst; i: I; n: N } } & {
  [K in keyof Scopes]: (
    ...args: Scope.Params<Scopes[K]>
  ) => Relation<Inst, Scopes, I, N & Scope.NarrowsOf<Scopes[K]>>;
} & RelationBase<Inst, Scopes, I, N>;

// ============================== runtime ==================================

const relState = Symbol("orm.relation.state");

type State = {
  readonly model: any;
  readonly adapter: Adapter | undefined;
  readonly conditions: readonly Query.Condition[];
  readonly order: readonly Query.OrderEntry[];
  readonly limit: number | undefined;
  readonly offset: number | undefined;
  /** The raw, unresolved include spec (values may hold scope expressions). */
  readonly includes: { readonly [key: string]: unknown };
};

const columnSym = Symbol("orm.columnRef");

const whereRefs = (): any =>
  new Proxy(
    {},
    {
      get(_target, prop) {
        if (typeof prop !== "string") return undefined;
        const column = Reflect_.snakeCase(prop);
        const op =
          (op: Query.Op) =>
          (value: unknown = null): Query.Condition => ({ column, op, value });
        return {
          [columnSym]: column,
          // eq/neq with null normalize to IS (NOT) NULL — SQL `= NULL` is
          // never true, which is never what the caller meant, and this keeps
          // the IR's meaning identical across SQL and the in-memory matcher.
          eq: (value: unknown = null): Query.Condition =>
            value === null
              ? { column, op: "isNull", value: null }
              : { column, op: "eq", value },
          neq: (value: unknown = null): Query.Condition =>
            value === null
              ? { not: { column, op: "isNull", value: null } }
              : { column, op: "neq", value },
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

const whereConditions = (argument: unknown): Query.Condition[] =>
  typeof argument === "function"
    ? [argument(whereRefs())]
    : criteriaConditions(argument as { [prop: string]: unknown });

const isScopedValue = (value: unknown): boolean =>
  Scope.isExpr(value) ||
  (typeof value === "object" && value !== null && Scope.scopedKey in value);

const scopedChildren = (value: any): object => {
  if (Scope.isExpr(value)) return {};
  const children = { ...value };
  delete children[Scope.scopedKey];
  return children;
};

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
    if (previousScoped && nextScoped)
      throw new Error(
        `Association "${key}" already has a scoped include in this chain; ` +
          `compose the union in one entry with Model.or(...) instead.`,
      );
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
    const node: Query.IncludeNode = {
      key,
      kind: association.kind,
      model: targetMeta.name,
      table: targetMeta.table,
      foreignKey:
        association.kind === "belongsTo"
          ? Reflect_.belongsToForeignKey(key, association)
          : Reflect_.hasForeignKey(model, key, association, target),
      scope: expr === null ? null : Scope.toScopeExpr(expr),
      conditions: scopeCondition === undefined ? [] : [scopeCondition],
      children: Object.values(children).map((child: any) => child.node),
    };
    tree[key] = { association, target, dnf, children, node, raw };
  }
  return tree;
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
  const rows = await adapter.select(buildSelect(state, tree, overrides));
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
  // `first`/`last` need a deterministic row when no order was given; primary
  // key order is the ActiveRecord convention.
  const defaultedOrder = (): readonly Query.OrderEntry[] =>
    state.order.length > 0 ? state.order : [{ column: "id", direction: "asc" }];

  const relation: any = {
    [relState]: state,
    where: (argument: unknown) =>
      chain({ conditions: [...state.conditions, ...whereConditions(argument)] }),
    narrow: () => relation,
    includes: (tree: unknown) =>
      chain({ includes: mergeIncludes(state.includes, tree) }),
    order: (pick: (refs: any) => any, direction: "asc" | "desc" = "asc") =>
      chain({
        order: [
          ...state.order,
          { column: pick(whereRefs())[columnSym], direction },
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
      resolveAdapter(state).count(buildSelect(state, {}, { order: [] })),
    exists: async () =>
      (
        await resolveAdapter(state).select(
          buildSelect(state, {}, { order: [], limit: 1 }),
        )
      ).length > 0,
    updateAll: (changes: { [prop: string]: unknown }) =>
      resolveAdapter(state).update({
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
      resolveAdapter(state).delete({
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
