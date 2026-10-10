import { sql } from "kysely";
import type {
  DeleteQueryBuilder,
  DeleteResult,
  Expression,
  ExpressionBuilder,
  InsertQueryBuilder,
  InsertResult,
  Kysely,
  Selectable,
  SelectQueryBuilder,
  Sql,
  SqlBool,
  UpdateQueryBuilder,
  UpdateResult,
} from "kysely";
import {
  stateOf,
  type ColumnValues,
  type InstOf,
  type TableOf,
} from "../model/Relation.js";
import type { ColumnsMatch } from "../model/Naming.js";
import Reflect_ from "../model/Reflect.js";
import Adapter from "../query/Adapter.js";
import Polymorphic from "../query/Polymorphic.js";
import type Query from "../query/Query.js";
import TemporalValues from "../query/Temporal.js";

// A plain-object condition value means JSON semantic equality (a jsonb
// column): serialize it — Postgres infers the parameter's type from the
// compared column and parses the text as jsonb.
const isJsonObject = (value: unknown): value is object =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Date);

/** One value crossing into the driver. Condition values arrive in WIRE
 * form — the builders encode through the column at the door (Column.encode),
 * so a temporal value is already canonical ISO text, which Postgres casts to
 * the column's type. Plain objects → jsonb text, everything else raw. A
 * Temporal instance reaching here is a contract violation (hand-built IR
 * carrying an instance where the IR is plain JSON) and is refused rather
 * than JSON.stringified into a quoted string the database would reject
 * with a less useful error. */
const encodeValue = (value: unknown): unknown => {
  if (TemporalValues.is(value))
    throw new Error(
      `KyselyAdapter: a Temporal value reached the adapter unencoded. The ` +
        `IR carries wire forms (ISO text) — encode through the column at ` +
        `the door (Column.encode), or pass the text.`,
    );
  return isJsonObject(value) ? JSON.stringify(value) : value;
};

/** IR ops with a direct kysely binary operator — the shared spine of the
 * value and outer-ref arms of `compile`. `in` and `isNull` stay
 * special-cased there (empty-list guard, IS NULL); the satisfies keeps the
 * map exhaustive, so a new Query.Op fails here instead of at a runtime
 * default. */
const OPERATORS = {
  eq: "=",
  neq: "!=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
  like: "like",
} as const satisfies Record<Exclude<Query.Op, "in" | "isNull">, string>;

// Composed filters (`filter`) run inside queries the app writes, where other
// tables may be joined in — qualify every column with the model's table so
// shared column names (`id`, `created_at`) never turn ambiguous. Native
// predicates pass through untouched: their columns live inside a function
// (DB space, the unchecked seam) — the callback qualifies its own columns
// when it composes into joins.
const qualify = (table: string, condition: Query.Condition): Query.Condition =>
  "or" in condition
    ? { or: condition.or.map((c) => qualify(table, c)) }
    : "and" in condition
    ? { and: condition.and.map((c) => qualify(table, c)) }
    : "not" in condition
    ? { not: qualify(table, condition.not) }
    : "exists" in condition
    ? condition // inner columns live in the SUBQUERY's scope
    : "scalar" in condition
    ? condition // no own column (the outer-ref arm compiles qualified)
    : "native" in condition
    ? condition
    : "custom" in condition
    ? condition // no own column; args are opaque to qualification
    : "scope" in condition
    ? condition // wire-only by-name arm; no own column (compile refuses it)
    : { ...condition, column: `${table}.${condition.column}` };

// An aliased composition (`filterAs`) binds the model's table under another
// name, so outer references INSIDE exists subqueries that point at the
// model's table must follow it to the alias. Only those: references to
// intermediate tables (a through hop's join table) keep their own names,
// and uncorrelated subqueries contain no reference to the model's table by
// construction (the builder emits `exists` whenever one exists).
const aliasOuterRefs = (
  from: string,
  to: string,
  condition: Query.Condition
): Query.Condition =>
  "or" in condition
    ? { or: condition.or.map((c) => aliasOuterRefs(from, to, c)) }
    : "and" in condition
    ? { and: condition.and.map((c) => aliasOuterRefs(from, to, c)) }
    : "not" in condition
    ? { not: aliasOuterRefs(from, to, condition.not) }
    : "exists" in condition
    ? {
        exists: {
          ...condition.exists,
          conditions: condition.exists.conditions.map((c) =>
            aliasOuterRefs(from, to, c)
          ),
        },
      }
    : "scalar" in condition
    ? // Both scalar arms: outer refs INSIDE the scalar's chain follow the
      // alias, and the scalar-vs-outer-column arm's own outerTable does too.
      {
        ...("outerColumn" in condition && condition.outerTable === from
          ? { ...condition, outerTable: to }
          : condition),
        scalar: {
          ...condition.scalar,
          conditions: condition.scalar.conditions.map((c) =>
            aliasOuterRefs(from, to, c)
          ),
        },
      }
    : "outerColumn" in condition && condition.outerTable === from
    ? { ...condition, outerTable: to }
    : condition;

