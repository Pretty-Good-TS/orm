// The query IR. Every value here must stay plain JSON-serializable data — no
// functions, no class references — or the HTTP adapter is impossible. ONE
// deliberate exception: the `native` condition kind carries a function and is
// explicitly non-portable (see its doc). Column names in the IR are database
// column names (snake_case), not model property names; the translation
// happens at IR-build time in model/.
namespace Query {
  /** The scope call a condition group came from — on every group a scope
   * call emits, symbol-keyed (JSON.stringify sheds it cleanly; the
   * in-process-annex discipline of CustomCondition.ref and nativeBrand).
   * Inert provenance locally; the forwarding edge swaps annexed groups
   * for by-name arms (forwarded-scopes.md). */
  export const scope: unique symbol = Symbol("orm.condition.scope");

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
   * alias-qualification (`filterAs`) never has to rewrite it, and a
   * client-side plan always exists — an adapter that can't compile one
   * inline mounts the lower-uncorrelated-subqueries plugin (`@repo/orm/plugins/lower-uncorrelated-subqueries`), which
   * executes the inner select as its own round trip and splices the
   * projected values as a literal `in` list.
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

  /**
   * A CORRELATED subquery — `EXISTS (SELECT … WHERE child.fk = outer.col
   * AND …)`. Unlike `Subquery`, its conditions may reference enclosing
   * scopes via `outerColumn`/`outerTable`, so it cannot be lowered
   * client-side (its truth varies per outer row): adapters execute it
   * natively (SQL `EXISTS`) or evaluate it in memory through the matcher's
   * `tables` hook. There is no `select`/projection — existence is the value.
   *
   * `outerTable` on each outer-referencing condition names the enclosing
   * scope by TABLE NAME (nested exists nodes may reference different
   * levels); a table that appears again inside the chain would shadow the
   * reference in SQL, so the builder refuses that shape (the IR carries no
   * aliases). Filter composition (`filterAs`) rewrites `outerTable` when
   * the outer query binds the table under an alias.
   */
  export type Exists = {
    /** Model whose table is probed (decode/validation across HTTP). */
    readonly model: string;
    readonly table: string;
    readonly conditions: readonly Condition[];
  };

  /**
   * A SCALAR subquery — one value computed per outer row by walking an
   * association path (joins.md / scalar.md): an aggregate over a plural
   * association (`(SELECT count(*) FROM things WHERE things.some_model_id
   * = some_models.id)`) or a singular path's column (`(SELECT name FROM
   * owners WHERE EXISTS (...))`). Shaped like `Exists` plus a projection;
   * correlated BY CONSTRUCTION — the routing predicate is always an
   * `outerColumn`/`outerTable` condition, and through/path hops chain one
   * `exists` per level inside `conditions` (never `Subquery`, whose
   * contract forbids outer refs). Because the aggregate runs over TARGET
   * rows reached through `exists`, nothing multiplies: a through count is
   * distinct-by-id by construction, so there is no `distinct` field.
   *
   * Its value varies per outer row, so there is no client-side lowering —
   * the `scalarSubqueries` capability GATES (like `exists`). NULL
   * semantics are SQL's in every executor: empty set → `count` 0, other
   * aggregates NULL; missing singular row → NULL; >1 rows under a
   * `column` select is a loud ERROR everywhere (hasOne discipline), never
   * an arbitrary pick; comparisons touching a NULL scalar are UNKNOWN.
   */
  export type Scalar = {
    /** Model whose table is aggregated/read (decode across HTTP: min/max
     * and singular columns decode through this model's column codec). */
    readonly model: string;
    readonly table: string;
    readonly select:
      | { readonly column: string } // singular paths only
      | { readonly agg: "count" } // count(*)
      | {
          readonly agg: "max" | "min" | "sum" | "avg";
          readonly column: string;
        };
    readonly conditions: readonly Condition[];
  };

