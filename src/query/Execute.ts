import { Effect, type Context } from "effect";
import Adapter from "./Adapter.js";
import Failure from "./Failure.js";
import EffectPromise from "./EffectPromise.js";
import type Orm from "../Orm.js";
import Query from "./Query.js";
import Wire from "./Wire.js";

/**
 * The execution seam (effect.md §6): gates, then the plugin onion
 * (outermost first), then the adapter method, as one Effect. Adapters and
 * plugins may return a promise or an Effect; `lift` normalizes both in one
 * place. `context.run` re-enters the full stack, gates included. Core
 * carries no execution plans of its own: an adapter that cannot compile an
 * IR kind inline mounts the plugin that lowers it (statement middleware),
 * and one with neither must throw an `Adapter.Refusal` on the IR it cannot
 * run, never skip it.
 */
namespace Execute {
  // ---- the capability gates ----------------------------------------------
  // Every flag gates: it names an IR kind with no client-side plan, so a
  // query carrying that IR is refused up front, before any round trip,
  // with an error naming the capability, instead of failing somewhere inside
  // the adapter. Gates consult the stack's effective capabilities (adapter
  // plus plugin contributions): a plugin that executes an IR kind declares
  // the flag and intercepts the statements carrying it. Correlated
  // (`exists`) conditions gate because their truth varies per outer row:
  // there is no literal to splice. Forwarded native predicates gate for a
  // stronger reason: the condition is a function for one specific adapter's
  // builder, and no other executor can ever stand in.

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
      : Query.IncludeNode.branches(node).some(
          (branch) => hasExists(Query.IncludeNode.conditionsOf(branch)) || branch.children.some(nodeHasExists),
        );

