import Column from "../model/Column.js";
import Adapter from "../query/Adapter.js";
import Distinct from "../query/Distinct.js";
import Evaluate from "../query/Evaluate.js";
import Matcher from "../query/Matcher.js";
import Query from "../query/Query.js";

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
// Comparison: both sides are wire forms of the aggregate's declared kind
// (the adapter casts count, sum, and avg to it; min and max carry their
// operand's), so the group value compares through that kind's column
// exactly as a condition value does, with no normalization of its own.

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
            : Query.Condition.operands(c).some(Query.Operand.hasScalar) ||
              ("subquery" in c && hasScalar(c.subquery.conditions)),
  );

const nodeHasScalar = (node: Query.IncludeNode): boolean =>
  node.kind === "aggregate"
    ? true
    : Query.IncludeNode.branches(node).some(
        (branch) => hasScalar(Query.IncludeNode.conditionsOf(branch)) || branch.children.some(nodeHasScalar),
      );

/** Annotation scalars on include nodes (annotations.md): v1 refuses them
 * with the include refusal, like aggregate preload nodes. */
const nodeHasAnnotationScalar = (node: Query.IncludeNode): boolean =>
  Query.IncludeNode.branches(node).some(
    (branch) =>
      (branch.annotations?.entries.some(Query.Operand.hasScalar) ?? false) ||
      branch.children.some(nodeHasAnnotationScalar),
  );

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
            : Query.Condition.operands(c).some(Query.Operand.hasScalar) ||
              ("subquery" in c && disqualified(c.subquery.conditions)) ||
              "outerColumn" in c ||
              "outer" in c,
  );

// ---- shape classification -------------------------------------------------

/** The scalar leaf of an operand known to carry one. A derivation over the
 * scalar has no decorrelation yet: the group round trip would have to fold
 * the derivation over the group value, a later adoption step. */
/** The scalar at the leaf of an operand that carries one (a derivation
 * over it folds over the group value afterwards, through the matcher). */
const scalarOf = (operand: Query.StatementOperand): Query.Scalar =>
  (Query.Operand.leaf(operand) as { scalar: Query.Scalar }).scalar;

const NAME = "lower-scalar-aggregates";

/** The operand's value over one group's aggregate: the scalar leaf
 * replaced by the group row's `value` column and the derivation chain (if
 * any) evaluated over it by the adapter's matcher. */
const overGroupValue = (
  adapter: Adapter,
  operand: Query.StatementOperand,
  table: string,
  raw: unknown,
): unknown =>
  Evaluate.operandOver(
    adapter,
    Query.Operand.replaceLeaf(operand, { column: "value" }),
    { value: raw },
    table,
  );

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
    const column =
      "operand" in condition && "outerColumn" in condition
        ? Query.Operand.columnName(condition.operand)
        : undefined;
    if (column !== undefined && "outerColumn" in condition)
      routing.push({ ...condition, column });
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

/** Whether an element filter compares with a column of the row. */
const comparesRow = (conditions: readonly Query.ElementCondition[]): boolean =>
  conditions.some((c) =>
    "or" in c
      ? comparesRow(c.or)
      : "and" in c
        ? comparesRow(c.and)
        : "not" in c
          ? comparesRow([c.not])
          : "outerColumn" in c,
  );

/** Validation pass over statement conditions — every refusal fires BEFORE
 * any round trip. */
