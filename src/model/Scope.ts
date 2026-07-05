import type Query from "../query/Query.js";
import type { relTypes } from "./Relation.js";

// Scopes are the ORM's named-filter primitive: chainable calls on classes and
// relations, referenceable values (the `scopes` static) for preload specs and
// tooling, and — because names are type-level identities where raw predicates
// are not — the identity unit for scoped-preload subset matching.
namespace Scope {
  // ======================== definitions & tagging ========================

  /** A scope body: `(q) => q.where(...)` or curried `(q) => (arg) => ...`. */
  export type Def<Rel> = (
    relation: Rel,
  ) => object | ((...args: never[]) => object);

  export type AnyDef = (relation: any) => any;
  export type AnyScopes = Record<string, AnyDef>;

  // A scope defined as `(q) => q` takes no arguments; one defined as
  // `(q) => (n: number) => ...` surfaces as a scope method taking (n: number).
  export type Params<D> = D extends (relation: any) => infer R
    ? R extends (...args: infer A) => any
      ? A
      : []
    : never;

  /** Carries tagging metadata on the scope function itself (an intersection,
   * not a wrapper, so heritage inference and `Params` are unchanged). */
  export const metaKey = Symbol("orm.scope.meta");

  export type Meta = {
    readonly title?: string;
    readonly description?: string;
    /** Visible to enumeration-driven UIs. */
    readonly expose?: boolean;
    /**
     * Opts the scope into query narrowing. `true` passes through whatever the
     * body infers; an object shape is an explicit contract checked at the
     * definition site (the body must imply it).
     */
    readonly narrows?: true | object;
    readonly [extension: string]: unknown;
  };

  type DefInst<D> = D extends (q: infer Q) => any
    ? Q extends { readonly [relTypes]?: { inst: infer Inst } }
      ? Inst
      : never
    : never;

  // Two-step inference: pull the whole phantom first (its optionality adds
  // `undefined`, which distributes away), then project `n`.
  type RelN<R> = R extends { readonly [relTypes]?: infer P }
    ? P extends { n: infer N }
      ? N
      : never
    : {};

  /** The narrowing the scope's body implies (from its returned relation). */
  export type BodyNarrow<D> = D extends (q: any) => infer R
    ? R extends (...args: never[]) => infer R2
      ? RelN<R2>
      : RelN<R>
    : {};

  /** The narrowing a scope contributes to callers: nothing unless tagged;
   * `narrows: true` passes the body's inference through; a declared shape is
   * the contract. */
  export type NarrowsOf<D> = D extends {
    readonly [metaKey]: { readonly narrows: infer ND };
  }
    ? ND extends true
      ? BodyNarrow<D>
      : ND extends object
        ? ND
        : {}
    : {};

  // `narrows` shape keys are object-literal keys against the scope's own
  // column map (contextual intersection), so they rename with the columns.
  type MetaFor<D> = Meta & {
    readonly narrows?:
      | true
      | ([DefInst<D>] extends [never]
          ? object
          : { readonly [K in keyof DefInst<D>]?: DefInst<D>[K] });
  };

  type NarrowsCheck<D, M> = M extends { readonly narrows: infer ND extends object }
    ? BodyNarrow<D> extends ND
      ? unknown
      : {
          "scope body does not imply the declared narrows": ND;
          "the body implies": BodyNarrow<D>;
        }
    : unknown;

  export const scope = <D extends (q: any) => any, const M extends MetaFor<D>>(
    fn: D & NarrowsCheck<D, M>,
    meta?: M,
  ): D & { readonly [metaKey]: M } =>
    Object.assign(fn as any, { [metaKey]: meta });

  export const metaOf = (def: AnyDef): Meta | undefined =>
    (def as any)[metaKey];

  // ========================= expression algebra ==========================
  //
  // Preload specs are pure data — no callbacks. Scope references compose into
  // a small expression algebra: a ref (`Booking.scopes.upcoming`), an applied
  // ref (`byKind("card")`), and `or`/`and` over expressions. Value-level
  // combinators return the capitalized type twins (`Or<[...]>`/`And<[...]>`),
  // so a value spec's `typeof` is a valid `Preloaded` demand.

