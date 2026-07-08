import type Adapter from "../query/Adapter.js";
import Lower from "../query/Lower.js";
import Matcher from "../query/Matcher.js";
import Polymorphic from "../query/Polymorphic.js";
import type Query from "../query/Query.js";
import Orm from "../Orm.js";
import type Class from "./Class.js";
import Association from "./Association.js";
import Reflect_ from "./Reflect.js";
import Scope from "./Scope.js";
// Function-level runtime cycle with Relation.ts (it materializes records; our
// lazy handles compile scope chains through it). Safe: neither module touches
// the other's bindings at module-evaluation time.
import {
  mergeIncludes,
  resolveIncludes,
  scopeChainConditions,
  type RelationQuery,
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
 * (`Lower` never sees them) — so the access demands the adapter's
 * `subqueryConditions` capability at runtime. The anchor's TYPE speaks only
 * the target's table; the join table rides inside the condition. */
type HandleQuery<T> = {
  readonly query: RelationQuery<Orm.DefaultAdapter, TableOfClass<T>>;
};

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
  HandleQuery<T> &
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
          OneScopeCalls<T, B, Chain, Children, NAcc> &
          HandleQuery<T>)
      | undefined
  :
      | (Promise<Overlay<RecordType<InstanceType<T>>, NAcc> | undefined> &
          OneScopeCalls<T, B, Chain, Children, NAcc> &
          HandleQuery<T>)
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
      HandleQuery<T> &
      ServesPhantom<never> &
      ChildrenPhantom<T, {}>
  : IV extends { readonly [Scope.exprBrand]: any }
    ? Promise<RecordType<InstanceType<T>>[]> &
        ManyScopeCalls<T, Scope.DNF<IV>, [], {}, {}> &
        HandleQuery<T> &
        ServesPhantom<ServesSpace<Scope.DNF<IV>>> &
        ChildrenPhantom<T, {}>
    : IV extends { readonly [Scope.scopedKey]: infer E }
      ? Promise<RecordType<InstanceType<T>>[]> &
          ManyScopeCalls<T, Scope.DNF<E>, [], ChildrenOf<IV>, {}> &
          HandleQuery<T> &
          ServesPhantom<ServesSpace<Scope.DNF<E>>> &
          ChildrenPhantom<T, ChildrenOf<IV>>
      : LoadedMany<RecordType<InstanceType<T>, IV>> &
          ManyScopeCalls<T, "all", [], IV, {}> &
          HandleQuery<T> &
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
        HandleQuery<T> &
        ServesPhantom<never> &
        ChildrenPhantom<T, {}>
    >
  : IV extends { readonly [Scope.exprBrand]: any }
    ? MaybeHandle<
        Kind,
        Promise<RecordType<InstanceType<T>> | MaybeMissing<Kind>> &
          OneScopeCalls<T, Scope.DNF<IV>, [], {}, {}> &
          HandleQuery<T> &
          ServesPhantom<ServesSpace<Scope.DNF<IV>>> &
          ChildrenPhantom<T, {}>
      >
    : IV extends { readonly [Scope.scopedKey]: infer E }
      ? MaybeHandle<
          Kind,
          Promise<RecordType<InstanceType<T>> | MaybeMissing<Kind>> &
            OneScopeCalls<T, Scope.DNF<E>, [], ChildrenOf<IV>, {}> &
            HandleQuery<T> &
            ServesPhantom<ServesSpace<Scope.DNF<E>>> &
            ChildrenPhantom<T, ChildrenOf<IV>>
        >
      : Kind extends "hasOne"
        ?
            | (RecordType<InstanceType<T>, IV> &
                Promise<RecordType<InstanceType<T>, IV> | undefined> &
                OneScopeCalls<T, "all", [], IV, {}> &
                HandleQuery<T> &
                ServesPhantom<unknown> &
                ChildrenPhantom<T, IV>)
            | undefined
        : RecordType<InstanceType<T>, IV> &
            Promise<RecordType<InstanceType<T>, IV>> &
            OneScopeCalls<T, "all", [], IV, {}> &
            HandleQuery<T> &
            ServesPhantom<unknown> &
            ChildrenPhantom<T, IV>;

