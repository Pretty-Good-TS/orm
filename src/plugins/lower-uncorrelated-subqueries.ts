import Adapter from "../query/Adapter.js";
import Distinct from "../query/Distinct.js";
import Query from "../query/Query.js";

// The client-side plan for uncorrelated subqueries, as statement middleware
// (`Adapter.Plugin`). An adapter that cannot compile `Query.Subquery`
// conditions inline mounts this plugin (`plugins: [lowerUncorrelatedSubqueries()]`); statements
// then arrive with each subquery already split: the inner select runs as its
// own round trip — through `context.run`, so it re-enters the full stack and
// outer plugins observe it — and its projected values (deduped, nulls
// excluded per the Subquery contract) are spliced in as a literal `in` list.
// Both plans select identical rows; mounting only trades round trips for
// SQL. Correlated (`exists`) conditions pass through UNLOWERED — their truth
// varies per outer row, so there is no literal to splice (they gate on the
// `correlatedSubqueries` capability instead) — but an uncorrelated subquery
// nested inside one is still context-free, so the walker descends and lowers
// it in place.

const hasSubquery = (conditions: readonly Query.Condition[]): boolean =>
  conditions.some((condition) =>
    "or" in condition
      ? hasSubquery(condition.or)
      : "and" in condition
        ? hasSubquery(condition.and)
        : "not" in condition
          ? hasSubquery([condition.not])
          : "exists" in condition
            ? hasSubquery(condition.exists.conditions)
            : "subquery" in condition ||
              hasSubquery(Query.Condition.scalarConditions(condition)),
  );

const operandHasSubquery = (operand: Query.StatementOperand): boolean =>
  hasSubquery(Query.Operand.scalarConditions(operand));

/** The scalar leaf's conditions lowered in place (its uncorrelated
 * subqueries are context-free), the operand otherwise untouched. */
const loweredOperand = async (
  run: Adapter.Execute,
  operand: Query.StatementOperand,
): Promise<Query.StatementOperand> => {
  if (!Query.Operand.hasScalar(operand)) return operand;
  const scalar = (Query.Operand.leaf(operand) as { scalar: Query.Scalar }).scalar;
  const lowered = { ...scalar, conditions: await conditions(run, scalar.conditions) };
  return Query.Operand.mapScalar(operand, () => lowered);
};

const nodeHasSubquery = (node: Query.IncludeNode): boolean =>
  node.kind === "aggregate"
    ? hasSubquery(node.scalar.conditions)
    : Query.IncludeNode.branches(node).some(
        (branch) => hasSubquery(Query.IncludeNode.conditionsOf(branch)) || branch.children.some(nodeHasSubquery),
      );

/** The inner select of one subquery, as its own round trip. Its conditions
 * go through `run` UN-lowered — re-entering the stack lowers any nested
 * subquery recursively (innermost first, by construction). */
const values = async (
  run: Adapter.Execute,
  subquery: Query.Subquery,
): Promise<readonly unknown[]> => {
  const rows = await run({
    kind: "select",
    query: {
      type: "select",
      model: subquery.model,
      table: subquery.table,
      conditions: subquery.conditions,
      order: [],
      includes: [],
    },
  });
  return Distinct.values(rows.map((row) => row[subquery.select]));
};

const condition = async (
  run: Adapter.Execute,
  c: Query.Condition,
): Promise<Query.Condition> => {
  if ("or" in c) return { or: await conditions(run, c.or) };
  if ("and" in c) return { and: await conditions(run, c.and) };
  if ("not" in c) return { not: await condition(run, c.not) };
  if ("exists" in c)
    return {
      exists: {
        ...c.exists,
        conditions: await conditions(run, c.exists.conditions),
      },
    };
  if ("subquery" in c)
    return { operand: await loweredOperand(run, c.operand), op: "in", value: await values(run, c.subquery) };
  // A scalar passes through unlowered (its value varies per outer row; it
  // gates on `scalarSubqueries` instead), but an uncorrelated subquery
  // nested inside its chain (an aggregate's `some()`-style filter) is still
  // context-free and lowers in place, exactly as inside `exists`, whichever
  // arm the scalar sits in.
  const operands = Query.Condition.operands(c);
  if (operands.some(Query.Operand.hasScalar))
    return Query.Condition.withOperands(
      c,
      await Promise.all(operands.map((operand) => loweredOperand(run, operand))),
    );
  return c;
};