  export type Condition =
    | { readonly column: string; readonly op: Op; readonly value: unknown }
    | { readonly column: string; readonly op: "in"; readonly subquery: Subquery }
    | {
        /** Column-vs-column against an ENCLOSING scope (only valid inside
         * an `exists`): `column <op> outerTable.outerColumn`. Comparisons
         * touching a NULL datum are SQL UNKNOWN — `isNull` is the IR's only
         * IS NULL form; no executor rewrites an eq-null. */
        readonly column: string;
        readonly op: Op;
        readonly outerColumn: string;
        readonly outerTable: string;
      }
    | { readonly exists: Exists }
    | {
        /** A forwarded NATIVE predicate (`Condition.native`) — the one deliberate
         * break with the plain-JSON rule: `native` is a FUNCTION for a
         * specific adapter's own query builder (the kysely adapter calls it
         * with an expression builder and its `sql` tag). Explicitly
         * NON-PORTABLE: nothing else can execute it — not the matcher, not a
         * lowering plan, not a serializing adapter — so the
         * `nativeConditions` capability GATES it (Lower refuses up front)
         * and the matcher reports it unsupported (derived preload serving
         * degrades to a lazy query). `table` names the scope the predicate
         * was written against; the builder validates it against the table
         * the condition actually filters (subquery/exists conditions switch
         * scope to their own table). */
        readonly native: unknown;
        readonly table: string;
      }
    | {
        /** A CUSTOM condition (`Condition.custom` — a named, portable,
         * app/package-defined predicate). The enumerable shape is plain
         * JSON: `custom` is the definition's package-prefixed wire name and
         * `args` its authored arguments (opaque to core — no codec touches
         * them). In-process the value ALSO carries a symbol-keyed reference
         * to its definition (CustomCondition.ref, invisible to
         * JSON.stringify): the matcher follows it to `matches` with no
         * registration step, and adapters look bindings up identity-first,
         * falling back to the wire name only for conditions rehydrated from
         * JSON. An adapter without a mounted binding refuses the name
         * loudly; a matcher without `matches` (or a configured override)
         * reports it unsupported, so derived preload serving degrades to a
         * lazy query. */
        readonly custom: string;
        readonly args: unknown;
      }
    | {
        /** Scalar-vs-value: `(SELECT count(*) …) >= 3`. No `column` — the
         * scalar IS the left side. */
        readonly scalar: Scalar;
        readonly op: Op;
        readonly value: unknown;
      }
    | {
        /** Scalar-vs-outer-column, one level out: `(SELECT sum(value) …) >
         * some_models.threshold`. `outerTable` follows `filterAs` aliasing
         * like every outer ref. */
        readonly scalar: Scalar;
        readonly op: Op;
        readonly outerColumn: string;
        readonly outerTable: string;
      }
    | {
        /** A scope call by name — resolved by the receiving side against
         * ITS definitions (the lower-scopes plugin). Produced only at a
         * forwarding edge (the forward-scopes plugin); plain JSON; no
         * annex. `model` names the class whose scope this is —
         * self-contained like `native`'s `table`, because arms nest inside
         * exists/subquery conditions where the statement's model is no
         * longer the context. Wire-only: an executor that meets one throws
         * its own execute-or-throw (a misconfigured backend). */
        readonly scope: {
          readonly name: string;
          readonly args: readonly unknown[];
        };
        readonly model: string;
      }
    | { readonly or: readonly Condition[] }
    | {
        readonly and: readonly Condition[];
        /** Present on groups a scope call built, absent after a wire hop
         * or a rebuild. TYPED here so consumers read it cast-free;
         * optional because provenance is never load-bearing — the
         * enumerable group is the scope's complete meaning. */
        readonly [scope]?: {
          readonly name: string;
          readonly args: readonly unknown[];
          readonly model: string;
        };
      }
    | { readonly not: Condition };

