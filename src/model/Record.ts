import type Adapter from "../query/Adapter.js";
import Matcher from "../query/Matcher.js";
import type Query from "../query/Query.js";
import Orm from "../Orm.js";
import type Class from "./Class.js";
import Association from "./Association.js";
import Reflect_ from "./Reflect.js";
import Scope from "./Scope.js";
// Function-level runtime cycle with Relation.ts (it materializes records; our
// lazy handles compile scope chains through it). Safe: neither module touches
// the other's bindings at module-evaluation time.
import { mergeIncludes, resolveIncludes, scopeChainConditions } from "./Relation.js";

// ============================== types ====================================

type ScopesOf<T> = T extends { readonly scopes: infer R } ? R : {};

/** Preloaded plural values: usable synchronously AND awaitable. The
 * intersection makes a more-preloaded record a subtype of a less-preloaded
 * one, and lets preload-agnostic code `await record.assoc` uniformly. */
export type LoadedMany<R> = R[] & Promise<R[]>;

/** Homomorphic narrowing overlay (query narrowing rides on records this way;
 * a bare intersection would wreck hovers and rename). */
export type Overlay<R, N> = [keyof N] extends [never]
  ? R
  : { [K in keyof R]: K extends keyof N ? R[K] & N[K] : R[K] };

/** Children of a scoped include entry (drops the scope-expression key). */
type ChildrenOf<IV> = {
  [K in keyof IV as K extends typeof Scope.scopedKey ? never : K]: IV[K];
};

type ChainServed<B, Chain extends readonly unknown[]> = B extends "all"
  ? true
  : B extends "none"
    ? false
    : Scope.Served<B, Chain>;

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
> = ChainAtCap<Chain> extends true
  ? {}
  : {
  [S in keyof ScopesOf<T>]: ScopesOf<T>[S] extends (
    ...args: infer P extends readonly unknown[]
  ) => { readonly [Scope.exprBrand]: { readonly n: infer SN } }
    ? <const A extends P>(
        ...args: A
      ) => ManySubHandle<T, B, [...Chain, { name: S; args: A }], Children, NAcc & SN>
    : never;
};

type ManySubHandle<
  T extends Class,
  B,
  Chain extends readonly unknown[],
  Children,
  NAcc,
> = ManyScopeCalls<T, B, Chain, Children, NAcc> &
  (ChainServed<B, Chain> extends true
    ? LoadedMany<Overlay<RecordType<InstanceType<T>, Children>, NAcc>>
    : Promise<Overlay<RecordType<InstanceType<T>>, NAcc>[]>);

type OneScopeCalls<
  T extends Class,
  B,
  Chain extends readonly unknown[],
  Children,
  NAcc,