// A polymorphic belongsTo member: the union of the declared targets' record
// types. No scope-call surface — a scope belongs to exactly one model, and
// the branch's row comes from whichever table the type column names. Narrow
// a loaded value with `instanceof`. Loadedness rides the same serves-phantom
// as every other handle; demands are whole-branch only ({}), so no children
// phantom is needed.
type PolyRecord<T extends Class> = T extends Class
  ? RecordType<InstanceType<T>>
  : never;
// The loaded handle distributes into a TOP-LEVEL union (not a union wrapped
// in an intersection) so instanceof narrowing can drop constituents — the
// else branch of `if (x instanceof Post)` must actually shrink.
type PolyLoaded<T extends Class, All> = T extends Class
  ? RecordType<InstanceType<T>> & Promise<All> & ServesPhantom<unknown>
  : never;
export type PolymorphicHandle<T extends Class, IV> = [IV] extends [never]
  ? Promise<PolyRecord<T>> & ServesPhantom<never>
  : PolyLoaded<T, PolyRecord<T>>;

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
        : Inst[K] extends {
              readonly [Association.brand]: true;
              readonly kind: "hasManyThrough";
              readonly target: () => infer T extends Class;
            }
          ? // Through handles are the TARGET's surface wholesale — scope
            // calls, serving, and the native anchor (routing pre-applies as
            // an `id IN (join subquery)`; see HandleQuery).
            HasManyHandle<T, K extends keyof I ? NonNullable<I[K]> : never>
          : Inst[K] extends {
                readonly [Association.brand]: true;
                readonly kind: "hasOneThrough";
                readonly target: () => infer T extends Class;
              }
            ? SingularHandle<
                T,
                K extends keyof I ? NonNullable<I[K]> : never,
                "hasOne"
              >
            : Inst[K] extends {
                  readonly [Association.brand]: true;
                  readonly kind: "polymorphicBelongsTo";
                  readonly targets: readonly (() => infer T extends Class)[];
                }
              ? PolymorphicHandle<T, K extends keyof I ? NonNullable<I[K]> : never>
              : Inst[K];
} & {
  // `I2 & Includes<Inst>` (not bare `I2`) carries the concrete contextual
  // type into the object literal so association keys rename. The result type
  // is the computed MERGE — monotone: scoped branches OR together, so
  // loadedness only ever grows.
  include<I2 extends Includes<Inst>>(
    includes: I2 & Includes<Inst>,
  ): Promise<RecordType<Inst, MergeIncludes<I, I2>>>;
};

// Filtering-only `as` remap: association keys survive unchanged, everything
// else is dropped. Filtering remaps keep rename/navigation; key-RENAMING
// remaps would sever it.
export type Includes<Inst> = {
  [K in keyof Inst as [
    Association.Target<Inst[K]> | Association.PolyTarget<Inst[K]>,
  ] extends [never]
    ? never
    : K]?: Inst[K] extends { readonly kind: "polymorphicBelongsTo" }
    ? PolymorphicIncludeValue
    : IncludeValue<Association.Target<Inst[K]>>;
};

/** A polymorphic branch loads whole or not at all: no scope expressions (a
 * scope belongs to one model) and no children (a child key would have to
 * exist on every target). Only `{}` is assignable. */
export type PolymorphicIncludeValue = {
  readonly [Scope.exprBrand]?: never;
  readonly [Scope.scopedKey]?: never;
  readonly [key: string]: never;
};

/** A branch: a plain child tree, a bare scope expression, or
 * `Model.scoped(expr, children)`. */
export type IncludeValue<TI> =
  | Scope.ExprFor<TI>
  | ({ readonly [Scope.scopedKey]?: Scope.ExprFor<TI> } & Includes<TI>);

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
    : MergeIncludes<A, B>;

export type MergeIncludes<A, B> = {
  [K in Exclude<keyof A | keyof B, typeof specKey>]: K extends keyof A
    ? K extends keyof B
      ? MergeValue<NonNullable<A[K]>, NonNullable<B[K]>>
      : A[K]
    : K extends keyof B
      ? B[K]
      : never;
};

// Specs built by `Model.preload` carry their model as a phantom, so the
// demand side can be derived from the spec alone (`Preloaded<typeof spec>`).
// The key is optional and value-less at runtime — every consumer of a spec
// (merge, RecordType lookups, includes) ignores it structurally; only
// SpecArgsLiteral has to skip it explicitly (it maps every key).
export const specKey = Symbol("orm.preload.model");
export type PreloadSpec<M, I> = I & { readonly [specKey]?: M };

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
        [K in keyof I]-?: K extends typeof specKey
          ? true
          : IncludeValueArgsLiteral<NonNullable<I[K]>>;
      }[keyof I] extends true
    ? true
    : false;