  export const exprBrand = Symbol("orm.scope.expr");
  /** The include-tree key `Model.scoped(expr, children)` attaches `expr` under. */
  export const scopedKey = Symbol("orm.scoped");

  export type Call<
    Inst,
    Name extends PropertyKey,
    Args extends readonly unknown[],
    N,
  > = {
    readonly [exprBrand]: {
      readonly kind: "call";
      // Contravariant so a ref typed against the model's columns accepts the
      // full instance type at include sites.
      readonly inst: (inst: Inst) => void;
      readonly name: Name;
      readonly args: Args;
      readonly n: N;
    };
  };

  /**
   * The referenceable face of one scope (an entry of the `scopes` static).
   * Bare use is a zero-arg expression; applying args is a call:
   * `PaymentMethod.scopes.byKind("card")`.
   */
  export type Ref<
    Inst,
    Name extends PropertyKey,
    P extends readonly unknown[],
    N,
  > = (P extends readonly [] ? Call<Inst, Name, [], N> : unknown) &
    (<const A extends P>(...args: A) => Call<Inst, Name, A, N>);

  export type Or<Es extends readonly AnyExpr[]> = {
    readonly [exprBrand]: { readonly kind: "or"; readonly exprs: Es };
  };
  export type And<Es extends readonly AnyExpr[]> = {
    readonly [exprBrand]: { readonly kind: "and"; readonly exprs: Es };
  };

  export type AnyExpr =
    | Call<never, PropertyKey, readonly unknown[], any>
    | {
        readonly [exprBrand]: {
          readonly kind: "or" | "and";
          readonly exprs: readonly AnyExpr[];
        };
      };

  /** Expressions valid for a given target instance type. */
  export type ExprFor<Inst> =
    | Call<Inst, PropertyKey, readonly unknown[], any>
    | {
        readonly [exprBrand]: {
          readonly kind: "or" | "and";
          readonly exprs: readonly ExprFor<Inst>[];
        };
      };

  export type Scoped<E, Children> = { readonly [scopedKey]: E } & Children;

  export const scoped = <E extends AnyExpr, const C extends object = {}>(
    expr: E,
    children?: C,
  ): Scoped<E, C> => ({ [scopedKey]: expr, ...(children as any) });

  export const isExpr = (value: unknown): boolean =>
    (typeof value === "object" || typeof value === "function") &&
    value !== null &&
    exprBrand in (value as object);

  /** Runtime face of one scope in the `scopes` static: bare expression node
   * and callable arg application. */
  export const makeRef = (name: string, meta: Meta | undefined): any => {
    const ref: any = (...args: unknown[]) => ({
      [exprBrand]: { kind: "call", name, args },
    });
    ref[exprBrand] = { kind: "call", name, args: [] };
    ref.scopeName = name;
    if (meta !== undefined) ref[metaKey] = meta;
    return ref;
  };

  // ====================== DNF + subset-match (types) =====================
  //
  // Subset-match rule: normalize the preloaded branch's expression to
  // or-of-and-sets; an access path (always a plain AND-chain of scope calls)
  // is served iff some or-branch's and-set is a subset of the requested set
  // (names + literal args). Soundness: rows satisfying any or-branch are in
  // the loaded union; requesting fewer scopes than a branch is a larger set
  // than was loaded and correctly stays lazy.

  export type DNF<E> = E extends {
    readonly [exprBrand]: {
      readonly kind: "call";
      readonly name: infer Nm extends PropertyKey;
      readonly args: infer A extends readonly unknown[];
    };
  }
    ? [[{ name: Nm; args: A }]]
    : E extends {
          readonly [exprBrand]: {
            readonly kind: "or";
            readonly exprs: infer Es extends readonly unknown[];
          };
        }
      ? OrDNF<Es>
      : E extends {
            readonly [exprBrand]: {
              readonly kind: "and";
              readonly exprs: infer Es extends readonly unknown[];
            };
          }
        ? AndDNF<Es>
        : never;

