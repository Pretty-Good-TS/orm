import Query from "./Query.js";

// In-memory evaluation of IR Conditions against already-loaded rows. Used to
// serve a narrower preload demand from a broader loaded set (and later, live
// queries). Built as a configurable evaluator registry: built-in defaults
// carry Postgres-flavored semantics; an adapter may override ops to match its
// database (e.g. case-insensitive `like`); the app may register custom ops.
// Resolution layers, later wins: defaults ← adapter.matcher ← app config.
//
// The invariant that matters: identical IR must select the same rows here
// and in SQL. That forces THREE-VALUED logic — a comparison touching NULL is
// UNKNOWN (encoded as `undefined`), `not` of UNKNOWN stays UNKNOWN (so
// `not(eq)` excludes NULL rows exactly like SQL), and only conditions that
// evaluate to `true` select a row. The one deliberate definition: `eq`/`neq`
// with a null CONDITION VALUE mean IS (NOT) NULL — the builder normalizes
// `.eq(null)` that way, and SQL adapters compile it that way.
namespace Matcher {
  /** Evaluates one operator: `columnValue <op> conditionValue`. Returning
   * `undefined` means SQL UNKNOWN (the row is not selected, and `not` keeps
   * it unselected). */
  export type OpEvaluator = (
    columnValue: unknown,
    conditionValue: unknown,
  ) => boolean | undefined;

  export type Extension = {
    readonly ops?: { readonly [op: string]: OpEvaluator };
    /**
     * Evaluates a subquery to its projected values (rows of `table` matching
     * `conditions`, column `select`); the matcher applies IN semantics after
     * excluding null projections (the IR contract). Adapters holding their
     * data in memory (FakeAdapter, live stores) can provide this; without
     * it, subquery conditions are unsupported — `supports` returns false
     * and evaluation throws.
     */
    readonly subquery?: (subquery: Query.Subquery) => readonly unknown[];
  };

  export type Instance = {
    evaluate(
      condition: Query.Condition,
      row: { readonly [column: string]: unknown },
    ): boolean;
    evaluateAll(
      conditions: readonly Query.Condition[],
      row: { readonly [column: string]: unknown },
    ): boolean;
    /** Whether every condition can be evaluated by this instance — the
     * degrade-gracefully probe: preload serving falls back to a lazy query
     * (never throws mid-property-access) when a derived subset would need an
     * evaluator this matcher doesn't have. */
    supports(conditions: readonly Query.Condition[]): boolean;
  };

  const isNullish = (value: unknown) => value === null || value === undefined;

  // Dates compare by instant; everything else by strict equality (SQL `=` on
  // decoded values).
  const comparable = (value: unknown): unknown =>
    value instanceof Date ? value.getTime() : value;

  // JSON values (plain objects/arrays — polymorphic refs under the json
  // layout, json columns generally) equality-compare SEMANTICALLY, matching
  // jsonb `=`: key order is irrelevant, numbers by value. A json value never
  // equals a non-json value.
  const isJsonComposite = (value: unknown): boolean =>
    typeof value === "object" && value !== null && !(value instanceof Date);