// ============================== runtime ==================================

export const $state = Symbol("orm.record.state");

export type ResolvedInclude = {
  readonly association: Association.Any;
  /** Single target class; undefined for a polymorphic branch. */
  readonly target: any;
  /** Polymorphic branch only: type-column value → target class. */
  readonly targetsByType?: ReadonlyMap<string, any>;
  readonly dnf: Scope.RuntimeDNF | null;
  readonly children: ResolvedTree;
  readonly node: Query.IncludeNode;
  /** The raw spec value this entry resolved from — kept so record.include can
   * merge new demands with what is already loaded. */
  readonly raw: unknown;
  /** Through branch only: the descent keys from a first-hop join row down to
   * a target row (the node tree is path-shaped; extraction happens at store
   * time). Alternating steps: even indexes are belongsTo hops (pluck one),
   * odd indexes are hasMany hops (flatten arrays). */
  readonly through?: { readonly path: readonly string[] };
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
  /** Memoized handles, per association then per scope chain (two-level so
   * keys never need a delimiter and a branch refresh is one delete) —
   * identity stability. */
  readonly chains: Map<string, Map<string, unknown>>;
  /** Memoized in-flight/settled lazy loads, same two-level shape. */
  readonly lazy: Map<string, Map<string, Promise<unknown>>>;
};

