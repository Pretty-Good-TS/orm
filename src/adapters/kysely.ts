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

// A plain-object condition value means JSON semantic equality (a jsonb
// column): serialize it — Postgres infers the parameter's type from the
// compared column and parses the text as jsonb.
const isJsonObject = (value: unknown): value is object =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  !(value instanceof Date);

// Composed filters (`filter`) run inside queries the app writes, where other
// tables may be joined in — qualify every column with the model's table so
// shared column names (`id`, `created_at`) never turn ambiguous.
const qualify = (table: string, condition: Query.Condition): Query.Condition =>
  "or" in condition
    ? { or: condition.or.map((c) => qualify(table, c)) }
    : "and" in condition
      ? { and: condition.and.map((c) => qualify(table, c)) }
      : "not" in condition
        ? { not: qualify(table, condition.not) }
        : { ...condition, column: `${table}.${condition.column}` };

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
  eb: ExpressionBuilder<DB, T>,
) => Expression<SqlBool>;

/** The alias-qualified form: the query binds the table under `A`
 * (`selectFrom("users as u")`, self-joins, CTEs), so the expression's scope
 * key is the alias, bound to the table's read row. Known boundary: a
 * same-table alias whose projection is NARROWER than the model row (a CTE
 * selecting a subset) is accepted by TS (method bivariance on the builder
 * callback); a filter condition touching an unselected column then fails at
 * SQL time, loudly. */
export type AliasedFilter<
  DB,
  T extends keyof DB,
  A extends string,
> = (
  eb: ExpressionBuilder<DB & Record<A, Selectable<DB[T & keyof DB]>>, A>,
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
// IncludeNode's key. Postgres semantics match the matcher's built-in
// defaults, so no `matcher` extension is shipped.
//
// `DB` is the app's kysely schema. Register the instantiated type once
// (`declare module "@repo/orm" { interface Registry { adapter:
// KyselyAdapter<Database> } }`) and `Orm.adapter().db` / `.filter(...)` are
// fully typed everywhere without threading generics.
export class KyselyAdapter<DB = any> implements Adapter {
  constructor(readonly db: Kysely<DB>) {}

  /** Semi-join subqueries compile inline — core may send subquery IR. */
  readonly capabilities = { subqueryConditions: true } as const;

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
    model: M,
  ): TableQuery<DB, M["table"] & Tables<DB>>;
  query(
    target: string | { readonly table: string },
    conditions?: readonly Query.Condition[],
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
    relation: R & FilterArg<DB, R>,
  ): TableFilter<DB, TableOf<R> & Tables<DB>>;
  filter<R, A extends string>(
    relation: R & FilterArg<DB, R>,
    alias: A,
  ): AliasedFilter<DB, TableOf<R> & Tables<DB>, A>;
  filter(relation: unknown, alias?: string): any {
    const state = stateOf(relation);
    if (!state)
      throw new Error(
        "KyselyAdapter.filter takes a relation (e.g. User.admins()).",
      );
    const table = Reflect_.of(state.model).table;
    const conditions = state.conditions.map((c) =>
      qualify(alias ?? table, c),
    );
    return (eb: ExpressionBuilder<any, any>) =>
      eb.and(conditions.map((c) => this.compile(eb, c)));
  }

  private compile(
    eb: ExpressionBuilder<any, any>,
    condition: Query.Condition,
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
        conditions,
      ).where(select, "is not", null);
      return eb(condition.column, "in", inner);
    }
    const { column, op, value } = condition;
    switch (op) {
      case "eq":
        return value === null
          ? eb(column, "is", null)
          : eb(column, "=", isJsonObject(value) ? JSON.stringify(value) : value);
      case "neq":
        return value === null
          ? eb(column, "is not", null)
          : eb(column, "!=", isJsonObject(value) ? JSON.stringify(value) : value);
      case "gt":
        return eb(column, ">", value);
      case "gte":
        return eb(column, ">=", value);
      case "lt":
        return eb(column, "<", value);
      case "lte":
        return eb(column, "<=", value);
      case "in":
        return (value as readonly unknown[]).length === 0
          ? eb.lit(false)
          : eb(column, "in", value as readonly unknown[]);
      case "like":
        return eb(column, "like", value);
      case "isNull":
        return eb(column, "is", null);
      default:
        throw new Error(`KyselyAdapter: unsupported operator "${String(op)}".`);
    }
  }

  private withConditions<QB extends { where: any }>(
    qb: QB,
    conditions: readonly Query.Condition[],
  ): QB {
    if (conditions.length === 0) return qb;
    return qb.where((eb: ExpressionBuilder<any, any>) =>
      eb.and(conditions.map((c) => this.compile(eb, c))),
    );
  }

  async select(query: Query.Select): Promise<readonly Adapter.Row[]> {
    let qb = this.raw.selectFrom(query.table).selectAll();
    qb = this.withConditions(qb, query.conditions);
    for (const { column, direction } of query.order)
      qb = qb.orderBy(column, direction);
    if (query.limit !== undefined) qb = qb.limit(query.limit);
    if (query.offset !== undefined) qb = qb.offset(query.offset);
    const rows = await qb.execute();
    return this.attachIncludes(rows, query.includes);
  }

  private async attachIncludes(
    rows: Record<string, unknown>[],
    nodes: readonly Query.IncludeNode[],
  ): Promise<Record<string, unknown>[]> {
    if (rows.length === 0 || nodes.length === 0) return rows;
    for (const node of nodes) {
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
            children.map((child) => [String(child["id"]), child]),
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
              .filter((value) => value !== null && value !== undefined),
          ),
        ];
        const children =
          keys.length === 0
            ? []
            : await this.attachIncludes(
                await this.withConditions(
                  this.raw.selectFrom(node.table).selectAll(),
                  node.conditions,
                )
                  .where("id", "in", keys)
                  .execute(),
                node.children,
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
          via ? Polymorphic.key(child[node.foreignKey]) : child[node.foreignKey];
        const inValues = [
          ...new Set(
            rows
              .map((row) => row["id"])
              .filter((id) => id !== null && id !== undefined)
              .map((id) => {
                if (!via) return id;
                const ref = Polymorphic.refValue(via.ref, via.type, id);
                return via.ref.layout === "json" ? JSON.stringify(ref) : ref;
              }),
          ),
        ];
        const children =
          inValues.length === 0
            ? []
            : await this.attachIncludes(
                await this.withConditions(
                  this.raw.selectFrom(node.table).selectAll(),
                  node.conditions,
                )
                  .where(node.foreignKey, "in", inValues)
                  .execute(),
                node.children,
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
          row[node.key] = node.kind === "hasMany" ? mine : (mine[0] ?? null);
        }
      }
    }
    return rows;
  }

  async count(query: Query.Select): Promise<number> {
    // limit/offset in the IR bound the counted set (count the page, not the
    // table) — that needs a subquery.
    if (query.limit !== undefined || query.offset !== undefined) {
      let inner = this.raw.selectFrom(query.table).selectAll();
      inner = this.withConditions(inner, query.conditions);
      for (const { column, direction } of query.order)
        inner = inner.orderBy(column, direction);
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
    let qb = this.raw.updateTable(query.table).set(query.changes);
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
    // Nested transactions JOIN the current one (kysely's Transaction cannot
    // open another); matches Orm.transaction's join semantics.
    if (this.db.isTransaction) return fn(this);
    return this.db
      .transaction()
      .execute((trx) => fn(new KyselyAdapter(trx)));
  }
}