/** Table names an adapter's `DB` schema declares. */
type Tables<DB> = keyof DB & string;

/**
 * The native query surface for one table — what `Model.query` (and
 * `adapter.query(...)`) hands out. Kysely has no statement-neutral builder
 * (the statement kind picks the entry point), so the anchor forks by verb;
 * each access mints a fresh single-use builder, exactly `db.selectFrom(t)` /
 * `insertInto` / `updateTable` / `deleteFrom`.
 *
 * `ScopedTableQuery` is the RELATION-anchored form (`User.admins().query`):
 * the same builders with the relation's WHERE pre-applied — minus `insert`,
 * which a row filter cannot scope.
 */
export type ScopedTableQuery<DB, T extends Tables<DB>> = {
  readonly select: SelectQueryBuilder<DB, T, {}>;
  readonly update: UpdateQueryBuilder<DB, T, T, UpdateResult>;
  readonly delete: DeleteQueryBuilder<DB, T, DeleteResult>;
};
export type TableQuery<DB, T extends Tables<DB>> = ScopedTableQuery<DB, T> & {
  readonly insert: InsertQueryBuilder<DB, T, InsertResult>;
};

/** The predicate a composed filter compiles to: plugs into `.where(...)` /
 * `join.on(...)` / `.having(...)` of any query with the table in scope
 * (joins add tables; an `ExpressionBuilder` over more tables is assignable
 * to a parameter typed with fewer). */
export type TableFilter<DB, T extends keyof DB> = (
  eb: ExpressionBuilder<DB, T>
) => Expression<SqlBool>;

/** The alias-qualified form: the query binds the table under `A`
 * (`selectFrom("users as u")`, self-joins, CTEs), so the expression's scope
 * key is the alias, bound to the table's read row. Known boundary: a
 * same-table alias whose projection is NARROWER than the model row (a CTE
 * selecting a subset) is accepted by TS (method bivariance on the builder
 * callback); a filter condition touching an unselected column then fails at
 * SQL time, loudly. A second boundary of the same kind: a NATIVE predicate
 * in the relation cannot be re-qualified (its columns live inside a
 * function) — under an alias, its unqualified columns still resolve, but
 * table-qualified ones fail at SQL time, loudly. */
export type AliasedFilter<DB, T extends keyof DB, A extends string> = (
  eb: ExpressionBuilder<DB & Record<A, Selectable<DB[T & keyof DB]>>, A>
) => Expression<SqlBool>;

/** The forwarded-predicate callback `Condition.native(table, ...)` takes with
 * this adapter registered: kysely's expression builder over the one table,
 * plus the `sql` template tag — the adapter's raw-SQL surface
 * (`` sql<SqlBool>`search_vector @@ plainto_tsquery(${needle})` ``,
 * interpolations become bound parameters). Raw SQL is deliberately NOT a
 * core IR kind; it enters through the adapter that can host it, so it
 * exists exactly where a SQL database does. The callback runs in DB space
 * (snake_case columns) on the UNCHECKED side of the model ↔ schema seam,
 * like `.query` anchors. Inside composed filters the enclosing query may
 * bind more tables: unqualified columns resolve against the innermost
 * scope — qualify explicitly when composing into joins. */
export type NativePredicate<DB, T extends keyof DB> = (
  eb: ExpressionBuilder<DB, T>,
  sql: Sql
) => Expression<SqlBool>;

// The model ↔ schema seam (Naming.ColumnsMatch), verified at the composition
// site: every model column must exist in the DB table (snake_cased) with a
// compatible type. Comparison is against kysely's `Selectable` projection,
// so codegen wrappers (`Generated<number>`, `ColumnType<Date, ...>`) compare
// by their read type.

