import Query from "./Query.js";

// In-memory evaluation of IR Conditions against already-loaded rows. Used to
// serve a narrower preload demand from a broader loaded set (and later, live
// queries). Built as a configurable evaluator registry: built-in defaults
// carry Postgres-flavored semantics; an adapter may override ops to match its
// database (e.g. case-insensitive `like`); the app may register custom ops.
// Resolution layers, later wins: defaults ← adapter.matcher ← app config.
namespace Matcher {
  /** Evaluates one operator: `columnValue <op> conditionValue`. */
  export type OpEvaluator = (columnValue: unknown, conditionValue: unknown) => boolean;

  export type Extension = {
    readonly ops?: { readonly [op: string]: OpEvaluator };
  };

  export type Instance = {
    evaluate(condition: Query.Condition, row: { readonly [column: string]: unknown }): boolean;
    evaluateAll(
      conditions: readonly Query.Condition[],
      row: { readonly [column: string]: unknown },
    ): boolean;
  };

  // Dates compare by instant; everything else by strict equality (SQL `=` on
  // decoded values).
  const comparable = (value: unknown): unknown =>
    value instanceof Date ? value.getTime() : value;

  const compare = (a: unknown, b: unknown): number | undefined => {
    const ca = comparable(a);
    const cb = comparable(b);
    if (ca === null || ca === undefined || cb === null || cb === undefined)
      return undefined; // SQL three-valued logic: comparisons with NULL are not true
    if (typeof ca === "number" && typeof cb === "number")
      return ca === cb ? 0 : ca < cb ? -1 : 1;
    if (typeof ca === "string" && typeof cb === "string")
      return ca === cb ? 0 : ca < cb ? -1 : 1;
    return undefined;
  };

  const likeToRegExp = (pattern: string): RegExp => {
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${escaped.replace(/%/g, "[\\s\\S]*").replace(/_/g, "[\\s\\S]")}$`);
  };

  export const defaults: { readonly [op: string]: OpEvaluator } = {
    eq: (a, b) =>
      a !== null && a !== undefined && b !== null && b !== undefined
        ? comparable(a) === comparable(b)
        : false,
    neq: (a, b) =>
      a !== null && a !== undefined && b !== null && b !== undefined
        ? comparable(a) !== comparable(b)
        : false,
    gt: (a, b) => compare(a, b) !== undefined && compare(a, b)! > 0,
    gte: (a, b) => compare(a, b) !== undefined && compare(a, b)! >= 0,
    lt: (a, b) => compare(a, b) !== undefined && compare(a, b)! < 0,
    lte: (a, b) => compare(a, b) !== undefined && compare(a, b)! <= 0,
    in: (a, b) =>
      Array.isArray(b) && b.some((v) => defaults["eq"]!(a, v)),
    // Postgres LIKE is case-sensitive; adapters for databases with other
    // collations override this via their `matcher` extension.
    like: (a, b) =>
      typeof a === "string" && typeof b === "string" && likeToRegExp(b).test(a),
    isNull: (a) => a === null || a === undefined,
  };

  export const create = (...extensions: readonly (Extension | undefined)[]): Instance => {
    const ops: { [op: string]: OpEvaluator } = { ...defaults };
    for (const extension of extensions)
      if (extension?.ops) Object.assign(ops, extension.ops);

    const evaluate = (
      condition: Query.Condition,
      row: { readonly [column: string]: unknown },
    ): boolean => {
      if ("or" in condition) return condition.or.some((c) => evaluate(c, row));
      if ("and" in condition) return condition.and.every((c) => evaluate(c, row));
      if ("not" in condition) return !evaluate(condition.not, row);
      if ("column" in condition) {
        const evaluator = ops[condition.op];
        if (!evaluator)
          throw new Error(
            `No in-memory evaluator registered for operator "${condition.op}". ` +
              `Register one via Orm.configure({ matcher: { ops: { ${condition.op}: ... } } }) ` +
              `or through the adapter's \`matcher\` extension.`,
          );
        return evaluator(row[condition.column], condition.value);
      }
      throw new Error(
        `No in-memory evaluator registered for condition kind ` +
          `${JSON.stringify(Object.keys(condition))}. Custom condition kinds need an ` +
          `evaluator registered via Orm.configure({ matcher: { ... } }).`,
      );
    };

    return {
      evaluate,
      evaluateAll: (conditions, row) => conditions.every((c) => evaluate(c, row)),
    };
  };
}

export default Matcher;
