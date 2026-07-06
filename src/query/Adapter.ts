import type Matcher from "./Matcher.js";
import type Query from "./Query.js";

// The execution boundary. The library builds IR; an adapter runs it — kysely,
// an HTTP endpoint (the IR is JSON, so it just POSTs it), a live PGlite
// store, or a wrapper around another ORM. Transactions and multi-tenancy both
// reduce to "everything is an adapter": a tenant is an adapter instance the
// app constructs; a transaction is a scoped adapter handed out by
// `transaction`.
interface Adapter {
  /**
   * Runs a select and returns raw rows keyed by database column name.
   * Include trees come back nested: each row carries its loaded associations
   * under the IncludeNode's `key` (an array for hasMany, a row or null for
   * hasOne/belongsTo).
   */
  select(query: Query.Select): Promise<readonly Adapter.Row[]>;
  count(query: Query.Select): Promise<number>;
  /** Returns the number of affected rows. */
  update(query: Query.Update): Promise<number>;
  /** Returns the number of affected rows. */
  delete(query: Query.Delete): Promise<number>;
  /** Live queries (ElectricSQL/PGlite). Optional capability. */
  subscribe?(
    query: Query.Select,
    onRows: (rows: readonly Adapter.Row[]) => void,
  ): () => void;
  /** Transactions. Optional capability; `tx` is the same interface, scoped. */
  transaction?<T>(fn: (tx: Adapter) => Promise<T>): Promise<T>;
  /**
   * Optional matcher overrides so in-memory evaluation matches this
   * database's semantics (e.g. case-insensitive `like`).
   */
  matcher?: Matcher.Extension;
  /**
   * Capability flags. `subqueryConditions`: this adapter accepts conditions
   * carrying a `subquery` operand (Query.Subquery — the semi-join form) —
   * SQL adapters compile them inline; a forwarding adapter (HTTP) that
   * POSTs IR to a capable server declares it too. WITHOUT the flag the ORM
   * never sends subquery IR to this adapter: each subquery is lowered
   * client-side — the inner select runs as its own round trip and the
   * projected values are spliced in as a literal `in` list — so queries run
   * everywhere; the flag only picks the plan.
   */
  capabilities?: { readonly subqueryConditions?: boolean };
  /**
   * Native composition (optional capability): the adapter's own query-builder
   * surface anchored at one table — what `Model.query` and `relation.query`
   * surface. With `conditions` (a relation's accumulated WHERE), the anchor
   * comes back pre-filtered and statement kinds a row filter cannot apply to
   * (insert) are omitted. The shape is entirely the adapter's (the kysely
   * adapter returns select/insert/update/delete builders); declare its
   * per-table type map on the phantom `Adapter.queryTypes` key so
   * `Adapter.QueryOf` / `RelationQuery` can project it.
   */
  query?(table: string, conditions?: readonly Query.Condition[]): unknown;
  /**
   * Composed predicates (optional capability): compile a relation's
   * accumulated WHERE into a filter value for the adapter's native query
   * builders — what `adapter.filter(relation)`, `relation.filter`, and
   * `relation.filterAs(alias)` surface. Pure: nothing executes. With
   * `alias`, conditions are qualified by the name the query binds the table
   * under (self-joins, aliased joins, CTEs) instead of the table itself.
   * Declare the produced types on the `queryTypes` entry (`filter`,
   * `filterAs`, plus `row` for the column seam check) so `RelationFilter` /
   * `RelationFilterAs` can project them.
   */
  filter?(relation: unknown, alias?: string): unknown;
}

namespace Adapter {
  export type Row = { readonly [key: string]: unknown };

  /** Phantom key an adapter declares its per-table native query map under:
   * `declare readonly [Adapter.queryTypes]?: { [T in tables]: { model: ...;
   * relation: ... } }` — `model` is the whole-table anchor (`Model.query`),
   * `relation` the condition-scoped one (`relation.query`). Purely
   * type-level on adapters (a `declare` field), but a real symbol so
   * third-party adapters can reference it without ambient tricks. */
  export const queryTypes = Symbol("orm.adapter.queryTypes");

  /** The registered adapter's `queryTypes` entry for one table (a conditional
   * over the adapter's GENERIC `query` method cannot work: conditional
   * inference does not instantiate generic signatures — probed). Resolves to
   * an explanatory error type when no adapter type is registered, or the
   * adapter declares no native surface. (The bare `Adapter` interface takes
   * the FALSE branch here — the weak-type rule rejects matching a type with
   * no overlapping members against an all-optional pattern — so unregistered
   * lands on NoSurface, probed.) */
  type NoSurface<A> = {
    "no native query surface is typed — register your concrete adapter type in the Registry (declare module \"@repo/orm\" { interface Registry { adapter: ... } })": A;
  };
  export type QueryEntry<A, T extends string> = A extends {
    readonly [queryTypes]?: infer M;
  }
    ? M extends object
      ? T extends keyof M
        ? M[T]
        : {
            "the registered adapter declares no native query surface for this table": T;
          }
      : NoSurface<A>
    : NoSurface<A>;

  /** The whole-table native anchor (`Model.query`); error types pass through. */
  export type QueryOf<A, T extends string> = QueryEntry<A, T> extends {
    readonly model: infer Q;
  }
    ? Q
    : QueryEntry<A, T>;
}

export default Adapter;
