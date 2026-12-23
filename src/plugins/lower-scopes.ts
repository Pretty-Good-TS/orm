import Adapter from "../query/Adapter.js";
import Query from "../query/Query.js";
import { scopeChainConditions } from "../model/Relation.js";

// The RESOLVING edge of forwarded scopes (forwarded-scopes.md): the backend
// mounts this on its executing adapter; the `models` list is the name→class
// registry — the first anywhere (the IR deliberately carries only names,
// and this is the one place classes re-enter, which is also why this is the
// FIRST plugin with a model-layer import and why the registry is ITS option
// and nothing else ever resolves arms). It walks the same full statement
// surface as the swap side, replaces each by-name arm
// `{ scope: { name, args }, model }` with the named def's conditions
// resolved against the BACKEND's models (`scopeChainConditions` — the
// machinery preload serving already uses, so an arm resolves to exactly the
// annexed group a local call would have produced: provenance intact for
// backend tracing, flatten-scopes composes downstream), and refuses loudly
// on an unknown model or scope name. An arm reaching an executor WITHOUT
// this plugin dies on the adapter's own execute-or-throw — arms exist
// nowhere else, so that is a misconfigured backend.
//
// One decision is load-bearing: resolution finishes by RE-ENTERING the
// stack (`context.run` on the resolved statement) and returning that
// result, rather than calling `next`. Gates run before the plugin chain, so
// they gated the ARMED statement — which hides nothing itself — while
// resolution can INTRODUCE exactly the IR the gates exist to refuse: a
// backend def with a native body, a correlated exists, an association
// scalar. Through `next`, that IR would reach the adapter ungated (its own
// error at best — the refusals-before-round-trips discipline lost).
// Re-entry runs the gates AGAIN, over the RESOLVED statement, against the
// backend stack's effective capabilities. It terminates: the re-entered
// statement carries no arms, so this plugin passes straight through; and
// outer plugins observing the resolved statement as a first-class request
// is `context.run`'s documented semantic, not double-counting. (This is the
// INVERSE of the other lowering plugins' control flow — they
// transform-and-`next` because they only ever REMOVE IR the adapter can't
// run; this is the one plugin whose transform can introduce gated IR.)

type Models = ReadonlyMap<string, { readonly modelName: string }>;

// ---- arm detection (the fast path) -----------------------------------------

const hasArm = (cs: readonly Query.Condition[]): boolean =>
  cs.some((c) =>
    "or" in c
      ? hasArm(c.or)
      : "and" in c
        ? hasArm(c.and)
        : "not" in c
          ? hasArm([c.not])
          : "exists" in c
            ? hasArm(c.exists.conditions)
            : "scope" in c
              ? true
              : hasArm(Query.Condition.scalarConditions(c)) ||
                ("subquery" in c && hasArm(c.subquery.conditions)),
  );

const nodeHasArm = (node: Query.IncludeNode): boolean =>
  node.kind === "aggregate"
    ? hasArm(node.scalar.conditions)
    : Query.IncludeNode.branches(node).some(
        (branch) => hasArm(Query.IncludeNode.conditionsOf(branch)) || branch.children.some(nodeHasArm),
      );

const orderHasArm = (order: readonly Query.OrderEntry[]): boolean =>
  order.some((entry) => hasArm(Query.Operand.scalarConditions(entry.operand)));

const projectionHasArm = (projection: Query.Select["projection"]): boolean =>
  (projection?.entries ?? []).some((entry) =>
    hasArm(Query.Operand.scalarConditions(entry.value)),
  );

const annotationsHaveArm = (annotations: Query.Annotations | undefined): boolean =>
  (annotations?.entries ?? []).some((entry) =>
    hasArm(Query.Operand.scalarConditions(entry)),
  );

/** Annotation lists ride the branches at every level (annotations.md). */
const nodeHasAnnotationArm = (node: Query.IncludeNode): boolean =>
  Query.IncludeNode.branches(node).some(
    (branch) => annotationsHaveArm(branch.annotations) || branch.children.some(nodeHasAnnotationArm),
  );

const requestHasArm = (request: Adapter.Request): boolean => {
  if (request.kind === "insert") return false; // an insert carries no conditions
  if (hasArm(request.query.conditions)) return true;
  if (request.kind !== "select" && request.kind !== "count") return false;
  if (hasArm(Query.First.filterOf(request.query.first))) return true;
  return (
    request.query.includes.some(nodeHasArm) ||
    orderHasArm(request.query.order) ||
    projectionHasArm(request.query.projection) ||
    (request.kind === "select" &&
      (annotationsHaveArm(request.query.annotations) ||
        request.query.includes.some(nodeHasAnnotationArm)))
  );
};

// ---- resolution ------------------------------------------------------------