const validate = (
  adapter: Adapter,
  table: string,
  conditions: readonly Query.Condition[],
): void => {
  for (const condition of conditions) {
    if ("or" in condition) validate(adapter, table, condition.or);
    else if ("and" in condition) validate(adapter, table, condition.and);
    else if ("not" in condition) {
      if (hasScalar([condition.not]))
        throw new Adapter.Refusal(
          `${PREFIX} a scalar under NOT cannot be spliced as an in-list ` +
            `(three-valued logic: NOT of UNKNOWN stays UNKNOWN, but NOT of ` +
            `a spliced FALSE would select) — v1 refuses it. ${ROUTE_OUT}`,
        );
    } else if ("operand" in condition && Query.Operand.hasScalar(condition.operand)) {
      if ("outerColumn" in condition)
        throw new Adapter.Refusal(
          `${PREFIX} a scalar compared against an outer COLUMN has no ` +
            `per-group constant to evaluate against — v1 refuses it. ` +
            ROUTE_OUT,
        );
      const shape = classify(scalarOf(condition.operand), table);
      if (typeof shape === "string") throw new Adapter.Refusal(shape);
      // A derivation over the scalar folds client-side: refused by name
      // before any round trip when the matcher cannot evaluate it.
      Evaluate.assertEvaluable(adapter, condition.operand, NAME);
    } else if ("predicate" in condition && Query.Operand.hasScalar(condition.predicate)) {
      const shape = classify(scalarOf(condition.predicate), table);
      if (typeof shape === "string") throw new Adapter.Refusal(shape);
      Evaluate.assertEvaluable(adapter, condition.predicate, NAME);
    } else if ("element" in condition && Query.Operand.hasScalar(condition.element.of)) {
      if (comparesRow(condition.element.conditions))
        throw new Adapter.Refusal(
          `${PREFIX} an aggregate's elements compared against an outer COLUMN have ` +
            `no per-group constant to evaluate against — v1 refuses it. ${ROUTE_OUT}`,
        );
      const shape = classify(scalarOf(condition.element.of), table);
      if (typeof shape === "string") throw new Adapter.Refusal(shape);
      Evaluate.assertEvaluable(adapter, condition.element.of, NAME);
    } else if (("operand" in condition && "subquery" in condition) || "exists" in condition) {
      const nested =
        "subquery" in condition
          ? condition.subquery.conditions
          : condition.exists.conditions;
      if (hasScalar(nested))
        throw new Adapter.Refusal(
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
      keys: [{ column: shape.fk }],
      aggregates: { value: shape.agg },
      having: [],
    },
  });
  const values = new Map<unknown, unknown>();
  // A NULL-fk group matches no outer row (a null foreign key means "no
  // reference"), and a null key would 3VL-poison the NOT-IN arm — skip it.
  for (const row of rows) {
    const key = row["$g:0"];
    if (key !== null && key !== undefined) values.set(key, row["value"]);
  }
  return values;
};

// ---- condition splicing ---------------------------------------------------

/** One condition over a scalar replaced by its literal in-list: the outer
 * keys whose value `passes`. Sound under and/or at any depth (FALSE and
 * UNKNOWN select identically there); NOT was refused at validation. */
const spliced = async (
  adapter: Adapter,
  run: Adapter.Execute,
  table: string,
  operand: Query.StatementOperand,
  passes: (value: unknown) => boolean,
): Promise<Query.Condition> => {
  const scalar = scalarOf(operand);
  const shape = classify(scalar, table);
  if (typeof shape === "string") throw new Adapter.Refusal(shape);
  const values = await groupValues(run, scalar, shape);
  const over = (raw: unknown) => overGroupValue(adapter, operand, scalar.table, raw);
  const passing = [...values].filter(([, raw]) => passes(over(raw))).map(([key]) => key);
  const inList: Query.Condition = {
    operand: { column: shape.outerColumn },
    op: "in",
    value: passing,
  };
  // Absent groups: an outer row with NO target rows never got a group row —
  // SQL's empty-set value (count 0, pluck an empty array, every other
  // aggregate NULL) decides it. NULL compares UNKNOWN (never in the spliced
  // list), so only `count` and `pluck` conditions and `isNull` probes can
  // open this arm.
  const empty = Query.Aggregate.empty(shape.agg.agg);
  if (!passes(over(empty))) return inList;
  return {
    or: [
      inList,
      {
        not: {
          operand: { column: shape.outerColumn },
          op: "in",
          value: [...values.keys()],
        },
      },
    ],
  };
};

