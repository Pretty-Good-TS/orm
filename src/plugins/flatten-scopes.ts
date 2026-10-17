import type Adapter from "../query/Adapter.js";
import Query from "../query/Query.js";

// The convenience opt-out from scope grouping (forwarded-scopes.md): a
// parity-preserving NORMALIZATION for any consumer that wants the
// pre-grouping shape back — hand-written adapters that pattern-match
// conditions, logging/snapshot pipelines, test suites pinning flat IR
// (`plugins: [flattenScopes()]`). It walks every condition position, strips
// the symbol-keyed `Query.scope` annexes off the groups scope calls emit,
// and unwraps single-member `and` groups — annexed or not: `{ and: [c] } ≡ c`
// is a position-independent identity (sound inside `or`/`not`/exists alike),
// so no context tracking. The statement then reads exactly as if scopes had
// been inlined at chain time.
//
// Deliberately exactly the identity and nothing context-dependent:
// multi-member groups stay grouped (splicing into a parent is only sound in
// conjunctive positions, and the group around a multi-condition scope is
// informative anyway), and empty groups — a zero-condition scope's carrier —
// stay (`{ and: [] }` is TRUE, removable only conjunctively). Two small side
// payoffs: single-condition scope groups stop adding parens to compiled SQL,
// and a known-empty `in []` inside a single-member group resurfaces at top
// level where lower-uncorrelated-subqueries' fast path can see it again
// (mount flatten-scopes OUTSIDE the lowering plugin). Mounting it WITH
// forward-scopes on one adapter is contradictory (flat vs by-name);
// whichever sits outermost consumes the groups first.

const condition = (c: Query.Condition): Query.Condition => {
  if ("or" in c) return { or: c.or.map(condition) };
  if ("and" in c) {
    // Fresh literals on both branches: the rebuild itself is what sheds the
    // annex (a spread would copy the symbol key along).
    const members = c.and.map(condition);
    return members.length === 1 ? members[0]! : { and: members };
  }
  if ("not" in c) return { not: condition(c.not) };
  if ("exists" in c)
    return {
      exists: { ...c.exists, conditions: c.exists.conditions.map(condition) },
    };
  if ("subquery" in c)
    return {
      ...c,
      subquery: {
        ...c.subquery,
        conditions: c.subquery.conditions.map(condition),
      },
    };
  if (Query.Condition.operands(c).some(Query.Operand.hasScalar))
    return Query.Condition.mapScalars(c, (scalar) => ({
      ...scalar,
      conditions: scalar.conditions.map(condition),
    }));
  return c;
};

const conditions = (
  cs: readonly Query.Condition[],
): readonly Query.Condition[] => cs.map(condition);

/** Scalar ORDER entries carry target-side filters — the same per-position
 * walk every conditions consumer owes (the projection build's lesson). */
const orderEntry = (entry: Query.OrderEntry): Query.OrderEntry =>
  Query.Operand.hasScalar(entry.operand)
    ? {
        ...entry,
        operand: Query.Operand.mapScalar(entry.operand, (scalar) => ({
          ...scalar,
          conditions: conditions(scalar.conditions),
        })),
      }
    : entry;

const projection = (
  p: NonNullable<Query.Select["projection"]>,
): NonNullable<Query.Select["projection"]> => ({
  ...p,
  entries: p.entries.map((entry) =>
    Query.Operand.hasScalar(entry.value)
      ? {
          ...entry,
          value: Query.Operand.mapScalar(entry.value, (scalar) => ({
            ...scalar,
            conditions: conditions(scalar.conditions),
          })),
        }
      : entry,
  ),
});

/** Annotation entries (annotations.md) walk like projection entries: a
 * scalar entry's target-side conditions rewrite in place. */
const annotations = (a: Query.Annotations): Query.Annotations =>
  Query.Annotations.mapScalarConditions(a, conditions);

const node = (n: Query.IncludeNode): Query.IncludeNode =>
  n.kind === "aggregate"
    ? {
        ...n,
        scalar: { ...n.scalar, conditions: conditions(n.scalar.conditions) },
      }
    : "conditions" in n
      ? {
          ...n,
          conditions: conditions(n.conditions),
          children: n.children.map(node),
          ...(n.annotations === undefined ? {} : { annotations: annotations(n.annotations) }),
        }
      : n;

// Synchronous: the transformed request goes straight to `next`, so the
// hop stays on the calling fiber (no promise adoption, no nested fiber).
const execute = (
  request: Adapter.Request,
  next: (request: Adapter.Request) => Adapter.Outcome<unknown>,
): Adapter.Outcome<unknown> => {
  if (request.kind === "select" || request.kind === "count") {
    const query = request.query;
    return next({
      ...request,
      query: {
        ...query,
        conditions: conditions(query.conditions),
        order: query.order.map(orderEntry),
        includes: query.includes.map(node),
        ...(query.projection === undefined
          ? {}
          : { projection: projection(query.projection) }),
        ...(query.annotations === undefined
          ? {}
          : { annotations: annotations(query.annotations) }),
      },
    });
  }
  return next({
    ...request,
    query: {
      ...request.query,
      conditions: conditions(request.query.conditions),
    },
  } as Adapter.Request);
};

/** Mount on any consumer that wants the pre-grouping condition shape back:
 * `plugins: [flattenScopes()]`. */
export const flattenScopes = (): Adapter.Plugin => ({
  name: "flatten-scopes",
  // Written over the Request union; the cast records that it preserves each
  // request's kind (transform-in-place, never a kind change) — the same
  // shape discipline as the other lowering plugins.
  execute: ((
    request: Adapter.Request,
    next: (request: Adapter.Request) => Adapter.Outcome<unknown>,
  ) => execute(request, next)) as Adapter.Plugin["execute"],
});