  const jsonEqual = (a: unknown, b: unknown): boolean => {
    if (Array.isArray(a) || Array.isArray(b)) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
        return false;
      return a.every((element, i) => jsonEqual(element, b[i]));
    }
    if (isJsonComposite(a) || isJsonComposite(b)) {
      if (!isJsonComposite(a) || !isJsonComposite(b)) return false;
      const keysA = Object.keys(a as object);
      const keysB = Object.keys(b as object);
      if (keysA.length !== keysB.length) return false;
      return keysA.every(
        (key) =>
          Object.hasOwn(b as object, key) &&
          jsonEqual(
            (a as { [k: string]: unknown })[key],
            (b as { [k: string]: unknown })[key],
          ),
      );
    }
    return a === b;
  };

  const equal = (a: unknown, b: unknown): boolean =>
    isJsonComposite(a) || isJsonComposite(b)
      ? jsonEqual(a, b)
      : comparable(a) === comparable(b);

  const compare = (a: unknown, b: unknown): number | undefined => {
    const ca = comparable(a);
    const cb = comparable(b);
    if (isNullish(ca) || isNullish(cb)) return undefined;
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
      isNullish(b)
        ? isNullish(a) // eq null ≡ IS NULL (see module comment)
        : isNullish(a)
          ? undefined
          : equal(a, b),
    neq: (a, b) =>
      isNullish(b)
        ? !isNullish(a) // neq null ≡ IS NOT NULL
        : isNullish(a)
          ? undefined
          : !equal(a, b),
    gt: (a, b) => {
      const order = compare(a, b);
      return order === undefined ? undefined : order > 0;
    },
    gte: (a, b) => {
      const order = compare(a, b);
      return order === undefined ? undefined : order >= 0;
    },
    lt: (a, b) => {
      const order = compare(a, b);
      return order === undefined ? undefined : order < 0;
    },
    lte: (a, b) => {
      const order = compare(a, b);
      return order === undefined ? undefined : order <= 0;
    },
    // SQL IN: true on a match; UNKNOWN when the column is NULL (unless the
    // list is empty) or when there is no match but the list contains NULL.
    in: (a, b) => {
      if (!Array.isArray(b)) return false;
      if (isNullish(a)) return b.length === 0 ? false : undefined;
      let sawNull = false;
      for (const candidate of b) {
        if (isNullish(candidate)) {
          sawNull = true;
          continue;
        }
        if (equal(a, candidate)) return true;
      }
      return sawNull ? undefined : false;
    },
    // Postgres LIKE is case-sensitive; adapters for databases with other
    // collations override this via their `matcher` extension.
    like: (a, b) =>
      isNullish(a) || isNullish(b)
        ? undefined
        : typeof a === "string" &&
          typeof b === "string" &&
          likeToRegExp(b).test(a),
    isNull: (a) => isNullish(a),
  };

  export const create = (
    ...extensions: readonly (Extension | undefined)[]
  ): Instance => {
    const ops: { [op: string]: OpEvaluator } = { ...defaults };
    let subqueryValues: Extension["subquery"];
    for (const extension of extensions) {
      if (extension?.ops) Object.assign(ops, extension.ops);
      if (extension?.subquery) subqueryValues = extension.subquery;
    }

    // Three-valued evaluation: undefined = SQL UNKNOWN.
    const evaluate3 = (
      condition: Query.Condition,
      row: { readonly [column: string]: unknown },
    ): boolean | undefined => {
      if ("or" in condition) {
        let unknown = false;
        for (const c of condition.or) {
          const v = evaluate3(c, row);
          if (v === true) return true;
          if (v === undefined) unknown = true;
        }
        return unknown ? undefined : false;
      }
      if ("and" in condition) {
        let unknown = false;
        for (const c of condition.and) {
          const v = evaluate3(c, row);
          if (v === false) return false;
          if (v === undefined) unknown = true;
        }
        return unknown ? undefined : true;
      }
      if ("not" in condition) {
        const v = evaluate3(condition.not, row);
        return v === undefined ? undefined : !v;
      }
      // Before the scalar branch: a subquery condition also carries `column`
      // and `op: "in"`, and the plain `in` evaluator would silently read its
      // missing `value` as "empty list" — mis-selecting instead of failing.
      if ("subquery" in condition) {
        if (!subqueryValues)
          throw new Error(
            `No in-memory evaluator for subquery conditions. They need table ` +
              `access — register one via the adapter's \`matcher\` extension ` +
              `({ subquery: (sub) => values }) or Orm.configure({ matcher }).`,
          );
        // Null projections are excluded by the IR contract; then it is the
        // ordinary IN evaluation (respecting an overridden `in`, 3VL intact).
        const values = subqueryValues(condition.subquery).filter(
          (value) => !isNullish(value),
        );
        return ops["in"]!(row[condition.column], values);
      }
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

    const supportsOne = (condition: Query.Condition): boolean => {
      if ("or" in condition) return condition.or.every(supportsOne);
      if ("and" in condition) return condition.and.every(supportsOne);
      if ("not" in condition) return supportsOne(condition.not);
      if ("subquery" in condition)
        return (
          subqueryValues !== undefined &&
          condition.subquery.conditions.every(supportsOne)
        );
      if ("column" in condition) return ops[condition.op] !== undefined;
      return false; // unknown kinds: evaluation would throw
    };

    return {
      evaluate: (condition, row) => evaluate3(condition, row) === true,
      evaluateAll: (conditions, row) =>
        conditions.every((condition) => evaluate3(condition, row) === true),
      supports: (conditions) => conditions.every(supportsOne),
    };
  };
}

export default Matcher;