/** A comparison's test of one value, as the matcher's own evaluation runs
 * it: the operator over the operand's column (the derivation's output, or
 * the aggregate's declared kind). With no declared kind (a numeric column,
 * older IR) the value compares as the number its text denotes, as it did
 * before casts. */
const comparison = (
  adapter: Adapter,
  table: string,
  condition: {
    readonly operand: Query.StatementOperand;
    readonly op: Query.Op;
    readonly value: unknown;
  },
): ((value: unknown) => boolean) => {
  const evaluate = Matcher.defaults[condition.op];
  if (!evaluate)
    throw new Adapter.Refusal(`${PREFIX} no evaluator for operator "${condition.op}".`);
  const context = {
    column:
      Evaluate.matcherOf(adapter).operandColumn(condition.operand, table) ?? Column.ofKind("float64"),
  };
  return (value) => evaluate(value, condition.value, context) === true;
};

const rewriteConditions = (
  adapter: Adapter,
  run: Adapter.Execute,
  table: string,
  conditions: readonly Query.Condition[],
): Promise<readonly Query.Condition[]> =>
  Promise.all(conditions.map((c) => rewriteCondition(adapter, run, table, c)));

const rewriteCondition = async (
  adapter: Adapter,
  run: Adapter.Execute,
  table: string,
  condition: Query.Condition,
): Promise<Query.Condition> => {
  if ("or" in condition)
    return { or: await rewriteConditions(adapter, run, table, condition.or) };
  if ("and" in condition)
    return { and: await rewriteConditions(adapter, run, table, condition.and) };
  // The partial-cure rule: this plugin contributed `scalarSubqueries`, so
  // the gate let a scalar component through, and the plugin has no plan
  // for it; refuse by name rather than hand the arm to an adapter that
  // never declared the capability.
  if ("composite" in condition && condition.composite.some(Query.Operand.hasScalar))
    throw new Adapter.Refusal(
      `lower-scalar-aggregates: a scalar inside a row-value comparison ` +
        `(Condition.composite) has no group decorrelation: the per-group ` +
        `constant would have to be compared as one component of a row. ` +
        `Compare the scalar on its own, or ${ROUTE_OUT}`,
    );
  if (
    "operand" in condition &&
    "value" in condition &&
    Query.Operand.hasScalar(condition.operand)
  )
    return spliced(adapter, run, table, condition.operand, comparison(adapter, table, condition));
  if ("predicate" in condition && Query.Operand.hasScalar(condition.predicate))
    return spliced(adapter, run, table, condition.predicate, (value) => value === true);
  if ("element" in condition && Query.Operand.hasScalar(condition.element.of)) {
    const element = { ...condition.element, of: { column: "value" } };
    return spliced(adapter, run, table, condition.element.of, (value) =>
      Evaluate.matcherOf(adapter).evaluate({ element }, { value }),
    );
  }
  return condition;
};

// ---- the projection-position plan ------------------------------------------

/** The shapes of a value-position list (projection or annotation entries):
 * each scalar entry classified and refused by name if it has no plan, with
 * its derivation chain (if any) required to be evaluable here; entries
 * with no scalar are `undefined`. Runs once, in dispatch, BEFORE any round trip,
 * and the plans consume the result. */
const classifyEntries = (
  adapter: Adapter,
  table: string,
  entries: readonly Query.StatementOperand[],
): readonly (Routed | undefined)[] =>
  entries.map((entry) => {
    if (!Query.Operand.hasScalar(entry)) return undefined;
    const shape = classify(scalarOf(entry), table);
    if (typeof shape === "string") throw new Adapter.Refusal(shape);
    Evaluate.assertEvaluable(adapter, entry, NAME);
    return shape;
  });