  export type OrderEntry =
    | {
        readonly column: string;
        readonly direction: "asc" | "desc";
      }
    | {
        /** Order by an association scalar. NULL placement is the dialect's
         * default until a NULLS FIRST/LAST flag exists (joins.md). */
        readonly scalar: Scalar;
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
        /** Association member name on the parent model (diagnostics; adapters
         * key the value by `alias`). */
        readonly key: string;
        /** An aggregate preload (aggregate-preloads.md): one VALUE computed
         * per parent row — the `scalar` correlated to `parentTable`, exactly
         * the node a `where`-side association aggregate builds. Adapters
         * batch it per level (`SELECT id, (scalar) AS alias FROM parentTable
         * WHERE id IN (…)`) or evaluate the scalar per row (the matcher's
         * `scalar`), and attach the raw value under `alias` on each parent
         * row. No children, no conditions of its own — the filter rides
         * inside the scalar. Gates on `scalarSubqueries` like every scalar
         * position. */
        readonly kind: "aggregate";
        /** Row key the computed value comes back under on the PARENT's rows
         * (derived from agg/column/scope, collision-free with column names). */
        readonly alias: string;
        /** The table the scalar's outer references name — the batch anchor. */
        readonly parentTable: string;
        readonly scalar: Scalar;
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
    /**
     * Projection — the value world (projection.md): plain typed rows instead
     * of records. Presence implies `includes: []` and no materialization;
     * rows come back under synthesized indexed aliases (`$p:<index>`,
     * positional — an alias is a SQL identifier and Postgres silently
     * truncates identifiers at 63 bytes, so caller keys never become one).
     * Entries are an ordered ARRAY because the index IS the alias: a keyed
     * record cannot carry it faithfully — JS canonicalizes integer-like
     * string keys ahead of insertion order, so a caller key like `"0"`
     * would reorder across a JSON wire hop and desynchronize positional
     * aliasing. Scalar entries gate on `scalarSubqueries` like every scalar
     * position. An adapter that cannot project natively mounts the
     * lower-projection plugin (`@repo/orm/plugins/lower-projection`); one with
     * neither must THROW on the field (the Adapter IR contract), never
     * return unprojected rows. `distinct` is SQL DISTINCT over the
     * projected tuples (NULLs equal; jsonb semantic equality).
     */
    readonly projection?: {
      readonly entries: readonly {
        /** Caller's TS key — decode-side only, never a SQL identifier.
         * Empty for `pluck` (one entry, no user-facing key). */
        readonly key: string;
        readonly value:
          | { readonly column: string }
          | { readonly scalar: Scalar };
      }[];
      readonly distinct?: boolean;
    };
  };

  /** One aggregate value to compute per group: `count` without a column is
   * `COUNT(*)`; with one, the column-counting form (non-NULL values). NULL
   * data never contributes to any aggregate, in every executor. */
  export type GroupAggregate = {
    readonly agg: "count" | "sum" | "avg" | "min" | "max";
    readonly column?: string;
  };

  /** A HAVING entry: an aggregate compared to a literal value. Entries AND
   * together; NULL aggregate values compare UNKNOWN (SQL semantics), so a
   * group whose `sum` is null fails every comparison. */
  export type GroupHaving = GroupAggregate & {
    readonly op: Op;
    readonly value: unknown;
  };

  /**
   * The aggregation statement (aggregation.md): one result row per group —
   * key columns by NAME plus aggregate values by ALIAS, flat. `conditions`
   * is the relation's accumulated WHERE (scopes compose before grouping).
   * `keys` is an ordered list of own COLUMN NAMES; the caller's pick shape
   * (bare/tuple/object) is a client-side reshape concern that never reaches
   * the IR, so there are no key aliases — which is why an aggregate alias
   * colliding with a key column is refused at build time. NULL keys group
   * together (SQL GROUP BY semantics).
   *
   * `keys: []` is the whole-relation form: exactly ONE row comes back,
   * empty input included (`count` 0, every other aggregate null).
   */
  export type Group = {
    readonly type: "group";
    readonly model: string;
    readonly table: string;
    readonly conditions: readonly Condition[];
    readonly keys: readonly string[];
    readonly aggregates: { readonly [alias: string]: GroupAggregate };
    readonly having: readonly GroupHaving[];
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
