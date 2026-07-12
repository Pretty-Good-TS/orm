import Adapter from "../../src/query/Adapter.js";
import Distinct from "../../src/query/Distinct.js";
import Matcher from "../../src/query/Matcher.js";
import Polymorphic from "../../src/query/Polymorphic.js";
import type Query from "../../src/query/Query.js";
import TemporalValues from "../../src/query/Temporal.js";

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
    | { method: "group"; query: Query.Group }
    | { method: "update"; query: Query.Update }
    | { method: "delete"; query: Query.Delete }
    | { method: "transaction"; query: null }
  )[] = [];
  tables: { [table: string]: Row[] };
  matcher: Matcher.Extension;
  /** Capable by default (mirrors a real database adapter); construct with
   * `{ correlatedSubqueries: false }` / `{ scalarSubqueries: false }` to
   * exercise core's capability gates. Subqueries need no flag — the
   * matcher's `tables` hook executes them inline; mount
   * `plugins: [lowerUncorrelatedSubqueries()]` to exercise the client-side
   * splitting plan instead. */
  capabilities: {
    readonly correlatedSubqueries: boolean;
    readonly scalarSubqueries: boolean;
  };
  plugins?: readonly Adapter.Plugin[];

  constructor(
    tables: { [table: string]: Row[] } = {},
    options?: {
      matcher?: Matcher.Extension;
      /** Statement middleware — a MOUNTING list like the real surfaces:
       * nested presets and falsy conditionals flatten (`Adapter.PluginEntry`). */
      plugins?: readonly Adapter.PluginEntry[];
      capabilities?: {
        correlatedSubqueries?: boolean;
        scalarSubqueries?: boolean;
        /** Aggregation is capability-by-CONSTRUCTION (method presence);
         * `group: false` hides the method to exercise core's refusal. */
        group?: boolean;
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
    this.plugins =
      options?.plugins === undefined
        ? undefined
        : Adapter.flattenPlugins(options.plugins);
    this.capabilities = {
      correlatedSubqueries: options?.capabilities?.correlatedSubqueries ?? true,
      scalarSubqueries: options?.capabilities?.scalarSubqueries ?? true,
    };
    if (options?.capabilities?.group === false)
      Object.defineProperty(this, "group", { value: undefined });
  }

  private evaluator() {
    return Matcher.create(this.matcher);
  }

  private rowsFor(query: Query.Select): Row[] {
    let rows = this.matchedOrdered(query);
    if (query.offset !== undefined) rows = rows.slice(query.offset);
    if (query.limit !== undefined) rows = rows.slice(0, query.limit);
    return rows;
  }

  /** Filtered and ordered, NOT yet bounded — projection needs the split:
   * SQL applies DISTINCT to the projected tuples BEFORE limit/offset. */
  private matchedOrdered(query: Query.Select): Row[] {
    const matcher = this.evaluator();
    let rows = (this.tables[query.table] ?? []).filter((row) =>
      matcher.evaluateAll(query.conditions, row, query.table),
    );
    for (const entry of [...query.order].reverse()) {
      // A scalar entry orders by the per-row subquery value (the matcher
      // evaluates it through the same tables hook as scalar conditions).
      const valueOf =
        "scalar" in entry
          ? (row: Row) => matcher.scalar(entry.scalar, row, query.table)
          : (row: Row) => row[entry.column];
      rows = [...rows].sort((a, b) => {
        // ORDER BY over untyped row values: Temporal values through their
        // own total order (their valueOf throws by design); otherwise JS's
        // polymorphic `<` coercion is the deliberate stand-in for SQL
        // comparison on the seeded fixtures. NULLs sort as +infinity
        // (Postgres: NULLS LAST ascending, FIRST descending) — scalar
        // values are NULL for every empty set, so placement matters here.
        const l = valueOf(a) as any;
        const r = valueOf(b) as any;
        const lNull = l === null || l === undefined;
        const rNull = r === null || r === undefined;
        const cmp =
          lNull || rNull
            ? (lNull ? 1 : 0) - (rNull ? 1 : 0)
            : TemporalValues.compare(l, r) ?? (l < r ? -1 : l > r ? 1 : 0);
        return entry.direction === "asc" ? cmp : -cmp;
      });
    }
    return rows;
  }

  private attach(rows: Row[], nodes: readonly Query.IncludeNode[]): Row[] {
    if (nodes.length === 0) return rows;
    const matcher = this.evaluator();
    return rows.map((row) => {
      const out: Row = { ...row };
      for (const node of nodes) {
        if (node.kind === "aggregate") {
          // The scalar's VALUE for this parent row, through the same
          // matcher fold that evaluates scalar conditions and order
          // entries — full SQL-semantics parity by construction.
          out[node.alias] = matcher.scalar(node.scalar, row, node.parentTable);
          continue;
        }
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
    const projection = query.projection;
    if (projection === undefined)
      return this.attach(this.rowsFor(query), query.includes);
    // Projects directly — full parity by construction: entries map per row
    // (`matcher.scalar` for scalar entries, the same fold that evaluates
    // scalar conditions and order entries) under the positional aliases;
    // DISTINCT dedupes the raw tuples BEFORE limit/offset, like SQL.
    const matcher = this.evaluator();
    let rows = this.matchedOrdered(query).map((row) => {
      const out: Row = {};
      projection.entries.forEach((entry, index) => {
        out[`$p:${index}`] =
          "column" in entry.value
            ? row[entry.value.column] ?? null
            : matcher.scalar(entry.value.scalar, row, query.table);
      });
      return out;
    });
    if (projection.distinct)
      rows = [...Distinct.rows(rows, projection.entries.length)];
    if (query.offset !== undefined) rows = rows.slice(query.offset);
    if (query.limit !== undefined) rows = rows.slice(0, query.limit);
    return rows;
  }

  async count(query: Query.Select) {
    this.calls.push({ method: "count", query });
    // limit/offset bound the counted set — same semantics as KyselyAdapter.
    return this.rowsFor(query).length;
  }

  /** Full matcher parity by construction: same-table grouping over the
   * seeded rows — WHERE through the Matcher, partition by the key columns'
   * SEMANTIC identity (JSON keys group structurally, like jsonb GROUP BY;
   * NULL keys group together), SQL aggregate semantics (NULL data never
   * contributes; empty input → count 0, others null), HAVING through the
   * default operator evaluators (3VL: a null aggregate compares UNKNOWN). */
  async group(query: Query.Group) {
    this.calls.push({ method: "group", query });
    const matcher = this.evaluator();
    const rows = (this.tables[query.table] ?? []).filter((row) =>
      matcher.evaluateAll(query.conditions, row, query.table),
    );
    // Canonical form for grouping keys: sorted object keys (jsonb ignores
    // property order), Dates by instant, Temporal values by kind + ISO text.
    const normalize = (value: unknown): unknown =>
      value instanceof Date
        ? { $date: value.getTime() }
        : TemporalValues.is(value)
          ? { $temporal: `${TemporalValues.kindOf(value)}:${value.toString()}` }
          : Array.isArray(value)
            ? value.map(normalize)
            : value !== null && typeof value === "object"
              ? Object.fromEntries(
                  Object.keys(value)
                    .sort()
                    .map((key) => [key, normalize((value as Row)[key])]),
                )
              : value;
    const groups = new Map<string, Row[]>();
    if (query.keys.length === 0)
      // The whole-relation form: exactly one group, empty input included.
      groups.set("", rows);
    else
      for (const row of rows) {
        const key = JSON.stringify(query.keys.map((k) => normalize(row[k]) ?? null));
        const group = groups.get(key);
        if (group) group.push(row);
        else groups.set(key, [row]);
      }
    const aggregate = (
      agg: { readonly agg: string; readonly column?: string },
      groupRows: Row[],
    ): unknown => {
      if (agg.agg === "count" && agg.column === undefined) return groupRows.length;
      const values = groupRows
        .map((row) => row[agg.column!])
        .filter((value) => value !== null && value !== undefined);
      if (agg.agg === "count") return values.length;
      if (values.length === 0) return null;
      if (agg.agg === "sum")
        return values.reduce((a: any, b: any) => a + b, 0);
      if (agg.agg === "avg")
        return (
          (values.reduce((a: any, b: any) => a + b, 0) as number) / values.length
        );
      const comparable = (value: unknown) =>
        value instanceof Date ? value.getTime() : (value as any);
      const before = (x: unknown, y: unknown) => {
        const t = TemporalValues.compare(x, y);
        return t !== undefined ? t < 0 : comparable(x) < comparable(y);
      };
      return values.reduce((a, b) =>
        agg.agg === "min" ? (before(b, a) ? b : a) : before(a, b) ? b : a,
      );
    };
    const out: Row[] = [];
    for (const groupRows of groups.values()) {
      const passes = query.having.every((having) => {
        const evaluator = Matcher.defaults[having.op]!;
        return evaluator(aggregate(having, groupRows), having.value) === true;
      });
      if (!passes) continue;
      const row: Row = {};
      for (const key of query.keys) row[key] = groupRows[0]?.[key] ?? null;
      for (const [alias, agg] of Object.entries(query.aggregates))
        row[alias] = aggregate(agg, groupRows);
      out.push(row);
    }
    return out;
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