/** `filter`'s argument gate: the relation's table must exist in this
 * adapter's `DB`, and the model's columns must line up with the table's
 * (vacuously true for an untyped adapter). A non-relation value has no table
 * (`never`) and is named as such. */
type FilterArg<DB, R> = [TableOf<R>] extends [never]
  ? { "filter takes a relation (e.g. User.admins()), got": R }
  : string extends TableOf<R>
  ? unknown
  : TableOf<R> extends Tables<DB>
  ? ColumnsMatch<ColumnValues<InstOf<R>>, Selectable<DB[TableOf<R> & keyof DB]>>
  : {
      "the relation's table is not in this adapter's DB schema": TableOf<R>;
    };

// The first real adapter: translates the IR onto a `Kysely<DB>` instance.
// Includes are batched loads — one query per include level, `where fk in
// (...)` — mirroring ActiveRecord's preload; rows come back nested under the
// IncludeNode's key. No `matcher` extension is shipped yet. Postgres
// matches the matcher's built-in defaults with one known exception:
// interval equality. The matcher compares durations by written form, and
// Postgres compares by magnitude (`'1 mon' = '30 days'`), so a Postgres
// dialect should override duration `eq`/`neq`/`in` to `compare === 0`
// once `Plugin.matcher` exists (docs/designing/derived-values.md).
//
// `DB` is the app's kysely schema. Register the instantiated type once
// (`declare module "@repo/orm" { interface Registry { adapter:
// KyselyAdapter<Database> } }`) and `Orm.adapter().db` / `.filter(...)` are
// fully typed everywhere without threading generics.
/** The database dialects the kysely adapter drives. Declared at
 * construction, not sniffed from the kysely instance (declared over
 * inferred): the dialect decides the adapter's dialect-dependent
 * capabilities. Postgres orders durations (its `interval` type); MySQL and
 * SQLite store them as text and cannot. */
export type Dialect = "postgres" | "mysql" | "sqlite";

/** The capabilities a dialect implies. The SQL features every dialect
 * supports are flat `true`; `orderableDurations` is the one that varies,
 * so a `KyselyAdapter<DB, "postgres">` carries it and the others do not. */
export type DialectCapabilities<D extends Dialect> = {
  readonly correlatedSubqueries: true;
  readonly nativeConditions: true;
  readonly scalarSubqueries: true;
  readonly orderableDurations: [D] extends ["postgres"] ? true : false;
};

const dialectCapabilities = <D extends Dialect>(
  dialect: D,
): DialectCapabilities<D> =>
  ({
    correlatedSubqueries: true,
    nativeConditions: true,
    scalarSubqueries: true,
    orderableDurations: dialect === "postgres",
  }) as DialectCapabilities<D>;

export class KyselyAdapter<
  DB = any,
  D extends Dialect = Dialect,