/** The per-chain memo map for one association, created on first use. */
const memoFor = <V>(maps: Map<string, Map<string, V>>, key: string) => {
  const existing = maps.get(key);
  if (existing) return existing;
  const created = new Map<string, V>();
  maps.set(key, created);
  return created;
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

// A polymorphic row's class comes from the PARENT row's stored reference.
const polymorphicTargetOf = (
  entry: ResolvedInclude,
  parentRow: Adapter.Row,
  parentName: string,
): any => {
  const node = entry.node as Extract<
    Query.IncludeNode,
    { kind: "polymorphicBelongsTo" }
  >;
  const parsed = Polymorphic.read(node.ref, parentRow);
  const target = parsed && entry.targetsByType!.get(parsed.type);
  if (!target)
    throw new Error(
      `Unknown polymorphic type ${JSON.stringify(parsed?.type ?? null)} on ` +
        `${parentName} for "${node.key}" — declared targets are ` +
        `[${[...entry.targetsByType!.keys()].join(", ")}].`,
    );
  return target;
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

const storePreload = (
  record: any,
  key: string,
  entry: ResolvedInclude,
  row: Adapter.Row,
) => {
  const state = stateOf(record);
  const raw = row[key];
  const value = entry.through
    ? (() => {
        const rows = extractThrough(raw, entry.through.path);
        return entry.association.kind === "hasManyThrough"
          ? rows.map((r) =>
              materialize(entry.target, r, state.adapter, entry.children),
            )
          : rows[0]
            ? materialize(entry.target, rows[0], state.adapter, entry.children)
            : null;
      })()
    : entry.association.kind === "hasMany"
      ? (Array.isArray(raw) ? raw : []).map((r) =>
          materialize(entry.target, r as Adapter.Row, state.adapter, entry.children),
        )
      : raw !== null && raw !== undefined
        ? materialize(
            entry.association.kind === "polymorphicBelongsTo"
              ? polymorphicTargetOf(entry, row, Reflect_.of(state.cls).name)
              : entry.target,
            raw as Adapter.Row,
            state.adapter,
            entry.children,
          )
        : null;
  state.preloads.set(key, {
    dnf: entry.dnf ?? "all",
    target: entry.target,
    children: entry.children,
    raw: entry.raw,
    value,
  });
  // Refresh anything derived from the previous branch of this association.
  state.chains.delete(key);
  state.lazy.delete(key);
};

const handleFor = (
  record: any,
  key: string,
  chain: readonly Scope.RuntimeEntry[],
): any => {
  const state = stateOf(record);
  const chains = memoFor(state.chains, key);
  const chainKey = Scope.chainKey(chain);
  if (chains.has(chainKey)) return chains.get(chainKey);
  const association = Reflect_.of(state.cls).associations.get(key)!;
  const handle =
    association.kind === "hasMany" || association.kind === "hasManyThrough"
      ? manyHandle(record, key, association, chain)
      : oneHandle(record, key, association, chain);
  chains.set(chainKey, handle);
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

/** The target-side conditions a handle denotes — foreign key / `as` routing
 * plus the chained scope calls — shared by lazy loads and the native `.query`
 * anchor. The target class must already be resolved. A belongsTo whose
 * foreign key is null denotes NO rows: the anchor cannot short-circuit the
 * way a lazy load does, so it gets an always-false condition (`in []`). */
const handleConditions = (
  record: any,
  key: string,
  association: Exclude<Association.Targeted, Association.Through>,
  target: any,
  chain: readonly Scope.RuntimeEntry[],
  action: string,
): Query.Condition[] => {
  const state = stateOf(record);
  const conditions: Query.Condition[] = [];
  if (association.kind === "belongsTo") {
    const foreignValue =
      state.row[Reflect_.belongsToForeignKey(key, association)];
    conditions.push(
      foreignValue === null || foreignValue === undefined
        ? { column: "id", op: "in", value: [] }
        : { column: "id", op: "eq", value: foreignValue },
    );
  } else {
    const id = record.id;
    if (id === undefined)
      throw new Error(
        `Cannot ${action} "${key}" on ${Reflect_.of(state.cls).name}: the ` +
          `record has no "id" column value.`,
      );
    const routing = Reflect_.asRouting(state.cls, association, target);
    if (routing) conditions.push(...routing.ownerConditions(id));
    else
      conditions.push({
        column: Reflect_.hasForeignKey(state.cls, key, association, target),
        op: "eq",
        value: id,
      });
  }
  conditions.push(...scopeChainConditions(target, chain));
  return conditions;
};

/** The routing condition of a through association: membership in the path's
 * exit-fk projection for this owner — one nested semi-join condition per
 * hop, innermost first:
 * `id IN (SELECT <exit fk> FROM <hop n> WHERE <entry fk> IN ( … WHERE
 * <hop 0 entry fk> = <owner id>))`.
 * Shared by lazy loads (where `Lower` picks the plan: inline SQL or a
 * client-side split, recursively) and the native anchor (where the adapter
 * must inline it — see handleQuery's capability demand). All hop classes
 * must already be resolved. DISTINCT by target id by construction: `IN`
 * returns each target once, however many join rows point at it. */
const throughCondition = (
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
    conditions: [{ column: first!.inFk, op: "eq", value: ownerId }],
  };
  for (const hop of rest)
    subquery = {
      model: hop.model,
      table: hop.table,
      select: hop.outFk,
      conditions: [{ column: hop.inFk, op: "in", subquery }],
    };
  return { column: "id", op: "in", subquery };
};

/** The native anchor for a handle: the association's routing conditions plus
 * the chain, pre-applied through the record's OWN executor — a record loaded
 * inside a transaction anchors on the transaction. Polymorphic belongsTo has
 * no single table to anchor and never reaches here. A through handle anchors
 * on the TARGET table with its semi-join condition pre-applied — native
 * builders execute later, outside `Lower`'s plan selection, so the adapter
 * itself must compile subqueries inline (`subqueryConditions`). */
const handleQuery = (
  record: any,
  key: string,
  association: Association.Any,
  chain: readonly Scope.RuntimeEntry[],
): unknown => {
  const state = stateOf(record);
  const owner = Reflect_.of(state.cls).name;
  if (!state.adapter.query)
    throw new Error(
      `"${key}".query on ${owner}: the record's adapter exposes no native ` +
        `query surface (no \`query\` capability). Reach it through a ` +
        `database-backed adapter, or use the portable relation API.`,
    );
  // Callers guard the kind at the proxy layer (poly members fall through to
  // the record); the cast records that guarantee.
  const targeted = association as Association.Targeted;
  const target = Association.syncTarget(targeted);
  if (!target)
    throw new Error(
      `"${key}".query on ${owner}: the association's code-split target has ` +
        `not resolved yet — await the association (or any query touching ` +
        `it) once, then anchor.`,
    );
  if (
    targeted.kind === "hasManyThrough" ||
    targeted.kind === "hasOneThrough"
  ) {
    if (state.adapter.capabilities?.subqueryConditions !== true)
      throw new Error(
        `"${key}".query on ${owner}: a through anchor pre-applies an ` +
          "`id IN (<join table>)` subquery condition, and the record's " +
          "adapter does not declare the `subqueryConditions` capability — " +
          `a native builder runs later, so nothing can split the subquery ` +
          `into round trips for it. Anchor on the join model instead.`,
      );
    const hopClasses = Association.syncHops(targeted);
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
      throughCondition(state.cls, key, targeted, hopClasses, target, id),
      ...scopeChainConditions(target, chain),
    ]);
  }
  const conditions = handleConditions(
    record,
    key,
    targeted,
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
): unknown => {
  if (typeof prop !== "string") return undefined;
  // No scope calls on a polymorphic handle: a scope belongs to one model.
  if (association.kind === "polymorphicBelongsTo") return undefined;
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
        // A loaded handle's `.query` is still the DATABASE anchor (fresh
        // native builders), never the in-memory set — the surface and its
        // meaning must not flip with preload state.
        if (prop === "query")
          return handleQuery(record, key, association, chain);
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
        if (prop === "query")
          return handleQuery(record, key, association, chain);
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
        // The native anchor — before the record's own properties, so the
        // surface doesn't flip with preload state (a target column literally
        // named `query` stays reachable on the awaited record, the same
        // regime as then/catch/finally). Polymorphic members have no single
        // table to anchor; the name falls through to the record.
        if (prop === "query" && association.kind !== "polymorphicBelongsTo")
          return handleQuery(record, key, association, chain);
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
        if (prop === "query" && association.kind !== "polymorphicBelongsTo")
          return handleQuery(record, key, association, chain);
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
  const lazy = memoFor(state.lazy, key);
  const chainKey = Scope.chainKey(chain);
  const pending = lazy.get(chainKey);
  if (pending) return pending;
  const promise = (async () => {
    let target: any;
    const conditions: Query.Condition[] = [];
    if (association.kind === "polymorphicBelongsTo") {
      const ref = Reflect_.polymorphicRef(key, association);
      const parsed = Polymorphic.read(ref, state.row);
      if (parsed === null) return undefined;
      const targets = await Association.resolvePolymorphicTargets(association);
      target = targets.find((cls) => Reflect_.of(cls).name === parsed.type);
      if (!target)
        throw new Error(
          `Unknown polymorphic type ${JSON.stringify(parsed.type)} for ` +
            `"${key}" on ${Reflect_.of(state.cls).name} — declared targets ` +
            `are [${targets.map((cls) => Reflect_.of(cls).name).join(", ")}].`,
        );
      // Delimited refs carry the id as text; restore its native type so the
      // condition compares identically in SQL and the in-memory matcher.
      const id =
        ref.layout === "delimited"
          ? Polymorphic.convertId(Reflect_.idKind(target), parsed.id)
          : parsed.id;
      conditions.push({ column: "id", op: "eq", value: id });
    } else if (
      association.kind === "hasManyThrough" ||
      association.kind === "hasOneThrough"
    ) {
      // One statement — `id IN (nested hop subqueries)`: adapters with the
      // subqueryConditions capability run the semi-join inline (one round
      // trip); for the rest Lower.select splits it, innermost first, into
      // one round trip per hop + `id IN (literal fks)`. Identical rows
      // either way, and DISTINCT by target id by construction (preload
      // extraction dedupes to agree).
      target = await Association.resolveTarget(association);
      const hopClasses = await Association.resolveHops(association);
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
      target = await Association.resolveTarget(association);
      if (association.kind === "belongsTo") {
        const foreignKey = Reflect_.belongsToForeignKey(key, association);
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
    const rows = await Lower.select(state.adapter, {
      type: "select",
      model: targetMeta.name,
      table: targetMeta.table,
      conditions,
      order: [],
      includes: [],
      ...(plural ? {} : { limit: 1 }),
    });
    const records = rows.map((row) =>
      materialize(target, row, state.adapter, {}),
    );
    return plural ? records : records[0];
  })();
  lazy.set(chainKey, promise);
  return promise;
};

/** `record.include({...})` — after-the-fact preloading in one adapter round
 * trip. The new spec is MERGED with every branch already in the preload
 * store and the merged branches are refetched, so loadedness only ever grows
 * (the type contract is `I & I2` — a plain replace could downgrade a branch
 * out from under a binding whose type still says it is loaded). The merge is
 * Relation.mergeIncludes — the SAME one relation.includes chaining and
 * Model.Preload.spec use: additive, same-key scoped branches OR together. */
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
  const rows = await Lower.select(state.adapter, {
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
