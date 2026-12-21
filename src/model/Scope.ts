import type Column from "./Column.js";
import type Orm from "../Orm.js";
import type Query from "../query/Query.js";
import type { IsColumnKey } from "./Record.js";
import type { relTypes } from "./Relation.js";

// Scopes are the ORM's named-filter primitive: chainable calls on classes and
// relations, referenceable values (the `scopes` static) for preload specs and
// tooling, and — because names are type-level identities where raw predicates
// are not — the identity unit for scoped-preload subset matching.
namespace Scope {
  // ======================== definitions & tagging ========================

  /** What a scope body must return: a relation (the `relTypes` phantom is
   * the marker every relation shape carries — the filter-shaped body type
   * included). Tight on purpose (the conditions-only contract): under the
   * old loose `object`, `(q) => q.all()` typechecked (a Promise is an
   * object) and only died downstream. */
  export type BodyReturn = { readonly [relTypes]?: unknown };

  /** A scope body: `(q) => q.where(...)` or curried `(q) => (arg) => ...`.
   * Bodies receive the FILTER-SHAPED relation (`FilterRelation` — `where`,
   * `narrow`, earlier-block scopes, nothing else), so a body that sets
   * order/limit/offset/includes or calls a terminal is unwritable; the
   * first-application probe stays the runtime source of truth. */
  export type Def<Rel> = (
    relation: Rel,
  ) => BodyReturn | ((...args: never[]) => BodyReturn);

  export type AnyDef = (relation: any) => any;
  export type AnyScopes = Record<string, AnyDef>;

  // A scope defined as `(q) => q` takes no arguments; one defined as
  // `(q) => (n: number) => ...` surfaces as a scope method taking (n: number).
  export type Params<D> = D extends (relation: any) => infer R
    ? R extends (...args: infer A) => any
      ? A
      : []
    : never;

  /** Carries the definition options on the scope function itself (an
   * intersection, not a wrapper, so heritage inference and `Params` are
   * unchanged). */
  export const optionsKey = Symbol("orm.scope.options");

  /** App-declared scope metadata — whatever the app registered as
   * [[Orm.ScopeMeta]] (open when it registered nothing). Core carries it and
   * reads no key of it. */
  export type Meta = Orm.ScopeMeta;

  /** The second argument of `Model.scope`. CLOSED: core's vocabulary here is
   * `narrows`, everything else the app has to say goes under `meta`, so a
   * stray top-level key at a definition site is a compile error rather than
   * silently-carried data. */
  export type Options = {
    /**
     * Opts the scope into query narrowing. `true` passes through whatever the
     * body infers; an object shape is an explicit contract checked at the
     * definition site (the body must imply it).
     */
    readonly narrows?: true | object;
    /** The host's hatch for a scope colliding with an applied trait's
     * (traits.md "Scopes and generators"): the host authored the scope, so
     * the host marks it; the definition replaces the trait's for every
     * caller, the trait's own code included. */
    readonly override?: true;
    /** Metadata for enumeration-driven tooling (`Model.scopes`) — labels,
     * visibility flags, whatever the app declared. Inert: nothing in core
     * reads it, and a tagged scope calls exactly like a plain one. */
    readonly meta?: Meta;
  };

  // The instance a scope body ranges over, read from the body's RETURNED
  // relation (through the curried form), never from its parameter: a
  // conditional inferring the parameter type cycles over a model whose
  // `.associations` names a model that names it back, while the return
  // type does not (probed 2026-10-28, traits build).
  type DefInst<D> = D extends (q: any) => infer R
    ? R extends (...args: never[]) => infer R2
      ? RelInst<R2>
      : RelInst<R>
    : never;
  type RelInst<R> = R extends { readonly [relTypes]?: infer P }
    ? P extends { inst: infer Inst }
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

