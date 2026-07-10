import Query from "./Query.js";
import TemporalValues from "./Temporal.js";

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
// evaluate to `true` select a row. NULL gets no special case on either side:
// `isNull` is the IR's ONLY IS NULL form — the builders normalize `.eq(null)`
// to it before any IR exists — so an `eq` arriving with a null condition
// value compares UNKNOWN here exactly as `= NULL` does in SQL.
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
     * Row access for subquery/exists conditions — they probe OTHER tables,
     * which a per-row matcher cannot do alone. Adapters holding their data
     * in memory (FakeAdapter, live stores) provide this; without it, those
     * conditions are unsupported — `supports` returns false and evaluation
     * throws. The matcher applies the semantics itself (IN over non-null
     * projections; EXISTS truth; outer references resolved against the
     * scope stack) — the hook only supplies rows.
     */
    readonly tables?: (
      table: string,
    ) => readonly { readonly [column: string]: unknown }[];
  };

  export type Instance = {
    evaluate(
      condition: Query.Condition,
      row: { readonly [column: string]: unknown },
      table?: string,
    ): boolean;
    /** `table` names the root scope — required only for conditions carrying
     * outer references (correlated exists); plain evaluation ignores it. */
    evaluateAll(
      conditions: readonly Query.Condition[],
      row: { readonly [column: string]: unknown },
      table?: string,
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

  // Temporal values compare through their type's own total order (same
  // kind only — a PlainDate never equals an Instant). ONE cross-type
  // coercion: a raw driver Date against a Temporal.Instant compares by
  // epoch — that pairing is unambiguous (both are absolute times), and it
  // is exactly what a `tables`-hook matcher sees when undecoded timestamptz
  // rows meet an Instant condition value. Other Date/Temporal pairings stay
  // UNKNOWN (a Date has no honest wall-clock/date reading here).
  const temporalCompare = (a: unknown, b: unknown): number | undefined => {
    const coerce = (value: unknown, other: unknown): unknown =>
      value instanceof Date && TemporalValues.kindOf(other) === "Temporal.Instant"
        ? Temporal.Instant.fromEpochMilliseconds(value.getTime())
        : value;
    return TemporalValues.compare(coerce(a, b), coerce(b, a));
  };

  // JSON values (plain objects/arrays — polymorphic refs under the json
  // layout, json columns generally) equality-compare SEMANTICALLY, matching
  // jsonb `=`: key order is irrelevant, numbers by value. A json value never
  // equals a non-json value. Dates and Temporal values are NOT json
  // composites — they carry their state in internal slots, so entry-wise
  // comparison would read them all as `{}`.
  const isJsonComposite = (value: unknown): boolean =>
    typeof value === "object" &&
    value !== null &&
    !(value instanceof Date) &&
    !TemporalValues.is(value);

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

  const equal = (a: unknown, b: unknown): boolean => {
    if (TemporalValues.is(a) || TemporalValues.is(b))
      return temporalCompare(a, b) === 0;
    return isJsonComposite(a) || isJsonComposite(b)
      ? jsonEqual(a, b)
      : comparable(a) === comparable(b);
  };

  const compare = (a: unknown, b: unknown): number | undefined => {
    if (TemporalValues.is(a) || TemporalValues.is(b))
      return temporalCompare(a, b);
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
    eq: (a, b) => (isNullish(a) || isNullish(b) ? undefined : equal(a, b)),
    neq: (a, b) => (isNullish(a) || isNullish(b) ? undefined : !equal(a, b)),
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
    let tables: Extension["tables"];
    for (const extension of extensions) {
      if (extension?.ops) Object.assign(ops, extension.ops);
      if (extension?.tables) tables = extension.tables;
    }

    const needTables = () => {
      if (!tables)
        throw new Error(
          `No in-memory evaluator for subquery/exists conditions. They need ` +
            `table access — provide it via the adapter's \`matcher\` ` +
            `extension ({ tables: (name) => rows }) or Orm.configure({ matcher }).`,
        );
      return tables;
    };

    // Evaluation carries a SCOPE STACK (innermost last): subquery/exists
    // push a frame per candidate row, and outer references resolve against
    // enclosing frames by table name.
    type Frame = {
      readonly table: string | undefined;
      readonly row: { readonly [column: string]: unknown };
    };

    // Three-valued evaluation: undefined = SQL UNKNOWN.
    const evaluate3 = (
      condition: Query.Condition,
      stack: readonly Frame[],
    ): boolean | undefined => {
      const row = stack[stack.length - 1]!.row;
      if ("or" in condition) {
        let unknown = false;
        for (const c of condition.or) {
          const v = evaluate3(c, stack);
          if (v === true) return true;
          if (v === undefined) unknown = true;
        }
        return unknown ? undefined : false;
      }
      if ("and" in condition) {
        let unknown = false;
        for (const c of condition.and) {
          const v = evaluate3(c, stack);
          if (v === false) return false;
          if (v === undefined) unknown = true;
        }
        return unknown ? undefined : true;
      }
      if ("not" in condition) {
        const v = evaluate3(condition.not, stack);
        return v === undefined ? undefined : !v;
      }
      // Before the scalar branch: subquery/outerColumn conditions also carry
      // `column` + `op`, and the plain evaluators would silently misread
      // their missing `value` — mis-selecting instead of failing.
      if ("subquery" in condition) {
        const sub = condition.subquery;
        // Null projections are excluded by the IR contract; then it is the
        // ordinary IN evaluation (respecting an overridden `in`, 3VL intact).
        const values = needTables()(sub.table)
          .filter((candidate) =>
            sub.conditions.every(
              (c) =>
                evaluate3(c, [...stack, { table: sub.table, row: candidate }]) ===
                true,
            ),
          )
          .map((candidate) => candidate[sub.select])
          .filter((value) => !isNullish(value));
        return ops["in"]!(row[condition.column], values);
      }
      if ("exists" in condition) {
        const target = condition.exists;
        // EXISTS is two-valued: a row either passes the inner WHERE or not.
        return needTables()(target.table).some((candidate) =>
          target.conditions.every(
            (c) =>
              evaluate3(c, [...stack, { table: target.table, row: candidate }]) ===
              true,
          ),
        );
      }
      if ("outerColumn" in condition) {
        for (let i = stack.length - 2; i >= 0; i--) {
          if (stack[i]!.table !== condition.outerTable) continue;
          const outerValue = stack[i]!.row[condition.outerColumn];
          // Row data compares with SQL semantics — a NULL datum is UNKNOWN,
          // which every evaluator now yields natively (no eq-null special
          // case exists to guard against).
          return ops[condition.op]!(row[condition.column], outerValue);
        }
        throw new Error(
          `Outer reference to "${condition.outerTable}.${condition.outerColumn}" ` +
            `has no enclosing scope — pass the root table to evaluate/evaluateAll.`,
        );
      }
      if ("native" in condition)
        // Distinct from the register-an-evaluator errors below: no evaluator
        // CAN be registered — the value is a function for one specific
        // adapter's builder, not data the matcher could interpret.
        throw new Error(
          `A forwarded native predicate (Model.native on "${condition.table}") ` +
            `cannot be evaluated in memory: it is a function for the owning ` +
            `adapter's own query builder, not portable IR. Execute through ` +
            `that adapter (the \`nativeConditions\` capability), or express ` +
            `the filter portably.`,
        );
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
          tables !== undefined && condition.subquery.conditions.every(supportsOne)
        );
      if ("exists" in condition)
        return (
          tables !== undefined && condition.exists.conditions.every(supportsOne)
        );
      // Native predicates are NEVER supported here — see the evaluation error.
      if ("native" in condition) return false;
      if ("column" in condition) return ops[condition.op] !== undefined;
      return false; // unknown kinds: evaluation would throw
    };

    return {
      evaluate: (condition, row, table) =>
        evaluate3(condition, [{ table, row }]) === true,
      evaluateAll: (conditions, row, table) =>
        conditions.every(
          (condition) => evaluate3(condition, [{ table, row }]) === true,
        ),
      supports: (conditions) => conditions.every(supportsOne),
    };
  };
}

export default Matcher;
