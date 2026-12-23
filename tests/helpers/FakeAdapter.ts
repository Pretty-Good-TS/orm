import Adapter from "../../src/query/Adapter.js";
import Failure from "../../src/query/Failure.js";
import Orm from "../../src/Orm.js";
import Distinct from "../../src/query/Distinct.js";
import Matcher from "../../src/query/Matcher.js";
import Polymorphic from "../../src/query/Polymorphic.js";
import Query from "../../src/query/Query.js";
import Column from "../../src/model/Column.js";
import Reflect_ from "../../src/model/Reflect.js";
import { arrays } from "../../src/plugins/arrays.js";
// Side-effect: installs the Temporal global the seed normalization reads.
import "../../src/query/Temporal.js";

const temporalClasses = [
  Temporal.Instant,
  Temporal.PlainDateTime,
  Temporal.PlainDate,
  Temporal.PlainTime,
  Temporal.Duration,
];
const isTemporal = (value: unknown): value is { toString(): string } =>
  temporalClasses.some((type) => value instanceof type);

type Row = { [column: string]: unknown };

/** One select's shared belongsTo children: per include node, the attached
 * object built for each matched table row (see `attach`). */
type Shared = Map<Query.IncludeNode, Map<Row, Row>>;

/** A stored polymorphic ref the walk cannot read is the typed decode
 * failure on the model whose row holds it, as in core and in the
 * lower-includes plugin (`Failure.decodingSync`); `Execute.lift` passes
 * it through unclassified. */
const reading = Failure.decodingSync;

