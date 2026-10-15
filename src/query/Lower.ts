import Adapter from "./Adapter.js";
import Matcher from "./Matcher.js";
import Query from "./Query.js";

// The statement seam between the library and adapters. Every portable
// statement core executes passes through here: the capability GATES run
// first (refusals before any round trip), then the request flows through the
// adapter's plugin stack (outermost first) into the adapter method itself.
// Core carries no execution plans of its own — an adapter that cannot
// compile uncorrelated subqueries inline mounts the lower-uncorrelated-subqueries plugin
// (`@repo/orm/plugins/lower-uncorrelated-subqueries`), which rewrites them into literal `in` lists as
// statement middleware; an adapter with neither inline support nor the
// plugin must throw on the IR it cannot run (the Adapter contract), never
// skip it.
namespace Lower {
  // ---- the capability gates ----------------------------------------------
  // Every flag GATES: it names an IR kind with no client-side plan, so a
  // query carrying that IR is refused up front — before any round trip —
  // with an error naming the capability, instead of failing somewhere inside
  // the adapter. Gates consult the stack's EFFECTIVE capabilities (adapter ∪
  // plugin contributions): a plugin that executes an IR kind declares the
  // flag and intercepts the statements carrying it. Correlated (`exists`)
  // conditions gate because their truth varies per outer row — there is no
  // literal to splice. Forwarded native predicates gate for a stronger
  // reason: the condition is a function for one specific adapter's builder —
  // no other executor can ever stand in.

  /** Conditions nested under one condition: subquery and exists bodies,
   * and the conditions of any scalar leaf in the operand. */
  const nested = (c: Query.Condition): readonly Query.Condition[] =>
    "or" in c
      ? c.or
      : "and" in c
        ? c.and
        : "not" in c
          ? [c.not]
          : "exists" in c
            ? c.exists.conditions
            : [
                ...("subquery" in c ? c.subquery.conditions : []),
                ...Query.Condition.scalarConditions(c),
              ];

