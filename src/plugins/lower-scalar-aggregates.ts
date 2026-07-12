import type Adapter from "../query/Adapter.js";
import Distinct from "../query/Distinct.js";
import Matcher from "../query/Matcher.js";
import type Query from "../query/Query.js";

// The DECORRELATION plan for `Query.Scalar`, as statement middleware — the
// scalar cure plugins.md sized, separate from the hydrate-and-filter
// correlated fallback because the common aggregate shape has a better plan:
// a scalar's routing predicate is an equality on the association key BY
// CONSTRUCTION (Query.Scalar's contract), so per-outer-id values come from
// ONE `group` round trip on the target table keyed by the routing FK.
//
// - CONDITION position (the eq-routed plan): run the group, evaluate the
//   comparison per group client-side (3VL through Matcher.defaults — a NULL
//   aggregate compares UNKNOWN and is never in the spliced list), splice the
//   qualifying outer ids as a literal `in` list. The outer statement then
//   executes NATIVELY — count and updateAll/deleteAll included (no
//   fetch-and-count, no two-phase write race). Absent groups (an outer row
//   with no target rows) get SQL's empty-set value — `count` 0, every other
//   aggregate NULL — via a NOT-IN arm over the grouped keys.
// - PROJECTION position (the composed plan): intercept OUTERMOST, rewrite to
//   a column-only projection plus the routing outer column, delegate inward
//   through `context.run` (native projection or the lower-projection plugin
//   handles the residue), merge per-outer-id values from the group round
//   trip, and HOIST `distinct` — dedupe FULL tuples after the merge (a
//   distinct delegate would collapse rows differing only in scalar values),
//   with limit/offset hoisted alongside (SQL bounds AFTER distinct).
//
// Contributes `scalarSubqueries` — mounting opens the gate for EVERY scalar
// position (contributions are boolean, gates per-flag), so every shape v1
// cannot execute intercept-and-throws its own named error (the partial-cure
// rule, plugins.md): scalar-vs-outer-column (no per-group constant),
// multi-hop chains, order position, singular-path columns, include-node
// scalars, and scalars under NOT (a spliced list is two-valued — NOT of
// UNKNOWN stays UNKNOWN, NOT of a spliced FALSE would select). Requires the
// adapter to have `group`. Mount order is part of the contract: OUTERMOST
// of the lower-projection plugin, so the cure intercepts scalar-carrying
// projections before the column-only plan's backstop throw.
//
// Comparison caveat, recorded: group values are the adapter's RAW layer, so
// `count`/`sum`/`avg` normalize numerically before comparing, while
// `min`/`max` compare raw against the (decoded-domain) condition value — an
// adapter whose raw layer diverges from the decoded domain for those
// columns should not mount this cure for them.

const PREFIX = "lower-scalar-aggregates:";
const ROUTE_OUT = `Execute through an adapter with native \`scalarSubqueries\`.`;

// ---- walkers (plugins own their walkers — the lowering precedent) --------

const hasScalar = (conditions: readonly Query.Condition[]): boolean =>
  conditions.some((c) =>
    "or" in c
      ? hasScalar(c.or)
      : "and" in c
        ? hasScalar(c.and)
        : "not" in c
          ? hasScalar([c.not])
          : "exists" in c
            ? hasScalar(c.exists.conditions)
            : "scalar" in c
              ? true
              : "subquery" in c
                ? hasScalar(c.subquery.conditions)
                : false,
  );

const nodeHasScalar = (node: Query.IncludeNode): boolean =>
  node.kind === "aggregate"
    ? true
    : "conditions" in node &&
      (hasScalar(node.conditions) || node.children.some(nodeHasScalar));

/** Anything inside a scalar's target-side filter that breaks the one-group
 * plan: correlation of its own (outer refs), nested exists (multi-hop
 * chains, correlated filters), nested scalars. Uncorrelated subqueries are
 * fine — ordinary conditions the group round trip carries. */
const disqualified = (conditions: readonly Query.Condition[]): boolean =>
  conditions.some((c) =>
    "or" in c
      ? disqualified(c.or)
      : "and" in c
        ? disqualified(c.and)
        : "not" in c
          ? disqualified([c.not])
          : "exists" in c
            ? true
            : "scalar" in c
              ? true
              : "subquery" in c
                ? disqualified(c.subquery.conditions)
                : "outerColumn" in c,
  );

// ---- shape classification -------------------------------------------------