const sharedChild = (shared: Shared, node: Query.IncludeNode, match: Row, build: () => Row): Row => {
  let byRow = shared.get(node);
  if (byRow === undefined) {
    byRow = new Map();
    shared.set(node, byRow);
  }
  const existing = byRow.get(match);
  if (existing !== undefined) return existing;
  const built = build();
  byRow.set(match, built);
  return built;
};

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
    | { method: "insert"; query: Query.Insert }
    | { method: "update"; query: Query.Update }
    | { method: "delete"; query: Query.Delete }
    | { method: "begin" | "commit" | "rollback"; query: null }
  )[] = [];
  /** Set to make the next commit reject (classified by `classifyError`). */
  failCommit: Error | undefined;
  /** Set to make the next rollback THROW synchronously (a driver asserting
   * its state), the harder case for "a rollback failure never masks". */
  failRollback: Error | undefined;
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
    readonly compositeComparisons: boolean;
    /** First rows (`Scalar.first`, `Select.first`) run through the
     * matcher's `sorted`; `false` exercises core's gates. */
    readonly firstRowSubqueries: boolean;
    readonly firstRowPerGroup: boolean;
    /** The fake names conflict targets like Postgres unless told
     * otherwise (`{ conflictTargets: false }` reads like MySQL: any
     * declared unique set conflicts). */
    readonly conflictTargets: boolean;
    /** The walk filters, nests and annotates each target of a
     * polymorphic node; `false` exercises core's gate. */
    readonly polymorphicTargetIncludes: boolean;
    /** Rows hold canonical text and the matcher compares json by value. */
    readonly jsonEquality: true;
    /** The executor is the matcher, which evaluates the array operators
     * the default `arrays()` plugin defines. */
    readonly arrayColumns: true;
  };
  /** Declared unique column sets per table (`unique: { accounts: [["email"]] }`):
   * what `onConflict` resolves against and what a plain duplicate insert
   * violates. The primary key `id` is always unique. */
  readonly unique: { readonly [table: string]: readonly (readonly string[])[] };
  /** The dialect whose NULL placement ORDER BY mirrors (Adapter.nullsFirst). */
  readonly dialect: Adapter.Dialect;
  plugins?: readonly Adapter.Plugin[];

  constructor(
    tables: { [table: string]: Row[] } = {},
    options?: {
      matcher?: Matcher.Extension;
      /** Model classes whose tables this adapter holds — what ORDER BY,
       * min/max, and comparison conditions read a column's KIND from
       * (temporal text does not sort as the values do). Without it, those
       * fall back to the primitives' order, which is right for numbers and
       * plain text. Equality never needs it. Resolved lazily, like the
       * plugins' `models` registries (reflecting at construction could hit
       * a circular import's TDZ). */
      models?: readonly { readonly modelName: string }[];
      /** Statement middleware — a MOUNTING list like the real surfaces:
       * nested presets and falsy conditionals flatten (`Adapter.PluginEntry`),
       * the defaults (`arrays()`) come after, and the function form edits
       * them. */
      plugins?: Adapter.Base.Options<unknown, unknown>["plugins"];
      /** Declared, never sniffed; defaults to Postgres like the test rig. */
      dialect?: Adapter.Dialect;
      /** Unique column sets per table, the fake's stand-in for unique
       * indexes (writes.md §10). */
      unique?: { readonly [table: string]: readonly (readonly string[])[] };
      capabilities?: {
        correlatedSubqueries?: boolean;
        scalarSubqueries?: boolean;
        compositeComparisons?: boolean;
        firstRowSubqueries?: boolean;
        firstRowPerGroup?: boolean;
        conflictTargets?: boolean;
        polymorphicTargetIncludes?: boolean;
        /** Aggregation is capability-by-CONSTRUCTION (method presence);
         * `group: false` hides the method to exercise core's refusal. */
        group?: boolean;
      };
    },
  ) {
    // The fixture is a typed database: temporal values are STORED as the ISO
    // text a driver hands back, which is what the text-only codecs decode
    // and what the IR carries for condition values. Seeds may still be
    // written as Temporal instances for readability; the fixture normalizes
    // them in place against the ORM's own Temporal global (the ORM installs
    // it and tolerates no second implementation).
    for (const rows of Object.values(tables))
      for (const row of rows)
        for (const [column, value] of Object.entries(row))
          if (isTemporal(value)) row[column] = value.toString();
    this.tables = tables;
    this.dialect = options?.dialect ?? "postgres";
    const models = options?.models ?? [];
    let columnsByTable: Map<string, { readonly [column: string]: Column.Any }> | undefined;
    const columns = (table: string) => {
      columnsByTable ??= new Map(
        models.map((cls) => {
          const meta = Reflect_.of(cls);
          return [meta.table, meta.columnsByName];
        }),
      );
      return columnsByTable.get(table);
    };
    // The table hook (for subquery/exists evaluation) closes over the data;
    // on `matcher` (not just the private evaluator) so record-side preload
    // serving gets it too. The columns hook likewise.
    this.matcher = {
      tables: (table: string) => this.tables[table] ?? [],
      columns,
      ...options?.matcher,
    };
    const given = options?.plugins;
    this.plugins = Adapter.flattenPlugins(
      typeof given === "function" ? given([arrays()]) : [...(given ?? []), arrays()],
    );
    this.unique = options?.unique ?? {};
    this.capabilities = {
      correlatedSubqueries: options?.capabilities?.correlatedSubqueries ?? true,
      scalarSubqueries: options?.capabilities?.scalarSubqueries ?? true,
      compositeComparisons: options?.capabilities?.compositeComparisons ?? true,
      firstRowSubqueries: options?.capabilities?.firstRowSubqueries ?? true,
      firstRowPerGroup: options?.capabilities?.firstRowPerGroup ?? true,
      conflictTargets: options?.capabilities?.conflictTargets ?? true,
      polymorphicTargetIncludes: options?.capabilities?.polymorphicTargetIncludes ?? true,
      jsonEquality: true,
      arrayColumns: true,
    };
    if (options?.capabilities?.group === false)
      Object.defineProperty(this, "group", { value: undefined });
  }

  private evaluator() {
    return Matcher.forAdapter(this);
  }

  /** The declared kind of `table.column`, when `models` covers the table. */
  private kindOf(table: string, column: string | undefined): Column.Kind | undefined {
    if (column === undefined) return undefined;
    const schema = this.matcher.columns?.(table)?.[column];
    return schema === undefined ? undefined : Column.info(schema).kind;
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
    // `first`: of the matching rows, the first under its order for each
    // value of `per` (NULLs are one group, as PARTITION BY has them), kept
    // only if it passes `filter`.
    const first = query.first;
    if (first !== undefined) {
      const seen = new Set<unknown>();
      rows = matcher
        .sorted(rows, first.order, query.table)
        .filter((row) => {
          const group = row[first.per] ?? null;
          if (seen.has(group)) return false;
          seen.add(group);
          return true;
        })
        .filter((row) => matcher.evaluateAll(first.filter ?? [], row, query.table));
    }
    for (const entry of [...query.order].reverse()) {
      // Each row's key is computed ONCE (a scalar leaf is a per-row
      // subquery through the tables hook; a derivation runs its evaluator),
      // then the rows sort by key; the comparator never re-evaluates.
      const keys = new Map<Row, unknown>(
        rows.map((row) => [row, matcher.operand(entry.operand, row, query.table)]),
      );
      const valueOf = (row: Row) => keys.get(row);
      // The entry orders in its operand's declared kind.
      const kind = matcher.operandKind(entry.operand, query.table);
      rows = [...rows].sort((a, b) => {
        // ORDER BY over wire-form row values: by the column's declared kind
        // when `models` knows it (temporal text parses back and orders as
        // the values do); otherwise JS's polymorphic `<` coercion is the
        // deliberate stand-in for SQL comparison on the seeded fixtures.
        // NULLs take the declared dialect's placement unless the entry says
        // otherwise; scalar values are NULL for every empty set, so
        // placement matters here.
        const l = valueOf(a) as any;
        const r = valueOf(b) as any;
        const first =
          entry.nulls === undefined
            ? Adapter.nullsFirst(this.dialect, entry.direction)
            : entry.nulls === "first";
        const lNull = l === null || l === undefined;
        const rNull = r === null || r === undefined;
        if (lNull || rNull) {
          if (lNull && rNull) return 0;
          // `first` is about the final order, so it applies directly rather
          // than through the direction flip below.
          return (lNull ? -1 : 1) * (first ? 1 : -1);
        }
        const cmp = Column.compare(kind, l, r) ?? (l < r ? -1 : l > r ? 1 : 0);
        return entry.direction === "asc" ? cmp : -cmp;
      });
    }
    return rows;
  }

  /** Annotation entries evaluated per row through the matcher (the same
   * fold that evaluates scalar conditions and order entries), attached
   * under the positional aliases. Full parity by construction. */
  private annotate(
    rows: Row[],
    annotations: Query.Annotations | undefined,
    table: string,
    matcher: Matcher.Instance = this.evaluator(),
  ): Row[] {
    if (annotations === undefined || annotations.entries.length === 0) return rows;
    return rows.map((row) => {
      const out: Row = { ...row };
      annotations.entries.forEach((entry, index) => {
        out[`$a:${index}`] = matcher.operand(entry, row, table) ?? null;
      });
      return out;
    });
  }

  /** Includes as batched lookups returning nested rows. A belongsTo or
   * polymorphic match is ONE attached object per (include node, matched
   * table row) across the whole select, pointed at by every parent that
   * references it, the way the reference plan shares rows
   * (immutable-records.md "FakeAdapter shares belongsTo children"); the
   * memo is keyed by node and table row, never by row alone, because two
   * nodes on one table carry different subtrees and must stay two objects.
   * Every belongsTo node shares, the inner nodes of a through path
   * included (so a through target reached from two owners is one object).
   * hasMany and hasOne children have one parent each and are not shared. */
  private attach(
    rows: Row[],
    nodes: readonly Query.IncludeNode[],
    shared: Shared,
    model: string,
  ): Row[] {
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
          const parsed = reading(model, () => Polymorphic.read(node.ref, row));
          const branch =
            parsed && node.targets.find((target) => target.type === parsed.type);
          // The id as the target's id column holds it, by layout and kind.
          const id = branch
            ? reading(model, () => Polymorphic.targetId(node.ref, parsed!, branch.idKind))
            : undefined;
          const match = branch
            ? (this.tables[branch.table] ?? []).find(
                (child) =>
                  String(child["id"]) === String(id) &&
                  matcher.evaluateAll(branch.conditions ?? [], child, branch.table),
              )
            : undefined;
          out[node.key] =
            branch && match
              ? sharedChild(shared, node, match, () => {
                  const annotated = this.annotate([{ ...match }], branch.annotations, branch.table, matcher);
                  return this.attach(annotated, branch.children ?? [], shared, branch.model)[0]!;
                })
              : null;
          continue;
        }
        const candidates = (this.tables[node.table] ?? []).filter((child) =>
          matcher.evaluateAll(node.conditions, child, node.table),
        );
        // Annotations ride the rows that attach to THIS parent (the node's
        // fetch), evaluated once per attached row.
        const annotated = (matched: Row[]) =>
          this.annotate(matched, node.annotations, node.table, matcher);
        if (node.kind === "belongsTo") {
          const match =
            candidates.find((child) => child["id"] === row[node.foreignKey]) ??
            null;
          out[node.key] = match
            ? sharedChild(
                shared,
                node,
                match,
                () => this.attach(annotated([match]), node.children, shared, node.model)[0]!,
              )
            : null;
        } else {
          // `via`: join values are whole refs computed from owner type + id
          // (single-column polymorphic layouts); plain ids otherwise.
          const via = node.via;
          const wanted =
            via && row["id"] != null
              ? Polymorphic.key(via.ref, Polymorphic.refValue(via.ref, via.type, row["id"]))
              : undefined;
          // A child whose stored ref cannot be read never matches: the
          // batched predicate `ref IN (owner refs)` is false for it in SQL,
          // so the has side never surfaces it (the fan-out and the lazy
          // read do, on the row that holds it).
          const matches = candidates.filter((child) =>
            via
              ? wanted !== undefined && Polymorphic.tryKey(via.ref, child[node.foreignKey]) === wanted
              : child[node.foreignKey] === row["id"],
          );
          // A first-row hasOne: the first under the order, kept only if it
          // passes the node's filter.
          const ordered =
            node.first === undefined ? matches[0] : matcher.sorted(matches, node.first.order, node.table)[0];
          const first =
            ordered !== undefined && matcher.evaluateAll(node.first?.filter ?? [], ordered, node.table)
              ? ordered
              : undefined;
          out[node.key] =
            node.kind === "hasMany"
              ? this.attach(annotated(matches), node.children, shared, node.model)
              : first
                ? this.attach(annotated([first]), node.children, shared, node.model)[0]!
                : null;
        }
      }
      return out;
    });
  }

  async select(query: Query.Select) {
    this.calls.push({ method: "select", query });
    const projection = query.projection;
    // Rows leave as copies, the way driver rows are fresh objects: whoever
    // receives them through the stack owns them (lower-projection annotates
    // in place, lower-includes attaches in place), and the store is never
    // touched. `annotate` and `attach` copy as they work, so the flat path
    // copies only when neither runs.
    if (projection === undefined) {
      const rows = this.rowsFor(query);
      const copied =
        query.includes.length > 0 || (query.annotations?.entries.length ?? 0) > 0
          ? rows
          : rows.map((row) => ({ ...row }));
      return this.attach(
        this.annotate(copied, query.annotations, query.table),
        query.includes,
        new Map(),
        query.model,
      );
    }
    // Projects directly — full parity by construction: entries map per row
    // (`matcher.scalar` for scalar entries, the same fold that evaluates
    // scalar conditions and order entries) under the positional aliases;
    // DISTINCT dedupes the raw tuples BEFORE limit/offset, like SQL.
    const matcher = this.evaluator();
    let rows = this.matchedOrdered(query).map((row) => {
      const out: Row = {};
      projection.entries.forEach((entry, index) => {
        out[`$p:${index}`] = matcher.operand(entry.value, row, query.table) ?? null;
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
    // property order). Temporal values are already ISO text in the stored
    // rows, so durations bucket by written form, matching the matcher's
    // by-form equality.
    const normalize = (value: unknown): unknown =>
      Array.isArray(value)
        ? value.map(normalize)
        : value !== null && typeof value === "object"
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((key) => [key, normalize((value as Row)[key])]),
            )
          : value;
    const keys = query.keys;
    // Each row's key values, evaluated once: a column read or a derivation
    // through the matcher. Kept beside the bucket so the output row carries
    // them under the positional alias.
    const keyValues = new Map<string, readonly unknown[]>();
    const groups = new Map<string, Row[]>();
    if (keys.length === 0)
      // The whole-relation form: exactly one group, empty input included.
      groups.set("", rows);
    else {
      // A json key buckets by VALUE: its wire text parses before
      // normalizing, so key order in the stored text does not split a
      // group. The bucket's key value stays the stored text (the builder
      // decodes it through the column). Kinds resolve once per statement.
      const jsonKey = keys.map((k) => matcher.operandKind(k, query.table) === "json");
      for (const row of rows) {
        const values = keys.map((k) => matcher.operand(k, row, query.table) ?? null);
        const key = JSON.stringify(
          values.map((value, i) => {
            const parsed =
              jsonKey[i] && typeof value === "string" ? (JSON.parse(value) as unknown) : value;
            return normalize(parsed) ?? null;
          }),
        );
        const group = groups.get(key);
        if (group) group.push(row);
        else {
          groups.set(key, [row]);
          keyValues.set(key, values);
        }
      }
    }
    const aggregate = (agg: Query.GroupAggregate, groupRows: Row[]): unknown => {
      const operand = agg.operand;
      if (agg.agg === "count" && operand === undefined) return groupRows.length;
      const values = groupRows
        .map((row) => matcher.operand(operand!, row, query.table))
        .filter((value) => value !== null && value !== undefined);
      if (agg.agg === "count") return values.length;
      if (values.length === 0) return null;
      if (agg.agg === "sum")
        return values.reduce((a: any, b: any) => a + b, 0);
      if (agg.agg === "avg")
        return (
          (values.reduce((a: any, b: any) => a + b, 0) as number) / values.length
        );
      const kind = matcher.operandKind(operand!, query.table);
      const before = (x: unknown, y: unknown) => {
        const t = Column.compare(kind, x, y);
        return t !== undefined ? t < 0 : (x as any) < (y as any);
      };
      return values.reduce((a, b) =>
        agg.agg === "min" ? (before(b, a) ? b : a) : before(a, b) ? b : a,
      );
    };
    const out: Row[] = [];
    for (const [groupKey, groupRows] of groups) {
      const passes = query.having.every((having) => {
        const evaluator = Matcher.defaults[having.op]!;
        const column =
          having.agg === "min" || having.agg === "max"
            ? matcher.operandColumn(having.operand!, query.table)
            : undefined;
        return (
          evaluator(aggregate(having, groupRows), having.value, { column }) === true
        );
      });
      if (!passes) continue;
      const row: Row = {};
      keyValues.get(groupKey)?.forEach((value, i) => (row[`$g:${i}`] = value));
      for (const [alias, agg] of Object.entries(query.aggregates))
        row[alias] = aggregate(agg, groupRows);
      out.push(row);
    }
    return out;
  }

  /** The insert statement with SQL semantics (writes.md §10): rows are
   * appended as given, a missing `id` filled with max plus one the way a
   * serial column fills it; a conflict is a row equal on every column of
   * a declared unique set (or on `id`), resolved by `onConflict` (skip,
   * or write the listed columns from the new row onto the existing one)
   * and otherwise a rejection carrying a `UniqueViolation`-shaped cause,
   * which `classifyError` wraps. A named target must be a declared unique
   * set or the primary key, as Postgres refuses a target with no index;
   * without a target every unique set conflicts, the MySQL reading.
   * `returning` hands back copies of the rows written (inserted or
   * updated), else the count. */
  async insert(query: Query.Insert): Promise<readonly Row[] | number> {
    this.calls.push({ method: "insert", query });
    const rows = (this.tables[query.table] ??= []);
    const sets = [["id"], ...(this.unique[query.table] ?? [])];
    const target = query.onConflict?.target;
    if (target !== undefined) {
      const declared = sets.some(
        (set) => set.length === target.length && set.every((column) => target.includes(column)),
      );
      if (!declared)
        throw new Error(
          `FakeAdapter: there is no unique index matching the ON CONFLICT ` +
            `specification (${target.join(", ")}) on "${query.table}".`,
        );
    }
    const candidates = target === undefined ? sets : [target];
    const conflicting = (row: Row): { existing: Row; set: readonly string[] } | undefined => {
      for (const set of candidates) {
        if (set.some((column) => row[column] === null || row[column] === undefined)) continue;
        const existing = rows.find((other) => set.every((column) => other[column] === row[column]));
        if (existing !== undefined) return { existing, set };
      }
      return undefined;
    };
    const written: Row[] = [];
    for (const given of query.rows) {
      const row: Row = { ...given };
      const hit = conflicting(row);
      if (hit !== undefined) {
        const action = query.onConflict?.action;
        if (action === undefined)
          throw Object.assign(
            new Error(
              `duplicate key value violates unique constraint "${query.table}.${hit.set.join("_")}"`,
            ),
            { _tag: "UniqueViolation", constraint: `${query.table}.${hit.set.join("_")}` },
          );
        if (action === "nothing") continue;
        for (const column of action.update) hit.existing[column] = row[column];
        written.push(hit.existing);
        continue;
      }
      if (row["id"] === undefined) {
        const ids = rows.map((other) => other["id"]).filter((id): id is number => typeof id === "number");
        row["id"] = ids.length === 0 ? 1 : Math.max(...ids) + 1;
      }
      // Like a database: a column the row leaves out takes its declared
      // default, or NULL when nullable, when `models` covers the table.
      for (const [column, schema] of Object.entries(this.matcher.columns?.(query.table) ?? {}))
        if (row[column] === undefined) {
          const info = Column.info(schema);
          if (info.default !== undefined) row[column] = Column.encode(schema, info.default);
          else if (Column.isNullable(schema)) row[column] = null;
        }
      rows.push(row);
      written.push(row);
    }
    return query.returning ? written.map((row) => ({ ...row })) : written.length;
  }

  async update(query: Query.Update): Promise<readonly Row[] | number> {
    this.calls.push({ method: "update", query });
    const matcher = this.evaluator();
    const affected: Row[] = [];
    for (const row of this.tables[query.table] ?? [])
      if (matcher.evaluateAll(query.conditions, row, query.table)) {
        Object.assign(row, query.changes);
        affected.push(row);
      }
    return query.returning ? affected.map((row) => ({ ...row })) : affected.length;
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

  /** The authoring primitive (effect.md §7): the fake has no isolation, so
   * a transaction is itself with commit and rollback recorded. */
  async begin(): Promise<Adapter.Transaction> {
    this.calls.push({ method: "begin", query: null });
    return {
      adapter: this,
      commit: async () => {
        this.calls.push({ method: "commit", query: null });
        if (this.failCommit) {
          const error = this.failCommit;
          this.failCommit = undefined;
          throw error;
        }
      },
      rollback: () => {
        this.calls.push({ method: "rollback", query: null });
        if (this.failRollback) {
          const error = this.failRollback;
          this.failRollback = undefined;
          throw error;
        }
        return Promise.resolve();
      },
    };
  }

  /** The callback form, derived from `begin` the way `Adapter.Base`
   * derives it (the fake implements the interface directly). */
  transaction<T>(fn: (tx: Adapter) => Promise<T>): Promise<T> {
    return Adapter.transactionOver(this, fn);
  }

  /** The fake declares no failure type: everything classifies into core's
   * QueryFailed. A failure the stack already produced (a `DecodeFailed` the
   * walk raised, an inner statement's failure rethrown by a promise-style
   * plugin) never reaches this: `Execute.lift` passes it through. */
  classifyError(error: unknown): Orm.QueryFailed {
    return new Orm.QueryFailed({ cause: error });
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

/** A driver's transaction-scoped adapter over `adapter`: `begin` answers
 * `joined` with a no-op commit, as the kysely adapter does inside a
 * transaction, so the ORM never sees the real commit. */
export const driverTransaction = (adapter: FakeAdapter): FakeAdapter => {
  const raw: FakeAdapter = Object.create(adapter);
  Object.defineProperty(raw, "begin", {
    value: async (): Promise<Adapter.Transaction> => ({
      adapter: raw,
      commit: async () => {},
      rollback: async () => {},
      joined: true,
    }),
    writable: true,
    configurable: true,
  });
  raw.calls = [];
  return raw;
};