const conditions = async (
  run: Adapter.Execute,
  cs: readonly Query.Condition[],
): Promise<readonly Query.Condition[]> =>
  hasSubquery(cs) ? Promise.all(cs.map((c) => condition(run, c))) : cs;

/** A projection's scalar entries can nest uncorrelated subqueries in their
 * target-side filters (an aggregate's `some()`-style filter) — context-free,
 * so they lower in place exactly as inside `exists`; the scalar node itself
 * passes through (it gates on `scalarSubqueries` instead). */
const projectionHasSubquery = (
  projection: Query.Select["projection"],
): boolean =>
  (projection?.entries ?? []).some((entry) => operandHasSubquery(entry.value));

const projection = async (
  run: Adapter.Execute,
  p: NonNullable<Query.Select["projection"]>,
): Promise<NonNullable<Query.Select["projection"]>> => ({
  ...p,
  entries: await Promise.all(
    p.entries.map(async (entry) =>
      operandHasSubquery(entry.value)
        ? { ...entry, value: await loweredOperand(run, entry.value) }
        : entry,
    ),
  ),
});

/** Annotation entries (annotations.md) lower like projection entries. */
const annotationsHaveSubquery = (annotations: Query.Annotations | undefined): boolean =>
  (annotations?.entries ?? []).some(operandHasSubquery);

const nodeHasAnnotationSubquery = (node: Query.IncludeNode): boolean =>
  Query.IncludeNode.branches(node).some(
    (branch) =>
      annotationsHaveSubquery(branch.annotations) || branch.children.some(nodeHasAnnotationSubquery),
  );

const annotations = async (
  run: Adapter.Execute,
  a: Query.Annotations,
): Promise<Query.Annotations> => ({
  entries: await Promise.all(
    a.entries.map(async (entry) =>
      operandHasSubquery(entry) ? loweredOperand(run, entry) : entry,
    ),
  ),
});

const node = async (
  run: Adapter.Execute,
  n: Query.IncludeNode,
): Promise<Query.IncludeNode> => {
  if (!nodeHasSubquery(n) && !nodeHasAnnotationSubquery(n)) return n;
  if (n.kind === "aggregate")
    return {
      ...n,
      scalar: { ...n.scalar, conditions: await conditions(run, n.scalar.conditions) },
    };
  // The round trips first, then the rewrite: each branch's lowered fields
  // are looked up by the branch they came from.
  const lowered = new Map<Query.IncludeBranch, Partial<Query.IncludeBranch>>(
    await Promise.all(
      Query.IncludeNode.branches(n).map(
        async (branch) =>
          [
            branch,
            {
              conditions: await conditions(run, branch.conditions),
              ...(await loweredFirst(run, branch.first)),
              children: await Promise.all(branch.children.map((child) => node(run, child))),
              ...(branch.annotations !== undefined && annotationsHaveSubquery(branch.annotations)
                ? { annotations: await annotations(run, branch.annotations) }
                : {}),
            },
          ] as const,
      ),
    ),
  );
  return Query.IncludeNode.mapBranches(n, (branch) => ({ ...branch, ...lowered.get(branch) }));
};

/** A lowered top-level `in []` can match nothing — skip the round trip
 * (the through fast path: no join rows means no targets). Sound only for
 * TOP-LEVEL conditions (they AND together), never inside or/not. */
const knownEmpty = (cs: readonly Query.Condition[]): boolean =>
  cs.some(
    (c) =>
      "operand" in c &&
      !("subquery" in c) &&
      !("outerColumn" in c) &&
      !("outer" in c) &&
      c.op === "in" &&
      Array.isArray(c.value) &&
      c.value.length === 0,
  );