  const hasExists = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) => "exists" in c || hasExists(nested(c)));

  const nodeHasExists = (node: Query.IncludeNode): boolean =>
    node.kind === "aggregate"
      ? hasExists(node.scalar.conditions)
      : "conditions" in node &&
        (hasExists(node.conditions) || node.children.some(nodeHasExists));

  const hasNative = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) => "native" in c || hasNative(nested(c)));

  const nodeHasNative = (node: Query.IncludeNode): boolean =>
    node.kind === "aggregate"
      ? hasNative(node.scalar.conditions)
      : "conditions" in node &&
        (hasNative(node.conditions) || node.children.some(nodeHasNative));

  const hasScalar = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some(
      (c) => Query.Condition.operands(c).some(Query.Operand.hasScalar) || hasScalar(nested(c)),
    );

  const hasComposite = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) => "composite" in c || hasComposite(nested(c)));

  const nodeHasComposite = (node: Query.IncludeNode): boolean =>
    node.kind === "aggregate"
      ? hasComposite(node.scalar.conditions)
      : "conditions" in node &&
        (hasComposite(node.conditions) || node.children.some(nodeHasComposite));

  const nodeHasScalar = (node: Query.IncludeNode): boolean =>
    node.kind === "aggregate"
      ? true // the node IS a scalar, whatever its conditions carry
      : "conditions" in node &&
        (hasScalar(node.conditions) || node.children.some(nodeHasScalar));

  /** Scalars appear in VALUE positions too (order entries, projection
   * entries, annotation entries); each scalar-carrying operand there walks
   * as a pseudo-condition so every walker (exists/native inside a scalar's
   * chain included) covers it. Column operands carry nothing
   * condition-like. */
  const pseudoConditions = (
    operands: readonly Query.StatementOperand[],
  ): readonly Query.Condition[] =>
    operands.flatMap((operand) =>
      Query.Operand.hasScalar(operand)
        ? [{ operand, op: "isNull", value: null } as Query.Condition]
        : [],
    );

  const orderConditions = (
    order: readonly Query.OrderEntry[] | undefined,
  ): readonly Query.Condition[] => pseudoConditions((order ?? []).map((entry) => entry.operand));

  const projectionConditions = (
    projection: Query.Select["projection"],
  ): readonly Query.Condition[] =>
    pseudoConditions((projection?.entries ?? []).map((entry) => entry.value));

  /** Nested nodes carry their own annotation list (annotations.md). */
  const annotationConditions = (
    annotations: Query.Annotations | undefined,
  ): readonly Query.Condition[] => pseudoConditions(annotations?.entries ?? []);

  const nodeAnnotationConditions = (node: Query.IncludeNode): readonly Query.Condition[] =>
    "children" in node
      ? [
          ...annotationConditions(node.annotations),
          ...node.children.flatMap(nodeAnnotationConditions),
        ]
      : [];

  const assertCapabilities = (
    adapter: Adapter,
    statementConditions: readonly Query.Condition[],
    includes?: readonly Query.IncludeNode[],
    order?: readonly Query.OrderEntry[],
    projection?: Query.Select["projection"],
    annotations?: Query.Annotations,
  ): void => {
    const capabilities = Adapter.effectiveCapabilities(adapter);
    const conditions = [
      ...statementConditions,
      ...orderConditions(order),
      ...projectionConditions(projection),
      ...annotationConditions(annotations),
      ...(includes ?? []).flatMap(nodeAnnotationConditions),
    ];
    if (
      capabilities.correlatedSubqueries !== true &&
      (hasExists(conditions) || includes?.some(nodeHasExists))
    )
      throw new Error(
        `This query carries a correlated subquery (an \`exists\` condition ` +
          `— its truth varies per outer row), and neither the adapter nor ` +
          `a mounted plugin declares the \`correlatedSubqueries\` ` +
          `capability. Correlated conditions cannot be split client-side ` +
          `the way plain subqueries are; execute through a capable adapter ` +
          `(the kysely adapter is one), or restructure the filter without ` +
          `outer references.`,
      );
    if (
      capabilities.nativeConditions !== true &&
      (hasNative(conditions) || includes?.some(nodeHasNative))
    )
      throw new Error(
        `This query carries a forwarded native predicate (\`Condition.native\` ` +
          `— a function written against a specific adapter's own query ` +
          `builder), and the adapter does not declare the ` +
          `\`nativeConditions\` capability. A native predicate is only ` +
          `meaningful to the adapter it was typed for; execute through that ` +
          `adapter (the kysely adapter declares it), or express the filter ` +
          `portably.`,
      );
    if (
      capabilities.scalarSubqueries !== true &&
      (hasScalar(conditions) || includes?.some(nodeHasScalar))
    )
      throw new Error(
        `This query carries a scalar subquery (a per-row computed value — ` +
          `an association aggregate or singular-path column), and neither ` +
          `the adapter nor a mounted plugin declares the ` +
          `\`scalarSubqueries\` capability. A scalar's value varies per ` +
          `outer row, so it cannot be split client-side; execute through a ` +
          `capable adapter (the kysely adapter is one), or restructure the ` +
          `query without association scalars.`,
      );
    if (
      capabilities.compositeComparisons !== true &&
      (hasComposite(conditions) || includes?.some(nodeHasComposite))
    )
      throw new Error(
        `This query carries a row-value comparison (\`Condition.composite\`), ` +
          `and neither the adapter nor a mounted plugin declares the ` +
          `\`compositeComparisons\` capability. Mount ` +
          `@repo/orm/plugins/lower-composite-comparisons to rewrite it into ` +
          `the equivalent or-tree, or execute through a capable adapter ` +
          `(the kysely adapter is one).`,
      );
  };

  // ---- the plugin stack ----------------------------------------------------

  /** The innermost executor: the adapter method itself. `group` is a
   * capability by construction — no method, no plan (a client-side stand-in
   * would load every row, which is exactly what an aggregate exists to
   * avoid; asking for records is the bucket form's job) — refused here so a
   * mounted plugin may still intercept the request first. */
  const dispatch = (adapter: Adapter): Adapter.Execute => {
    return async <R extends Adapter.Request>(request: R) => {
      type Out = Promise<Adapter.Result<R["kind"]>>;
      switch (request.kind) {
        case "select":
          return adapter.select(request.query) as Out;
        case "count":
          return adapter.count(request.query) as Out;
        case "group":
          if (!adapter.group)
            throw new Error(
              `This query aggregates (a \`group\` statement), and the ` +
                `adapter implements no \`group\` method. Aggregation has no ` +
                `client-side fallback; execute through a capable adapter ` +
                `(the kysely adapter is one), or load records and reduce ` +
                `in app code.`,
            );
          return adapter.group(request.query) as Out;
        case "update":
          return adapter.update(request.query) as Out;
        case "delete":
          return adapter.delete(request.query) as Out;
      }
    };
  };

  /** Gates, then the onion: plugins wrap outermost-first around the adapter
   * dispatch. `context.run` re-enters the FULL stack (gates included), so a
   * plugin's own inner round trips are observed by outer plugins too. */
  const execute = (adapter: Adapter): Adapter.Execute => {
    const context = {
      adapter,
      run: <R extends Adapter.Request>(request: R) => run(request),
    };
    const chain = (adapter.plugins ?? []).reduceRight<Adapter.Execute>(
      (next, plugin) =>
        plugin.execute === undefined
          ? next
          : (request) => plugin.execute!(request, next, context),
      dispatch(adapter),
    );
    // Async so a gate refusal is a REJECTION (like any execution failure),
    // never a synchronous throw from a method that returns a promise.
    const run: Adapter.Execute = async (request) => {
      assertCapabilities(
        adapter,
        request.query.conditions,
        request.kind === "select" ? request.query.includes : undefined,
        "order" in request.query ? request.query.order : undefined,
        request.kind === "select" || request.kind === "count"
          ? request.query.projection
          : undefined,
        request.kind === "select" ? request.query.annotations : undefined,
      );
      return chain(request);
    };
    return run;
  };

  export const select = (
    adapter: Adapter,
    query: Query.Select,
  ): Promise<readonly Adapter.Row[]> =>
    execute(adapter)({ kind: "select", query });

  export const count = (adapter: Adapter, query: Query.Select): Promise<number> =>
    execute(adapter)({ kind: "count", query });

  export const group = (
    adapter: Adapter,
    query: Query.Group,
  ): Promise<readonly Adapter.Row[]> => execute(adapter)({ kind: "group", query });

  /** One matcher instance per adapter over its `matcher` extension,
   * built on first use and reused: the client-side seams below run per
   * row, and `Matcher.create` folds the extension's tables each time. The
   * extension is an adapter's construction-time option, so the instance
   * is invalidated only if that object is replaced. */
  const matchers = new WeakMap<Adapter, { extension: unknown; instance: Matcher.Instance }>();
  export const matcherOf = (adapter: Adapter): Matcher.Instance => {
    const cached = matchers.get(adapter);
    if (cached !== undefined && cached.extension === adapter.matcher) return cached.instance;
    const instance = Matcher.create(adapter.matcher);
    matchers.set(adapter, { extension: adapter.matcher, instance });
    return instance;
  };

  /** A derivation the adapter's matcher cannot evaluate: no `evaluate`,
   * no override, no built-in. Client-side plugins (and the buckets form of
   * groupBy) ask BEFORE any round trip, so an opaque derivation is refused
   * by name at statement entry. */
  export const assertEvaluable = (
    adapter: Adapter,
    operand: Query.StatementOperand,
    what: string,
  ): void => {
    const matcher = matcherOf(adapter);
    Query.Operand.fold<void>(operand, {
      column: () => undefined,
      scalar: () => undefined,
      derived: (_inner, node) => {
        if (!matcher.evaluable(node))
          throw new Error(
            `${what}: the derivation "${node.name}" has no in-memory semantics ` +
              `here (no evaluate, no override), so it cannot be computed ` +
              `client-side. Execute through an adapter that binds it.`,
          );
      },
    });
  };

  /** One operand's value over a fetched row through the adapter's matcher:
   * what the client-side plugins project and compare with, and what the
   * buckets form of groupBy keys a derived entry by. */
  export const operandOver = (
    adapter: Adapter,
    operand: Query.StatementOperand,
    row: Adapter.Row,
    table: string,
  ): unknown => matcherOf(adapter).operand(operand, row, table);

  export const update = (adapter: Adapter, query: Query.Update): Promise<number> =>
    execute(adapter)({ kind: "update", query });

  export const delete_ = (adapter: Adapter, query: Query.Delete): Promise<number> =>
    execute(adapter)({ kind: "delete", query });
}

export default Lower;
