import Adapter from "../query/Adapter.js";
import Query from "../query/Query.js";

// The portable cure for the `compositeComparisons` capability
// (docs/designing/custom-columns.md "Composite comparison"): a row-value
// comparison rewritten as the or-tree it is equivalent to under
// three-valued logic. For `>`: `a > x OR (a = x AND b > y) OR ...`, one
// term per component with the equalities of the components before it; the
// inclusive forms add the all-equal term; `=` is the all-equal conjunction,
// `!=` its negation, `in` an or of all-equal conjunctions per row. The
// equivalence holds with nulls: a null in a pair makes that pair's
// equality UNKNOWN, which poisons every later term and the deciding term
// alike, exactly the row rules (verified against PGlite, see the spec's
// table; the suite runs both forms on the same rows). Contributes the
// capability, so an adapter that lacks native row values mounts it (a
// hand-written adapter; the kysely adapter is native on all three
// dialects).

type CompositeArm = Extract<Query.Condition, { readonly composite: unknown }>;

const pair = (operand: Query.StatementOperand, op: Query.Op, value: unknown): Query.Condition => ({
  operand,
  op,
  value,
});

const allEqual = (
  components: readonly Query.StatementOperand[],
  row: readonly unknown[],
): Query.Condition => ({ and: components.map((component, i) => pair(component, "eq", row[i])) });

const lexicographic = (
  components: readonly Query.StatementOperand[],
  op: "gt" | "gte" | "lt" | "lte",
  row: readonly unknown[],
): Query.Condition => {
  const strict = op === "gt" || op === "gte" ? "gt" : "lt";
  const terms = components.map((component, i) => ({
    and: [
      ...components.slice(0, i).map((earlier, j) => pair(earlier, "eq", row[j])),
      pair(component, strict, row[i]),
    ],
  }));
  return { or: op === "gte" || op === "lte" ? [...terms, allEqual(components, row)] : terms };
};

const lower = (c: CompositeArm): Query.Condition => {
  if (c.op === "in")
    return c.value.length === 0
      ? pair(c.composite[0]!, "in", [])
      : { or: c.value.map((row) => allEqual(c.composite, row)) };
  if (c.op === "eq") return allEqual(c.composite, c.value);
  if (c.op === "neq") return { not: allEqual(c.composite, c.value) };
  return lexicographic(c.composite, c.op, c.value);
};

const condition = (c: Query.Condition): Query.Condition => {
  // The lowered tree is walked again: a scalar component's own filter may
  // carry a composite of its own.
  if ("composite" in c) return condition(lower(c));
  if ("or" in c) return { or: c.or.map(condition) };
  // A spread keeps a scope group's annex, which is not this plugin's to shed.
  if ("and" in c) return { ...c, and: c.and.map(condition) };
  if ("not" in c) return { not: condition(c.not) };
  if ("exists" in c)
    return { exists: { ...c.exists, conditions: c.exists.conditions.map(condition) } };
  if ("subquery" in c)
    return { ...c, subquery: { ...c.subquery, conditions: c.subquery.conditions.map(condition) } };
  if (Query.Condition.operands(c).some(Query.Operand.hasScalar))
    return Query.Condition.mapScalars(c, (scalar) => ({
      ...scalar,
      conditions: scalar.conditions.map(condition),
    }));
  return c;
};

const conditions = (cs: readonly Query.Condition[]): readonly Query.Condition[] =>
  cs.map(condition);

/** Scalar ORDER entries carry target-side filters, the same per-position
 * walk every conditions consumer owes. */
const orderEntry = (entry: Query.OrderEntry): Query.OrderEntry =>
  Query.Operand.hasScalar(entry.operand)
    ? {
        ...entry,
        operand: Query.Operand.mapScalar(entry.operand, (scalar) => ({
          ...scalar,
          conditions: conditions(scalar.conditions),
        })),
      }
    : entry;

const projection = (
  p: NonNullable<Query.Select["projection"]>,
): NonNullable<Query.Select["projection"]> => ({
  ...p,
  entries: p.entries.map((entry) =>
    Query.Operand.hasScalar(entry.value)
      ? {
          ...entry,
          value: Query.Operand.mapScalar(entry.value, (scalar) => ({
            ...scalar,
            conditions: conditions(scalar.conditions),
          })),
        }
      : entry,
  ),
});

/** Annotation entries (annotations.md) walk like projection entries: a
 * scalar entry's target-side conditions rewrite in place. */
const annotations = (a: Query.Annotations): Query.Annotations =>
  Query.Annotations.mapScalarConditions(a, conditions);

const node = (n: Query.IncludeNode): Query.IncludeNode =>
  n.kind === "aggregate"
    ? { ...n, scalar: { ...n.scalar, conditions: conditions(n.scalar.conditions) } }
    : Query.IncludeNode.mapBranches(n, (branch) => ({
        ...branch,
        conditions: conditions(branch.conditions),
        ...Query.First.mapFilter(branch.first, conditions),
        children: branch.children.map(node),
        ...(branch.annotations === undefined
          ? {}
          : { annotations: annotations(branch.annotations) }),
      }));

// Synchronous: the transformed request goes straight to `next`, so the
// hop stays on the calling fiber (no promise adoption, no nested fiber).
const execute = (
  request: Adapter.Request,
  next: (request: Adapter.Request) => Adapter.Outcome<unknown>,
): Adapter.Outcome<unknown> => {
  // An insert carries no conditions: nothing here to rewrite.
  if (request.kind === "insert") return next(request);
  if (request.kind === "select" || request.kind === "count") {
    const query = request.query;
    return next({
      ...request,
      query: {
        ...query,
        conditions: conditions(query.conditions),
        order: query.order.map(orderEntry),
        includes: query.includes.map(node),
        ...Query.First.mapFilter(query.first, conditions),
        ...(query.projection === undefined ? {} : { projection: projection(query.projection) }),
        ...(query.annotations === undefined ? {} : { annotations: annotations(query.annotations) }),
      },
    });
  }
  return next({
    ...request,
    query: { ...request.query, conditions: conditions(request.query.conditions) },
  } as Adapter.Request);
};

/** Mount on an adapter without native row-value comparison:
 * `plugins: [lowerCompositeComparisons()]`. Contributes
 * `compositeComparisons`. */
export const lowerCompositeComparisons = (): Adapter.Plugin => ({
  name: "lower-composite-comparisons",
  capabilities: { compositeComparisons: true },
  execute: Adapter.middleware((request, next) => execute(request, next)),
});
