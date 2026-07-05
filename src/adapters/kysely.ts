import type {
  Expression,
  ExpressionBuilder,
  Kysely,
  SqlBool,
} from "kysely";
import type Adapter from "../query/Adapter.js";
import type Query from "../query/Query.js";

// The first real adapter: translates the IR onto a `Kysely<DB>` instance.
// Includes are batched loads — one query per include level, `where fk in
// (...)` — mirroring ActiveRecord's preload; rows come back nested under the
// IncludeNode's key. Postgres semantics match the matcher's built-in
// defaults, so no `matcher` extension is shipped.
export class KyselyAdapter implements Adapter {
  constructor(private readonly db: Kysely<any>) {}

  private compile(
    eb: ExpressionBuilder<any, any>,
    condition: Query.Condition,
  ): Expression<SqlBool> {
    if ("or" in condition)
      return eb.or(condition.or.map((c) => this.compile(eb, c)));
    if ("and" in condition)
      return eb.and(condition.and.map((c) => this.compile(eb, c)));
    if ("not" in condition) return eb.not(this.compile(eb, condition.not));
    const { column, op, value } = condition;
    switch (op) {
      case "eq":
        return value === null ? eb(column, "is", null) : eb(column, "=", value);
      case "neq":
        return value === null
          ? eb(column, "is not", null)
          : eb(column, "!=", value);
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
    let qb = this.db.selectFrom(query.table).selectAll();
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
                  this.db.selectFrom(node.table).selectAll(),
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
        const ids = [
          ...new Set(
            rows
              .map((row) => row["id"])
              .filter((value) => value !== null && value !== undefined),
          ),
        ];
        const children =
          ids.length === 0
            ? []
            : await this.attachIncludes(
                await this.withConditions(
                  this.db.selectFrom(node.table).selectAll(),
                  node.conditions,
                )
                  .where(node.foreignKey, "in", ids)
                  .execute(),
                node.children,
              );
        const grouped = new Map<unknown, Record<string, unknown>[]>();
        for (const child of children) {
          const key = child[node.foreignKey];
          const group = grouped.get(key);
          if (group) group.push(child);
          else grouped.set(key, [child]);
        }
        for (const row of rows) {
          const mine = grouped.get(row["id"]) ?? [];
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
      let inner = this.db.selectFrom(query.table).selectAll();
      inner = this.withConditions(inner, query.conditions);
      for (const { column, direction } of query.order)
        inner = inner.orderBy(column, direction);
      if (query.limit !== undefined) inner = inner.limit(query.limit);
      if (query.offset !== undefined) inner = inner.offset(query.offset);
      const row = await this.db
        .selectFrom(inner.as("bounded"))
        .select((eb) => eb.fn.countAll().as("count"))
        .executeTakeFirst();
      return Number((row as { count: unknown } | undefined)?.count ?? 0);
    }
    let qb = this.db
      .selectFrom(query.table)
      .select((eb) => eb.fn.countAll().as("count"));
    qb = this.withConditions(qb, query.conditions);
    const row = await qb.executeTakeFirst();
    return Number((row as { count: unknown } | undefined)?.count ?? 0);
  }

  async update(query: Query.Update): Promise<number> {
    let qb = this.db.updateTable(query.table).set(query.changes);
    qb = this.withConditions(qb, query.conditions);
    const result = await qb.executeTakeFirst();
    return Number(result?.numUpdatedRows ?? 0n);
  }

  async delete(query: Query.Delete): Promise<number> {
    let qb = this.db.deleteFrom(query.table);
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