  // ------------------------------ opacity --------------------------------
  //
  // Some conditions are OPAQUE: the matcher cannot evaluate them
  // (`Condition.native` always; a `Condition.custom` without `matches`), so
  // DERIVED preload serving degrades to a lazy query at runtime
  // (`Matcher.supports` in resolveServed). The runtime needs no flags — it
  // probes the actual condition objects — but types cannot probe, so
  // opacity travels as a static mark: `where`'s opaque overloads intersect
  // `OpaqueN` into the relation's narrowing accumulator (the one channel
  // every relation-returning method already threads), `OpaqueOf` reads it
  // back off a scope def's body, and the scope's Ref/Call carry it into DNF
  // entries and access chains, where Record.ts gates the derived arm on it.
  // Exact-identity serving never evaluates bodies and is never gated.

  declare const opaqueMark: unique symbol;
  /** The relation-level opacity mark. Purely phantom (nothing at runtime),
   * with a REQUIRED key so its presence is testable — record types never
   * see it (`RecordType` maps the model's own keys only, and
   * `KeptNarrowing` keeps only keys that name a column). */
  export type OpaqueN = { readonly [opaqueMark]: true };

  /** Whether a scope def's body carries the opacity mark (read from the
   * body's returned relation, like `BodyNarrow`). Unlike `narrows`, never
   * gated on tagging — soundness cannot be opt-in. */
  export type OpaqueOf<D> = typeof opaqueMark extends keyof BodyNarrow<D>
    ? true
    : false;

  /** What calling a scope contributes to the CALLING relation's N: the mark
   * exactly when the called scope is opaque — so scope composition marks
   * the composing body transitively. */
  export type OpaqueNOf<D> = OpaqueOf<D> extends true ? OpaqueN : {};

  /** The narrowing a scope contributes to callers: nothing unless tagged;
   * `narrows: true` passes the body's inference through; a declared shape is
   * the contract. */
  export type NarrowsOf<D> = D extends {
    readonly [optionsKey]: { readonly narrows: infer ND };
  }
    ? ND extends true
      ? BodyNarrow<D>
      : ND extends object
        ? ND
        : {}
    : {};

  // `narrows` shape keys are object-literal keys against the scope's own
  // column map (contextual intersection), so they rename with the columns.
  type OptionsFor<D> = Options & {
    readonly narrows?: true | ([DefInst<D>] extends [never] ? object : NarrowsShape<DefInst<D>>);
  };
  /** The declared `narrows` shape: the instance's columns by name
   * (Record_.IsColumnKey), each optional and untagged. */
  type NarrowsShape<Inst> = {
    readonly [K in keyof Inst as IsColumnKey<Inst, K> extends true ? K : never]?: Column.Untagged<Inst[K]>;
  };

  type NarrowsCheck<D, O> = O extends { readonly narrows: infer ND extends object }
    ? BodyNarrow<D> extends ND
      ? unknown
      : {
          "scope body does not imply the declared narrows": ND;
          "the body implies": BodyNarrow<D>;
        }
    : unknown;

  export const scope = <
    D extends (q: any) => any,
    const O extends OptionsFor<D>,
  >(
    fn: D & NarrowsCheck<D, O>,
    options?: O & OptionsFor<D>,
  ): D & { readonly [optionsKey]: O } =>
    Object.assign(fn as any, { [optionsKey]: options });

  export const optionsOf = (def: AnyDef): Options | undefined =>
    (def as any)[optionsKey];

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

  declare const scopedTarget: unique symbol;
  /** Type-only: the model a scoped entry's children belong to, as an
   * optional contravariant phantom. The include site's record arm carries
   * it, so `Model.scoped` infers the target from its contextual type and
   * can give its children the target's `Includes` as THEIR contextual
   * type: the keys rename with the association declarations and an
   * unknown key is refused at the call. Never present at runtime. */
  export type ScopedTarget<TI> = { readonly [scopedTarget]?: (inst: TI) => void };

