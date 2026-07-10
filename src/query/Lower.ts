import type Adapter from "./Adapter.js";
import type Query from "./Query.js";

// The plan-selection seam between the library and adapters. Every statement
// core executes passes through here: an adapter declaring the
// `subqueryConditions` capability receives the IR untouched (one SQL
// statement, semi-joins inline); one that doesn't NEVER sees a subquery —
// each is lowered client-side, innermost first: the inner select runs as its
// own round trip and its projected values (deduped, nulls excluded per the
// Query.Subquery contract) are spliced in as a literal `in` list. Both plans
// select identical rows; the capability only trades round trips for SQL.
namespace Lower {
  const capable = (adapter: Adapter): boolean =>
    adapter.capabilities?.subqueryConditions === true;

  // ---- the capability gates ----------------------------------------------
  // Correlated (`exists`) conditions have no client-side plan — their truth
  // varies per outer row — so `correlatedSubqueries` GATES rather than picks:
  // core refuses up front, before any round trip, with an error naming the
  // capability. (Contrast `subqueryConditions`, which only selects between
  // inline SQL and the lowering below.) Forwarded native predicates gate the
  // same way on `nativeConditions`, for a stronger reason: the condition is
  // a function for one specific adapter's builder — no other executor can
  // ever stand in.

  const hasExists = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) =>
      "or" in c
        ? hasExists(c.or)
        : "and" in c
          ? hasExists(c.and)
          : "not" in c
            ? hasExists([c.not])
            : "exists" in c
              ? true
              : "subquery" in c
                ? hasExists(c.subquery.conditions)
                : false,
    );

  const nodeHasExists = (node: Query.IncludeNode): boolean =>
    "conditions" in node &&
    (hasExists(node.conditions) || node.children.some(nodeHasExists));

  const hasNative = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) =>
      "or" in c
        ? hasNative(c.or)
        : "and" in c
          ? hasNative(c.and)
          : "not" in c
            ? hasNative([c.not])
            : "exists" in c
              ? hasNative(c.exists.conditions)
              : "subquery" in c
                ? hasNative(c.subquery.conditions)
                : "native" in c,
    );

  const nodeHasNative = (node: Query.IncludeNode): boolean =>
    "conditions" in node &&
    (hasNative(node.conditions) || node.children.some(nodeHasNative));

  const assertCapabilities = (
    adapter: Adapter,
    conditions: readonly Query.Condition[],
    includes?: readonly Query.IncludeNode[],
  ): void => {
    if (
      adapter.capabilities?.correlatedSubqueries !== true &&
      (hasExists(conditions) || includes?.some(nodeHasExists))
    )
      throw new Error(
        `This query carries a correlated subquery (an \`exists\` condition ` +
          `— its truth varies per outer row), and the adapter does not ` +
          `declare the \`correlatedSubqueries\` capability. Correlated ` +
          `conditions cannot be split client-side the way plain subqueries ` +
          `are; execute through a capable adapter (the kysely adapter is ` +
          `one), or restructure the filter without outer references.`,
      );
    if (
      adapter.capabilities?.nativeConditions !== true &&
      (hasNative(conditions) || includes?.some(nodeHasNative))
    )
      throw new Error(
        `This query carries a forwarded native predicate (\`Model.native\` ` +
          `— a function written against a specific adapter's own query ` +
          `builder), and the adapter does not declare the ` +
          `\`nativeConditions\` capability. A native predicate is only ` +
          `meaningful to the adapter it was typed for; execute through that ` +
          `adapter (the kysely adapter declares it), or express the filter ` +
          `portably.`,
      );
  };

  // Exists (correlated) conditions are NOT lowered — their truth varies per
  // outer row, so there is no literal to splice; they pass through to the
  // adapter (which executes them natively or via its matcher's `tables`
  // hook). But an UNCORRELATED subquery nested inside one is still
  // context-free, so the walkers descend and lower it in place.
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
              : "subquery" in condition,
    );

  const nodeHasSubquery = (node: Query.IncludeNode): boolean =>
    "conditions" in node &&
    (hasSubquery(node.conditions) || node.children.some(nodeHasSubquery));

  const values = async (
    adapter: Adapter,
    subquery: Query.Subquery,
  ): Promise<readonly unknown[]> => {
    const rows = await adapter.select({
      type: "select",
      model: subquery.model,
      table: subquery.table,
      conditions: await conditions(adapter, subquery.conditions),
      order: [],
      includes: [],
    });
    return [
      ...new Set(
        rows
          .map((row) => row[subquery.select])
          .filter((value) => value !== null && value !== undefined),
      ),
    ];
  };

  const condition = async (
    adapter: Adapter,
    c: Query.Condition,
  ): Promise<Query.Condition> => {
    if ("or" in c) return { or: await conditions(adapter, c.or) };
    if ("and" in c) return { and: await conditions(adapter, c.and) };
    if ("not" in c) return { not: await condition(adapter, c.not) };
    if ("exists" in c)
      return {
        exists: {
          ...c.exists,
          conditions: await conditions(adapter, c.exists.conditions),
        },
      };
    if ("subquery" in c)
      return {
        column: c.column,
        op: "in",
        value: await values(adapter, c.subquery),
      };
    return c;
  };

  const conditions = async (
    adapter: Adapter,
    cs: readonly Query.Condition[],
  ): Promise<readonly Query.Condition[]> =>
    hasSubquery(cs)
      ? Promise.all(cs.map((c) => condition(adapter, c)))
      : cs;

  const node = async (
    adapter: Adapter,
    n: Query.IncludeNode,
  ): Promise<Query.IncludeNode> =>
    "conditions" in n && nodeHasSubquery(n)
      ? {
          ...n,
          conditions: await conditions(adapter, n.conditions),
          children: await Promise.all(
            n.children.map((child) => node(adapter, child)),
          ),
        }
      : n;

  /** A lowered top-level `in []` can match nothing — skip the round trip
   * (the through fast path: no join rows means no targets). Sound only for
   * TOP-LEVEL conditions (they AND together), never inside or/not. */
  const knownEmpty = (cs: readonly Query.Condition[]): boolean =>
    cs.some(
      (c) =>
        "column" in c &&
        !("subquery" in c) &&
        !("outerColumn" in c) &&
        c.op === "in" &&
        Array.isArray(c.value) &&
        c.value.length === 0,
    );

  export const select = async (
    adapter: Adapter,
    query: Query.Select,
  ): Promise<readonly Adapter.Row[]> => {
    assertCapabilities(adapter, query.conditions, query.includes);
    if (capable(adapter)) return adapter.select(query);
    const lowered = await conditions(adapter, query.conditions);
    if (knownEmpty(lowered)) return [];
    return adapter.select({
      ...query,
      conditions: lowered,
      includes: await Promise.all(
        query.includes.map((n) => node(adapter, n)),
      ),
    });
  };

  export const count = async (
    adapter: Adapter,
    query: Query.Select,
  ): Promise<number> => {
    assertCapabilities(adapter, query.conditions);
    if (capable(adapter)) return adapter.count(query);
    const lowered = await conditions(adapter, query.conditions);
    if (knownEmpty(lowered)) return 0;
    return adapter.count({ ...query, conditions: lowered });
  };

  export const group = async (
    adapter: Adapter,
    query: Query.Group,
  ): Promise<readonly Adapter.Row[]> => {
    // Capability by construction: no method, no plan — refuse before any
    // round trip (a client-side stand-in would load every row, which is
    // exactly what an aggregate exists to avoid; asking for records is the
    // bucket form's job).
    if (!adapter.group)
      throw new Error(
        `This query aggregates (a \`group\` statement), and the adapter ` +
          `implements no \`group\` method. Aggregation has no client-side ` +
          `fallback; execute through a capable adapter (the kysely adapter ` +
          `is one), or load records and reduce in app code.`,
      );
    assertCapabilities(adapter, query.conditions);
    if (capable(adapter)) return adapter.group(query);
    // No knownEmpty short-circuit here: with zero keys the single
    // empty-input row (count 0, nulls) must still be produced, and the
    // adapter is the one that knows how — let it run against no rows.
    return adapter.group({
      ...query,
      conditions: await conditions(adapter, query.conditions),
    });
  };

  export const update = async (
    adapter: Adapter,
    query: Query.Update,
  ): Promise<number> => {
    assertCapabilities(adapter, query.conditions);
    if (capable(adapter)) return adapter.update(query);
    const lowered = await conditions(adapter, query.conditions);
    if (knownEmpty(lowered)) return 0;
    return adapter.update({ ...query, conditions: lowered });
  };

  export const delete_ = async (
    adapter: Adapter,
    query: Query.Delete,
  ): Promise<number> => {
    assertCapabilities(adapter, query.conditions);
    if (capable(adapter)) return adapter.delete(query);
    const lowered = await conditions(adapter, query.conditions);
    if (knownEmpty(lowered)) return 0;
    return adapter.delete({ ...query, conditions: lowered });
  };
}

export default Lower;
