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
}

namespace Adapter {
  export type Row = { readonly [key: string]: unknown };
}

export default Adapter;
