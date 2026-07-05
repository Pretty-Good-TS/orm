// The query IR. Every value here must stay plain JSON-serializable data — no
// functions, no class references — or the HTTP adapter is impossible. Column
// names in the IR are database column names (snake_case), not model property
// names; the translation happens at IR-build time in model/.
namespace Query {
  export type Op =
    | "eq"
    | "neq"
    | "gt"
    | "gte"
    | "lt"
    | "lte"
    | "in"
    | "like"
    | "isNull";

  export type Condition =
    | { readonly column: string; readonly op: Op; readonly value: unknown }
    | { readonly or: readonly Condition[] }
    | { readonly and: readonly Condition[] }
    | { readonly not: Condition };

  export type OrderEntry = {
    readonly column: string;
    readonly direction: "asc" | "desc";
  };

  // Scope expressions serialize by name + args; they are the library's
  // subset-identity key for preload serving. Adapters may ignore `scope` on
  // an IncludeNode — the equivalent row filter is always present in
  // `conditions`.
  export type ScopeExpr =
    | { readonly name: string; readonly args: readonly unknown[] }
    | { readonly or: readonly ScopeExpr[] }
    | { readonly and: readonly ScopeExpr[] };

  export type IncludeNode = {
    /** Association member name on the parent model. */
    readonly key: string;
    readonly kind: "hasMany" | "hasOne" | "belongsTo";
    /** Target model name (for decoding on the far side of an HTTP adapter). */
    readonly model: string;
    readonly table: string;
    /**
     * For hasMany/hasOne: the foreign-key column on the target table.
     * For belongsTo: the foreign-key column on the parent table.
     */
    readonly foreignKey: string;
    // Order/limit/offset are deliberately absent: ordering is not a preload
    // concept (no order guarantee; consumers sort in memory) and per-parent
    // limits would need window functions.
    readonly scope: ScopeExpr | null;
    readonly conditions: readonly Condition[];
    readonly children: readonly IncludeNode[];
  };

  export type Select = {
    readonly type: "select";
    /** Model name, e.g. "User". */
    readonly model: string;
    readonly table: string;
    readonly conditions: readonly Condition[];
    readonly order: readonly OrderEntry[];
    readonly limit?: number;
    readonly offset?: number;
    readonly includes: readonly IncludeNode[];
  };

  export type Update = {
    readonly type: "update";
    readonly model: string;
    readonly table: string;
    readonly conditions: readonly Condition[];
    /** Keyed by database column name. */
    readonly changes: { readonly [column: string]: unknown };
  };

  export type Delete = {
    readonly type: "delete";
    readonly model: string;
    readonly table: string;
    readonly conditions: readonly Condition[];
  };
}

export default Query;
