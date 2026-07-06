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

  /**
   * A single-column, UNCORRELATED subquery — the semi-join operand that
   * association filters (`some`/`none`) and through loads compile to:
   * `users.id IN (SELECT user_id FROM payment_methods WHERE ...)`.
   *
   * Uncorrelated on purpose: nothing inside references the outer table, so
   * alias-qualification (`filterAs`) never has to rewrite it, and an adapter
   * without the `subqueryConditions` capability never sees one — the ORM
   * lowers it client-side (executes the inner select, splices the projected
   * values as a literal `in` list).
   *
   * The projection excludes NULLs, in all three executors (SQL adapters add
   * `select IS NOT NULL`, the matcher and the lowering filter): a null
   * foreign key means "no reference", never a joinable value, and raw SQL
   * `NOT IN (… NULL …)` would otherwise select nothing — the classic
   * footgun, and a plan-dependent divergence.
   */
  export type Subquery = {
    /** Model whose table is selected (decode/validation across HTTP). */
    readonly model: string;
    readonly table: string;
    /** The one projected column; its non-null values feed the outer `in`. */
    readonly select: string;
    /** Ordinary conditions — nesting another subquery works (through hops). */
    readonly conditions: readonly Condition[];
  };

  export type Condition =
    | { readonly column: string; readonly op: Op; readonly value: unknown }
    | { readonly column: string; readonly op: "in"; readonly subquery: Subquery }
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

  /**
   * How a polymorphic reference is stored on the referring table. Three
   * layouts: a `<member>_type`/`<member>_id` column pair (the default), a
   * single delimited string (`"User:1"`, split on the FIRST delimiter), or a
   * single JSON object (`{"type": "User", "id": 1}` — id keeps its JSON
   * type). The `type` value is always the target's model name.
   */
  export type PolymorphicRef =
    | {
        readonly layout: "columns";
        readonly typeColumn: string;
        readonly idColumn: string;
      }
    | {
        readonly layout: "delimited";
        readonly column: string;
        readonly delimiter: string;
      }
    | { readonly layout: "json"; readonly column: string };

  export type IncludeNode =
    | {
        /** Association member name on the parent model. */
        readonly key: string;
        readonly kind: "hasMany" | "hasOne" | "belongsTo";
        /** Target model name (for decoding on the far side of an HTTP adapter). */
        readonly model: string;
        readonly table: string;
        /**
         * For hasMany/hasOne: the foreign-key column on the target table.
         * For belongsTo: the foreign-key column on the parent table.
         * With `via` (a has-side association riding through a single-column
         * polymorphic member): the ref column on the target table — join
         * values are whole refs, not raw ids.
         */
        readonly foreignKey: string;
        // Order/limit/offset are deliberately absent: ordering is not a preload
        // concept (no order guarantee; consumers sort in memory) and per-parent
        // limits would need window functions.
        readonly scope: ScopeExpr | null;
        readonly conditions: readonly Condition[];
        readonly children: readonly IncludeNode[];
        /** Present when this hasMany/hasOne rides through a SINGLE-COLUMN
         * polymorphic member on the target: adapters batch by computing
         * `type`+parent-id refs instead of raw id equality. (The two-column
         * layout needs no `via` — its type filter is an ordinary condition
         * and `foreignKey` is a plain id column.) */
        readonly via?: {
          readonly ref: Extract<PolymorphicRef, { column: string }>;
          /** The owner's type value (its model name). */
          readonly type: string;
        };
      }
    | {
        readonly key: string;
        /** A polymorphic belongsTo: the parent row names its target, so the
         * branch fans out per declared target. No scope/conditions/children
         * — a scope belongs to exactly one model. */
        readonly kind: "polymorphicBelongsTo";
        /** Where the (type, id) reference lives on the PARENT table. */
        readonly ref: PolymorphicRef;
        readonly targets: readonly {
          /** The type value selecting this branch. */
          readonly type: string;
          readonly model: string;
          readonly table: string;
          /** The target's id column type — delimited refs carry ids as text,
           * and adapters must restore the native type before comparing. */
          readonly idKind: "number" | "string";
        }[];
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