> extends Adapter.Base<NativePredicate<any, any>> {
  /** The custom-condition authoring surface (`KyselyAdapter.Condition.custom`)
   * — the inherited machinery typed to THIS adapter's predicate form: a
   * binding's compile is `(args) => (eb, sql) => Expression<SqlBool>`, i.e.
   * args in, a native predicate out (deliberately DB-wide: a custom
   * condition is not bound to one table). Mounting, collision refusal, and
   * resolution all live on `Adapter.Base`. */
  static readonly Condition = Adapter.Conditions.binder<
    NativePredicate<any, any>
  >();

  /** The declared dialect — the source of this adapter's dialect-dependent
   * capabilities (see `capabilities`). */
  readonly dialect: D;

  constructor(
    readonly db: Kysely<DB>,
    options: KyselyAdapter.Options<D>,
  ) {
    super(options);
    this.dialect = options.dialect;
    this.capabilities = dialectCapabilities(options.dialect);
  }

  /** Subqueries compile inline — uncorrelated IN by the IR contract (no
   * lower-uncorrelated-subqueries plugin needed), correlated EXISTS and
   * scalar subqueries by capability — and forwarded native predicates are
   * this adapter's own callbacks (compile calls them with an expression
   * builder and the `sql` tag). `orderableDurations` follows the dialect
   * (Postgres orders intervals; the others store durations as text). */
  readonly capabilities: DialectCapabilities<D>;

  /** Phantom: the per-table native map `Adapter.QueryOf` / `RelationQuery` /
   * `RelationFilter(As)` project — this is what types `Model.query`,
   * `relation.query`, and `relation.filter` once the adapter is registered.
   * `row` is the table's read projection, published for the core-side column
   * seam check; `filterAs` is a generic FUNCTION type on a concrete entry,
   * which is how the alias type parameter survives projection (no
   * higher-kinded types needed). */
  declare readonly [Adapter.queryTypes]?: {
    [T in Tables<DB>]: {
      model: TableQuery<DB, T>;
      relation: ScopedTableQuery<DB, T>;
      row: Selectable<DB[T]>;
      filter: TableFilter<DB, T>;
      filterAs: <A extends string>(alias: A) => AliasedFilter<DB, T, A>;
      native: NativePredicate<DB, T>;
    };
  };

  /** The IR speaks dynamic table/column strings; the typed `db` is for the
   * app's benefit, not the adapter's own plumbing. */
  private get raw(): Kysely<any> {
    return this.db as Kysely<any>;
  }

  /**
   * The native query surface for one table, by name or by model class —
   * `Model.query` sugar resolves here. The class form is how you stay INSIDE
   * a transaction: `tx.query(User).update.set(...)`, since `User.query`
   * resolves the ambient adapter, not the transaction's. (Conditions arrive
   * from `relation.query` — a scoped anchor comes back pre-filtered, columns
   * qualified, and without `insert`.)
   */
  query<T extends Tables<DB>>(table: T): TableQuery<DB, T>;
  query<M extends { readonly table: string }>(
    model: M
  ): TableQuery<DB, M["table"] & Tables<DB>>;
  query(
    target: string | { readonly table: string },
    conditions?: readonly Query.Condition[]
  ): any {
    const table = typeof target === "string" ? target : target.table;
    const db = this.raw;
    const scoped = (conditions ?? []).map((c) => qualify(table, c));
    const apply = (qb: any) => this.withConditions(qb, scoped);
    const anchor: any = {
      get select() {
        return apply(db.selectFrom(table));
      },
      get update() {
        return apply(db.updateTable(table));
      },
      get delete() {
        return apply(db.deleteFrom(table));
      },
    };
    // A row filter cannot scope an INSERT — the whole-table anchor has one,
    // a relation's doesn't (mirrors ScopedTableQuery vs TableQuery).
    if (conditions === undefined)
      Object.defineProperty(anchor, "insert", {
        enumerable: true,
        get: () => db.insertInto(table),
      });
    return anchor;
  }

  /**
   * Compose a relation into a hand-written kysely query: compiles the
   * relation's accumulated WHERE (scope calls and `where` clauses) into an
   * expression for `.where(...)`, columns qualified with the model's table so
   * joins stay unambiguous:
   *
   *     db.selectFrom("users")
   *       .innerJoin("payment_methods", "payment_methods.user_id", "users.id")
   *       .where(adapter.filter(User.admins()))
   *
   * A filter is rows-only: the relation's includes, order, limit, and offset
   * are not filter concepts and do not travel through.
   *
   * With `alias`, conditions are qualified by the name the query binds the
   * table under instead of the table itself (self-joins, aliased joins,
   * CTEs) — the form `relation.filterAs(alias)` resolves to:
   *
   *     db.selectFrom("users as reviewer")
   *       .where(adapter.filter(User.admins(), "reviewer"))
   */
  filter<R>(
    relation: R & FilterArg<DB, R>
  ): TableFilter<DB, TableOf<R> & Tables<DB>>;
  filter<R, A extends string>(
    relation: R & FilterArg<DB, R>,
    alias: A
  ): AliasedFilter<DB, TableOf<R> & Tables<DB>, A>;
  filter(relation: unknown, alias?: string): any {
    const state = stateOf(relation);
    if (!state)
      throw new Error(
        "KyselyAdapter.filter takes a relation (e.g. User.admins())."
      );
    const table = Reflect_.of(state.model).table;
    const conditions = state.conditions.map((c) => {
      const qualified = qualify(alias ?? table, c);
      return alias === undefined
        ? qualified
        : aliasOuterRefs(table, alias, qualified);
    });
    return (eb: ExpressionBuilder<any, any>) =>
      eb.and(conditions.map((c) => this.compile(eb, c)));
  }

  private compile(
    eb: ExpressionBuilder<any, any>,
    condition: Query.Condition
  ): Expression<SqlBool> {
    if ("or" in condition)
      return eb.or(condition.or.map((c) => this.compile(eb, c)));
    if ("and" in condition)
      return eb.and(condition.and.map((c) => this.compile(eb, c)));
    if ("not" in condition) return eb.not(this.compile(eb, condition.not));
    if ("subquery" in condition) {
      const { table, select, conditions } = condition.subquery;
      // `select IS NOT NULL` is the Query.Subquery contract (NOT IN over a
      // NULL-carrying list selects nothing — the plans must not diverge).
      const inner = this.withConditions(
        this.raw.selectFrom(table).select(select),
        conditions
      ).where(select, "is not", null);
      return eb(condition.column, "in", inner);
    }
    if ("exists" in condition)
      return eb.exists(
        this.withConditions(
          this.raw.selectFrom(condition.exists.table).selectAll(),
          condition.exists.conditions
        )
      );
    if ("scalar" in condition) {
      const scalar = this.compileScalar(condition.scalar);
      // Scalar-vs-outer-column: the outer side must be qualified explicitly
      // (same rule as the outer-ref arm below).
      const rhs =
        "outerColumn" in condition
          ? eb.ref(`${condition.outerTable}.${condition.outerColumn}`)
          : undefined;
      if (condition.op === "isNull")
        return eb(scalar, "is", null) as Expression<SqlBool>;
      if (condition.op === "in") {
        if (rhs !== undefined)
          throw new Error(
            `KyselyAdapter: operator "in" is not supported with a column ` +
              `reference.`
          );
        const values = ("value" in condition ? condition.value : []) as readonly unknown[];
        return values.length === 0
          ? eb.lit(false)
          : (eb(scalar, "in", values.map(encodeValue)) as Expression<SqlBool>);
      }
      const operator = OPERATORS[condition.op as keyof typeof OPERATORS];
      if (!operator)
        throw new Error(
          `KyselyAdapter: unsupported operator "${String(condition.op)}".`
        );
      return eb(
        scalar,
        operator,
        rhs ?? encodeValue("value" in condition ? condition.value : null)
      ) as Expression<SqlBool>;
    }
    if ("native" in condition)
      // A forwarded predicate authored against THIS adapter's surface
      // (Condition.native, typed via the Registry): call it where a hand-written
      // callback would run, with the raw-SQL tag alongside.
      return (condition.native as NativePredicate<any, any>)(eb, sql);
    if ("custom" in condition)
      // Resolution (identity-first, refusals) lives on Adapter.Base; the
      // resolved value IS a native predicate — executed exactly like the
      // arm above.
      return this.customPredicate(condition)(eb, sql);
    if ("outerColumn" in condition) {
      // Column-vs-column against an enclosing scope; the outer side must be
      // qualified explicitly (unqualified names resolve to the innermost
      // FROM). NULL data compares to UNKNOWN natively — nothing to add.
      // (`in`/`isNull` can't take a column reference — the lookup miss is
      // the rejection; decoded-over-HTTP IR makes the guard reachable.)
      const operator = OPERATORS[condition.op as keyof typeof OPERATORS];
      if (!operator)
        throw new Error(
          `KyselyAdapter: operator "${String(condition.op)}" is not ` +
            `supported with a column reference.`
        );
      return eb(
        condition.column,
        operator,
        eb.ref(`${condition.outerTable}.${condition.outerColumn}`)
      );
    }
    if ("scope" in condition)
      // A by-name scope arm is WIRE-ONLY IR (forwarded-scopes.md): produced
      // at a forwarding edge, resolved by the receiving edge's lower-scopes
      // plugin. Reaching an executor means a misconfigured backend — the
      // execute-or-throw the Adapter contract demands.
      throw new Error(
        `KyselyAdapter: a by-name scope arm ("${condition.scope.name}" on ` +
          `${condition.model}) reached the executor unresolved. Arms are ` +
          `wire-only — mount the lower-scopes plugin ` +
          `(@repo/orm/plugins/lower-scopes) on the executing adapter.`
      );
    const { column, op, value } = condition;
    // `isNull` is the IR's only IS NULL form (builders normalize `.eq(null)`
    // to it at build time); an eq/neq that somehow arrives with a null value
    // gets SQL's own semantics (`= NULL` → UNKNOWN), no courtesy rewrite.
    // `in []` compiles to FALSE; the rest is one operator lookup (plain
    // objects mean JSON equality — isJsonObject already excludes Date and
    // arrays).
    if (op === "isNull") return eb(column, "is", null);
    if (op === "in")
      return (value as readonly unknown[]).length === 0
        ? eb.lit(false)
        : eb(column, "in", (value as readonly unknown[]).map(encodeValue));
    const operator = OPERATORS[op];
    if (!operator)
      throw new Error(`KyselyAdapter: unsupported operator "${String(op)}".`);
    return eb(column, operator, encodeValue(value));
  }

  private withConditions<QB extends { where: any }>(
    qb: QB,
    conditions: readonly Query.Condition[]
  ): QB {
    if (conditions.length === 0) return qb;
    return qb.where((eb: ExpressionBuilder<any, any>) =>
      eb.and(conditions.map((c) => this.compile(eb, c)))
    );
  }

  /** One scalar subquery (Query.Scalar) as a value expression — an
   * aggregate or single column selected from the scalar's table under its
   * conditions (outer refs compile through the ordinary condition arms; the
   * enclosing statement's FROM provides their scope). Usable wherever
   * kysely takes an expression: comparisons and ORDER BY. */
  private compileScalar(scalar: Query.Scalar): Expression<any> {
    const from = this.raw.selectFrom(scalar.table);
    const select = scalar.select;
    const selected =
      "agg" in select
        ? from.select((eb: ExpressionBuilder<any, any>) =>
            (select.agg === "count"
              ? eb.fn.countAll()
              : (eb.fn as any)[select.agg](select.column)
            ).as("value")
          )
        : from.select(select.column);
    return this.withConditions(selected, scalar.conditions);
  }

  async select(query: Query.Select): Promise<readonly Adapter.Row[]> {
    const projection = query.projection;
    // Projection compiles natively: one aliased expression per entry, under
    // the POSITIONAL alias (`$p:<index>` — never the caller's key, which is
    // a TS property; SQL identifiers truncate at 63 bytes). Scalar entries
    // are the same subquery expression the condition/order positions
    // compile. `distinct` is SQL DISTINCT; includes are empty by the
    // field's contract, so the attach pass never runs.
    let qb: SelectQueryBuilder<any, any, any> =
      projection === undefined
        ? this.raw.selectFrom(query.table).selectAll()
        : this.raw.selectFrom(query.table).select((eb) =>
            projection.entries.map((entry, index) =>
              "column" in entry.value
                ? eb.ref(entry.value.column).as(`$p:${index}`)
                : (this.compileScalar(entry.value.scalar) as any).as(
                    `$p:${index}`,
                  ),
            ),
          );
    if (projection?.distinct) qb = qb.distinct();
    qb = this.withConditions(qb, query.conditions);
    for (const entry of query.order)
      qb =
        "scalar" in entry
          ? qb.orderBy(this.compileScalar(entry.scalar), entry.direction)
          : qb.orderBy(entry.column, entry.direction);
    if (query.limit !== undefined) qb = qb.limit(query.limit);
    if (query.offset !== undefined) qb = qb.offset(query.offset);
    const rows = await qb.execute();
    return projection === undefined
      ? this.attachIncludes(rows, query.includes)
      : rows;
  }

  private async attachIncludes(
    rows: Record<string, unknown>[],
    nodes: readonly Query.IncludeNode[]
  ): Promise<Record<string, unknown>[]> {
    if (rows.length === 0 || nodes.length === 0) return rows;
    for (const node of nodes) {
      if (node.kind === "aggregate") {
        // One batched round trip per aggregate node: the scalar — the same
        // expression a where-side aggregate compiles to — selected beside
        // the id over exactly these parent rows. Its outer references name
        // `parentTable`, which the enclosing FROM binds.
        const ids = [
          ...new Set(
            rows
              .map((row) => row["id"])
              .filter((id) => id !== null && id !== undefined)
          ),
        ];
        const values = new Map<unknown, unknown>();
        if (ids.length > 0) {
          const fetched = await this.raw
            .selectFrom(node.parentTable)
            .select("id")
            // compileScalar returns the scalar's select builder (typed as an
            // Expression for its comparison/order call sites); aliasing it
            // into a projection is kysely's aliased-subquery form.
            .select(() => [
              (this.compileScalar(node.scalar) as any).as(node.alias),
            ])
            .where("id", "in", ids)
            .execute();
          for (const row of fetched) values.set(row["id"], row[node.alias]);
        }
        for (const row of rows) row[node.alias] = values.get(row["id"]);
        continue;
      }
      if (node.kind === "polymorphicBelongsTo") {
        // One id-lookup per declared target table, each over the parent rows
        // whose ref names it. Rows with an absent ref (or a type no target
        // claims — materialization rejects those) stay null.
        const parsed = rows.map((row) => ({
          row,
          ref: Polymorphic.read(node.ref, row),
        }));
        for (const { row } of parsed) row[node.key] = null;
        for (const target of node.targets) {
          // Delimited refs carry ids as text; restore the native type.
          const idOf = (ref: Polymorphic.Parsed) =>
            node.ref.layout === "delimited"
              ? Polymorphic.convertId(target.idKind, ref.id)
              : ref.id;
          const mine = parsed.filter(({ ref }) => ref?.type === target.type);
          const keys = [...new Set(mine.map(({ ref }) => idOf(ref!)))];
          if (keys.length === 0) continue;
          const children = await this.raw
            .selectFrom(target.table)
            .selectAll()
            .where("id", "in", keys)
            .execute();
          const byId = new Map(
            children.map((child) => [String(child["id"]), child])
          );
          for (const { row, ref } of mine)
            row[node.key] = byId.get(String(idOf(ref!))) ?? null;
        }
        continue;
      }
      if (node.kind === "belongsTo") {
        const keys = [
          ...new Set(
            rows
              .map((row) => row[node.foreignKey])
              .filter((value) => value !== null && value !== undefined)
          ),
        ];
        const children =
          keys.length === 0
            ? []
            : await this.attachIncludes(
                await this.withConditions(
                  this.raw.selectFrom(node.table).selectAll(),
                  node.conditions
                )
                  .where("id", "in", keys)
                  .execute(),
                node.children
              );
        const byId = new Map(children.map((child) => [child["id"], child]));
        for (const row of rows)
          row[node.key] = byId.get(row[node.foreignKey]) ?? null;
      } else {
        // With `via` (single-column polymorphic member on the target) the
        // join values are whole refs computed from the owner's type + id;
        // otherwise plain ids. Grouping keys go through Polymorphic.key so
        // JSON refs collide semantically, matching jsonb equality.
        const via = node.via;
        const parentKey = (row: Record<string, unknown>): unknown => {
          const id = row["id"];
          if (id === null || id === undefined) return undefined;
          return via
            ? Polymorphic.key(Polymorphic.refValue(via.ref, via.type, id))
            : id;
        };
        const childKey = (child: Record<string, unknown>): unknown =>
          via
            ? Polymorphic.key(child[node.foreignKey])
            : child[node.foreignKey];
        const inValues = [
          ...new Set(
            rows
              .map((row) => row["id"])
              .filter((id) => id !== null && id !== undefined)
              .map((id) => {
                if (!via) return id;
                const ref = Polymorphic.refValue(via.ref, via.type, id);
                return via.ref.layout === "json" ? JSON.stringify(ref) : ref;
              })
          ),
        ];
        const children =
          inValues.length === 0
            ? []
            : await this.attachIncludes(
                await this.withConditions(
                  this.raw.selectFrom(node.table).selectAll(),
                  node.conditions
                )
                  .where(node.foreignKey, "in", inValues)
                  .execute(),
                node.children
              );
        const grouped = new Map<unknown, Record<string, unknown>[]>();
        for (const child of children) {
          const key = childKey(child);
          const group = grouped.get(key);
          if (group) group.push(child);
          else grouped.set(key, [child]);
        }
        for (const row of rows) {
          const mine = grouped.get(parentKey(row)) ?? [];
          row[node.key] = node.kind === "hasMany" ? mine : mine[0] ?? null;
        }
      }
    }
    return rows;
  }

  /** The aggregation statement: WHERE from the relation, GROUP BY the key
   * columns (none for a whole-relation aggregate — SQL then returns exactly
   * one row, empty input included), one select expression per aggregate
   * alias, HAVING re-emitting the aggregate expression (portable across
   * engines that don't allow alias references there). Raw driver values
   * (pg returns count/sum as strings) decode client-side through the entry
   * codecs — this method returns rows verbatim. */
  async group(query: Query.Group): Promise<readonly Adapter.Row[]> {
    const aggExpr = (
      eb: ExpressionBuilder<any, any>,
      agg: { readonly agg: string; readonly column?: string },
    ) =>
      agg.column === undefined
        ? eb.fn.countAll()
        : (eb.fn as any)[agg.agg](agg.column);
    let qb = this.raw.selectFrom(query.table).select((eb) => [
      ...query.keys,
      ...Object.entries(query.aggregates).map(([alias, agg]) =>
        aggExpr(eb, agg).as(alias),
      ),
    ]);
    qb = this.withConditions(qb, query.conditions);
    if (query.keys.length > 0) qb = qb.groupBy([...query.keys]);
    for (const having of query.having)
      qb = qb.having((eb) => {
        const expr = aggExpr(eb, having);
        if (having.op === "isNull") return eb(expr, "is", null);
        if (having.op === "in")
          return (having.value as readonly unknown[]).length === 0
            ? eb.lit(false)
            : eb(expr, "in", (having.value as readonly unknown[]).map(encodeValue));
        const operator = OPERATORS[having.op as keyof typeof OPERATORS];
        if (!operator)
          throw new Error(
            `KyselyAdapter: unsupported having operator "${String(having.op)}".`,
          );
        return eb(expr, operator, encodeValue(having.value));
      });
    return qb.execute();
  }

  async count(query: Query.Select): Promise<number> {
    // limit/offset in the IR bound the counted set (count the page, not the
    // table) — that needs a subquery.
    if (query.limit !== undefined || query.offset !== undefined) {
      let inner = this.raw.selectFrom(query.table).selectAll();
      inner = this.withConditions(inner, query.conditions);
      for (const entry of query.order)
        inner =
          "scalar" in entry
            ? inner.orderBy(this.compileScalar(entry.scalar), entry.direction)
            : inner.orderBy(entry.column, entry.direction);
      if (query.limit !== undefined) inner = inner.limit(query.limit);
      if (query.offset !== undefined) inner = inner.offset(query.offset);
      const row = await this.raw
        .selectFrom(inner.as("bounded"))
        .select((eb) => eb.fn.countAll().as("count"))
        .executeTakeFirst();
      return Number((row as { count: unknown } | undefined)?.count ?? 0);
    }
    let qb = this.raw
      .selectFrom(query.table)
      .select((eb) => eb.fn.countAll().as("count"));
    qb = this.withConditions(qb, query.conditions);
    const row = await qb.executeTakeFirst();
    return Number((row as { count: unknown } | undefined)?.count ?? 0);
  }

  async update(query: Query.Update): Promise<number> {
    // Change values arrive in wire form (encoded at the door, like
    // condition values); plain objects stay raw (kysely/pg already serialize
    // json columns).
    let qb = this.raw.updateTable(query.table).set({ ...query.changes });
    qb = this.withConditions(qb, query.conditions);
    const result = await qb.executeTakeFirst();
    return Number(result?.numUpdatedRows ?? 0n);
  }

  async delete(query: Query.Delete): Promise<number> {
    let qb = this.raw.deleteFrom(query.table);
    qb = this.withConditions(qb, query.conditions);
    const result = await qb.executeTakeFirst();
    return Number(result?.numDeletedRows ?? 0n);
  }

  async transaction<T>(fn: (tx: Adapter) => Promise<T>): Promise<T> {
    if (this.db.isTransaction) return fn(this);
    // Mounted options ride into the transaction's adapter — a custom
    // condition must compile inside `tx` exactly as outside it.
    return this.db
      .transaction()
      .execute((trx) =>
        fn(new KyselyAdapter(trx, { ...this.options, dialect: this.dialect })),
      );
  }
}

export namespace KyselyAdapter {
  /** Construction options: the base plugin/condition options plus the
   * required `dialect` declaration that fixes the adapter's capabilities. */
  export type Options<D extends Dialect> = Adapter.Base.Options<
    NativePredicate<any, any>
  > & {
    readonly dialect: D;
  };
}