  export type Call<
    Inst,
    Name extends PropertyKey,
    Args extends readonly unknown[],
    N,
    O extends boolean = false,
  > = {
    readonly [exprBrand]: {
      readonly kind: "call";
      // Contravariant so a ref typed against the model's columns accepts the
      // full instance type at include sites.
      readonly inst: (inst: Inst) => void;
      readonly name: Name;
      readonly args: Args;
      readonly n: N;
      /** Whether the scope's body contains an opaque condition (see the
       * opacity section) — DNF entries and access chains inherit it. */
      readonly opaque: O;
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
    O extends boolean = false,
  > = (P extends readonly [] ? Call<Inst, Name, [], N, O> : unknown) &
    (<const A extends P>(...args: A) => Call<Inst, Name, A, N, O>) & {
      /** The scope's name as data — for data-driven tooling. */
      readonly scopeName: Name;
    };

  export type Or<Es extends readonly AnyExpr[]> = {
    readonly [exprBrand]: { readonly kind: "or"; readonly exprs: Es };
  };
  export type And<Es extends readonly AnyExpr[]> = {
    readonly [exprBrand]: { readonly kind: "and"; readonly exprs: Es };
  };

  export type AnyExpr =
    | Call<never, PropertyKey, readonly unknown[], any, boolean>
    | {
        readonly [exprBrand]: {
          readonly kind: "or" | "and";
          readonly exprs: readonly AnyExpr[];
        };
      };

  /** Expressions valid for a given target instance type. */
  export type ExprFor<Inst> =
    | Call<Inst, PropertyKey, readonly unknown[], any, boolean>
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
  export const makeRef = (name: string, options: Options | undefined): any => {
    const ref: any = (...args: unknown[]) => ({
      [exprBrand]: { kind: "call", name, args },
    });
    ref[exprBrand] = { kind: "call", name, args: [] };
    ref.scopeName = name;
    if (options !== undefined) ref[optionsKey] = options;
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

  // Tolerant extraction: hand-written expression types without the opaque
  // field (older pins, structural exprBrand literals) read as transparent.
  type CallOpaque<E> = E extends {
    readonly [exprBrand]: { readonly opaque: infer O };
  }
    ? O extends true
      ? true
      : false
    : false;

  export type DNF<E> = E extends {
    readonly [exprBrand]: {
      readonly kind: "call";
      readonly name: infer Nm extends PropertyKey;
      readonly args: infer A extends readonly unknown[];
    };
  }
    ? [[{ name: Nm; args: A; opaque: CallOpaque<E> }]]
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

  type IsUnion<T, U = T> = (
    T extends unknown ? ([U] extends [T] ? false : true) : never
  ) extends false
    ? false
    : true;

  // A SINGLE literal only. Deliberately non-distributive: a union of literals
  // ("card" | "bank", or boolean = true | false) is a dynamic value at
  // runtime, so treating it as literal would type dynamic-arg accesses as
  // served even though the two sides' runtime values are independent.
  export type IsLiteral<T> = IsUnion<T> extends true
    ? false
    : [T] extends [string]
      ? string extends T
        ? false
        : true
      : [T] extends [number]
        ? number extends T
          ? false
          : true
        : [T] extends [boolean | null | undefined]
          ? true
          : false;

  export type LiteralArgs<A> = A extends readonly []
    ? true
    : A extends readonly [infer H, ...infer R]
      ? IsLiteral<H> extends true
        ? LiteralArgs<R>
        : false
      : false;

  /** Every scope call in the DNF has all-literal args — the precondition for
   * a `Preloaded` demand to be a meaningful guarantee. */
  export type DNFArgsLiteral<D> = D extends readonly [
    infer S extends readonly unknown[],
    ...infer R,
  ]
    ? SetArgsLiteral<S> extends true
      ? DNFArgsLiteral<R>
      : false
    : true;
  type SetArgsLiteral<S> = S extends readonly [infer H, ...infer R]
    ? H extends { args: infer A }
      ? LiteralArgs<A> extends true
        ? SetArgsLiteral<R>
        : false
      : false
    : true;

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

  /** Any entry of a list (an access chain, or one DNF and-set) is an opaque
   * scope call. Entries without the field read as transparent. */
  export type AnyOpaque<Entries> = Entries extends readonly [
    infer H,
    ...infer R,
  ]
    ? H extends { opaque: true }
      ? true
      : AnyOpaque<R>
    : false;

  /** Any call anywhere in an expression is opaque — propagates opacity out
   * of surfaces that take scope expressions as filters (`some`/`none`). */
  export type ExprOpaque<E> = DNFAnyOpaque<DNF<E>>;
  type DNFAnyOpaque<D> = D extends readonly [infer S, ...infer R]
    ? AnyOpaque<S> extends true
      ? true
      : DNFAnyOpaque<R>
    : false;

  /** The EXACT arm of record-branch serving (runtime: resolveServed's
   * identity path): the branch's DNF is a SINGLE and-set equal to the chain
   * as a set (names + literal args, order-free). Opacity is irrelevant here
   * — identity serving never evaluates a body. An OR-loaded branch has no
   * exact arm: its rows are the union, so any narrower access must filter. */
  export type ExactServed<D, Chain extends readonly unknown[]> =
    D extends readonly [infer S extends readonly unknown[]]
      ? AndSetIn<S, Chain> extends true
        ? AndSetIn<Chain, S>
        : false
      : false;

  /** EXACT set identity between a stored scope expression and an access
   * chain — the aggregate-preload serving rule (subset matching is unsound
   * there: an aggregate is one value over one row set, not rows that can be
   * re-filtered). `null` (unscoped) matches only the empty chain; an
   * expression matches when its DNF is a SINGLE and-set equal to the chain
   * as a set (names + literal args, order-free). An OR expression never
   * matches — chains are AND-only, so such a branch has no access path
   * (the runtime refuses it at resolve). */
  export type ChainMatches<E, Chain extends readonly unknown[]> = [E] extends [
    null,
  ]
    ? Chain extends readonly []
      ? true
      : false
    : DNF<E> extends readonly [infer S extends readonly unknown[]]
      ? AndSetIn<S, Chain> extends true
        ? AndSetIn<Chain, S>
        : false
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

  // Scope args are JSON-ish data by construction (the IR constraint).
  // Equality goes through a stable serializer rather than JSON.stringify:
  // JSON drops undefined-valued keys and renders undefined array elements as
  // null, which equated semantically different args (and could collide the
  // serving memo keys).
  const stable = (value: unknown): string => {
    if (value === undefined) return "undefined";
    if (value === null) return "null";
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (typeof value === "object")
      return `{${Object.keys(value)
        .sort()
        .map((k) => `${JSON.stringify(k)}:${stable((value as any)[k])}`)
        .join(",")}}`;
    return typeof value === "string" ? JSON.stringify(value) : String(value);
  };

  const argsEqual = (a: readonly unknown[], b: readonly unknown[]) =>
    stable(a) === stable(b);

  /** Structural equality of two scope expressions (names + args, stable
   * serialization) — merge dedupes identical branches with this, so diamond
   * composition (the same spec folded in twice) stays a single branch. */
  export const exprEqual = (a: unknown, b: unknown): boolean =>
    stable(toScopeExpr(a)) === stable(toScopeExpr(b));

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
    chain.map((e) => `${JSON.stringify(e.name)}(${stable(e.args)})`).join(".");

  /** Order-insensitive identity of one AND-set (sorted, deduped) — the
   * runtime twin of `ChainMatches`: a stored aggregate's scope set and an
   * access chain serve each other exactly when their `setKey`s are equal. */
  export const setKey = (entries: readonly RuntimeEntry[]): string =>
    [
      ...new Set(entries.map((e) => `${JSON.stringify(e.name)}(${stable(e.args)})`)),
    ]
      .sort()
      .join("&");
}

export default Scope;