const projectedPlan = async (
  adapter: Adapter,
  run: Adapter.Execute,
  query: Query.Select,
  conditions: readonly Query.Condition[],
  shapes: readonly (Routed | undefined)[],
): Promise<readonly Adapter.Row[]> => {
  const projection = query.projection!;
  // The inner residue: every entry with no scalar, as it is (a column, or a
  // derivation over one, in the original order), plus one entry per outer
  // column the scalars route on. Keys are decode-side only and this
  // row shape never reaches the decode side — empty by construction.
  const innerEntries: {
    readonly key: string;
    readonly value: Query.StatementOperand;
  }[] = [];
  const innerIndex = new Map<number, number>();
  projection.entries.forEach((entry, index) => {
    if (shapes[index] === undefined) {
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
        : groupValues(run, scalarOf(entry.value), shapes[index]!),
    ),
  );
  let merged = rows.map((row) => {
    const out: { [alias: string]: unknown } = {};
    projection.entries.forEach((entry, index) => {
      const shape = shapes[index];
      if (shape === undefined) {
        out[`$p:${index}`] = row[`$p:${innerIndex.get(index)!}`] ?? null;
        return;
      }
      // An absent group is SQL's empty-set value (count 0, else NULL); a
      // derivation over the scalar then folds over it client-side.
      const raw = valueMaps[index]!.get(row[`$p:${outerIndex.get(shape.outerColumn)!}`]);
      const base = raw === undefined ? Query.Aggregate.empty(shape.agg.agg) : raw;
      out[`$p:${index}`] =
        overGroupValue(adapter, entry.value, scalarOf(entry.value).table, base) ?? null;
    });
    return out;
  });
  if (hoist) {
    merged = [...Distinct.rows(merged, projection, query.table, Evaluate.matcherOf(adapter))];
    if (offset !== undefined) merged = merged.slice(offset);
    if (limit !== undefined) merged = merged.slice(0, limit);
  }
  return merged;
};

// ---- the annotation-position plan -----------------------------------------

/** Root annotation scalars (annotations.md): run the select with its scalar
 * entries removed (column-rooted entries stay, the adapter computes them
 * natively), fetch each scalar's grouped values once, and attach
 * `$a:<index>` per row keyed by the row's own outer column. Rows are whole,
 * so no extra entry is needed to carry the key. */
const annotationsPlan = async (
  adapter: Adapter,
  run: Adapter.Execute,
  query: Query.Select,
  conditions: readonly Query.Condition[],
  shapes: readonly (Routed | undefined)[],
): Promise<readonly Adapter.Row[]> => {
  const entries = query.annotations!.entries;
  const innerIndex = new Map<number, number>();
  const innerEntries: Query.StatementOperand[] = [];
  entries.forEach((entry, index) => {
    if (shapes[index] === undefined) {
      innerIndex.set(index, innerEntries.length);
      innerEntries.push(entry);
    }
  });
  // The field is DELETED (not set undefined) when nothing remains:
  // hand-built-IR consumers compare the arrived statement structurally.
  const { annotations: _dropped, ...stripped } = query;
  const rows = await run({
    kind: "select",
    query: {
      ...stripped,
      conditions,
      ...(innerEntries.length === 0 ? {} : { annotations: { entries: innerEntries } }),
    },
  });
  const valueMaps = await Promise.all(
    entries.map((entry, index) =>
      shapes[index] === undefined
        ? Promise.resolve(undefined)
        : groupValues(run, scalarOf(entry), shapes[index]!),
    ),
  );
  return rows.map((row) => {
    // The residue's aliases were positional over the residue; the full
    // list renumbers them, so the row is rebuilt without them first.
    const out: { [alias: string]: unknown } = Object.fromEntries(
      Object.entries(row).filter(([key]) => !key.startsWith("$a:")),
    );
    entries.forEach((entry, index) => {
      const shape = shapes[index];
      if (shape === undefined) {
        out[`$a:${index}`] = row[`$a:${innerIndex.get(index)!}`] ?? null;
        return;
      }
      const raw = valueMaps[index]!.get(row[shape.outerColumn]);
      const base = raw === undefined ? Query.Aggregate.empty(shape.agg.agg) : raw;
      out[`$a:${index}`] = overGroupValue(adapter, entry, scalarOf(entry).table, base) ?? null;
    });
    return out;
  });
};

// ---- dispatch ---------------------------------------------------------------

/** What a statement carries in scalar positions, decided synchronously so
 * an untouched statement hands the dual value straight back (the hop
 * stays on the calling fiber). */
const carriage = (request: Exclude<Adapter.Request, { readonly kind: "insert" }>) => {
  const query = request.query;
  const select = request.kind === "select" ? request.query : undefined;
  const conditionsCarry = hasScalar(query.conditions);
  const orderCarries =
    "order" in query &&
    query.order.some((entry) => Query.Operand.hasScalar(entry.operand));
  // a scalar in a `first` filter (a scoped include's child statement, or
  // a count over one) has no plan here either: it is refused with the
  // include refusal
  const includesCarry =
    select?.includes.some((node) => nodeHasScalar(node) || nodeHasAnnotationScalar(node)) === true ||
    ("first" in query && hasScalar(Query.First.filterOf(query.first)));
  const scalarEntries =
    select?.projection?.entries.some((entry) =>
      Query.Operand.hasScalar(entry.value),
    ) === true;
  const annotationEntries =
    select?.annotations?.entries.some(Query.Operand.hasScalar) === true;
  const any =
    conditionsCarry || orderCarries || includesCarry || scalarEntries || annotationEntries;
  return { select, conditionsCarry, orderCarries, includesCarry, scalarEntries, annotationEntries, any };
};

const execute = (
  request: Adapter.Request,
  next: Adapter.Next,
  context: Adapter.Context,
): Adapter.Outcome<unknown> => {
  // An insert carries no scalar position: nothing to decorrelate.
  if (request.kind === "insert") return next(request);
  const carried = carriage(request);
  if (!carried.any) return next(request);
  return lower(request, next, context, carried);
};

const lower = async (
  request: Exclude<Adapter.Request, { readonly kind: "insert" }>,
  next: Adapter.Next,
  context: Adapter.Context,
  carried: ReturnType<typeof carriage>,
): Promise<unknown> => {
  const query = request.query;
  const { select, conditionsCarry, orderCarries, includesCarry, scalarEntries, annotationEntries } =
    carried;
  // Refusals and classification run before any round trip (the gate
  // discipline).
  if (orderCarries)
    throw new Adapter.Refusal(
      `${PREFIX} a scalar in ORDER position has no in-list decorrelation ` +
        `(per-outer-row values would have to sort client-side) — v1 ` +
        `refuses it. ${ROUTE_OUT}`,
    );
  if (includesCarry)
    throw new Adapter.Refusal(
      `${PREFIX} an include node carries an association scalar (an ` +
        `aggregate preload, a scoped include filtering on one, or a nested ` +
        `annotation) — v1 covers scalar conditions, projection entries, ` +
        `and annotation entries on the statement itself. ${ROUTE_OUT}`,
    );
  validate(context.adapter, query.table, query.conditions);
  const projectionShapes = scalarEntries
    ? classifyEntries(
        context.adapter,
        query.table,
        select!.projection!.entries.map((entry) => entry.value),
      )
    : undefined;
  const annotationShapes = annotationEntries
    ? classifyEntries(context.adapter, query.table, select!.annotations!.entries)
    : undefined;
  if (!context.adapter.group)
    throw new Adapter.Refusal(
      `${PREFIX} decorrelation computes per-outer-id values with one ` +
        `\`group\` round trip, and this adapter implements no \`group\` ` +
        `method. Execute through a group-capable adapter, or one with ` +
        `native \`scalarSubqueries\`.`,
    );
  const conditions = conditionsCarry
    ? await rewriteConditions(context.adapter, context.run, query.table, query.conditions)
    : query.conditions;
  if (select !== undefined && projectionShapes !== undefined)
    return projectedPlan(context.adapter, context.run, select, conditions, projectionShapes);
  if (select !== undefined && annotationShapes !== undefined)
    return annotationsPlan(context.adapter, context.run, select, conditions, annotationShapes);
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
  execute: Adapter.middleware((request, next, context) => execute(request, next, context)),
});