  type OrDNF<Es> = Es extends readonly [infer H, ...infer R]
    ? [...DNF<H>, ...OrDNF<R>]
    : [];
  type AndDNF<Es> = Es extends readonly [infer H, ...infer R]
    ? Product<DNF<H>, AndDNF<R>>
    : [[]];
  type Product<A, B> = A extends readonly [
    infer AH extends readonly unknown[],
    ...infer AR,
  ]
    ? [...PrependAll<AH, B>, ...Product<AR, B>]
    : [];
  type PrependAll<S extends readonly unknown[], B> = B extends readonly [
    infer BH extends readonly unknown[],
    ...infer BR,
  ]
    ? [[...S, ...BH], ...PrependAll<S, BR>]
    : [];

  export type IsLiteral<T> = T extends string
    ? string extends T
      ? false
      : true
    : T extends number
      ? number extends T
        ? false
        : true
      : T extends boolean | null | undefined
        ? true
        : false;

  export type LiteralArgs<A> = A extends readonly []
    ? true
    : A extends readonly [infer H, ...infer R]
      ? IsLiteral<H> extends true
        ? LiteralArgs<R>
        : false
      : false;

  // Mutual-extends structural equality; a non-literal arg at the access site
  // never matches (sound — it re-queries).
  type ArgsMatch<A1, A2> = LiteralArgs<A2> extends true
    ? A1 extends A2
      ? A2 extends A1
        ? true
        : false
      : false
    : false;

  type EntryMatches<A, B> = A extends {
    name: infer N1;
    args: infer A1;
  }
    ? B extends { name: N1; args: infer A2 }
      ? ArgsMatch<A1, A2>
      : false
    : false;

  type InChain<H, Chain> = Chain extends readonly [infer C, ...infer R]
    ? EntryMatches<H, C> extends true
      ? true
      : InChain<H, R>
    : false;

  type AndSetIn<S, Chain> = S extends readonly [infer H, ...infer R]
    ? InChain<H, Chain> extends true
      ? AndSetIn<R, Chain>
      : false
    : true;

  export type Served<D, Chain extends readonly unknown[]> = D extends readonly [
    infer S extends readonly unknown[],
    ...infer R,
  ]
    ? AndSetIn<S, Chain> extends true
      ? true
      : Served<R, Chain>
    : false;

  // ===================== DNF + subset-match (runtime) ====================

  export type RuntimeEntry = {
    readonly name: string;
    readonly args: readonly unknown[];
  };
  export type RuntimeDNF = readonly (readonly RuntimeEntry[])[];

  export const dnfOf = (expr: any): RuntimeDNF => {
    const node = expr[exprBrand];
    if (node.kind === "call")
      return [[{ name: String(node.name), args: node.args }]];
    const parts: RuntimeDNF[] = node.exprs.map(dnfOf);
    if (node.kind === "or") return parts.flat();
    return parts.reduce<RuntimeDNF>(
      (acc, cur) => acc.flatMap((a) => cur.map((c) => [...a, ...c])),
      [[]],
    );
  };

  export const toScopeExpr = (expr: any): Query.ScopeExpr => {
    const node = expr[exprBrand];
    if (node.kind === "call") return { name: String(node.name), args: node.args };
    const exprs = node.exprs.map(toScopeExpr);
    return node.kind === "or" ? { or: exprs } : { and: exprs };
  };

  // Scope args are JSON data by construction (the IR constraint), so
  // structural equality via stable stringification is exact.
  const argsEqual = (a: readonly unknown[], b: readonly unknown[]) =>
    JSON.stringify(a) === JSON.stringify(b);

  export const entryEqual = (a: RuntimeEntry, b: RuntimeEntry): boolean =>
    a.name === b.name && argsEqual(a.args, b.args);

  export const subsetOf = (
    set: readonly RuntimeEntry[],
    chain: readonly RuntimeEntry[],
  ): boolean => set.every((e) => chain.some((c) => entryEqual(e, c)));

  export const setEqual = (
    a: readonly RuntimeEntry[],
    b: readonly RuntimeEntry[],
  ): boolean => subsetOf(a, b) && subsetOf(b, a);

  export const servedBy = (
    dnf: RuntimeDNF,
    chain: readonly RuntimeEntry[],
  ): boolean => dnf.some((andSet) => subsetOf(andSet, chain));

  export const chainKey = (chain: readonly RuntimeEntry[]): string =>
    JSON.stringify(chain.map((e) => [e.name, e.args]));
}

export default Scope;
