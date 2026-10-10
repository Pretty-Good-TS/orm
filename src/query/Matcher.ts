import Column from "../model/Column.js";
import CustomCondition from "./CustomCondition.js";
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
    /** The column's declared kind when the `columns` hook knows it. Values
     * are WIRE forms (rows as an adapter hands them back, condition values
     * encoded at the door), so ordering needs the kind to be right: ISO
     * text does not sort as temporal values do. Equality never needs it. */
    context?: { readonly kind?: Column.Kind },
  ) => boolean | undefined;

  export type Extension = {
    readonly ops?: { readonly [op: string]: OpEvaluator };
    /**
     * Column schemas by TABLE, keyed by database column name — what the
     * comparison evaluators read a column's kind from. Record-side preload
     * serving supplies it from the model's metadata; an in-memory adapter
     * supplies it from the models it was given. Without it, comparison
     * falls back to the primitives' own order, which is right for numbers
     * and plain text and wrong only for temporal text with fractional
     * seconds. Equality and `in` never consult it.
     */
    readonly columns?: (
      table: string,
    ) => { readonly [column: string]: Column.Any } | undefined;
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
    /**
     * Evaluator OVERRIDES for custom conditions, by wire name — for
     * definitions you don't own (a package's `matches` you need to correct,
     * or a rehydrated condition whose definition object never traveled).
     * NOT a registration requirement: a `Condition.custom` definition
     * carries its own `matches`, which the matcher follows with no
     * configuration at all. An override wins over the definition's.
     */
    readonly conditions?: {
      readonly custom?: {
        readonly [name: string]: CustomCondition.Evaluator<any>;
      };
    };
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
    /** One scalar subquery's VALUE for one outer row (Query.Scalar
     * semantics: empty set → count 0 / others null; >1 rows under a
     * singular `column` select throws loudly). Needs the `tables` hook,
     * like exists — this is what in-memory adapters sort by for scalar
     * ORDER entries (FakeAdapter), and what condition evaluation folds
     * internally. */
    scalar(
      scalar: Query.Scalar,
      row: { readonly [column: string]: unknown },
      table?: string,
    ): unknown;
    /** Whether every condition can be evaluated by this instance — the
     * degrade-gracefully probe: preload serving falls back to a lazy query
     * (never throws mid-property-access) when a derived subset would need an
     * evaluator this matcher doesn't have. */
    supports(conditions: readonly Query.Condition[]): boolean;
  };

  const isNullish = (value: unknown) => value === null || value === undefined;

  // JSON values (plain objects/arrays — polymorphic refs under the json
  // layout, json columns generally) equality-compare SEMANTICALLY, matching
  // jsonb `=`: key order is irrelevant, numbers by value. A json value never
  // equals a non-json value. Rows and condition values are WIRE forms here
  // (temporal values travel as ISO text, encoded at the door), so a Temporal
  // instance should not arrive; the exclusion is a guard, like the Date one,
  // so a stray instance (a hand-seeded in-memory row) never compares as an
  // empty object through entry-wise traversal of its internal slots. A JS
  // Date is excluded for the same reason: the column vocabulary is Temporal
  // (drivers pass temporal text through, see docs/designing/driver-dates.md),
  // but a hand-written `Schema.Date` column could still surface one.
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

  // Equality is by wire form: canonical ISO text for temporal columns, so
  // durations compare by written form (P1M is not P30D), which is also how
  // groupBy and distinct bucket them and what a text backend's `=` does.
  // Postgres compares intervals by magnitude instead; that is a dialect
  // override (adapter `matcher` extension), not a default.
  const equal = (a: unknown, b: unknown): boolean =>
    isJsonComposite(a) || isJsonComposite(b) ? jsonEqual(a, b) : a === b;

  // Ordering needs the column's kind (Column.compare): temporal wire text
  // parses back and compares through the type's own total order; everything
  // else, and an unknown kind, compares as the primitives do.
  const compare = (
    a: unknown,
    b: unknown,
    kind: Column.Kind | undefined,
  ): number | undefined =>
    isNullish(a) || isNullish(b) ? undefined : Column.compare(kind, a, b);

  const likeToRegExp = (pattern: string): RegExp => {
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^${escaped.replace(/%/g, "[\\s\\S]*").replace(/_/g, "[\\s\\S]")}$`);
  };

  export const defaults: { readonly [op: string]: OpEvaluator } = {
    eq: (a, b) => (isNullish(a) || isNullish(b) ? undefined : equal(a, b)),
    neq: (a, b) => (isNullish(a) || isNullish(b) ? undefined : !equal(a, b)),
    gt: (a, b, context) => {
      const order = compare(a, b, context?.kind);
      return order === undefined ? undefined : order > 0;
    },
    gte: (a, b, context) => {
      const order = compare(a, b, context?.kind);
      return order === undefined ? undefined : order >= 0;
    },
    lt: (a, b, context) => {
      const order = compare(a, b, context?.kind);
      return order === undefined ? undefined : order < 0;
    },
    lte: (a, b, context) => {
      const order = compare(a, b, context?.kind);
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
    const customs: { [name: string]: CustomCondition.Evaluator<any> } = {};
    let tables: Extension["tables"];
    let columns: Extension["columns"];
    for (const extension of extensions) {
      if (extension?.ops) Object.assign(ops, extension.ops);
      if (extension?.conditions?.custom)
        Object.assign(customs, extension.conditions.custom);
      if (extension?.tables) tables = extension.tables;
      if (extension?.columns) columns = extension.columns;
    }

    /** The declared kind of `table.column`, when the hook knows the table. */
    const kindOf = (
      table: string | undefined,
      column: string,
    ): Column.Kind | undefined => {
      if (table === undefined || columns === undefined) return undefined;
      const schema = columns(table)?.[column];
      return schema === undefined ? undefined : Column.info(schema).kind;
    };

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

    /** An outer reference against the stack, innermost-first from `from`
     * (plain outer refs start one above the current frame; scalar
     * comparison arms include the current frame — see the branches). */
    const resolveOuter = (
      stack: readonly Frame[],
      outerTable: string,
      outerColumn: string,
      from: number,
    ): unknown => {
      for (let i = from; i >= 0; i--)
        if (stack[i]!.table === outerTable) return stack[i]!.row[outerColumn];
      throw new Error(
        `Outer reference to "${outerTable}.${outerColumn}" has no ` +
          `enclosing scope — pass the root table to evaluate/evaluateAll.`,
      );
    };

    /** One scalar subquery's value for the current stack: probe the
     * scalar's table, keep candidates passing its conditions (hop refs
     * resolve through the pushed frame), fold `select` with SQL semantics —
     * NULL data never contributes; the empty set is `count` 0 and NULL for
     * every other aggregate; a singular column select of >1 rows is a loud
     * error in EVERY executor (SQL raises; picking one would be silent
     * divergence). */
    const scalarValue = (
      scalar: Query.Scalar,
      stack: readonly Frame[],
    ): unknown => {
      const matches = needTables()(scalar.table).filter((candidate) =>
        scalar.conditions.every(
          (c) =>
            evaluate3(c, [...stack, { table: scalar.table, row: candidate }]) ===
            true,
        ),
      );
      const select = scalar.select;
      if (!("agg" in select)) {
        if (matches.length > 1)
          throw new Error(
            `Scalar subquery over "${scalar.table}" returned ` +
              `${matches.length} rows for one outer row — a singular ` +
              `association path must yield at most one (SQL raises the ` +
              `same error; fix the data or the association's cardinality).`,
          );
        return matches.length === 0 ? null : (matches[0]![select.column] ?? null);
      }
      if (select.agg === "count") return matches.length;
      const values = matches
        .map((row) => row[select.column])
        .filter((value) => !isNullish(value));
      if (values.length === 0) return null;
      if (select.agg === "sum")
        return values.reduce((a: any, b: any) => a + b, 0);
      if (select.agg === "avg")
        return (
          (values.reduce((a: any, b: any) => a + b, 0) as number) / values.length
        );
      // min/max order like the comparison evaluators: by the column's
      // declared kind when known, else by `<` (the same stand-in
      // FakeAdapter's ORDER BY and group fold use).
      const kind = kindOf(scalar.table, select.column);
      const before = (x: unknown, y: unknown) => {
        const order = Column.compare(kind, x, y);
        return order !== undefined ? order < 0 : (x as any) < (y as any);
      };
      return values.reduce((a, b) =>
        select.agg === "min" ? (before(b, a) ? b : a) : before(a, b) ? b : a,
      );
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
      // The scalar arms MUST precede the outerColumn branch: the
      // scalar-vs-outer-column arm carries `outerColumn` but no `column`,
      // so the branch below would read `row[undefined]` and silently
      // evaluate UNKNOWN — mis-selecting instead of comparing.
      if ("scalar" in condition) {
        const value = scalarValue(condition.scalar, stack);
        const other =
          "outerColumn" in condition
            ? // The scalar compares against a column of the scope it SITS
              // in (a builder's own column — the useful case) or one level
              // out, so resolution starts at the CURRENT frame, unlike
              // plain outer refs (which always point outward from inside a
              // subquery frame).
              resolveOuter(stack, condition.outerTable, condition.outerColumn, stack.length - 1)
            : condition.value;
        const evaluator = ops[condition.op];
        if (!evaluator)
          throw new Error(
            `No in-memory evaluator registered for operator "${condition.op}". ` +
              `Register one via Orm.configure({ matcher: { ops: { ${condition.op}: ... } } }) ` +
              `or through the adapter's \`matcher\` extension.`,
          );
        // A singular column or min/max carries that column's kind; count,
        // sum, and avg are numeric.
        const select = condition.scalar.select;
        const kind =
          "column" in select && (!("agg" in select) || select.agg === "min" || select.agg === "max")
            ? kindOf(condition.scalar.table, select.column)
            : undefined;
        return evaluator(value, other, { kind });
      }
      if ("outerColumn" in condition) {
        // Row data compares with SQL semantics — a NULL datum is UNKNOWN,
        // which every evaluator now yields natively (no eq-null special
        // case exists to guard against).
        const outerValue = resolveOuter(
          stack,
          condition.outerTable,
          condition.outerColumn,
          stack.length - 2,
        );
        return ops[condition.op]!(row[condition.column], outerValue, {
          kind: kindOf(stack[stack.length - 1]!.table, condition.column),
        });
      }
      if ("native" in condition)
        // Distinct from the register-an-evaluator errors below: no evaluator
        // CAN be registered — the value is a function for one specific
        // adapter's builder, not data the matcher could interpret.
        throw new Error(
          `A forwarded native predicate (Condition.native on "${condition.table}") ` +
            `cannot be evaluated in memory: it is a function for the owning ` +
            `adapter's own query builder, not portable IR. Execute through ` +
            `that adapter (the \`nativeConditions\` capability), or express ` +
            `the filter portably.`,
        );
      if ("custom" in condition) {
        // Override (by wire name) wins over the definition's own `matches` —
        // the same later-wins layering as ops. A bare rehydrated condition
        // carries no definition; only an override can evaluate it.
        const evaluator =
          customs[condition.custom] ?? CustomCondition.of(condition)?.matches;
        if (!evaluator)
          throw new Error(
            `The custom condition "${condition.custom}" has no in-memory ` +
              `semantics here: its definition carries no \`matches\` and no ` +
              `override is configured. Add \`matches\` at the ` +
              `Condition.custom declaration, or configure ` +
              `Orm.configure({ matcher: { conditions: { custom: { ` +
              `"${condition.custom}": ... } } } }).`,
          );
        return evaluator(row, condition.args);
      }
      if ("scope" in condition)
        // Wire-only IR (forwarded-scopes.md): an arm reaching an executor
        // means the backend never resolved it — the execute-or-throw the
        // Adapter contract demands, never a silent mis-selection.
        throw new Error(
          `A by-name scope arm ("${condition.scope.name}" on ` +
            `${condition.model}) reached in-memory evaluation unresolved. ` +
            `Arms are wire-only — mount the lower-scopes plugin ` +
            `(@repo/orm/plugins/lower-scopes) on the executing adapter.`,
        );
      if ("column" in condition) {
        const evaluator = ops[condition.op];
        if (!evaluator)
          throw new Error(
            `No in-memory evaluator registered for operator "${condition.op}". ` +
              `Register one via Orm.configure({ matcher: { ops: { ${condition.op}: ... } } }) ` +
              `or through the adapter's \`matcher\` extension.`,
          );
        return evaluator(row[condition.column], condition.value, {
          kind: kindOf(stack[stack.length - 1]!.table, condition.column),
        });
      }
      throw new Error(
        `No in-memory evaluation for a condition shaped ` +
          `${JSON.stringify(Object.keys(condition))} — not an IR form this ` +
          `matcher knows.`,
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
      if ("scalar" in condition)
        return (
          tables !== undefined &&
          ops[condition.op] !== undefined &&
          condition.scalar.conditions.every(supportsOne)
        );
      // Native predicates are NEVER supported here — see the evaluation error.
      if ("native" in condition) return false;
      if ("custom" in condition)
        return (
          customs[condition.custom] !== undefined ||
          CustomCondition.of(condition)?.matches !== undefined
        );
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
      scalar: (scalar, row, table) => scalarValue(scalar, [{ table, row }]),
      supports: (conditions) => conditions.every(supportsOne),
    };
  };
}

export default Matcher;