const condition = (models: Models, c: Query.Condition): Query.Condition => {
  if ("scope" in c) {
    const cls = models.get(c.model);
    if (!cls)
      throw new Adapter.Refusal(
        `lower-scopes: no model named "${c.model}" is mounted, so the ` +
          `by-name scope arm "${c.scope.name}" cannot resolve. Add the ` +
          `class to this adapter's lowerScopes({ models: [...] }).`,
      );
    // The backend's OWN emission: scopeChainConditions wraps the call in
    // its annexed group, so an arm resolves to exactly the group a local
    // call would have produced. Unknown scope names refuse inside
    // ("Unknown scope X on model Y").
    const resolved = scopeChainConditions(cls, [c.scope]);
    return resolved.length === 1 ? resolved[0]! : { and: resolved };
  }
  if ("or" in c) return { or: c.or.map((m) => condition(models, m)) };
  if ("and" in c)
    // The spread keeps a group's annex — resolution under a lowered group
    // preserves its provenance.
    return { ...c, and: c.and.map((m) => condition(models, m)) };
  if ("not" in c) return { not: condition(models, c.not) };
  if ("exists" in c)
    return {
      exists: {
        ...c.exists,
        conditions: c.exists.conditions.map((m) => condition(models, m)),
      },
    };
  if ("subquery" in c)
    return {
      ...c,
      subquery: {
        ...c.subquery,
        conditions: c.subquery.conditions.map((m) => condition(models, m)),
      },
    };
  if (Query.Condition.operands(c).some(Query.Operand.hasScalar))
    return Query.Condition.mapScalars(c, (scalar) => ({
      ...scalar,
      conditions: scalar.conditions.map((m) => condition(models, m)),
    }));
  return c;
};

const conditions = (
  models: Models,
  cs: readonly Query.Condition[],
): readonly Query.Condition[] => cs.map((c) => condition(models, c));

const orderEntry = (models: Models, entry: Query.OrderEntry): Query.OrderEntry =>
  Query.Operand.hasScalar(entry.operand)
    ? {
        ...entry,
        operand: Query.Operand.mapScalar(entry.operand, (scalar) => ({
          ...scalar,
          conditions: conditions(models, scalar.conditions),
        })),
      }
    : entry;

const projection = (
  models: Models,
  p: NonNullable<Query.Select["projection"]>,
): NonNullable<Query.Select["projection"]> => ({
  ...p,
  entries: p.entries.map((entry) =>
    Query.Operand.hasScalar(entry.value)
      ? {
          ...entry,
          value: Query.Operand.mapScalar(entry.value, (scalar) => ({
            ...scalar,
            conditions: conditions(models, scalar.conditions),
          })),
        }
      : entry,
  ),
});

/** Annotation entries (annotations.md) walk like projection entries: a
 * scalar entry's target-side conditions resolve in place. */
const annotations = (models: Models, a: Query.Annotations): Query.Annotations =>
  Query.Annotations.mapScalarConditions(a, (cs) => conditions(models, cs));

const node = (models: Models, n: Query.IncludeNode): Query.IncludeNode =>
  n.kind === "aggregate"
    ? {
        ...n,
        scalar: {
          ...n.scalar,
          conditions: conditions(models, n.scalar.conditions),
        },
      }
    : Query.IncludeNode.mapBranches(n, (branch) => ({
        ...branch,
        conditions: conditions(models, branch.conditions),
        ...Query.First.mapFilter(branch.first, (list) => conditions(models, list)),
        children: branch.children.map((child) => node(models, child)),
        ...(branch.annotations === undefined
          ? {}
          : { annotations: annotations(models, branch.annotations) }),
      }));

const resolveRequest = (
  models: Models,
  request: Adapter.Request,
): Adapter.Request => {
  if (request.kind === "insert") return request;
  if (request.kind === "select" || request.kind === "count") {
    const query = request.query;
    return {
      ...request,
      query: {
        ...query,
        conditions: conditions(models, query.conditions),
        order: query.order.map((entry) => orderEntry(models, entry)),
        includes: query.includes.map((n) => node(models, n)),
        ...Query.First.mapFilter(query.first, (list) => conditions(models, list)),
        ...(query.projection === undefined
          ? {}
          : { projection: projection(models, query.projection) }),
        ...(query.annotations === undefined
          ? {}
          : { annotations: annotations(models, query.annotations) }),
      },
    };
  }
  return {
    ...request,
    query: {
      ...request.query,
      conditions: conditions(models, request.query.conditions),
    },
  } as Adapter.Request;
};

/** Mount on the EXECUTING adapter of a backend that receives forwarded
 * statements; `models` is the name→class registry arms resolve against
 * (structural, the kysely `query(model)` precedent):
 * `plugins: [lowerScopes({ models: [SomeModel, Thing] })]`. */
export const lowerScopes = (options: {
  readonly models: readonly { readonly modelName: string }[];
}): Adapter.Plugin => {
  // Keyed by the `modelName` STATIC (same string as the Reflect metadata by
  // construction) — never eager reflection: mounting happens at adapter
  // construction, often module scope, where reflecting inside a circular
  // import would hit a target's TDZ. A non-model class in the list fails
  // Reflect's own "not a model class" error at first resolve.
  const models: Models = new Map(
    options.models.map((cls) => [cls.modelName, cls]),
  );
  return {
    name: "lower-scopes",
    // No `capabilities` contribution: arms have no gate flag by design (an
    // annexed group executes identically everywhere; arms are wire-only).
    // Synchronous either way: the pass-through and the re-entry both hand
    // back the dual value, so the hop stays on the calling fiber.
    execute: Adapter.middleware((request, next, context) => {
      if (!requestHasArm(request)) return next(request);
      return context.run(resolveRequest(models, request)); // re-entry
    }),
  };
};