/** The eq-routed single-level aggregate shape — the only scalar v1
 * executes: an aggregate select whose conditions carry exactly ONE outer
 * reference, the routing equality `{ column: fk, op: "eq", outerColumn,
 * outerTable: <the statement's table> }` at top level, with everything else
 * outer-ref-free. */
type Routed = {
  readonly agg: Extract<Query.Scalar["select"], { readonly agg: string }>;
  /** Group key column on the target (the routing FK). */
  readonly fk: string;
  /** The outer side of the routing equality (the spliced column). */
  readonly outerColumn: string;
  /** Target-side conditions minus the routing — the group's WHERE. */
  readonly inner: readonly Query.Condition[];
};

const classify = (scalar: Query.Scalar, table: string): Routed | string => {
  const select = scalar.select;
  if (!("agg" in select))
    return (
      `${PREFIX} a singular-path column scalar (one row's value per outer ` +
      `row, not an aggregate) has no group decorrelation — v1 covers ` +
      `eq-routed aggregates only. ${ROUTE_OUT}`
    );
  const routing: {
    readonly column: string;
    readonly op: Query.Op;
    readonly outerColumn: string;
    readonly outerTable: string;
  }[] = [];
  const inner: Query.Condition[] = [];
  for (const condition of scalar.conditions) {
    if ("column" in condition && "outerColumn" in condition)
      routing.push(condition);
    else inner.push(condition);
  }
  if (
    routing.length !== 1 ||
    routing[0]!.op !== "eq" ||
    routing[0]!.outerTable !== table
  )
    return (
      `${PREFIX} this scalar is not the eq-routed single-level shape (one ` +
      `routing equality against the statement's table) — multi-hop chains ` +
      `and non-eq correlation have no v1 decorrelation. ${ROUTE_OUT}`
    );
  if (disqualified(inner))
    return (
      `${PREFIX} this scalar's target-side filter carries correlation of ` +
      `its own (an outer reference, a nested exists, or a nested scalar) — ` +
      `v1 decorrelates only outer-ref-free filters. ${ROUTE_OUT}`
    );
  return {
    agg: select,
    fk: routing[0]!.column,
    outerColumn: routing[0]!.outerColumn,
    inner,
  };
};

/** Validation pass over statement conditions — every refusal fires BEFORE
 * any round trip. */
const validate = (table: string, conditions: readonly Query.Condition[]): void => {
  for (const condition of conditions) {
    if ("or" in condition) validate(table, condition.or);
    else if ("and" in condition) validate(table, condition.and);
    else if ("not" in condition) {
      if (hasScalar([condition.not]))
        throw new Error(
          `${PREFIX} a scalar under NOT cannot be spliced as an in-list ` +
            `(three-valued logic: NOT of UNKNOWN stays UNKNOWN, but NOT of ` +
            `a spliced FALSE would select) — v1 refuses it. ${ROUTE_OUT}`,
        );
    } else if ("scalar" in condition) {
      if ("outerColumn" in condition)
        throw new Error(
          `${PREFIX} a scalar compared against an outer COLUMN has no ` +
            `per-group constant to evaluate against — v1 refuses it. ` +
            ROUTE_OUT,
        );
      const shape = classify(condition.scalar, table);
      if (typeof shape === "string") throw new Error(shape);
    } else if ("subquery" in condition || "exists" in condition) {
      const nested =
        "subquery" in condition
          ? condition.subquery.conditions
          : condition.exists.conditions;
      if (hasScalar(nested))
        throw new Error(
          `${PREFIX} a scalar nested inside a subquery/exists filter is ` +
            `correlated to that filter's own scope — v1 decorrelates ` +
            `statement-level scalars only. ${ROUTE_OUT}`,
        );
    }
  }
};

// ---- the group round trip -------------------------------------------------

/** Per-outer-id aggregate values: one `group` statement on the target table
 * keyed by the routing FK, through `context.run` (stack re-entry — outer
 * plugins observe it; nested uncorrelated subqueries in the filter lower on
 * the way in where that plugin is mounted). */
const groupValues = async (
  run: Adapter.Execute,
  scalar: Query.Scalar,
  shape: Routed,
): Promise<Map<unknown, unknown>> => {
  const rows = await run({
    kind: "group",
    query: {
      type: "group",
      model: scalar.model,
      table: scalar.table,
      conditions: shape.inner,
      keys: [shape.fk],
      aggregates: { value: shape.agg },
      having: [],
    },
  });
  const values = new Map<unknown, unknown>();
  // A NULL-fk group matches no outer row (a null foreign key means "no
  // reference"), and a null key would 3VL-poison the NOT-IN arm — skip it.
  for (const row of rows) {
    const key = row[shape.fk];
    if (key !== null && key !== undefined) values.set(key, row["value"]);
  }
  return values;
};