/** The pass-through decision is synchronous, so an untouched statement
 * hands the dual value straight back (the hop stays on the calling
 * fiber); only a statement carrying a subquery awaits its round trips. */
const execute = (request: Adapter.Request, next: Adapter.Next, run: Adapter.Execute): Adapter.Outcome<unknown> => {
  if (request.kind === "select") {
    const query = request.query;
    if (
      !hasSubquery(query.conditions) &&
      !hasSubquery(Query.First.filterOf(query.first)) &&
      !query.order.some((entry) => operandHasSubquery(entry.operand)) &&
      !query.includes.some(nodeHasSubquery) &&
      !projectionHasSubquery(query.projection) &&
      !annotationsHaveSubquery(query.annotations) &&
      !query.includes.some(nodeHasAnnotationSubquery)
    )
      return next(request);
    return lowerSelect(request, next, run);
  }
  // An insert carries no conditions: nothing to lower.
  if (request.kind === "insert") return next(request);
  if (
    !hasSubquery(request.query.conditions) &&
    !(request.kind === "count" && hasSubquery(Query.First.filterOf(request.query.first)))
  )
    return next(request);
  return lowerOther(request, next, run);
};

/** The `first` property of a statement or a branch with its filter lowered,
 * to spread into the rewrite: nothing when there is no filter to lower. */
const loweredFirst = async <F extends { readonly filter?: readonly Query.Condition[] }>(
  run: Adapter.Execute,
  first: F | undefined,
): Promise<{ readonly first?: F }> =>
  first?.filter === undefined ? {} : { first: { ...first, filter: await conditions(run, first.filter) } };

const lowerSelect = async (
  request: Extract<Adapter.Request, { kind: "select" }>,
  next: Adapter.Next,
  run: Adapter.Execute,
): Promise<unknown> => {
  {
    const query = request.query;
    const lowered = await conditions(run, query.conditions);
    if (knownEmpty(lowered)) return [];
    return next({
      kind: "select",
      query: {
        ...query,
        conditions: lowered,
        includes: await Promise.all(query.includes.map((n) => node(run, n))),
        order: await Promise.all(
          query.order.map(async (entry) =>
            operandHasSubquery(entry.operand)
              ? { ...entry, operand: await loweredOperand(run, entry.operand) }
              : entry,
          ),
        ),
        ...(await loweredFirst(run, query.first)),
        ...(query.projection !== undefined &&
        projectionHasSubquery(query.projection)
          ? { projection: await projection(run, query.projection) }
          : {}),
        ...(query.annotations !== undefined &&
        annotationsHaveSubquery(query.annotations)
          ? { annotations: await annotations(run, query.annotations) }
          : {}),
      },
    });
  }
};

const lowerOther = async (
  request: Adapter.Request,
  next: Adapter.Next,
  run: Adapter.Execute,
): Promise<unknown> => {
  if (request.kind === "insert") return next(request);
  const query = request.query;
  const lowered = await conditions(run, query.conditions);
  // The known-empty short-circuit skips the round trip — but NEVER for
  // `group`, whose zero-key contract requires the adapter's single
  // empty-input row (count 0, nulls); let it run against no rows.
  if (request.kind !== "group" && knownEmpty(lowered)) return 0;
  return next({
    ...request,
    query: {
      ...query,
      conditions: lowered,
      ...(request.kind === "count" ? await loweredFirst(run, request.query.first) : {}),
    },
  } as Adapter.Request);
};

/** Mount on an adapter that cannot compile uncorrelated subqueries inline:
 * `plugins: [lowerUncorrelatedSubqueries()]`. */
export const lowerUncorrelatedSubqueries = (): Adapter.Plugin => ({
  name: "lower-uncorrelated-subqueries",
  execute: Adapter.middleware((request, next, context) => execute(request, next, context.run)),
});