> = ChainAtCap<Chain> extends true
  ? {}
  : {
  [S in keyof ScopesOf<T>]: ScopesOf<T>[S] extends (
    ...args: infer P extends readonly unknown[]
  ) => { readonly [Scope.exprBrand]: { readonly n: infer SN } }
    ? <const A extends P>(
        ...args: A
      ) => OneSubHandle<T, B, [...Chain, { name: S; args: A }], Children, NAcc & SN>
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
> = ChainServed<B, Chain> extends true
  ?
      | (Overlay<RecordType<InstanceType<T>, Children>, NAcc> &
          Promise<Overlay<RecordType<InstanceType<T>, Children>, NAcc> | undefined> &
          OneScopeCalls<T, B, Chain, Children, NAcc>)
      | undefined
  :
      | (Promise<Overlay<RecordType<InstanceType<T>>, NAcc> | undefined> &
          OneScopeCalls<T, B, Chain, Children, NAcc>)
      | undefined;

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
type ServesPhantom<D> = {
  readonly [servesKey]?: (demand: D) => void;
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
type UnionToIntersection<U> = (
  U extends unknown ? (member: U) => void : never
) extends (member: infer I) => void
  ? I
  : never;
type ExactArgs<A extends readonly unknown[]> = Scope.LiteralArgs<A> extends true
  ? (exact: A) => A
  : never;
type BranchObject<S> = UnionToIntersection<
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

// Children ride COVARIANTLY (the contravariant `serves` parameter points the
// wrong way for them): a demand's branch children must be loaded on the
// source — a full-set or broader load without the demanded branch's children
// cannot serve it. Standard record subsumption then allows over-loaded
// children.
export const childrenKey = Symbol("orm.record.children");
type ChildrenPhantom<T extends Class, Children> = {
  readonly [childrenKey]?: RecordType<InstanceType<T>, Children>;
};

export type HasManyHandle<T extends Class, IV> = [IV] extends [never]
  ? Promise<RecordType<InstanceType<T>>[]> &
      ManyScopeCalls<T, "none", [], {}, {}> &
      ServesPhantom<never> &
      ChildrenPhantom<T, {}>
  : IV extends { readonly [Scope.exprBrand]: any }
    ? Promise<RecordType<InstanceType<T>>[]> &
        ManyScopeCalls<T, Scope.DNF<IV>, [], {}, {}> &
        ServesPhantom<ServesSpace<Scope.DNF<IV>>> &
        ChildrenPhantom<T, {}>
    : IV extends { readonly [Scope.scopedKey]: infer E }
      ? Promise<RecordType<InstanceType<T>>[]> &
          ManyScopeCalls<T, Scope.DNF<E>, [], ChildrenOf<IV>, {}> &
          ServesPhantom<ServesSpace<Scope.DNF<E>>> &
          ChildrenPhantom<T, ChildrenOf<IV>>
      : LoadedMany<RecordType<InstanceType<T>, IV>> &
          ManyScopeCalls<T, "all", [], IV, {}> &
          ServesPhantom<unknown> &
          ChildrenPhantom<T, IV>;

type SingularKind = "hasOne" | "belongsTo";
type MaybeMissing<Kind extends SingularKind> = Kind extends "hasOne"
  ? undefined
  : never;

// hasOne surfaces are `| undefined` in EVERY loadedness state (a lazy handle
// is never undefined at runtime, but a loaded-and-absent one is, and the
// loaded member must stay assignable to every laxer demand). belongsTo bare
// handles are never undefined — the foreign key is the required convention.
type MaybeHandle<Kind extends SingularKind, H> = Kind extends "hasOne"
  ? H | undefined
  : H;

export type SingularHandle<
  T extends Class,
  IV,
  Kind extends SingularKind,
> = [IV] extends [never]
  ? MaybeHandle<
      Kind,
      Promise<RecordType<InstanceType<T>> | MaybeMissing<Kind>> &
        OneScopeCalls<T, "none", [], {}, {}> &
        ServesPhantom<never> &
        ChildrenPhantom<T, {}>
    >
  : IV extends { readonly [Scope.exprBrand]: any }
    ? MaybeHandle<
        Kind,
        Promise<RecordType<InstanceType<T>> | MaybeMissing<Kind>> &
          OneScopeCalls<T, Scope.DNF<IV>, [], {}, {}> &
          ServesPhantom<ServesSpace<Scope.DNF<IV>>> &
          ChildrenPhantom<T, {}>
      >
    : IV extends { readonly [Scope.scopedKey]: infer E }
      ? MaybeHandle<
          Kind,
          Promise<RecordType<InstanceType<T>> | MaybeMissing<Kind>> &
            OneScopeCalls<T, Scope.DNF<E>, [], ChildrenOf<IV>, {}> &
            ServesPhantom<ServesSpace<Scope.DNF<E>>> &
            ChildrenPhantom<T, ChildrenOf<IV>>
        >
      : Kind extends "hasOne"
        ?
            | (RecordType<InstanceType<T>, IV> &
                Promise<RecordType<InstanceType<T>, IV> | undefined> &
                OneScopeCalls<T, "all", [], IV, {}> &
                ServesPhantom<unknown> &
                ChildrenPhantom<T, IV>)
            | undefined
        : RecordType<InstanceType<T>, IV> &
            Promise<RecordType<InstanceType<T>, IV>> &
            OneScopeCalls<T, "all", [], IV, {}> &
            ServesPhantom<unknown> &
            ChildrenPhantom<T, IV>;

// The record shape a query resolves to: columns and methods pass through,
// association members become lazy handles; only what `I` includes is typed as
// loaded. Homomorphic over Inst (rename invariant); the conditional stays
// per-member and lazy — never pre-compute a resolved map.
export type RecordType<Inst, I = {}> = {
  [K in keyof Inst]: Inst[K] extends {
    readonly [Association.brand]: true;
    readonly kind: "hasMany";
    readonly target: () => infer T extends Class;
  }
    ? HasManyHandle<T, K extends keyof I ? NonNullable<I[K]> : never>
    : Inst[K] extends {
          readonly [Association.brand]: true;
          readonly kind: "hasOne";
          readonly target: () => infer T extends Class;
        }
      ? SingularHandle<T, K extends keyof I ? NonNullable<I[K]> : never, "hasOne">
      : Inst[K] extends {
            readonly [Association.brand]: true;
            readonly kind: "belongsTo";
            readonly target: () => infer T extends Class;
          }
        ? SingularHandle<
            T,
            K extends keyof I ? NonNullable<I[K]> : never,
            "belongsTo"
          >
        : Inst[K];
} & {
  // `I2 & Includes<Inst>` (not bare `I2`) carries the concrete contextual
  // type into the object literal so association keys rename. NoRescope keeps
  // the include tree monotone: re-scoping an already-scoped branch is a type
  // error here just as on the relation.
  include<I2 extends Includes<Inst>>(
    includes: I2 & Includes<Inst> & NoRescope<I>,
  ): Promise<RecordType<Inst, I & I2>>;
};

// Filtering-only `as` remap: association keys survive unchanged, everything
// else is dropped. Filtering remaps keep rename/navigation; key-RENAMING
// remaps would sever it.
export type Includes<Inst> = {
  [K in keyof Inst as [Association.Target<Inst[K]>] extends [never]
    ? never
    : K]?: IncludeValue<Association.Target<Inst[K]>>;
};

/** A branch: a plain child tree, a bare scope expression, or
 * `Model.scoped(expr, children)`. */
export type IncludeValue<TI> =
  | Scope.ExprFor<TI>
  | ({ readonly [Scope.scopedKey]?: Scope.ExprFor<TI> } & Includes<TI>);

// One scoped entry per association per chain: a second scoped include of the
// same key is a type error, not a silent merge — compose the union in one
// entry with Model.or(...) instead. (Used by both relation.includes and
// record.include.)
export type NoRescope<I> = {
  [K in keyof I]?: I[K] extends
    | { readonly [Scope.scopedKey]: any }
    | { readonly [Scope.exprBrand]: any }
    ? {
        readonly [Scope.scopedKey]?: never;
        readonly [Scope.exprBrand]?: never;
      }
    : unknown;
};

// Every scope arg in a spec is a literal. This is the demand-side gate for
// `Model.Preloaded`: the serves-phantom encodes non-literal SOURCE branches
// as unsatisfiable, but a non-literal DEMAND entry (`never`-typed) would be
// accepted by any same-named source even though the runtime args are
// independent values — so demands with dynamic args are rejected wholesale.
type IncludeValueArgsLiteral<V> = V extends {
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
        [K in keyof I]-?: IncludeValueArgsLiteral<NonNullable<I[K]>>;
      }[keyof I] extends true
    ? true
    : false;

// ============================== runtime ==================================

export const $state = Symbol("orm.record.state");

export type ResolvedInclude = {
  readonly association: Association.Any;
  readonly target: any;
  readonly dnf: Scope.RuntimeDNF | null;
  readonly children: ResolvedTree;
  readonly node: Query.IncludeNode;
  /** The raw spec value this entry resolved from — kept so record.include can
   * merge new demands with what is already loaded. */
  readonly raw: unknown;
};
export type ResolvedTree = { readonly [key: string]: ResolvedInclude };

type PreloadBranch = {
  readonly dnf: Scope.RuntimeDNF | "all";
  readonly target: any;
  readonly children: ResolvedTree;
  readonly raw: unknown;
  /** Materialized target records: array for hasMany, record|null otherwise. */
  readonly value: unknown;
};

type RecordState = {
  readonly cls: any;
  readonly adapter: Adapter;
  readonly row: Adapter.Row;
  readonly preloads: Map<string, PreloadBranch>;
  /** Memoized handles per association + chain — identity stability. */
  readonly chains: Map<string, unknown>;
  /** Memoized in-flight/settled lazy loads per association + chain. */
  readonly lazy: Map<string, Promise<unknown>>;
};

const stateOf = (record: any): RecordState => record[$state];

const matcherFor = (adapter: Adapter): Matcher.Instance =>
  Matcher.create(adapter.matcher, Orm.config.matcher);

export const materialize = (
  cls: any,
  row: Adapter.Row,
  adapter: Adapter,
  tree: ResolvedTree,
): any => {
  const meta = Reflect_.of(cls);
  const record: any = new cls();
  const state: RecordState = {
    cls,
    adapter,
    row,
    preloads: new Map(),
    chains: new Map(),
    lazy: new Map(),
  };
  Object.defineProperty(record, $state, { value: state });
  const decoded = meta.decode(row);
  for (const prop of meta.columnNames.keys()) record[prop] = decoded[prop];

  for (const [key, entry] of Object.entries(tree))
    storePreload(record, key, entry, row);

  for (const key of meta.associations.keys())
    Object.defineProperty(record, key, {
      configurable: true,
      get: () => handleFor(record, key, []),
    });

  Object.defineProperty(record, "include", {
    configurable: true,
    value: (includes: unknown) => includeInto(record, includes),
  });

  return record;
};

const storePreload = (
  record: any,
  key: string,
  entry: ResolvedInclude,
  row: Adapter.Row,
) => {
  const state = stateOf(record);
  const raw = row[key];
  const value =
    entry.association.kind === "hasMany"
      ? (Array.isArray(raw) ? raw : []).map((r) =>
          materialize(entry.target, r as Adapter.Row, state.adapter, entry.children),
        )
      : raw !== null && raw !== undefined
        ? materialize(entry.target, raw as Adapter.Row, state.adapter, entry.children)
        : null;
  state.preloads.set(key, {
    dnf: entry.dnf ?? "all",
    target: entry.target,
    children: entry.children,
    raw: entry.raw,
    value,
  });
  // Refresh anything derived from the previous branch of this association.
  for (const map of [state.chains, state.lazy])
    for (const memoKey of [...map.keys()])
      if (memoKey.startsWith(`${key} `)) map.delete(memoKey);
};

const memoKeyFor = (key: string, chain: readonly Scope.RuntimeEntry[]) =>
  `${key} ${Scope.chainKey(chain)}`;

const handleFor = (
  record: any,
  key: string,
  chain: readonly Scope.RuntimeEntry[],
): any => {
  const state = stateOf(record);
  const memoKey = memoKeyFor(key, chain);
  if (state.chains.has(memoKey)) return state.chains.get(memoKey);
  const association = Reflect_.of(state.cls).associations.get(key)!;
  const handle =
    association.kind === "hasMany"
      ? manyHandle(record, key, association, chain)
      : oneHandle(record, key, association, chain);
  state.chains.set(memoKey, handle);
  return handle;
};

type ServedResult = { served: true; value: unknown } | { served: false };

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
): ServedResult => {
  const state = stateOf(record);
  const branch = state.preloads.get(key);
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
  if (branch.dnf !== "all" && !Scope.servedBy(branch.dnf, chain))
    return { served: false };
  const conditions = scopeChainConditions(branch.target, chain);
  const matcher = matcherFor(state.adapter);
  const targetMeta = Reflect_.of(branch.target);
  const matches = (target: any) =>
    matcher.evaluateAll(conditions, targetMeta.rowOf(target));
  return association.kind === "hasMany"
    ? { served: true, value: (branch.value as any[]).filter(matches) }
    : {
        served: true,
        value:
          branch.value !== null && matches(branch.value) ? branch.value : null,
      };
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
): unknown => {
  if (typeof prop !== "string") return undefined;
  const chained = (...args: unknown[]) =>
    handleFor(record, key, [...chain, { name: prop, args }]);
  const target = Association.syncTarget(association);
  if (target)
    return Object.hasOwn(Reflect_.scopeDefs(target), prop)
      ? chained
      : undefined;
  return prop in Object.prototype ? undefined : chained;
};

const promiseMethods = (make: () => Promise<unknown>) => ({
  then: (onFulfilled?: any, onRejected?: any) => make().then(onFulfilled, onRejected),
  catch: (onRejected?: any) => make().catch(onRejected),
  finally: (onFinally?: any) => make().finally(onFinally),
});

const manyHandle = (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
): any => {
  const served = resolveServed(record, key, association, chain);
  if (served.served) {
    const records = served.value as unknown[];
    // Awaiting resolves a plain copy: resolving a thenable with itself would
    // re-adopt forever.
    const methods = promiseMethods(() => Promise.resolve([...records]));
    return new Proxy(records, {
      get(target, prop, receiver) {
        if (prop === "then" || prop === "catch" || prop === "finally")
          return methods[prop];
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
  const load = () => lazyLoad(record, key, association, chain);
  const methods = promiseMethods(load);
  return new Proxy(
    {},
    {
      get(target, prop) {
        if (prop === "then" || prop === "catch" || prop === "finally")
          return methods[prop];
        const chained = chainProp(record, key, association, chain, prop);
        if (chained) return chained;
        // Fall through to Object.prototype so String(handle),
        // handle.hasOwnProperty(...), inspection, etc. behave.
        return Reflect.get(target, prop);
      },
    },
  );
};

const oneHandle = (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
): any => {
  const served = resolveServed(record, key, association, chain);
  if (served.served) {
    const target = served.value;
    if (target === null || target === undefined) return undefined;
    // A proxy over the target record: property access is direct; awaiting
    // resolves the underlying (non-thenable) record.
    const methods = promiseMethods(() => Promise.resolve(target));
    return new Proxy(target as object, {
      get(t, prop, receiver) {
        if (prop === "then" || prop === "catch" || prop === "finally")
          return methods[prop];
        // Same precedence rule as plural handles: scope calls first, so the
        // surface doesn't flip with preload state.
        const chained = chainProp(record, key, association, chain, prop);
        if (chained) return chained;
        if (prop in t) return Reflect.get(t, prop, receiver);
        return undefined;
      },
    });
  }
  const load = () => lazyLoad(record, key, association, chain);
  const methods = promiseMethods(load);
  return new Proxy(
    {},
    {
      get(target, prop) {
        if (prop === "then" || prop === "catch" || prop === "finally")
          return methods[prop];
        const chained = chainProp(record, key, association, chain, prop);
        if (chained) return chained;
        return Reflect.get(target, prop);
      },
    },
  );
};

const lazyLoad = (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
): Promise<unknown> => {
  const state = stateOf(record);
  const memoKey = memoKeyFor(key, chain);
  const pending = state.lazy.get(memoKey);
  if (pending) return pending;
  const promise = (async () => {
    const target = await Association.resolveTarget(association);
    const targetMeta = Reflect_.of(target);
    const conditions: Query.Condition[] = [];
    if (association.kind === "belongsTo") {
      const foreignKey = Reflect_.belongsToForeignKey(key, association);
      const foreignValue = state.row[foreignKey];
      if (foreignValue === null || foreignValue === undefined) return undefined;
      conditions.push({ column: "id", op: "eq", value: foreignValue });
    } else {
      const id = record.id;
      if (id === undefined)
        throw new Error(
          `Cannot lazy-load "${key}" on ${Reflect_.of(state.cls).name}: the ` +
            `record has no "id" column value.`,
        );
      const foreignKey = Reflect_.hasForeignKey(
        state.cls,
        key,
        association,
        target,
      );
      conditions.push({ column: foreignKey, op: "eq", value: id });
    }
    conditions.push(...scopeChainConditions(target, chain));
    const rows = await state.adapter.select({
      type: "select",
      model: targetMeta.name,
      table: targetMeta.table,
      conditions,
      order: [],
      includes: [],
      ...(association.kind === "hasMany" ? {} : { limit: 1 }),
    });
    const records = rows.map((row) =>
      materialize(target, row, state.adapter, {}),
    );
    return association.kind === "hasMany" ? records : records[0];
  })();
  state.lazy.set(memoKey, promise);
  return promise;
};

/** `record.include({...})` — after-the-fact preloading in one adapter round
 * trip. The new spec is MERGED with every branch already in the preload
 * store and the merged branches are refetched, so loadedness only ever grows
 * (the type contract is `I & I2` — a plain replace could downgrade a branch
 * out from under a binding whose type still says it is loaded). Same-key
 * scoped-over-scoped conflicts throw, mirroring the relation-level rule. */
const includeInto = async (record: any, includes: unknown): Promise<any> => {
  const state = stateOf(record);
  const meta = Reflect_.of(state.cls);
  const id = record.id;
  if (id === undefined)
    throw new Error(
      `Cannot include(...) on a ${meta.name} record with no "id" column value.`,
    );
  const loaded: { [key: string]: unknown } = {};
  for (const [key, branch] of state.preloads) loaded[key] = branch.raw;
  const tree = await resolveIncludes(state.cls, mergeIncludes(loaded, includes));
  const rows = await state.adapter.select({
    type: "select",
    model: meta.name,
    table: meta.table,
    conditions: [{ column: "id", op: "eq", value: id }],
    order: [],
    limit: 1,
    includes: Object.values(tree).map((entry) => entry.node),
  });
  const row = rows[0];
  if (!row)
    throw new Error(
      `include(...) failed: the underlying ${meta.name} row (id ${String(id)}) no longer exists.`,
    );
  for (const [key, entry] of Object.entries(tree))
    storePreload(record, key, entry, row);
  return record;
};
