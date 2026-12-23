import Adapter from "./Adapter.js";
import Collation from "./Collation.js";
import ArrayOperators from "./ArrayOperators.js";
import Column from "../model/Column.js";
import CustomCondition from "./CustomCondition.js";
import Derived from "./Derived.js";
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
    /** The column the left side decodes and compares through, when known:
     * the `columns` hook's schema for a column, the output column of a
     * derived node (or the kind's canonical column after a JSON round
     * trip), the declared kind's column for an aggregate. Values are WIRE
     * forms (rows as an adapter hands them back, condition values encoded
     * at the door), so ordering reads `Column.compare` through this: ISO
     * text does not sort as temporal values do. Equality needs it for
     * json, whose wire text compares by value. */
    context?: { readonly column?: Column.Any },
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
    /**
     * Evaluator overrides for derivations, by wire name, the twin of
     * `conditions.custom`: for definitions you don't own, or nodes
     * rehydrated from JSON whose definition never traveled. Core's own
     * derivations resolve from a built-in table with no configuration. An
     * override wins over the definition's own `evaluate`.
     */
    readonly derivations?: {
      readonly [name: string]: Derived.Evaluator<any>;
    };
    /**
     * The derivation definitions the adapter's plugins mount, by wire name
     * (`Adapter.definitions`, supplied by `forAdapter`). Read after a
     * node's own definition and before core's built-in table, so it serves
     * the nodes that carry none: an operator core builds from its signature
     * alone, or a node rehydrated from JSON. Not an override; that is
     * `derivations`.
     */
    readonly definitions?: ReadonlyMap<string, Derived.Definition<any>>;
    /** How this database compares text (text-ordering.md): the adapter
     * owns it and supplies it here. Every text order and comparison in
     * memory goes through it (ORDER BY, a first row, `min` and `max`,
     * `gt`/`lt`), and `eq`, `in` and `like` do when it carries its own
     * equality. A column that states a collation of its own
     * (`Column.collation`) is compared by that instead. With neither,
     * text compares by code point. */
    readonly text?: Collation;
    /** The order of two texts alone: the earlier spelling of
     * `text.compare`, which wins when both are given. With neither, a
     * `pluck` or an array's `min`/`max` that picks text by its order is
     * still reported unsupported (`picksByOrder`); every adapter in this
     * package supplies `text`. */
    readonly compareText?: (a: string, b: string) => number;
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
    /** One operand's wire-form value for a row: a column read, a scalar
     * through the tables hook, a derivation through its evaluator. What
     * in-memory adapters sort and project by. */
    operand(
      operand: Query.StatementOperand,
      row: { readonly [column: string]: unknown },
      table?: string,
    ): unknown;
    /** The declared kind an operand yields, read through the `columns`
     * hook: a column's own kind, a derived node's declared kind, a scalar's
     * from its select (a singular column or min/max carries that column's
     * kind; count, sum, avg are numeric, undefined here). What in-memory
     * adapters order and fold min/max by. */
    operandKind(operand: Query.StatementOperand, table?: string): Column.Kind | undefined;
    /** The column an operand's value decodes and compares through (what
     * `operandKind` reads its kind from): what an in-memory adapter hands
     * an operator evaluator as its context. */
    operandColumn(operand: Query.StatementOperand, table?: string): Column.Any | undefined;
    /** The rows in ORDER BY order: each entry compares in its operand's
     * declared kind (what the comparison operators use), NULLs take the
     * entry's `nulls` placement (Postgres' default when it names none; a
     * `first` always names one), and rows equal under every entry keep
     * their input order. What `Scalar.first` reads its first row from, and
     * what an in-memory adapter takes first rows by
     * (has-one-relation-target.md). Text compares by its column's
     * collation, else the adapter's, else code point (text-ordering.md). */
    sorted<R extends { readonly [column: string]: unknown }>(
      rows: readonly R[],
      order: readonly Query.OrderEntry[],
      table?: string,
    ): R[];
    /** One aggregate's value over the rows of a group (Query.GroupAggregate
     * semantics), what an in-memory adapter folds `group` with. */
    aggregate(
      aggregate: Query.GroupAggregate,
      rows: readonly { readonly [column: string]: unknown }[],
      table?: string,
    ): unknown;
    /** Whether a group of `rows` passes one HAVING entry. */
    having(
      having: Query.GroupHaving,
      rows: readonly { readonly [column: string]: unknown }[],
      table?: string,
    ): boolean;
    /** How text read through this column compares here: the column's own
     * collation (`Column.collation`), else the adapter's (`text`), else
     * code point. For code that orders loaded values itself. */
    collationOf(column?: Column.Any): Collation;
    /** Whether one derived node has an evaluator here (an override by wire
     * name, the definition's own, a mounted one, or core's built-in table)
     * that gives the database's value: one that picks text by its order
     * needs `compareText`. */
    evaluable(node: Query.Derived<unknown>): boolean;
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
  // equals a non-json value. Rows and condition values are wire forms (plain
  // JSON), so a composite here is a parsed json value: an array or a plain
  // object. Nothing is recognized by sight beyond that, but the plain-object
  // bar matters: an instance (a hand-written `Schema.Date` column's Date,
  // a declared column's class) keeps its state off its enumerable entries,
  // and entry-wise comparison would read every one as `{}` and equate
  // distinct values silently. An instance compares by identity instead.
  const isJsonComposite = (value: unknown): boolean => {
    if (typeof value !== "object" || value === null) return false;
    if (Array.isArray(value)) return true;
    const proto = Object.getPrototypeOf(value) as unknown;
    return proto === null || proto === Object.prototype;
  };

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

  // A json column's wire form is canonical text; equality is by VALUE
  // (jsonb `=`), so both sides parse before `jsonEqual`. Malformed text
  // stays text, so a corrupt row compares unequal rather than throwing
  // mid-filter. Without the kind, text is text.
  const parsedJson = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return value;
    }
  };
  // Equality by the column's kind: json by value; an array element by element; a numeric kind by the number its wire
  // form denotes (a driver may render int8 as text); everything else by
  // the primitives.
  const equalByColumn = (a: unknown, b: unknown, column: Column.Any | undefined): boolean => {
    const info = column === undefined ? undefined : Column.info(column);
    const kind = info?.kind;
    // An array: the same length, and each pair one value of the element's
    // kind; two null elements are equal, as Postgres' array `=` has them.
    if (kind === "array")
      return (
        Array.isArray(a) &&
        Array.isArray(b) &&
        a.length === b.length &&
        a.every((element, i) =>
          isNullish(element) || isNullish(b[i])
            ? isNullish(element) && isNullish(b[i])
            : Column.sameElement(info?.element?.kind as Column.ScalarKind, element, b[i]),
        )
      );
    if (kind === "json") return jsonEqual(parsedJson(a), parsedJson(b));
    const left = Column.numberOf(kind, a);
    if (left !== undefined) return left === Column.numberOf(kind, b);
    // decimal text: `1.0` and `1` are one value
    if (kind === "numeric") return Column.sameElement(kind, a, b);
    return equal(a, b);
  };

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

  /** The kind behind an evaluator's context, for the defaults' tables. */
  const kindIn = (context?: { readonly column?: Column.Any }): Column.Kind | undefined =>
    context?.column === undefined ? undefined : Column.info(context.column).kind;

  /** Whether two wire values are compared as text: both strings, of a
   * text column or of one whose kind is not known. */
  const asText = (a: unknown, b: unknown, kind: Column.Kind | undefined): boolean =>
    typeof a === "string" && typeof b === "string" && (kind === "text" || kind === undefined);

  /** The collation a column declares for itself (`Column.collation`). */
  const declaredCollation = (column: Column.Any | undefined): Collation | undefined => {
    const stated = column === undefined ? undefined : Column.info(column).collation;
    return stated === undefined ? undefined : Collation.of(stated);
  };

  /** The default operator evaluators, over "the collation of this column"
   * (text-ordering.md): text orders by the collation's `compare`, and
   * equals and matches by its `equal` and `fold` when it has them. */
  const defaultsFor = (
    collationOf: (column: Column.Any | undefined) => Collation,
  ): { readonly [op: string]: OpEvaluator } => {
    const order = (a: unknown, b: unknown, context?: { readonly column?: Column.Any }): number | undefined => {
      if (isNullish(a) || isNullish(b)) return undefined;
      const kind = kindIn(context);
      return asText(a, b, kind)
        ? collationOf(context?.column).compare(a as string, b as string)
        : compare(a, b, kind);
    };
    const same = (a: unknown, b: unknown, column: Column.Any | undefined): boolean => {
      if (asText(a, b, column === undefined ? undefined : Column.info(column).kind)) {
        const equal = collationOf(column).equal;
        if (equal !== undefined) return equal(a as string, b as string);
      }
      return equalByColumn(a, b, column);
    };
    return {
      eq: (a, b, context) => (isNullish(a) || isNullish(b) ? undefined : same(a, b, context?.column)),
      neq: (a, b, context) => (isNullish(a) || isNullish(b) ? undefined : !same(a, b, context?.column)),
      gt: (a, b, context) => {
        const o = order(a, b, context);
        return o === undefined ? undefined : o > 0;
      },
      gte: (a, b, context) => {
        const o = order(a, b, context);
        return o === undefined ? undefined : o >= 0;
      },
      lt: (a, b, context) => {
        const o = order(a, b, context);
        return o === undefined ? undefined : o < 0;
      },
      lte: (a, b, context) => {
        const o = order(a, b, context);
        return o === undefined ? undefined : o <= 0;
      },
      // SQL IN: true on a match; UNKNOWN when the column is NULL (unless the
      // list is empty) or when there is no match but the list contains NULL.
      in: (a, b, context) => {
        if (!Array.isArray(b)) return false;
        if (isNullish(a)) return b.length === 0 ? false : undefined;
        let sawNull = false;
        for (const candidate of b) {
          if (isNullish(candidate)) {
            sawNull = true;
            continue;
          }
          if (same(a, candidate, context?.column)) return true;
        }
        return sawNull ? undefined : false;
      },
      // LIKE matches as the column's collation equates: case-sensitive
      // under a collation with no `fold` (Postgres), over the folded
      // forms under one that has it (MySQL's `_ci` collations).
      like: (a, b, context) => {
        if (isNullish(a) || isNullish(b)) return undefined;
        if (typeof a !== "string" || typeof b !== "string") return false;
        const fold = collationOf(context?.column).fold;
        return fold === undefined ? likeToRegExp(b).test(a) : likeToRegExp(fold(b)).test(fold(a));
      },
      isNull: (a) => isNullish(a),
    };
  };

  /** The defaults with no adapter: code-point order, exact equality, a
   * column's own collation honoured. */
  export const defaults: { readonly [op: string]: OpEvaluator } = defaultsFor(
    (column) => declaredCollation(column) ?? Collation.codePoint,
  );

  /** The matcher for an adapter: the definitions its plugins mount and its
   * own `matcher` extension, under the given extensions. */
  export const forAdapter = (
    adapter: Pick<Adapter, "matcher" | "plugins">,
    ...extensions: readonly (Extension | undefined)[]
  ): Instance =>
    create({ definitions: Adapter.definitions(adapter) }, adapter.matcher, ...extensions);

  export const create = (
    ...extensions: readonly (Extension | undefined)[]
  ): Instance => {
    // The collation of a column: its own declaration, else the adapter's,
    // else code point. Read through this closure by the default operators
    // below, so the extensions' `text` is in place when they run.
    let text: Collation | undefined;
    const collationOf = (column: Column.Any | undefined): Collation =>
      declaredCollation(column) ?? text ?? Collation.codePoint;
    const ops: { [op: string]: OpEvaluator } = { ...defaultsFor(collationOf) };
    const customs: { [name: string]: CustomCondition.Evaluator<any> } = {};
    const derivations: { [name: string]: Derived.Evaluator<any> } = {};
    const mounted = new Map<string, Derived.Definition<any>>();
    let tables: Extension["tables"];
    let columns: Extension["columns"];
    let compareText: Extension["compareText"];
    for (const extension of extensions) {
      if (extension?.ops) Object.assign(ops, extension.ops);
      if (extension?.conditions?.custom)
        Object.assign(customs, extension.conditions.custom);
      if (extension?.derivations)
        Object.assign(derivations, extension.derivations);
      for (const [name, definition] of extension?.definitions ?? []) mounted.set(name, definition);
      if (extension?.tables) tables = extension.tables;
      if (extension?.columns) columns = extension.columns;
      if (extension?.compareText) compareText = extension.compareText;
      if (extension?.text) text = extension.text;
    }
    if (text !== undefined) compareText = text.compare;
    else if (compareText !== undefined) text = { compare: compareText };

    /** ORDER BY's comparison of two non-null wire forms read through one
     * column: text by the column's collation, everything else by its kind. */
    const orderedBy = (column: Column.Any | undefined, a: any, b: any): number => {
      const kind = column === undefined ? undefined : Column.info(column).kind;
      return asText(a, b, kind)
        ? collationOf(column).compare(a, b)
        : (Column.compare(kind, a, b) ?? (a < b ? -1 : a > b ? 1 : 0));
    };
    /** The same by kind alone, for a value with no column of its own (what
     * a derivation's evaluator orders by): the adapter's collation. */
    const ordered = (kind: Column.Kind | undefined, a: any, b: any): number =>
      asText(a, b, kind)
        ? collationOf(undefined).compare(a, b)
        : (Column.compare(kind, a, b) ?? (a < b ? -1 : a > b ? 1 : 0));


    /** What a frame's columns are read as: a table's, by the `columns` hook,
     * or, over an array's elements, the one element column. */
    type Scope = {
      readonly table: string | undefined;
      readonly element?: Column.Any | undefined;
    };

    /** The column an operand's value decodes and compares through: a
     * column's schema from the hook, a derived node's output column (or
     * its kind's canonical column after a JSON round trip), a scalar's from
     * its select (an aggregate's declared kind, a singular column's own). */
    const operandColumn = (
      operand: Query.StatementOperand,
      { table, element }: Scope,
    ): Column.Any | undefined =>
      Query.Operand.fold<Column.Any | undefined>(operand, {
        column: (name) =>
          element ??
          (table === undefined || columns === undefined ? undefined : columns(table)?.[name]),
        scalar: (scalar) => {
          const select = scalar.select;
          return "agg" in select
            ? aggregateColumn(select, scalar.table)
            : operandColumn(select.operand, { table: scalar.table });
        },
        derived: (_inner, node) => Derived.outputOf(node) ?? Column.ofKind(node),
      });

    /** The column an aggregate's value compares through: its declared kind's,
     * or, undeclared, a min's or max's operand's. */
    const aggregateColumn = (
      aggregate: Query.GroupAggregate,
      table: string | undefined,
    ): Column.Any | undefined =>
      aggregate.agg === "pluck"
        ? Column.ofKind(aggregate)
        : aggregate.kind !== undefined
          ? Column.ofKind(aggregate.kind)
          : aggregate.operand !== undefined && (aggregate.agg === "min" || aggregate.agg === "max")
            ? operandColumn(aggregate.operand, { table })
            : undefined;

    /** The declared kind an operand yields, through `operandColumn`. */
    const operandKind = (
      operand: Query.StatementOperand,
      scope: Scope,
    ): Column.Kind | undefined => {
      const column = operandColumn(operand, scope);
      return column === undefined ? undefined : Column.info(column).kind;
    };

    /** A derivation's evaluation: the override by wire name wins, then the
     * definition the node carries in process, then the one the adapter's
     * plugins mount under that name, then core's built-in table (a
     * rehydrated core node). */
    const evaluableOf = (node: Query.Derived<unknown>): Derived.Evaluable | undefined => {
      const definition = [
        Derived.of(node),
        mounted.get(node.name),
        Derived.builtins.get(node.name),
      ].find((known): known is Derived.Evaluable & Derived.Definition<any> => known?.evaluate !== undefined);
      const evaluate = derivations[node.name];
      // An override answers for the order it picks by.
      return evaluate === undefined
        ? definition
        : { evaluate, ...(definition?.calledOnNull ? { calledOnNull: true } : {}) };
    };

    /** Whether the derivation gives the database's value here: it can be
     * evaluated, and does not pick by a text order this matcher lacks
     * (`compareText`). */
    const faithful = (node: Query.Derived<unknown>): boolean => {
      const evaluable = evaluableOf(node);
      return (
        evaluable !== undefined &&
        (evaluable.picksByOrder !== true || node.kind !== "text" || compareText !== undefined)
      );
    };

    /** One column of a row in its wire form (`Column.wireOf`: a driver may
     * hand an array back as text). */
    const columnValue = (
      row: Frame["row"],
      table: string | undefined,
      name: string,
    ): unknown => {
      const value = row[name];
      return typeof value === "string" && table !== undefined && columns !== undefined
        ? Column.wireOf(() => columns(table)?.[name], value)
        : value;
    };

    /** An operand's wire-form value for the current frame. */
    const operandValue = (
      operand: Query.StatementOperand,
      stack: readonly Frame[],
    ): unknown =>
      Query.Operand.fold<unknown>(operand, {
        column: (name) => {
          const frame = stack[stack.length - 1]!;
          return columnValue(frame.row, frame.table, name);
        },
        scalar: (scalar) => scalarValue(scalar, stack),
        derived: (inner, node) => {
          const evaluable = evaluableOf(node);
          if (!evaluable)
            throw new Adapter.Refusal(
              `The derivation "${node.name}" has no in-memory semantics ` +
                `here: its definition carries no \`evaluate\` (or never ` +
                `traveled, and no mounted plugin carries it) and no override ` +
                `is configured. Add \`evaluate\` at the Derivation.define ` +
                `declaration, mount a plugin that carries the definition, or configure ` +
                `Orm.configure({ matcher: { derivations: { "${node.name}": ... } } }).`,
            );
          return Derived.evaluate(
            node,
            inner,
            evaluable,
            operandColumn(node.of as Query.StatementOperand, stack[stack.length - 1]!),
            ordered,
          );
        },
      });

    const aggregateLeaf = (
      operand: Query.AggregateOperand,
    ): { readonly aggregate: Query.GroupAggregate } =>
      "derived" in operand ? aggregateLeaf(operand.derived.of) : operand;

    const needTables = () => {
      if (!tables)
        throw new Adapter.Refusal(
          `No in-memory evaluator for subquery/exists conditions. They need ` +
            `table access — provide it via the adapter's \`matcher\` ` +
            `extension ({ tables: (name) => rows }) or Orm.configure({ matcher }).`,
        );
      return tables;
    };

    // Evaluation carries a SCOPE STACK (innermost last): subquery/exists
    // push a frame per candidate row, and outer references resolve against
    // enclosing frames by table name.
    type Frame = Scope & {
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
    ): unknown =>
      columnValue(outerScope(stack, outerTable, outerColumn, from).at(-1)!.row, outerTable, outerColumn);

    /** The stack as the enclosing scope over `table` sees it: every frame
     * up to and including that one. `what` names the read in the refusal. */
    const outerScope = (
      stack: readonly Frame[],
      table: string,
      what: string,
      from: number,
    ): readonly Frame[] => {
      for (let i = from; i >= 0; i--) if (stack[i]!.table === table) return stack.slice(0, i + 1);
      throw new Adapter.Refusal(
        `Outer reference to "${table}.${what}" has no ` +
          `enclosing scope — pass the root table to evaluate/evaluateAll.`,
      );
    };

    /** ORDER BY over rows of `table`, each evaluated in its own frame on
     * top of `stack`. Every row's key is computed once per entry; entries
     * apply last to first over a stable sort, so the first entry decides
     * and later ones break its ties. */
    const sortRows = <R extends Frame["row"]>(
      rows: readonly R[],
      order: readonly Query.OrderEntry[],
      table: string | undefined,
      stack: readonly Frame[],
    ): R[] => {
      let out = [...rows];
      for (const entry of [...order].reverse()) {
        const keys = new Map<R, unknown>(
          out.map((row) => [row, operandValue(entry.operand, [...stack, { table, row }])]),
        );
        const column = operandColumn(entry.operand, { table });
        const first =
          entry.nulls === undefined
            ? Adapter.nullsFirst("postgres", entry.direction)
            : entry.nulls === "first";
        out = [...out].sort((a, b) => {
          const l = keys.get(a) as any;
          const r = keys.get(b) as any;
          const lNull = isNullish(l);
          const rNull = isNullish(r);
          if (lNull || rNull) {
            if (lNull && rNull) return 0;
            // `first` is about the final order, so the direction does
            // not flip it.
            return (lNull ? -1 : 1) * (first ? 1 : -1);
          }
          const cmp = orderedBy(column, l, r);
          return entry.direction === "asc" ? cmp : -cmp;
        });
      }
      return out;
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
        // The selected operand's value for one matched row: a column read or
        // a derivation over one, evaluated in the scalar's own frame.
        const valueOf = (row: Frame["row"]): unknown =>
          operandValue(select.operand, [...stack, { table: scalar.table, row }]);
        // `first` reads the first row under its order (`ORDER BY … LIMIT
        // 1`); many rows are normal there.
        if (scalar.first !== undefined) {
          const first = sortRows(matches, scalar.first.order, scalar.table, stack)[0];
          return first === undefined ? null : (valueOf(first) ?? null);
        }
        if (matches.length > 1)
          throw new Error(
            `Scalar subquery over "${scalar.table}" returned ` +
              `${matches.length} rows for one outer row — a singular ` +
              `association path must yield at most one (SQL raises the ` +
              `same error; fix the data or the association's cardinality).`,
          );
        return matches.length === 0 ? null : (valueOf(matches[0]!) ?? null);
      }
      return aggregateValue(select, matches, scalar.table, stack);
    };

    /** One aggregate over a set of rows of `table`, each evaluated in its
     * own frame on top of `stack`. */
    const aggregateValue = (
      aggregate: Query.GroupAggregate,
      rows: readonly Frame["row"][],
      table: string | undefined,
      stack: readonly Frame[],
    ): unknown => {
      const { operand } = aggregate;
      if (operand === undefined) return rows.length;
      const valueOf = (row: Frame["row"]): unknown =>
        operandValue(operand, [...stack, { table, row }]) ?? null;
      if (aggregate.agg === "pluck") {
        const values = sortRows(rows, aggregate.order, table, stack).map(valueOf);
        if (aggregate.distinct !== true) return values;
        // Equal values are next to each other: the order reads the value.
        return values.filter((value, i) => {
          const previous = values[i - 1];
          return (
            i === 0 ||
            (value === null || previous === null
              ? value !== previous
              : !Column.sameElement(aggregate.element, value, previous))
          );
        });
      }
      const values = rows.map(valueOf).filter((value) => value !== null);
      if (aggregate.agg === "count") return values.length;
      if (values.length === 0) return null;
      if (aggregate.agg === "sum")
        return values.reduce((a: any, b: any) => a + b, 0);
      if (aggregate.agg === "avg")
        return (
          (values.reduce((a: any, b: any) => a + b, 0) as number) / values.length
        );
      // min/max order like the comparison evaluators: by the operand's
      // column (text by its collation, the rest by kind), else by `<`.
      const column = operandColumn(operand, { table });
      return values.reduce((a, b) =>
        (aggregate.agg === "min" ? orderedBy(column, b, a) : orderedBy(column, a, b)) < 0 ? b : a,
      );
    };

    const evaluatorFor = (op: Query.Op) => {
      const evaluator = ops[op];
      if (!evaluator)
        throw new Error(
          `No in-memory evaluator registered for operator "${op}". ` +
            `Register one via Orm.configure({ matcher: { ops: { ${op}: ... } } }) ` +
            `or through the adapter's \`matcher\` extension.`,
        );
      return evaluator;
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
      if ("element" in condition) {
        const { of, kind, conditions } = condition.element;
        const array = operandValue(of, stack);
        // Two-valued like EXISTS; unnesting NULL gives no element.
        if (isNullish(array)) return false;
        const element = Column.ofKind(kind);
        return ArrayOperators.elementsOf(array, "An array's element filter").some((item) => {
          const row = { value: Column.canonicalElement(kind, item) };
          const scope: readonly Frame[] = [...stack, { table: undefined, element, row }];
          return conditions.every((c) => evaluate3(c, scope) === true);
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
            `(@pretty-good/orm/plugins/lower-scopes) on the executing adapter.`,
        );
      if ("composite" in condition) {
        const lefts = condition.composite.map((component) => ({
          value: operandValue(component, stack),
          context: { column: operandColumn(component, stack[stack.length - 1]!) },
        }));
        const eq = ops["eq"];
        const gt = ops["gt"];
        const lt = ops["lt"];
        // `in` decides each candidate row with equality.
        const decider = ops[condition.op === "in" ? "eq" : condition.op];
        if (!eq || !gt || !lt || !decider)
          throw new Error(
            `No in-memory evaluator registered for operator "${condition.op}" ` +
              `(a row-value comparison needs "eq", "gt", "lt", and the operator itself).`,
          );
        // SQL's row rules (verified against Postgres). Equality is the AND
        // of the pairs: one non-null unequal pair decides eq false and neq
        // true, all equal decides the other way, and otherwise a null pair
        // leaves UNKNOWN; `in` is eq against each candidate row. The
        // ordering operators compare left to right and stop at the first
        // pair that is unequal or null: null there is UNKNOWN, otherwise
        // that pair decides through the operator's own evaluator; all equal
        // is true for the inclusive forms and false for the strict ones.
        // Each family judges "same pair" by its own rule: equality by the
        // `eq` evaluator (durations by form, as documented), the ordering
        // operators by the order itself (neither gt nor lt: durations by
        // magnitude, as Postgres orders intervals).
        const equality = condition.op === "eq" || condition.op === "neq" || condition.op === "in";
        const samePair = (left: unknown, right: unknown, context: { column: unknown }): boolean | undefined => {
          if (isNullish(left) || isNullish(right)) return undefined;
          if (equality) return eq(left, right, context as never);
          const above = gt(left, right, context as never);
          const below = lt(left, right, context as never);
          return above === undefined || below === undefined ? undefined : !above && !below;
        };
        const row = (rights: readonly unknown[]): boolean | undefined => {
          let unknown = false;
          for (const [i, left] of lefts.entries()) {
            const right = rights[i];
            const same = samePair(left.value, right, left.context);
            if (same === undefined) {
              if (!equality) return undefined;
              unknown = true;
              continue;
            }
            if (same) continue;
            if (equality) return condition.op === "neq";
            return decider(left.value, right, left.context);
          }
          if (unknown) return undefined;
          return condition.op !== "neq" && condition.op !== "gt" && condition.op !== "lt";
        };
        if (condition.op !== "in") return row(condition.value);
        let unknown = false;
        for (const candidate of condition.value) {
          const v = row(candidate);
          if (v === true) return true;
          if (v === undefined) unknown = true;
        }
        return unknown ? undefined : false;
      }
      if ("outer" in condition) {
        // Read in the enclosing scope's own frame, like a condition that
        // sat there. The search starts one frame out: the innermost frame
        // is the subquery's row.
        const { table, operand } = condition.outer;
        const scope = outerScope(stack, table, Query.Operand.columnName(operand) ?? "<derived>", stack.length - 2);
        const outer = operandValue(operand, scope);
        const outerColumn = operandColumn(operand, { table });
        if (!("operand" in condition))
          return evaluatorFor(condition.op)(outer, condition.value, { column: outerColumn });
        return evaluatorFor(condition.op)(operandValue(condition.operand, stack), outer, {
          column: operandColumn(condition.operand, stack[stack.length - 1]!) ?? outerColumn,
        });
      }
      if ("predicate" in condition) {
        const value = operandValue(condition.predicate, stack);
        return isNullish(value) ? undefined : value === true;
      }
      if ("operand" in condition) {
        const left = operandValue(condition.operand, stack);
        const scope = stack[stack.length - 1]!;
        const context = { column: operandColumn(condition.operand, scope) };
        const evaluator = evaluatorFor(condition.op);
        if ("subquery" in condition) {
          const sub = condition.subquery;
          // Null projections are excluded by the IR contract; then it is
          // the ordinary IN evaluation (respecting an overridden `in`, 3VL
          // intact).
          const values = needTables()(sub.table)
            .filter((candidate) =>
              sub.conditions.every(
                (c) =>
                  evaluate3(c, [...stack, { table: sub.table, row: candidate }]) ===
                  true,
              ),
            )
            .map((candidate) => columnValue(candidate, sub.table, sub.select))
            .filter((value) => !isNullish(value));
          return ops["in"]!(left, values, context);
        }
        if ("outerColumn" in condition) {
          // A column leaf sits inside a subquery frame, so its outer scope
          // starts one frame out; a scalar leaf sits in the scope it
          // compares against (the builder's own table), so resolution
          // starts at the current frame. The leaf decides. Row data
          // compares with SQL semantics: a NULL datum is UNKNOWN, which
          // every evaluator yields natively.
          const from = Query.Operand.hasScalar(condition.operand)
            ? stack.length - 1
            : stack.length - 2;
          const outerValue = resolveOuter(
            stack,
            condition.outerTable,
            condition.outerColumn,
            from,
          );
          // An element is in its canonical wire form, and a row's temporal
          // text is as the driver wrote it.
          return evaluator(
            left,
            scope.element === undefined
              ? outerValue
              : Column.canonicalElement(Column.info(scope.element).kind, outerValue),
            context,
          );
        }
        return evaluator(left, condition.value, context);
      }
      throw new Error(
        `No in-memory evaluation for a condition shaped ` +
          `${JSON.stringify(Object.keys(condition))} — not an IR form this ` +
          `matcher knows.`,
      );
    };

    /** Whether ordering by the operand gives the database's order here.
     * Not for text, unless the adapter supplies its collation's order
     * (`compareText`): a database orders text by its collation, this matcher
     * by code point, so a first row taken by a text column may be another
     * row in memory. `supports` then answers false, and preload serving
     * runs the query on the database instead (its rule for every form it
     * cannot evaluate faithfully). A column whose kind is not known is
     * treated as text. */
    const faithfulOrder = (operand: Query.Operand<any>, table: string): boolean => {
      const kind = operandKind(operand, { table });
      return compareText !== undefined || (kind !== undefined && kind !== "text");
    };

    const operandOk = (operand: Query.Operand<any>): boolean =>
      Query.Operand.fold<boolean>(operand, {
        column: () => true,
        scalar: (scalar) =>
          tables !== undefined &&
          (!("operand" in scalar.select) || operandOk(scalar.select.operand)) &&
          // a first row orders by the collation of each column, always present;
          // the order of a pluck is still reported by faithfulOrder
          (scalar.first?.order ?? []).every((entry) => operandOk(entry.operand)) &&
          (scalar.first === undefined && "order" in scalar.select ? scalar.select.order : []).every(
            (entry) => operandOk(entry.operand) && faithfulOrder(entry.operand, scalar.table),
          ) &&
          scalar.conditions.every(supportsOne),
        derived: (inner, node) => inner && faithful(node),
      });

    const supportsOne = (condition: Query.Condition): boolean => {
      if ("or" in condition) return condition.or.every(supportsOne);
      if ("and" in condition) return condition.and.every(supportsOne);
      if ("not" in condition) return supportsOne(condition.not);
      if ("exists" in condition)
        return (
          tables !== undefined && condition.exists.conditions.every(supportsOne)
        );
      // Native predicates are NEVER supported here — see the evaluation error.
      if ("native" in condition) return false;
      if ("custom" in condition)
        return (
          customs[condition.custom] !== undefined ||
          CustomCondition.of(condition)?.matches !== undefined
        );
      if ("composite" in condition)
        return (
          ops["eq"] !== undefined &&
          ops["gt"] !== undefined &&
          ops["lt"] !== undefined &&
          ops[condition.op] !== undefined &&
          condition.composite.every(operandOk)
        );
      if ("outer" in condition)
        return (
          ops[condition.op] !== undefined &&
          operandOk(condition.outer.operand) &&
          (!("operand" in condition) || operandOk(condition.operand))
        );
      if ("predicate" in condition) return operandOk(condition.predicate);
      if ("element" in condition)
        return operandOk(condition.element.of) && condition.element.conditions.every(supportsOne);
      if ("operand" in condition) {
        if (ops[condition.op] === undefined) return false;
        const leafOk = operandOk(condition.operand);
        if (!leafOk) return false;
        if ("subquery" in condition)
          return tables !== undefined && condition.subquery.conditions.every(supportsOne);
        return true;
      }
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
      operand: (operand, row, table) => operandValue(operand, [{ table, row }]),
      operandKind: (operand, table) => operandKind(operand, { table }),
      operandColumn: (operand, table) => operandColumn(operand, { table }),
      sorted: (rows, order, table) => sortRows(rows, order, table, []),
      aggregate: (aggregate, rows, table) => aggregateValue(aggregate, rows, table, []),
      having: (having, rows, table) => {
        // The aggregate's value as the one column of a row of its own, which
        // the entry then reads as a condition does.
        const { aggregate } = aggregateLeaf("predicate" in having ? having.predicate : having.operand);
        const over = (operand: Query.AggregateOperand) =>
          Query.Operand.replaceLeaf(operand as Query.StatementOperand, { column: "value" });
        const frame: Frame = {
          table: undefined,
          element: aggregateColumn(aggregate, table),
          row: { value: aggregateValue(aggregate, rows, table, []) },
        };
        return (
          evaluate3(
            "predicate" in having
              ? { predicate: over(having.predicate) }
              : { ...having, operand: over(having.operand) },
            [frame],
          ) === true
        );
      },
      collationOf,
      evaluable: faithful,
      supports: (conditions) => conditions.every(supportsOne),
    };
  };
}

export default Matcher;
