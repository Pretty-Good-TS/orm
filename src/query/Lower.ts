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

  const hasSubquery = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((condition) =>
      "or" in condition
        ? hasSubquery(condition.or)
        : "and" in condition
          ? hasSubquery(condition.and)
          : "not" in condition
            ? hasSubquery([condition.not])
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
        c.op === "in" &&
        Array.isArray(c.value) &&
        c.value.length === 0,
    );

  export const select = async (
    adapter: Adapter,
    query: Query.Select,
  ): Promise<readonly Adapter.Row[]> => {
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
    if (capable(adapter)) return adapter.count(query);
    const lowered = await conditions(adapter, query.conditions);
    if (knownEmpty(lowered)) return 0;
    return adapter.count({ ...query, conditions: lowered });
  };

  export const update = async (
    adapter: Adapter,
    query: Query.Update,
  ): Promise<number> => {
    if (capable(adapter)) return adapter.update(query);
    const lowered = await conditions(adapter, query.conditions);
    if (knownEmpty(lowered)) return 0;
    return adapter.update({ ...query, conditions: lowered });
  };

  export const delete_ = async (
    adapter: Adapter,
    query: Query.Delete,
  ): Promise<number> => {
    if (capable(adapter)) return adapter.delete(query);
    const lowered = await conditions(adapter, query.conditions);
    if (knownEmpty(lowered)) return 0;
    return adapter.delete({ ...query, conditions: lowered });
  };
}

export default Lower;