/** Raw group values normalize like the entry codecs before comparing:
 * `count` numeric (0 for the empty set), `sum`/`avg` numeric or null;
 * `min`/`max` stay raw — they come from the column's domain. */
const normalizeAgg = (
  agg: { readonly agg: string },
  raw: unknown,
): unknown => {
  if (agg.agg === "count") return Number(raw ?? 0);
  if (raw === null || raw === undefined) return null;
  if (agg.agg === "sum" || agg.agg === "avg") return Number(raw);
  return raw;
};

// ---- condition splicing ---------------------------------------------------

/** One scalar-vs-value condition replaced by its literal in-list. Sound
 * under and/or at any depth (FALSE and UNKNOWN select identically there);
 * NOT was refused at validation. */
const spliced = async (
  run: Adapter.Execute,
  table: string,
  condition: {
    readonly scalar: Query.Scalar;
    readonly op: Query.Op;
    readonly value: unknown;
  },
): Promise<Query.Condition> => {
  const shape = classify(condition.scalar, table);
  if (typeof shape === "string") throw new Error(shape);
  const values = await groupValues(run, condition.scalar, shape);
  const evaluate = Matcher.defaults[condition.op];
  if (!evaluate)
    throw new Error(`${PREFIX} no evaluator for operator "${condition.op}".`);
  const passing = [...values]
    .filter(
      ([, raw]) =>
        evaluate(normalizeAgg(shape.agg, raw), condition.value) === true,
    )
    .map(([key]) => key);
  const inList: Query.Condition = {
    column: shape.outerColumn,
    op: "in",
    value: passing,
  };
  // Absent groups: an outer row with NO target rows never got a group row —
  // SQL's empty-set value (count 0, every other aggregate NULL) decides it.
  // NULL compares UNKNOWN (never in the spliced list), so only `count`
  // comparisons and `isNull` probes can open this arm.
  const empty = shape.agg.agg === "count" ? 0 : null;
  if (evaluate(empty, condition.value) !== true) return inList;
  return {
    or: [
      inList,
      {
        not: {
          column: shape.outerColumn,
          op: "in",
          value: [...values.keys()],
        },
      },
    ],
  };
};

const rewriteConditions = (
  run: Adapter.Execute,
  table: string,
  conditions: readonly Query.Condition[],
): Promise<readonly Query.Condition[]> =>
  Promise.all(conditions.map((c) => rewriteCondition(run, table, c)));

const rewriteCondition = async (
  run: Adapter.Execute,
  table: string,
  condition: Query.Condition,
): Promise<Query.Condition> => {
  if ("or" in condition)
    return { or: await rewriteConditions(run, table, condition.or) };
  if ("and" in condition)
    return { and: await rewriteConditions(run, table, condition.and) };
  if ("scalar" in condition && "value" in condition)
    return spliced(run, table, condition);
  return condition;
};

// ---- the projection-position plan ------------------------------------------

const projectedPlan = async (
  run: Adapter.Execute,
  query: Query.Select,
  conditions: readonly Query.Condition[],
): Promise<readonly Adapter.Row[]> => {
  const projection = query.projection!;
  const shapes = projection.entries.map((entry) => {
    if (!("scalar" in entry.value)) return undefined;
    const shape = classify(entry.value.scalar, query.table);
    if (typeof shape === "string") throw new Error(shape);
    return shape;
  });
  // The inner residue: column entries (original order) plus one entry per
  // outer column the scalars route on. Keys are decode-side only and this
  // row shape never reaches the decode side — empty by construction.
  const innerEntries: {
    readonly key: string;
    readonly value: { readonly column: string };
  }[] = [];
  const innerIndex = new Map<number, number>();
  projection.entries.forEach((entry, index) => {
    if ("column" in entry.value) {
      innerIndex.set(index, innerEntries.length);
      innerEntries.push({ key: "", value: entry.value });
    }
  });
  const outerIndex = new Map<string, number>();
  for (const shape of shapes)
    if (shape !== undefined && !outerIndex.has(shape.outerColumn)) {
      outerIndex.set(shape.outerColumn, innerEntries.length);
      innerEntries.push({ key: "", value: { column: shape.outerColumn } });
    }
  const hoist = projection.distinct === true;
  const { limit, offset, ...base } = query;
  const inner: Query.Select = {
    ...base,
    ...(hoist || limit === undefined ? {} : { limit }),
    ...(hoist || offset === undefined ? {} : { offset }),
    conditions,
    includes: [],
    projection: { entries: innerEntries },
  };
  const rows = await run({ kind: "select", query: inner });
  const valueMaps = await Promise.all(
    projection.entries.map((entry, index) =>
      shapes[index] === undefined
        ? Promise.resolve(undefined)
        : groupValues(
            run,
            (entry.value as { readonly scalar: Query.Scalar }).scalar,
            shapes[index]!,
          ),
    ),
  );
  let merged = rows.map((row) => {
    const out: { [alias: string]: unknown } = {};
    projection.entries.forEach((entry, index) => {
      const shape = shapes[index];
      out[`$p:${index}`] =
        shape === undefined
          ? row[`$p:${innerIndex.get(index)!}`] ?? null
          : valueMaps[index]!.get(
              row[`$p:${outerIndex.get(shape.outerColumn)!}`],
            ) ?? null;
    });
    return out;
  });
  if (hoist) {
    merged = [...Distinct.rows(merged, projection.entries.length)];
    if (offset !== undefined) merged = merged.slice(offset);
    if (limit !== undefined) merged = merged.slice(0, limit);
  }
  return merged;
};

