import CustomCondition from "../query/CustomCondition.js";
import { composite as composite_, native as native_ } from "./Relation.js";
import type * as Relation_ from "./Relation.js";

/**
 * Condition authoring beyond the portable criteria grammar — its own public
 * namespace, like `Column`, `Association`, and `Preload` (used directly,
 * never forwarded through `Model`). The portable forms need no vocabulary
 * of their own — criteria objects and `Model.or`/`Model.and` compose them —
 * so what lives here are the doors OUT of that grammar: `custom` (named,
 * package-distributable conditions with per-adapter compilers) and `native`
 * (an anonymous predicate forwarded to the registered adapter) — see
 * docs/implemented/native-escape-hatch.md.
 */
namespace Condition {
  // The re-export carries an explicit `typeof` annotation so declaration
  // emit names the alias instead of expanding types that reach
  // non-exported internals (same rule as Model.ts).

  /** A forwarded native predicate — a condition written against the
   * REGISTERED adapter's own query builder, riding inside an otherwise
   * portable query: `q.where(Condition.native("payment_methods", (eb, sql)
   * => ...))`. Raw SQL enters through the adapter's surface (the kysely
   * adapter passes its `sql` template tag), never as a core IR kind — so it
   * exists exactly when the adapter provides it. Opaque and non-portable by
   * design; see Relation.native. */
  export const native: typeof native_ = native_;

  /** What `Condition.native` returns: a WhereExpr carrying the table it was
   * written against as a covariant phantom, checked against the relation's
   * table at `where`. (Same rule as `Condition.custom` → `Condition.Custom`:
   * `Condition.x` constructs a `Condition.X`.) */
  export type Native<T extends string> = Relation_.NativeWhereExpr<T>;

  /** Row-value comparison: `Condition.composite(r.publishedAt, r.id).lt([at,
   * id])`, SQL's `(a, b) < ($1, $2)`, for keyset pagination and tuple
   * ordering. Components are any ref `order` accepts: own columns, derived
   * refs, association scalars, declaration-ordered columns, sort-keyed json
   * columns; values are decoded values per position; `in` takes rows.
   * Gated by the `compositeComparisons` capability; cured on an adapter
   * without it by @pretty-good/orm/plugins/lower-composite-comparisons. */
  export const composite: typeof composite_ = composite_;
  export type Composite<Refs extends readonly unknown[]> = Relation_.Composite<Refs>;

  /**
   * Declare a CUSTOM condition — a named, portable, package-distributable
   * predicate; the graduation path for any escape hatch used twice:
   *
   *     export const withinRadius = Condition.custom("geo.withinRadius")<{
   *       lat: number; lng: number; km: number;
   *     }>({
   *       matches: (row, { lat, lng, km }) =>
   *         haversine(row.lat, row.lng, lat, lng) <= km,
   *     });
   *
   *     Store.where(withinRadius({ lat: 37.7, lng: -122.4, km: 5 }))
   *
   * This is the dialect-INDEPENDENT half: the wire name (package-prefixed
   * by convention — collisions are refused where two different definitions
   * meet), the args type, and optional in-memory semantics. `matches`
   * travels WITH the definition — the matcher follows it with no
   * registration step, so derived preload serving just works; without it
   * the condition is opaque (derived serving degrades to a lazy query;
   * exact-identity serving is unaffected) — and STATICALLY so: the
   * declaration's shape decides it, so a `matches`-less definition returns
   * opaque-branded expressions (`Custom<Args, true>`) and scopes using them
   * type their derived chains as lazy. Its `row` is in DB space
   * (snake_case columns, decoded values), the same seam the compilers live
   * on; three-valued: `undefined` = SQL UNKNOWN.
   *
   * The dialect-BOUND half — the compiler — mounts on the adapter as a
   * PLUGIN carrying bindings: `new KyselyAdapter(db, { plugins: [{ name:
   * "geo", conditions: [KyselyAdapter.Condition.custom(withinRadius,
   * (args) => ...)] }] })` — a condition package's adapter subpath exports
   * exactly such a plugin. An adapter without a mounted binding refuses the
   * condition loudly. On the wire the condition is plain JSON —
   * `{ custom: name, args }` — with the definition riding in-process under
   * a JSON-invisible symbol.
   */
  export function custom<N extends string>(name: N) {
    if (name === "")
      throw new Error(
        `Condition.custom needs a wire name — package-prefixed by ` +
          `convention, e.g. "geo.withinRadius".`,
      );
    // Overloads, not a conditional over an inferred definition type: the
    // documented call supplies Args explicitly (`custom("x")<Args>({...})`),
    // and explicit type arguments turn off inference for the rest — a
    // second inferred parameter would silently take its default.
    function declare<Args extends object = Record<string, never>>(definition: {
      readonly matches: CustomCondition.Evaluator<Args>;
      /** The arg keys holding a database column name of the condition's
       * own table, qualified by adapters under joins and aliases. */
      readonly columns?: readonly (keyof Args & string)[];
    }): Custom<Args>;
    function declare<Args extends object = Record<string, never>>(
      definition?: {
        readonly matches?: undefined;
        readonly columns?: readonly (keyof Args & string)[];
      },
    ): Custom<Args, true>;
    function declare<Args extends object>(definition?: {
      readonly matches?: CustomCondition.Evaluator<Args>;
      readonly columns?: readonly (keyof Args & string)[];
    }): unknown {
      const shared: CustomCondition.Definition<Args> = {
        name,
        ...(definition?.matches ? { matches: definition.matches } : {}),
        ...(definition?.columns ? { columns: definition.columns } : {}),
      };
      const construct = (args: Args) =>
        ({
          custom: name,
          args,
          [CustomCondition.ref]: shared,
        }) as unknown as Relation_.CustomWhereExpr;
      return Object.assign(construct, {
        [CustomCondition.ref]: shared,
      });
    }
    return declare;
  }

  /** What `Condition.custom` returns: the typed constructor — calling it
   * with args yields a WhereExpr usable anywhere one goes (`where`, scope
   * bodies, `Model.or`/`and`/`not`). It carries its definition (the
   * identity adapters bind against) under a JSON-invisible symbol. A
   * definition without `matches` constructs OPAQUE expressions (`Opaque` =
   * true, from the declaring overload): the matcher cannot evaluate them,
   * so scopes using them lose derived preload serving — statically. */
  export type Custom<Args, Opaque extends boolean = false> = {
    (args: Args): Opaque extends true
      ? Relation_.CustomWhereExpr & Relation_.OpaqueWhereExpr
      : Relation_.CustomWhereExpr;
  } & CustomCondition.Carrier<Args>;
}

export { Condition };
export default Condition;