  const hasNative = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) => "native" in c || hasNative(nested(c)));

  const nodeHasNative = (node: Query.IncludeNode): boolean =>
    node.kind === "aggregate"
      ? hasNative(node.scalar.conditions)
      : Query.IncludeNode.branches(node).some(
          (branch) => hasNative(Query.IncludeNode.conditionsOf(branch)) || branch.children.some(nodeHasNative),
        );

  const hasScalar = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some(
      (c) => Query.Condition.operands(c).some(Query.Operand.hasScalar) || hasScalar(nested(c)),
    );

  const hasComposite = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) => "composite" in c || hasComposite(nested(c)));

  const nodeHasComposite = (node: Query.IncludeNode): boolean =>
    node.kind === "aggregate"
      ? hasComposite(node.scalar.conditions)
      : Query.IncludeNode.branches(node).some(
          (branch) => hasComposite(Query.IncludeNode.conditionsOf(branch)) || branch.children.some(nodeHasComposite),
        );

  const hasElement = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) => "element" in c || hasElement(nested(c)));

  const nodeHasElement = (node: Query.IncludeNode): boolean =>
    node.kind === "aggregate"
      ? hasElement(node.scalar.conditions)
      : Query.IncludeNode.branches(node).some(
          (branch) => hasElement(Query.IncludeNode.conditionsOf(branch)) || branch.children.some(nodeHasElement),
        );

  const nodeHasScalar = (node: Query.IncludeNode): boolean =>
    node.kind === "aggregate"
      ? true // the node IS a scalar, whatever its conditions carry
      : Query.IncludeNode.branches(node).some(
          (branch) => hasScalar(Query.IncludeNode.conditionsOf(branch)) || branch.children.some(nodeHasScalar),
        );

  /** A scalar leaf `test` holds for, at any depth. */
  const hasScalarThat = (
    test: (scalar: Query.Scalar) => boolean,
    conditions: readonly Query.Condition[],
  ): boolean =>
    conditions.some(
      (c) =>
        Query.Condition.operands(c).some((operand) => {
          const leaf = Query.Operand.leaf(operand);
          return "scalar" in leaf && test(leaf.scalar);
        }) || hasScalarThat(test, nested(c)),
    );

  const nodeHasScalarThat = (
    test: (scalar: Query.Scalar) => boolean,
    node: Query.IncludeNode,
  ): boolean =>
    node.kind === "aggregate"
      ? test(node.scalar) || hasScalarThat(test, node.scalar.conditions)
      : Query.IncludeNode.branches(node).some(
          (branch) =>
            hasScalarThat(test, Query.IncludeNode.conditionsOf(branch)) ||
            branch.children.some((child) => nodeHasScalarThat(test, child)),
        );

  /** Reads the first row of an ordered set (has-one-relation-target.md). */
  const readsFirst = (scalar: Query.Scalar): boolean => scalar.first !== undefined;
  /** Computes an array of values (array-columns.md). */
  const plucks = (scalar: Query.Scalar): boolean =>
    "agg" in scalar.select && scalar.select.agg === "pluck";

  /** Whether a grouping computes an array of values, as a result or for a
   * HAVING entry. */
  const groupPlucks = (query: Query.Group): boolean =>
    Object.values(query.aggregates).some(({ agg }) => agg === "pluck") ||
    query.having.some((having) =>
      Query.Operand.fold<boolean>("predicate" in having ? having.predicate : having.operand, {
        column: () => false,
        scalar: () => false,
        derived: (inner) => inner,
        aggregate: ({ agg }) => agg === "pluck",
      }),
    );

  /** A record node that attaches the first row per parent, at any depth. */
  const nodeHasFirstPerGroup = (node: Query.IncludeNode): boolean =>
    ("first" in node && node.first !== undefined) ||
    Query.IncludeNode.branches(node).some((branch) => branch.children.some(nodeHasFirstPerGroup));

  /** A node whose ARRAY is ordered, at any depth: a record node with an
   * `order` and no `first` (with `first` the order is the first row's,
   * which `firstRowPerGroup` gates). */
  const nodeHasOrder = (node: Query.IncludeNode): boolean =>
    ("order" in node && node.order !== undefined && node.first === undefined) ||
    Query.IncludeNode.branches(node).some((branch) => branch.children.some(nodeHasOrder));

  /** The two fields of a record node that go together, checked on every
   * tree before any round trip (a hand-built node, or one off the wire):
   * `first` belongs to a `hasOne` node and needs the node's `order`
   * (the first row of no order is no row in particular); an `order`
   * with no `first` belongs to a `hasMany` node (its array's order).
   * Any other pairing has no one meaning, and is refused by name rather
   * than read differently by each executor. */
  const assertOrderFields = (node: Query.IncludeNode): void => {
    if ("children" in node) {
      const ordered = node.order !== undefined && node.order.length > 0;
      if (node.first !== undefined && (node.kind !== "hasOne" || !ordered))
        throw new Error(
          `Include node "${node.key}" (${node.kind}) carries \`first\` ` +
            (node.kind !== "hasOne"
              ? `but only a hasOne node takes the first row of its order.`
              : `with no \`order\`: the first row is taken under the node's order, which must name at least one entry.`),
        );
      if (node.first === undefined && node.order !== undefined && node.kind !== "hasMany")
        throw new Error(
          `Include node "${node.key}" (${node.kind}) carries \`order\` with no \`first\`: an order alone is ` +
            `the order of a hasMany's array; a hasOne that takes the first row under it also carries \`first\`.`,
        );
    }
    for (const branch of Query.IncludeNode.branches(node)) branch.children.forEach(assertOrderFields);
  };

  /** A polymorphic node with a target that carries its own conditions,
   * children or annotations, at any depth. */
  const nodeHasTargetBranch = (node: Query.IncludeNode): boolean => {
    const branches = Query.IncludeNode.branches(node);
    return (
      (node.kind === "polymorphicBelongsTo" && branches.length > 0) ||
      branches.some((branch) => branch.children.some(nodeHasTargetBranch))
    );
  };

  /** Scalars appear in value positions too (order entries, projection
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
    Query.IncludeNode.branches(node).flatMap((branch) => [
      ...annotationConditions(branch.annotations),
      ...branch.children.flatMap(nodeAnnotationConditions),
    ]);

  const assertCapabilities = (
    adapter: Adapter,
    statementConditions: readonly Query.Condition[],
    includes?: readonly Query.IncludeNode[],
    order?: readonly Query.OrderEntry[],
    projection?: Query.Select["projection"],
    annotations?: Query.Annotations,
    first?: Query.Select["first"],
    group?: Query.Group,
  ): void => {
    includes?.forEach(assertOrderFields);
    const capabilities = Adapter.effectiveCapabilities(adapter);
    const conditions = [
      ...statementConditions,
      ...Query.First.filterOf(first),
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
        `This query carries a correlated subquery (an \`exists\` condition, ` +
          `whose truth varies per outer row), and neither the adapter nor ` +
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
        `This query carries a forwarded native predicate (\`Condition.native\`, ` +
          `a function written against a specific adapter's own query ` +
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
        `This query carries a scalar subquery (a per-row computed value: ` +
          `an association aggregate or singular-path column), and neither ` +
          `the adapter nor a mounted plugin declares the ` +
          `\`scalarSubqueries\` capability. A scalar's value varies per ` +
          `outer row, so it cannot be split client-side; execute through a ` +
          `capable adapter (the kysely adapter is one), or restructure the ` +
          `query without association scalars.`,
      );
    if (
      capabilities.firstRowSubqueries !== true &&
      (hasScalarThat(readsFirst, conditions) ||
        includes?.some((node) => nodeHasScalarThat(readsFirst, node)))
    )
      throw new Error(
        `This query carries a scalar subquery that reads the first row of an ` +
          `ordered set (\`Scalar.first\`, ORDER BY with LIMIT 1: a where, order or ` +
          `annotation through a hasOne whose target is an ordered relation), and ` +
          `neither the adapter nor a mounted plugin declares the ` +
          `\`firstRowSubqueries\` capability. Execute through a capable adapter ` +
          `(the kysely adapter is one).`,
      );
    if (capabilities.orderedIncludes !== true && includes?.some(nodeHasOrder))
      throw new Error(
        `This query includes an ordered hasMany (\`IncludeNode.order\`: each ` +
          `parent's array in the member's order), and neither the adapter nor a ` +
          `mounted plugin declares the \`orderedIncludes\` capability. Mount ` +
          `@pretty-good/orm/plugins/lower-includes, or load the member lazily.`,
      );
    if (
      capabilities.firstRowPerGroup !== true &&
      (first !== undefined || includes?.some(nodeHasFirstPerGroup))
    )
      throw new Error(
        `This query asks for the first row per group (\`Select.first\`, or an ` +
          `include of a hasOne whose target is an ordered relation: the first ` +
          `row per parent, a window function in SQL), and neither the adapter ` +
          `nor a mounted plugin declares the \`firstRowPerGroup\` capability. ` +
          `Execute through a capable adapter (the kysely adapter is one), or ` +
          `load the member lazily.`,
      );
    if (
      capabilities.compositeComparisons !== true &&
      (hasComposite(conditions) || includes?.some(nodeHasComposite))
    )
      throw new Error(
        `This query carries a row-value comparison (\`Condition.composite\`), ` +
          `and neither the adapter nor a mounted plugin declares the ` +
          `\`compositeComparisons\` capability. Mount ` +
          `@pretty-good/orm/plugins/lower-composite-comparisons to rewrite it into ` +
          `the equivalent or-tree, or execute through a capable adapter ` +
          `(the kysely adapter is one).`,
      );
    if (
      capabilities.arrayColumns !== true &&
      (hasElement(conditions) || includes?.some(nodeHasElement))
    )
      throw new Error(
        `This query filters by the elements of an array column (\`some\`, ` +
          `\`none\` or \`every\`), and neither the adapter nor a mounted plugin ` +
          `declares the \`arrayColumns\` capability. Execute through a capable ` +
          `adapter (the kysely adapter on Postgres is one).`,
      );
    if (
      capabilities.arrayAggregates !== true &&
      (hasScalarThat(plucks, conditions) ||
        includes?.some((node) => nodeHasScalarThat(plucks, node)) ||
        (group !== undefined && groupPlucks(group)))
    )
      throw new Error(
        `This query plucks values per record or per group (one array of them, ` +
          `computed by the database), and the adapter does not declare the ` +
          `\`arrayAggregates\` capability. Execute through a capable adapter ` +
          `(the kysely adapter on Postgres is one), or load the records and ` +
          `collect the values from them.`,
      );
    if (capabilities.polymorphicTargetIncludes !== true && includes?.some(nodeHasTargetBranch))
      throw new Error(
        `This query includes a polymorphic member with a filter, children or ` +
          `annotations for one of its targets (\`Preload.is(Target, …)\`), and ` +
          `neither the adapter nor a mounted plugin declares the ` +
          `\`polymorphicTargetIncludes\` capability. Mount ` +
          `@pretty-good/orm/plugins/lower-includes, execute through a capable ` +
          `adapter (the kysely adapter is one), or include the member whole.`,
      );
  };

  /** The row lock's own gates (row-locking.md), before any round trip: a
   * lock with nothing to hold it would be released as the statement ends,
   * and rows read without it would look held. */
  const assertLock = (adapter: Adapter, request: Adapter.Request): void => {
    if ((request.kind !== "select" && request.kind !== "count") || request.query.lock === undefined) return;
    const { model, projection, first } = request.query;
    if (request.kind === "count" || projection?.distinct === true || first !== undefined)
      throw new Error(
        `${model}: a row lock holds the rows a read returns, and ` +
          (request.kind === "count"
            ? `a count returns none.`
            : first === undefined
              ? `distinct values are not rows of the table.`
              : `the first row per group is computed, not a row of the table.`),
      );
    if (Adapter.effectiveCapabilities(adapter).rowLocks !== true)
      throw new Error(
        `${model}: this read locks its rows (\`lock()\`), and neither the adapter nor a mounted plugin ` +
          `declares the \`rowLocks\` capability. Execute through a capable adapter (the kysely adapter is one).`,
      );
    assertHolds(adapter, model);
  };

  /** Refuses a row lock over an adapter outside a transaction: the
   * statement's own gate, and a write's that would open a transaction of
   * its own and release the lock with it (`findOrCreateBy`). */
  export const assertHolds = (adapter: Adapter, model: string): void => {
    if (adapter.inTransaction !== true)
      throw new Error(
        `${model}: a row lock lasts until its transaction ends, and this read is not inside one. ` +
          `Run it inside Orm.transaction, over that transaction's adapter.`,
      );
  };

  // ---- the plugin stack ----------------------------------------------------

  /** Every failure the stack has emitted (`lift`, on either lane), so a
   * rejection can be recognized as one by identity when a promise-style
   * plugin that awaited `next` rethrows it. Identity, not shape: a tagged
   * error nothing in the stack produced (a plugin's own TaggedError,
   * effect's SchemaError) is raw and classifies like any other throw. */
  const emitted = new WeakSet<object>();
  const mark = <E>(error: E): E => {
    if (typeof error === "object" && error !== null) emitted.add(error);
    return error;
  };

  /** A failure the stack already produced, or one of core's own failure
   * classes wherever it was built: what passes through `lift` as itself
   * and what a transaction callback may rethrow as a typed failure
   * (`Orm.transaction`); anything else is raw (a plugin's throw classifies,
   * a callback's throw is a defect). */
  export const isFailure = (error: unknown): error is Adapter.Failure =>
    (typeof error === "object" && error !== null && emitted.has(error)) ||
    error instanceof Failure.QueryFailed ||
    error instanceof Failure.DecodeFailed;

  /** One call into application code (a hook, an `afterCommit` entry) as an
   * effect, on the Effect lane's rules: a returned Effect is adopted as is,
   * a returned promise's rejection is a defect unless it is a failure the
   * stack already produced (`isFailure`), which passes through as itself,
   * and a synchronous throw is a defect. A plain value succeeds. */
  export const callback = (call: () => unknown): Effect.Effect<unknown, unknown, unknown> =>
    Effect.suspend(() => {
      let outcome: unknown;
      try {
        outcome = call();
      } catch (error) {
        return Effect.die(error);
      }
      if (Effect.isEffect(outcome)) return outcome as Effect.Effect<unknown, unknown, unknown>;
      if (typeof outcome === "object" && outcome !== null && typeof (outcome as { then?: unknown }).then === "function")
        return Effect.tryPromise({ try: () => Promise.resolve(outcome), catch: (error) => error }).pipe(
          Effect.catch((error) => (isFailure(error) ? Effect.fail(error) : Effect.die(error))),
        );
      return Effect.succeed(outcome);
    });

  /** Normalizes what an adapter or plugin returned: an Effect is adopted
   * as already classified (its failures marked as the stack's); a
   * promise's rejection is a defect when it is an `Adapter.Refusal`, the
   * failure itself when it is one the stack already produced
   * (`isFailure`), and goes through `classifyError` otherwise. */
  export const lift = <T, F extends Adapter.Failure>(
    out: Adapter.Outcome<T, F>,
    classify: (error: unknown) => F,
  ): Effect.Effect<T, F> => {
    if (Effect.isEffect(out)) return Effect.tapError(out, (error) => Effect.sync(() => mark(error)));
    if (typeof (out as { then?: unknown } | null)?.then !== "function")
      return Effect.die(
        new TypeError(
          `An adapter method or plugin returned a plain value; the contract ` +
            `is a promise or an Effect (Adapter.Outcome).`,
        ),
      );
    return Effect.tryPromise({ try: () => out as Promise<T>, catch: (error) => error }).pipe(
      Effect.catch((error) =>
        error instanceof Adapter.Refusal
          ? Effect.die(error)
          : isFailure(error)
            ? Effect.fail(error as F)
            : Effect.fail(mark(classify(error))),
      ),
    );
  };

  /** One adapter or plugin call as an effect: a synchronous throw is a
   * defect, the outcome is lifted (an Effect adopted, a promise's rejection
   * classified unless it is a Refusal). `Execute.statement`'s hops and
   * `Orm.transaction`'s steps share it. */
  export const attempt = <T, F extends Adapter.Failure>(
    thunk: () => Adapter.Outcome<T>,
    classify: (error: unknown) => F,
  ): Effect.Effect<T, F> =>
    Effect.suspend(() => {
      let out: Adapter.Outcome<T>;
      try {
        out = thunk();
      } catch (error) {
        return Effect.die(error);
      }
      return lift(out as Adapter.Outcome<T, F>, classify);
    });

  /** The innermost executor: the adapter method itself. `group` is a
   * capability by construction (no method, no plan: a client-side stand-in
   * would load every row, which is exactly what an aggregate exists to
   * avoid), refused here so a mounted plugin may still intercept the
   * request first. */
  const dispatch = (
    adapter: Adapter,
    request: Adapter.Request,
    signal: AbortSignal,
  ): Adapter.Outcome<unknown> => {
    switch (request.kind) {
      case "select":
        return adapter.select(request.query, { signal });
      case "count":
        return adapter.count(request.query, { signal });
      case "group":
        if (!adapter.group)
          throw new Adapter.Refusal(
            `This query aggregates (a \`group\` statement), and the ` +
              `adapter implements no \`group\` method. Aggregation has no ` +
              `client-side fallback; execute through a capable adapter ` +
              `(the kysely adapter is one), or load records and reduce ` +
              `in app code.`,
          );
        return adapter.group(request.query, { signal });
      case "insert":
        return adapter.insert(request.query, { signal });
      case "update":
        return adapter.update(request.query, { signal });
      case "delete":
        return adapter.delete(request.query, { signal });
    }
  };

  /** The write statements' own gates (writes.md §10): rows and changes
   * are wire values (`Wire.assert`, the contract condition values already
   * meet at the door), and a conflict target needs the dialect to name
   * the index (`conflictTargets`); a stack without it is refused before
   * any round trip, the capability pattern. Both are builder-side
   * defects, never classified failures. */
  const assertWrite = (adapter: Adapter, request: Adapter.Request): void => {
    if (request.kind === "insert") {
      request.query.rows.forEach((row, index) => {
        for (const [column, value] of Object.entries(row))
          Wire.assert(value, `insert row ${index} column "${column}"`);
      });
      if (
        request.query.onConflict?.target !== undefined &&
        Adapter.effectiveCapabilities(adapter).conflictTargets !== true
      )
        throw new Error(
          `This insert names a conflict target (ON CONFLICT (columns)), and ` +
            `neither the adapter nor a mounted plugin declares the ` +
            `\`conflictTargets\` capability: the dialect resolves conflicts ` +
            `against any unique key (MySQL's ON DUPLICATE KEY UPDATE). Drop ` +
            `the target, or execute through a dialect that names one.`,
        );
    } else if (request.kind === "update")
      for (const [column, value] of Object.entries(request.query.changes))
        Wire.assert(value, `update change "${column}"`);
  };

  /** OpenTelemetry database semantic-convention attributes. */
  const spanAttributes = (adapter: Adapter, request: Adapter.Request) => ({
    "db.operation.name": request.kind,
    "db.collection.name": request.query.table,
    ...("dialect" in adapter && typeof adapter.dialect === "string"
      ? { "db.system.name": adapter.dialect }
      : {}),
  });

  /** One statement: gates (a refusal is a defect), one AbortController
   * whose signal rides to the adapter and to every plugin through
   * `context`, the onion, a span. A plugin's or the adapter's synchronous
   * throw is a defect; a rejection goes through `classifyError`. */
  export const statement = <R extends Adapter.Request>(
    adapter: Adapter,
    request: R,
  ): Effect.Effect<Adapter.Result<R>, Orm.Failure> =>
    Effect.gen(function* () {
      try {
        assertWrite(adapter, request);
        assertLock(adapter, request);
        assertCapabilities(
          adapter,
          request.kind === "insert" ? [] : request.query.conditions,
          request.kind === "select" ? request.query.includes : undefined,
          "order" in request.query ? request.query.order : undefined,
          request.kind === "select" || request.kind === "count"
            ? request.query.projection
            : undefined,
          request.kind === "select" ? request.query.annotations : undefined,
          request.kind === "select" || request.kind === "count" ? request.query.first : undefined,
          request.kind === "group" ? request.query : undefined,
        );
      } catch (error) {
        return yield* Effect.die(error);
      }
      const classify = (error: unknown) => adapter.classifyError(error) as Orm.Failure;
      const controller = new AbortController();
      const fiberContext = (yield* Effect.context<never>()) as Context.Context<any>;
      const binding: EffectPromise.Binding = { context: fiberContext, signal: controller.signal };
      const context: Adapter.Context = {
        adapter,
        signal: controller.signal,
        run: (<R2 extends Adapter.Request>(inner: R2) =>
          EffectPromise.make(() => statement(adapter, inner), binding)) as Adapter.Next,
      };
      /** One hop of the onion: a dual value over one attempted call. */
      const hop = (thunk: (inner: Adapter.Request) => Adapter.Outcome<unknown>): Adapter.Next =>
        ((inner: Adapter.Request) =>
          EffectPromise.make(() => attempt(() => thunk(inner), classify), binding)) as Adapter.Next;
      const innermost = hop((inner) => dispatch(adapter, inner, controller.signal));
      const chain = (adapter.plugins ?? []).reduceRight<Adapter.Next>(
        (next, plugin) =>
          plugin.execute === undefined
            ? next
            : hop((inner) => plugin.execute!(inner, next as any, context)),
        innermost,
      );
      return yield* (
        chain(request).asEffect() as Effect.Effect<Adapter.Result<R>, Orm.Failure>
      ).pipe(Effect.onInterrupt(() => Effect.sync(() => controller.abort())));
    }).pipe(
      Effect.withSpan(`orm.${request.kind}`, { attributes: spanAttributes(adapter, request) }),
    );

  export const select = (adapter: Adapter, query: Query.Select) =>
    statement(adapter, { kind: "select", query });
  export const count = (adapter: Adapter, query: Query.Select) =>
    statement(adapter, { kind: "count", query });
  export const group = (adapter: Adapter, query: Query.Group) =>
    statement(adapter, { kind: "group", query });
  export const insert = <Q extends Query.Insert>(adapter: Adapter, query: Q) =>
    statement(adapter, { kind: "insert" as const, query });
  export const update = <Q extends Query.Update>(adapter: Adapter, query: Q) =>
    statement(adapter, { kind: "update" as const, query });
  export const delete_ = (adapter: Adapter, query: Query.Delete) =>
    statement(adapter, { kind: "delete", query });
}

export default Execute;
