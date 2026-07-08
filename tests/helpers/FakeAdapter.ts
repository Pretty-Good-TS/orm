import type Adapter from "../../src/query/Adapter.js";
import Matcher from "../../src/query/Matcher.js";
import Polymorphic from "../../src/query/Polymorphic.js";
import type Query from "../../src/query/Query.js";

type Row = { [column: string]: unknown };

/**
 * A recording in-memory adapter: every call is logged (IR assertions), and
 * queries run against plain seeded tables — conditions through the default
 * Matcher, includes as batched lookups returning nested rows.
 */
export class FakeAdapter implements Adapter {
  calls: (
    | { method: "select"; query: Query.Select }
    | { method: "count"; query: Query.Select }
    | { method: "update"; query: Query.Update }
    | { method: "delete"; query: Query.Delete }
    | { method: "transaction"; query: null }
  )[] = [];
  tables: { [table: string]: Row[] };
  matcher: Matcher.Extension;
  /** Capable by default (mirrors a real database adapter); construct with
   * `{ capabilities: { subqueryConditions: false } }` to exercise the
   * client-side lowering plan, or `{ correlatedSubqueries: false }` to
   * exercise core's capability gate. */
  capabilities: {
    readonly subqueryConditions: boolean;
    readonly correlatedSubqueries: boolean;
  };

  constructor(
    tables: { [table: string]: Row[] } = {},
    options?: {
      matcher?: Matcher.Extension;
      capabilities?: {
        subqueryConditions?: boolean;
        correlatedSubqueries?: boolean;
      };
    },
  ) {
    this.tables = tables;
    // The table hook (for subquery/exists evaluation) closes over the data;
    // on `matcher` (not just the private evaluator) so record-side preload
    // serving gets it too.
    this.matcher = {
      tables: (table: string) => this.tables[table] ?? [],
      ...options?.matcher,
    };
    this.capabilities = {
      subqueryConditions: options?.capabilities?.subqueryConditions ?? true,
      correlatedSubqueries: options?.capabilities?.correlatedSubqueries ?? true,
    };
  }

  private evaluator() {
    return Matcher.create(this.matcher);
  }

  private rowsFor(query: Query.Select): Row[] {
    const matcher = this.evaluator();
    let rows = (this.tables[query.table] ?? []).filter((row) =>
      matcher.evaluateAll(query.conditions, row, query.table),
    );
    for (const { column, direction } of [...query.order].reverse())
      rows = [...rows].sort((a, b) => {
        // ORDER BY over untyped row values: JS's polymorphic `<` coercion is
        // the deliberate stand-in for SQL comparison on the seeded fixtures.
        const l = a[column] as any;
        const r = b[column] as any;
        const cmp = l < r ? -1 : l > r ? 1 : 0;
        return direction === "asc" ? cmp : -cmp;
      });
    if (query.offset !== undefined) rows = rows.slice(query.offset);
    if (query.limit !== undefined) rows = rows.slice(0, query.limit);
    return rows;
  }

  private attach(rows: Row[], nodes: readonly Query.IncludeNode[]): Row[] {
    if (nodes.length === 0) return rows;
    const matcher = this.evaluator();
    return rows.map((row) => {
      const out: Row = { ...row };
      for (const node of nodes) {
        if (node.kind === "polymorphicBelongsTo") {
          const parsed = Polymorphic.read(node.ref, row);
          const branch =
            parsed && node.targets.find((target) => target.type === parsed.type);
          const id = branch
            ? node.ref.layout === "delimited"
              ? Polymorphic.convertId(branch.idKind, parsed!.id)
              : parsed!.id
            : undefined;
          const match = branch
            ? (this.tables[branch.table] ?? []).find(
                (child) => String(child["id"]) === String(id),
              )
            : undefined;
          out[node.key] = match ? { ...match } : null;
          continue;
        }
        const candidates = (this.tables[node.table] ?? []).filter((child) =>
          matcher.evaluateAll(node.conditions, child, node.table),
        );
        if (node.kind === "belongsTo") {
          const match =
            candidates.find((child) => child["id"] === row[node.foreignKey]) ??
            null;
          out[node.key] = match ? this.attach([match], node.children)[0]! : null;
        } else {
          // `via`: join values are whole refs computed from owner type + id
          // (single-column polymorphic layouts); plain ids otherwise.
          const via = node.via;
          const wanted =
            via && row["id"] != null
              ? Polymorphic.key(Polymorphic.refValue(via.ref, via.type, row["id"]))
              : undefined;
          const matches = candidates.filter((child) =>
            via
              ? wanted !== undefined &&
                Polymorphic.key(child[node.foreignKey]) === wanted
              : child[node.foreignKey] === row["id"],
          );
          out[node.key] =
            node.kind === "hasMany"
              ? this.attach(matches, node.children)
              : matches[0]
                ? this.attach([matches[0]], node.children)[0]!
                : null;
        }
      }
      return out;
    });
  }

  async select(query: Query.Select) {
    this.calls.push({ method: "select", query });
    return this.attach(this.rowsFor(query), query.includes);
  }

  async count(query: Query.Select) {
    this.calls.push({ method: "count", query });
    // limit/offset bound the counted set — same semantics as KyselyAdapter.
    return this.rowsFor(query).length;
  }

  async update(query: Query.Update) {
    this.calls.push({ method: "update", query });
    const matcher = this.evaluator();
    let affected = 0;
    for (const row of this.tables[query.table] ?? [])
      if (matcher.evaluateAll(query.conditions, row, query.table)) {
        Object.assign(row, query.changes);
        affected += 1;
      }
    return affected;
  }

  async delete(query: Query.Delete) {
    this.calls.push({ method: "delete", query });
    const matcher = this.evaluator();
    const rows = this.tables[query.table] ?? [];
    const keep = rows.filter(
      (row) => !matcher.evaluateAll(query.conditions, row, query.table),
    );
    const affected = rows.length - keep.length;
    this.tables[query.table] = keep;
    return affected;
  }

  async transaction<T>(fn: (tx: Adapter) => Promise<T>): Promise<T> {
    this.calls.push({ method: "transaction", query: null });
    return fn(this);
  }

  selects() {
    return this.calls
      .filter((call) => call.method === "select")
      .map((call) => call.query);
  }

  lastSelect(): Query.Select {
    const selects = this.selects();
    if (selects.length === 0) throw new Error("no select was issued");
    return selects[selects.length - 1]!;
  }
}