// ---- dispatch ---------------------------------------------------------------

const execute = async (
  request: Adapter.Request,
  next: (request: Adapter.Request) => Promise<unknown>,
  context: { readonly adapter: Adapter; readonly run: Adapter.Execute },
): Promise<unknown> => {
  const query = request.query;
  const select = request.kind === "select" ? request.query : undefined;
  const conditionsCarry = hasScalar(query.conditions);
  const orderCarries =
    "order" in query && query.order.some((entry) => "scalar" in entry);
  const includesCarry =
    select !== undefined && select.includes.some(nodeHasScalar);
  const scalarEntries =
    select?.projection?.entries.some((entry) => "scalar" in entry.value) ===
    true;
  if (!conditionsCarry && !orderCarries && !includesCarry && !scalarEntries)
    return next(request);
  // Refusals and classification run BEFORE any round trip (the gate
  // discipline).
  if (orderCarries)
    throw new Error(
      `${PREFIX} a scalar in ORDER position has no in-list decorrelation ` +
        `(per-outer-row values would have to sort client-side) — v1 ` +
        `refuses it. ${ROUTE_OUT}`,
    );
  if (includesCarry)
    throw new Error(
      `${PREFIX} an include node carries an association scalar (an ` +
        `aggregate preload, or a scoped include filtering on one) — v1 ` +
        `covers scalar conditions and projection entries on the statement ` +
        `itself. ${ROUTE_OUT}`,
    );
  validate(query.table, query.conditions);
  if (scalarEntries)
    for (const entry of select!.projection!.entries)
      if ("scalar" in entry.value) {
        const shape = classify(entry.value.scalar, query.table);
        if (typeof shape === "string") throw new Error(shape);
      }
  if (!context.adapter.group)
    throw new Error(
      `${PREFIX} decorrelation computes per-outer-id values with one ` +
        `\`group\` round trip, and this adapter implements no \`group\` ` +
        `method. Execute through a group-capable adapter, or one with ` +
        `native \`scalarSubqueries\`.`,
    );
  const conditions = conditionsCarry
    ? await rewriteConditions(context.run, query.table, query.conditions)
    : query.conditions;
  if (select !== undefined && scalarEntries)
    return projectedPlan(context.run, select, conditions);
  return next({ ...request, query: { ...query, conditions } } as Adapter.Request);
};

/** Mount OUTERMOST (before any lower-projection plugin) on a group-capable
 * adapter without native scalar subqueries:
 * `plugins: [lowerScalarAggregates(), lowerProjection()]`. */
export const lowerScalarAggregates = (): Adapter.Plugin => ({
  name: "lower-scalar-aggregates",
  // The contribution IS the declaration (plugins.md): mounting opens the
  // `scalarSubqueries` gate for every position, which is why every shape v1
  // cannot execute intercept-and-throws a named error above.
  capabilities: { scalarSubqueries: true },
  // Written over the Request union; the cast records that it preserves each
  // request's kind (transform-in-place), which the generic signature
  // promises — the lower-uncorrelated-subqueries precedent.
  execute: ((
    request: Adapter.Request,
    next: (request: Adapter.Request) => Promise<unknown>,
    context: { readonly adapter: Adapter; readonly run: Adapter.Execute },
  ) => execute(request, next, context)) as Adapter.Plugin["execute"],
});
