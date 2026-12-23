// The query IR. Every value here must stay plain JSON-serializable data — no
// functions, no class references — or the HTTP adapter is impossible. ONE
// deliberate exception: the `native` condition kind carries a function and is
// explicitly non-portable (see its doc). Column names in the IR are database
// column names (snake_case), not model property names; the translation
// happens at IR-build time in model/.
import type Column from "../model/Column.js";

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

  /** One unary derivation over an operand (derived-values.md): `name` is
   * the definition's wire identity, `args` its authored arguments (plain
   * JSON, opaque to core), `kind` the kind this node yields, computed by
   * the builder from the definition and carried on the wire so a consumer
   * without the definition still knows the node's type (an array's
   * `element` kind beside it). In process the
   * node ALSO carries its definition under `Derived.ref` (symbol-keyed,
   * invisible to JSON.stringify), the CustomCondition.ref discipline. */
  export type Derived<O> = {
    readonly of: O;
    readonly name: string;
    readonly args: unknown;
  } & Column.Kinded;

  /** A value position: one leaf under zero or more derivations. Every node
   * has exactly one child, so the tree is a chain, never an expression:
   * `col * 2` is expressible, `col_a * col_b` is not, by the type. */
  export type Operand<Leaf> =
    | Leaf
    | { readonly derived: Derived<Operand<Leaf>> };

  /** Inside a subquery: a column of the subquery's own table. No scalar
   * leaf, so a subquery cannot nest another one by construction (the
   * correlated machinery reaches one level). */
  export type LocalOperand = Operand<{ readonly column: string }>;

  /** At statement level: a subquery is one more leaf. */
  export type StatementOperand = Operand<
    { readonly column: string } | { readonly scalar: Scalar }
  >;

  /**
   * A single-column, UNCORRELATED subquery — the semi-join operand that
   * association filters (`some`/`none`) and through loads compile to:
   * `users.id IN (SELECT user_id FROM payment_methods WHERE ...)`.
   *
   * Uncorrelated on purpose: nothing inside references the outer table, so
   * alias-qualification (`filterAs`) never has to rewrite it, and a
   * client-side plan always exists — an adapter that can't compile one
   * inline mounts the lower-uncorrelated-subqueries plugin (`@pretty-good/orm/plugins/lower-uncorrelated-subqueries`), which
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
    /** Present when the scalar reads the FIRST row under `order` among
     * the rows that pass `conditions` (`ORDER BY … LIMIT 1`): a path
     * through a hasOne whose target is an ordered relation
     * (has-one-relation-target.md). More than one row is then normal, not
     * the loud error above; no row is still NULL. Only beside a singular
     * `select`, never an aggregate. Gates on `firstRowSubqueries`. */
    readonly first?: { readonly order: readonly OrderEntry<LocalOperand>[] };
    readonly select:
      | { readonly operand: LocalOperand } // singular paths only
      | ScalarAggregate;
    readonly conditions: readonly Condition[];
  };

  /** An aggregate over the rows of a scalar's own statement. */
  export type ScalarAggregate =
    | { readonly agg: "count"; readonly kind?: Aggregate.Kind } // count(*)
    | {
        readonly agg: "max" | "min" | "sum" | "avg";
        readonly operand: LocalOperand;
        /** The declared result kind (Aggregate.kindOf); adapters cast
         * count, sum, and avg to it. */
        readonly kind?: Aggregate.Kind;
      }
    | PluckAggregate;

  export type Condition =
    | { readonly operand: StatementOperand; readonly op: Op; readonly value: unknown }
    | { readonly operand: StatementOperand; readonly op: "in"; readonly subquery: Subquery }
    | {
        /** Operand-vs-column against an ENCLOSING scope: `operand <op>
         * outerTable.outerColumn`. With a column leaf this is only valid
         * inside an `exists` (the outer scope is one level out); with a
         * scalar leaf the outer column is the scope the scalar SITS in
         * (the builder's own table) or one level out. Comparisons touching
         * a NULL datum are SQL UNKNOWN; `isNull` is the IR's only IS NULL
         * form; no executor rewrites an eq-null. */
        readonly operand: StatementOperand;
        readonly op: Op;
        readonly outerColumn: string;
        readonly outerTable: string;
      }
    | {
        /** An ENCLOSING scope's operand compared with a literal:
         * `outer.table's operand <op> value`, valid wherever an
         * `outerColumn` reference is. Core builds it for one thing, the
         * type column of a narrowed polymorphic member inside a scalar
         * (`b.template.is(BookableTemplate).name`,
         * polymorphic-narrowing.md): the subquery reads the target's
         * table, and the column that says the row names this target is on
         * the row outside it. A NULL datum compares UNKNOWN, as in every
         * arm; `isNull` tests it. Its own key (not `outerColumn` with a
         * value), so every consumer that reads `operand` off an
         * `outerColumn` arm never meets it. */
        readonly outer: { readonly table: string; readonly operand: LocalOperand };
        readonly op: Exclude<Op, "in" | "like">;
        readonly value: unknown;
      }
    | {
        /** An operand of the subquery's own row compared with one of an
         * ENCLOSING scope's: `operand <op> outer.table's operand`, valid
         * wherever an `outerColumn` reference is. It says what
         * `outerColumn` cannot: the outer side may be a derivation. Core
         * builds it for a polymorphic member whose reference is one
         * column, where the target's id is parsed out of the enclosing
         * row's reference (`services.id = <id in reviews.subject_ref>`,
         * polymorphic-narrowing.md); the subquery's side stays a bare
         * column, so its index applies. NULL on either side is UNKNOWN. */
        readonly operand: LocalOperand;
        readonly op: Exclude<Op, "in" | "isNull" | "like">;
        readonly outer: { readonly table: string; readonly operand: LocalOperand };
      }
    | {
        /** Row-value comparison: `(a, b) <op> ($1, $2)`, every component an
         * orderable operand and the value a row of wire forms, one per
         * component. SQL's rules, which the matcher mirrors: the ordering
         * operators compare left to right and stop at the first pair that
         * is unequal or null (a null there is UNKNOWN, otherwise that pair
         * decides); `eq` is the AND of the pairs and `neq` its negation (one
         * non-null unequal pair decides them, a null pair otherwise leaves
         * UNKNOWN). Its own arm (not a field on the operand arm) so every
         * exhaustive consumer fails to compile until it handles it; walkers
         * over nested conditions reach its components through
         * `Condition.operands`, never by arm shape. */
        readonly composite: readonly StatementOperand[];
        readonly op: Exclude<Op, "in" | "isNull" | "like">;
        readonly value: readonly unknown[];
      }
    | {
        /** Row-value IN: a list of rows. A separate arm from the tuple
         * form so a row and a list of rows cannot be confused on the wire;
         * an empty list is emitted as the known-empty `in []` on the first
         * component instead. */
        readonly composite: readonly StatementOperand[];
        readonly op: "in";
        readonly value: readonly (readonly unknown[])[];
      }
    | {
        /** A boolean-valued operand used as a condition: the row passes
         * when it is true; NULL is UNKNOWN, as in SQL. An executor compiles
         * the operand bare, never `operand = true`, which an index on the
         * operand's column may not serve (array-columns.md "IR: the
         * `predicate` condition form"). */
        readonly predicate: StatementOperand;
      }
    | { readonly exists: Exists }
    | {
        /** Element existence: at least one element of the array `of` passes
         * every one of `conditions` (none listed: any element does). SQL's
         * `EXISTS` over the array's elements, so two-valued: an empty and a
         * NULL array have no element, and an element the conditions are
         * UNKNOWN for does not pass. `kind` is the element's kind. The
         * arm brings no table: its conditions read the element, or a column
         * of the row the arm sits on. Gates on `arrayColumns`. */
        readonly element: {
          readonly of: StatementOperand;
          readonly kind: Column.ScalarKind;
          readonly conditions: readonly ElementCondition[];
        };
      }
    | {
        /** A forwarded NATIVE predicate (`Condition.native`) — the one deliberate
         * break with the plain-JSON rule: `native` is a FUNCTION for a
         * specific adapter's own query builder (the kysely adapter calls it
         * with an expression builder and its `sql` tag). Explicitly
         * NON-PORTABLE: nothing else can execute it — not the matcher, not a
         * lowering plan, not a serializing adapter — so the
         * `nativeConditions` capability GATES it (Execute refuses up front)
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

  /** An array element as an operand's leaf: the one column, `value`, of
   * the scope an `element` arm opens. */
  export type ElementOperand = Operand<{ readonly column: "value" }>;

  /** The closed language of an `element` arm's conditions: the element
   * compared to a literal or to a column of the row the arm sits on, and
   * their combinations. A type of its own because its columns are not that
   * row's: a walker over a statement's conditions never descends here
   * (`Condition.operands` answers `of` alone). Each one is also a
   * `Condition`, which an executor evaluates over the element's scope. */
  export type ElementCondition =
    | { readonly operand: ElementOperand; readonly op: Op; readonly value: unknown }
    | {
        readonly operand: ElementOperand;
        readonly op: Op;
        readonly outerColumn: string;
        readonly outerTable: string;
      }
    | { readonly or: readonly ElementCondition[] }
    | { readonly and: readonly ElementCondition[] }
    | { readonly not: ElementCondition };

  /** One ORDER BY entry over operands of leaf `O`: a statement's order
   * takes any statement operand; the order of a `first`
   * (has-one-relation-target.md) takes `LocalOperand`, a column of the
   * table it reads or a derivation over one, so it never nests a
   * subquery. In a `first` the builder writes `nulls` on every entry and
   * ends the list with the `id` column, so the first row is the same row
   * on every dialect and in memory. */
  export type OrderEntry<O = StatementOperand> = {
    readonly operand: O;
    readonly direction: "asc" | "desc";
    /** NULL placement. Absent means the declared dialect's default
     * (Postgres: last ascending, first descending; MySQL and SQLite the
     * opposite), which in-memory executors mirror (Adapter.nullsFirst). */
    readonly nulls?: "first" | "last";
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
        // Limit and offset are deliberately absent: a per-parent limit is
        // the first N rows per group (see `first` below for N = 1). The
        // node's order is `order`, below.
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
        /** Annotations computed on THIS node's fetch (the select over
         * `table` that loads these rows), each back under `$a:<index>` on
         * the child rows. Same contract as `Select.annotations`. */
        readonly annotations?: Annotations;
        /** The order of this node's rows for each parent, when the
         * member's target is an ordered relation: the ONE order field of a
         * record node.
         *
         * - On a `hasMany` node (ordered-has-many.md) it is the order of
         *   the array attached to each parent. The reference plan sends
         *   it as the child statement's `order` and groups the rows as
         *   they arrive. Gates on `orderedIncludes`: an adapter that
         *   nests an include tree itself and does not know the field
         *   would attach unordered arrays.
         * - On a `hasOne` node it is the order `first` takes the first
         *   row under, and is present exactly when `first` is. */
        readonly order?: readonly OrderEntry<LocalOperand>[];
        /** On a `hasOne` node whose target is an ordered relation
         * (has-one-relation-target.md): the node attaches, per parent, the
         * FIRST row under the node's `order` among the rows that pass
         * `conditions`, and only if that row also passes `filter` (a
         * scoped include of the member: the first row, if it is in the
         * scope). An object, empty when there is no filter, so the filter
         * has one home. The reference plan sends it, with the order, as
         * the child statement's `Select.first`. Gates on
         * `firstRowPerGroup`. */
        readonly first?: { readonly filter?: readonly Condition[] };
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
         * branch fans out per declared target. The node itself has no
         * scope, conditions or children (a scope belongs to exactly one
         * model); each target carries its own. */
        readonly kind: "polymorphicBelongsTo";
        /** Where the (type, id) reference lives on the PARENT table. */
        readonly ref: PolymorphicRef;
        readonly targets: readonly PolymorphicTarget[];
      };

  /** What an include node loads beside its own rows: which of them
   * (`conditions`, with `scope` as their serving identity), what is
   * attached to each (`children`) and what is computed on their fetch
   * (`annotations`). A record node is one; so is each target of a
   * polymorphic node that the query asks more of than its whole record. */
  export type IncludeBranch = {
    readonly scope: ScopeExpr | null;
    readonly conditions: readonly Condition[];
    readonly children: readonly IncludeNode[];
    readonly annotations?: Annotations;
    /** On a record node only: the first row per parent, whose `filter` is
     * a second list of conditions (`IncludeNode.conditionsOf`). */
    readonly first?: Extract<IncludeNode, { readonly table: string }>["first"];
  };

  /** The branch of one target of a polymorphic node: it never has a
   * `first`, which belongs to a record node. */
  export type TargetBranch = IncludeBranch & { readonly first?: never };

  /** One declared target of a polymorphic node. With the `IncludeBranch`
   * fields (all of them, or none) the rows of THIS target are filtered
   * and carry children and annotations, as a belongsTo node to the target
   * would have them; without, they load whole. Core writes the fields only
   * for a target the query says something about, and an adapter must
   * declare `polymorphicTargetIncludes` to be handed them: ignoring them
   * would return rows the query filtered out. */
  export type PolymorphicTarget = {
    /** The type value selecting this branch. */
    readonly type: string;
    readonly model: string;
    readonly table: string;
    /** The target's id kind under a single-column layout, where the
     * reference's id must be restored to what the id column holds
     * (`Polymorphic.targetId`); absent under the columns layout,
     * whose id column is native. */
    readonly idKind?: "number" | "bigint" | "string";
  } & (TargetBranch | { readonly [K in keyof IncludeBranch]?: never });

  export namespace IncludeNode {
    const loads = (
      target: PolymorphicTarget,
    ): target is Extract<PolymorphicTarget, IncludeBranch> => target.conditions !== undefined;

    /** Every branch at this node: the node itself for a record node, each
     * target that has the fields for a polymorphic one, none for an
     * aggregate (its conditions ride inside its scalar). What a walk over
     * a tree visits, so no walk names the node kinds itself. */
    export const branches = (node: IncludeNode): readonly IncludeBranch[] => {
      switch (node.kind) {
        case "aggregate":
          return [];
        case "polymorphicBelongsTo":
          return node.targets.filter(loads);
        default:
          return [node];
      }
    };

    /** Every condition a branch carries: its own, and the filter of its
     * `first` (a scoped include of a first-row member). What the gates
     * read; a plugin that rewrites them maps the two lists apart, the
     * second with `First.mapFilter`. */
    export const conditionsOf = (branch: IncludeBranch): readonly Condition[] => [
      ...branch.conditions,
      ...First.filterOf(branch.first),
    ];

    /** The node with `f` run over each of its `branches`: what a plugin
     * that rewrites a tree in place maps with. An aggregate node comes back
     * as it is; the caller rewrites its scalar. */
    export const mapBranches = (
      node: Exclude<IncludeNode, { kind: "aggregate" }>,
      f: <B extends IncludeBranch>(branch: B) => B,
    ): IncludeNode =>
      node.kind === "polymorphicBelongsTo"
        ? { ...node, targets: node.targets.map((target) => (loads(target) ? f(target) : target)) }
        : f(node);
  }

  /** The `first` field of a select or an include node carries conditions
   * of its own (`filter`, applied to the first row taken). Every walker
   * over a statement's or a node's conditions reaches them through these
   * two, beside `conditions`: the gates read `filterOf`, the rewriting
   * plugins put the rewritten list back with `mapFilter`. */
  export namespace First {
    type Filtered = { readonly filter?: readonly Condition[] };
    export const filterOf = (first: Filtered | undefined): readonly Condition[] => first?.filter ?? [];
    /** The `first` property to spread into a rewritten node or select:
     * nothing when there is no `first`, the same one when it has no
     * filter, else its filter through `f`. */
    export const mapFilter = <F extends Filtered>(
      first: F | undefined,
      f: (conditions: readonly Condition[]) => readonly Condition[],
    ): { readonly first?: F } =>
      first === undefined ? {} : first.filter === undefined ? { first } : { first: { ...first, filter: f(first.filter) } };
  }

  /** An ordered entries list; the index is the row alias (`$a:<index>`). */
  export type Annotations = {
    readonly entries: readonly StatementOperand[];
  };

  export namespace Annotations {
    /** The per-position walk every condition-rewriting plugin owes the arm:
     * each scalar entry's target-side conditions through `f`, column
     * entries untouched. */
    export const mapScalarConditions = (
      annotations: Annotations,
      f: (conditions: readonly Condition[]) => readonly Condition[],
    ): Annotations => ({
      entries: annotations.entries.map((entry) =>
        Operand.hasScalar(entry)
          ? Operand.mapScalar(entry, (scalar) => ({
              ...scalar,
              conditions: f(scalar.conditions),
            }))
          : entry,
      ),
    });
  }

  export type Select = {
    readonly type: "select";
    /** Model name, e.g. "User". */
    readonly model: string;
    readonly table: string;
    readonly conditions: readonly Condition[];
    readonly order: readonly OrderEntry[];
    readonly limit?: number;
    readonly offset?: number;
    /** First row per group (has-one-relation-target.md): of the rows that
     * pass `conditions`, keep the first under `first.order` for each
     * distinct value of the column `per`, then drop the kept rows that
     * fail `first.filter`. Everything else in the statement applies to
     * what is left, exactly as it would to a table holding only those
     * rows: `order`, `limit`, `offset`, `annotations`, `projection`
     * (with `distinct`), and `count` counts them. SQL adapters compile
     * it as a window function in a derived table (`row_number() OVER
     * (PARTITION BY per ORDER BY …)`, keeping row 1). Core emits it only
     * from the include plan, for a hasOne node carrying `first`. Gates
     * on `firstRowPerGroup`; an adapter without it must throw on the
     * field, never return every row. */
    readonly first?: {
      readonly per: string;
      readonly order: readonly OrderEntry<LocalOperand>[];
      readonly filter?: readonly Condition[];
    };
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
     * lower-projection plugin (`@pretty-good/orm/plugins/lower-projection`); one with
     * neither must THROW on the field (the Adapter IR contract), never
     * return unprojected rows. `distinct` is SQL DISTINCT over the
     * projected tuples (NULLs equal; jsonb semantic equality).
     */
    readonly projection?: {
      readonly entries: readonly {
        /** Caller's TS key — decode-side only, never a SQL identifier.
         * Empty for `pluck` (one entry, no user-facing key). */
        readonly key: string;
        readonly value: StatementOperand;
      }[];
      readonly distinct?: boolean;
    };
    /**
     * Annotations (annotations.md): computed values beside the row's own
     * columns, each coming back under the positional alias `$a:<index>`
     * (the `$p:<index>` rule: the index IS the alias, caller keys never
     * reach SQL). Unlike projection this keeps the record world: rows are
     * full rows plus the aliases, includes still attach. Scalar entries gate
     * on `scalarSubqueries` like every scalar position. An adapter that
     * cannot compute them natively mounts lower-projection (column-rooted
     * entries) and lower-scalar-aggregates (scalar entries); one with
     * neither must THROW on the field, never return rows without the
     * aliases.
     */
    readonly annotations?: Annotations;
    /** Hold the rows this statement returns until its transaction ends
     * (row-locking.md, SQL's `FOR UPDATE`): the rows of `table`, never
     * those of a table a condition, a scalar or an annotation reads (InnoDB
     * also locks the index entries it scans to find them). Never
     * beside `first` or a distinct projection, whose rows are not rows of
     * the table, and never on a count. Core sends it only to an adapter
     * inside a transaction. Gates on `rowLocks`; an adapter without it must
     * throw on the field, never return rows that look held. */
    readonly lock?: RowLock;
  };

  /** How a select holds the rows it returns. */
  export type RowLock = {
    /** From strongest to weakest. `update`: nothing else may lock or change
     * the row. `noKeyUpdate`: the same, but a row that references this one
     * may be inserted. `share`: others may read it with `share`, nobody may
     * change it. `keyShare`: others may change it, except its key. An
     * adapter whose database lacks a mode takes the next stronger one. */
    readonly mode: "update" | "noKeyUpdate" | "share" | "keyShare";
    /** What to do with a row another transaction holds: leave it out, or
     * fail the statement. Absent, wait for it. */
    readonly onLocked?: "skip" | "fail";
  };

  /** One aggregate value to compute per group: `count` without a column is
   * `COUNT(*)`; with one, the column-counting form (non-NULL values). NULL
   * data never contributes to one of these, in every executor; `pluck`
   * keeps it. */
  export type GroupAggregate =
    | {
        readonly agg: Aggregate.Reduction;
        readonly operand?: LocalOperand;
        /** The declared result kind (Aggregate.kindOf); adapters cast count,
         * sum, and avg to it. Optional on the wire for hand-built IR. */
        readonly kind?: Aggregate.Kind;
      }
    | PluckAggregate;

  /** The values of a set of rows as one array (array-columns.md, `pluck`
   * per record and per group): every row's value, NULLs included, in
   * `order`, which is never empty and ends with the value itself, so the
   * array is one defined value. No rows give the empty array, never NULL.
   * With `distinct` each value is there once (one NULL among them), and
   * `order` reads nothing but the value. `element` is the value's kind. As
   * in a `first`, `nulls` is absent only over a column with no NULL to
   * place. Gates on `arrayAggregates`. */
  export type PluckAggregate = {
    readonly agg: "pluck";
    readonly operand: LocalOperand;
    readonly kind: "array";
    readonly element: Column.ScalarKind;
    readonly order: readonly OrderEntry<LocalOperand>[];
    readonly distinct?: true;
  };

  /** What a HAVING entry reads: an aggregate of the group, or a derivation
   * over one. */
  export type AggregateOperand = Operand<{ readonly aggregate: GroupAggregate }>;

  /** A HAVING entry, in the two forms a condition over one operand has: a
   * comparison with a literal, and a boolean value that must be true.
   * Entries AND together; a NULL compares UNKNOWN (SQL semantics), so a
   * group whose `sum` is null fails every comparison. */
  export type GroupHaving =
    | { readonly operand: AggregateOperand; readonly op: Op; readonly value: unknown }
    | { readonly predicate: AggregateOperand };

  /**
   * The aggregation statement (aggregation.md): one result row per group —
   * key columns by NAME plus aggregate values by ALIAS, flat. `conditions`
   * is the relation's accumulated WHERE (scopes compose before grouping).
   * `keys` is an ordered list of key OPERANDS; the caller's pick shape
   * (bare/tuple/object) is a client-side reshape concern that never reaches
   * the IR. NULL keys group together (SQL GROUP BY semantics).
   *
   * `keys: []` is the whole-relation form: exactly ONE row comes back,
   * empty input included (`count` 0, every other aggregate null).
   */
  export type Group = {
    readonly type: "group";
    readonly model: string;
    readonly table: string;
    readonly conditions: readonly Condition[];
    /** Ordered key operands (a column, or a derivation over one). Every
     * key comes back under its positional alias `$g:<index>`, never under
     * a column name: the projection precedent, since a derived key has no
     * name to carry. */
    readonly keys: readonly LocalOperand[];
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
    /** Hand back the updated rows (every column, as the database holds
     * them) instead of a count (writes.md §10). An adapter whose dialect
     * has no RETURNING emulates it. */
    readonly returning?: boolean;
  };

  /** The insert statement (writes.md §10). */
  export type Insert = {
    readonly type: "insert";
    readonly model: string;
    readonly table: string;
    /** Rows in wire form, keyed by database column name; one statement. */
    readonly rows: readonly { readonly [column: string]: unknown }[];
    /** Hand back the inserted rows (every column, as the database holds
     * them) instead of a count. */
    readonly returning?: boolean;
    readonly onConflict?: {
      /** Database column names; required where the dialect has
       * `conflictTargets`, absent where it does not. */
      readonly target?: readonly string[];
      /** Skip the conflicting row, or write the listed columns from the
       * new row onto the existing one (`SET name = excluded.name`). */
      readonly action: "nothing" | { readonly update: readonly string[] };
    };
  };

  export type Delete = {
    readonly type: "delete";
    readonly model: string;
    readonly table: string;
    readonly conditions: readonly Condition[];
  };

  export namespace Operand {
    export type Handlers<R> = {
      readonly column: (name: string) => R;
      readonly scalar: (scalar: Scalar) => R;
      readonly derived: (inner: R, node: Derived<unknown>) => R;
      /** The leaf of a HAVING entry's operand, for a consumer that is
       * handed one. */
      readonly aggregate?: (aggregate: GroupAggregate) => R;
    };

    /** The one fold every consumer is an instance of: the leaf first, then
     * each derivation outward with the folded child. */
    export const fold = <R>(operand: Operand<any>, handlers: Handlers<R>): R =>
      "derived" in operand
        ? handlers.derived(fold(operand.derived.of, handlers), operand.derived)
        : "scalar" in operand
          ? handlers.scalar(operand.scalar)
          : "aggregate" in operand && handlers.aggregate !== undefined
            ? handlers.aggregate(operand.aggregate)
            : handlers.column(operand.column);

    export const leaf = (
      operand: Operand<any>,
    ): { readonly column: string } | { readonly scalar: Scalar } =>
      "derived" in operand ? leaf(operand.derived.of) : operand;

    /** The column name when the operand IS a bare column, else undefined.
     * Consumers that can only handle a bare column (group keys in this
     * slice, the client-side projection plugin) read through this and
     * refuse the rest by name. */
    export const columnName = (operand: Operand<any>): string | undefined =>
      "column" in operand ? operand.column : undefined;

    export const hasScalar = (operand: Operand<any>): boolean =>
      "scalar" in leaf(operand);

    /** The conditions a scalar leaf carries, empty for a column leaf: what
     * every walker over nested conditions descends into. */
    export const scalarConditions = (
      operand: Operand<any>,
    ): readonly Condition[] => {
      const bottom = leaf(operand);
      return "scalar" in bottom ? bottom.scalar.conditions : [];
    };

    /** The one leaf rewrite: the leaf under any depth replaced by `f`'s
     * result, the derivation chain kept (the spread copies the symbol
     * annexes, so a rewritten node keeps its definition). `mapColumn`,
     * `mapScalar`, and `replaceLeaf` are instances. */
    export const mapLeaf = <O extends Operand<any>>(
      operand: O,
      f: (
        leaf: { readonly column: string } | { readonly scalar: Scalar },
      ) => { readonly column: string } | { readonly scalar: Scalar },
    ): O => {
      const o: Operand<any> = operand;
      return ("derived" in o
        ? { derived: { ...o.derived, of: mapLeaf(o.derived.of, f) } }
        : f(o)) as O;
    };

    export const mapColumn = <O extends Operand<any>>(
      operand: O,
      f: (name: string) => string,
    ): O => mapLeaf(operand, (leaf) => ("column" in leaf ? { column: f(leaf.column) } : leaf));

    export const mapScalar = <O extends Operand<any>>(
      operand: O,
      f: (scalar: Scalar) => Scalar,
    ): O => mapLeaf(operand, (leaf) => ("scalar" in leaf ? { scalar: f(leaf.scalar) } : leaf));

    /** Whether two operands are the same expression. One that holds a
     * function (a native condition in a scalar) equals only itself: what a
     * function does cannot be compared. */
    export const same = (a: Operand<any>, b: Operand<any>): boolean => {
      if (a === b) return true;
      let opaque = false;
      const text = (operand: Operand<any>) =>
        JSON.stringify(operand, (_key, value) => {
          if (typeof value === "function") opaque = true;
          return typeof value === "bigint" ? `${value}n` : value;
        });
      return text(a) === text(b) && !opaque;
    };

    /** `operand` with every occurrence of the expression `of` in its chain
     * replaced by `by`; undefined when it reads anything else. */
    export const over = (
      operand: LocalOperand,
      of: LocalOperand,
      by: LocalOperand,
    ): LocalOperand | undefined => {
      if (same(operand, of)) return by;
      if (!("derived" in operand)) return undefined;
      const inner = over(operand.derived.of, of, by);
      return inner === undefined ? undefined : { derived: { ...operand.derived, of: inner } };
    };

    export const replaceLeaf = <O extends Operand<any>>(
      operand: O,
      leaf: { readonly column: string } | { readonly scalar: Scalar },
    ): O => mapLeaf(operand, () => leaf);
  }

  /** The one way a walker reaches what a condition compares. Every arm
   * that carries operands (the operand arms, the composite arms) answers
   * here, so a walker over nested conditions (scalar filters inside the
   * operands) never enumerates arm shapes: it reads `operands`, rewrites,
   * and puts them back with `withOperands`. A new arm with operands is
   * added in these two functions and nowhere else. The `outer` arm's
   * operand is not one of them: it reads an enclosing scope's row, and
   * these are the operands of the row the condition sits on. It is a
   * `LocalOperand`, so no nested condition hides in it. */
  export namespace Condition {
    export const operands = (c: Condition): readonly StatementOperand[] =>
      "composite" in c
        ? c.composite
        : "operand" in c
          ? [c.operand]
          : "predicate" in c
            ? [c.predicate]
            : "element" in c
              ? [c.element.of]
              : [];

    /** The condition with its operands replaced positionally; the spread
     * keeps the arm's other fields and any symbol annex. */
    export const withOperands = (
      c: Condition,
      operands: readonly StatementOperand[],
    ): Condition =>
      "composite" in c
        ? { ...c, composite: operands }
        : "operand" in c
          ? // The arm with an `outer` side takes a column's operand only; a
            // rewrite of an operand keeps its leaf.
            ({ ...c, operand: operands[0]! } as Condition)
          : "predicate" in c
            ? { ...c, predicate: operands[0]! }
            : "element" in c
              ? { ...c, element: { ...c.element, of: operands[0]! } }
              : c;

    /** The conditions nested under the operands: every scalar leaf's own
     * filter. What every walker over nested conditions descends into. */
    export const scalarConditions = (c: Condition): readonly Condition[] =>
      operands(c).flatMap(Operand.scalarConditions);

    /** Every scalar leaf under the operands rewritten. */
    export const mapScalars = (c: Condition, f: (scalar: Scalar) => Scalar): Condition =>
      withOperands(
        c,
        operands(c).map((operand) => Operand.mapScalar(operand, f)),
      );
  }

  export namespace Aggregate {
    /** An aggregate's value over no rows, as SQL has it. */
    export const empty = (agg: Verb): 0 | null | readonly [] =>
      agg === "count" ? 0 : agg === "pluck" ? [] : null;

    export type Verb = "count" | "sum" | "avg" | "min" | "max" | "pluck";

    /** The verbs whose result is one value of a scalar kind. */
    export type Reduction = Exclude<Verb, "pluck">;

    /** What an aggregate's declared kind can be: never an array. */
    export type Kind = Exclude<Column.Kind, "array">;

    const integer: ReadonlySet<Column.Kind> = new Set(["int16", "int32", "int64"]);
    const float: ReadonlySet<Column.Kind> = new Set(["float32", "float64"]);

    /** The declared kind of an aggregate (derived-values.md "Aggregate
     * kinds"): `count` is int64; `min` and `max` yield the operand's kind;
     * `sum` of an integer kind is int64, of a float kind float64; `avg` of
     * either is float64. `numeric` is not aggregable until a decimal
     * representation exists; an unknown operand kind stays unknown. The
     * builder sets this on every aggregate node and adapters cast to it. */
    export const kindOf = (
      agg: Reduction,
      operandKind: Column.Kind | undefined,
    ): Kind | undefined => {
      if (agg === "count") return "int64";
      // A whole array is not aggregable; the builder refuses the pick.
      if (operandKind === undefined || operandKind === "array") return undefined;
      if (agg === "min" || agg === "max") return operandKind;
      if (integer.has(operandKind)) return agg === "sum" ? "int64" : "float64";
      if (float.has(operandKind)) return "float64";
      return undefined;
    };
  }
}

export default Query;
