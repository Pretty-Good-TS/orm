import Adapter from "../query/Adapter.js";
import Query from "../query/Query.js";

// The REQUESTING edge of forwarded scopes (forwarded-scopes.md): a
// forwarding adapter that wants by-name travel ships this in its DEFAULT
// plugin set (defaults are the adapter's contract). It walks the full
// statement surface, outermost-first, swapping each annexed group (the
// `Query.scope` annex every scope call emits) for its wire-only by-name arm
// `{ scope: { name, args }, model }`; the receiving edge resolves arms
// against ITS definitions (the lower-scopes plugin). A swapped group's
// contents are discarded WHOLESALE — correct, because the receiving side
// re-resolves the outer name through its own defs, inner calls included.
//
// The native story is this plugin's to own (the partial-cure rule,
// plugins.md): gates run before the stack, so it CONTRIBUTES
// `nativeConditions`, cures natives inside annexed groups by swapping them
// away (the name travels; the function never does), and
// intercept-and-throws what it cannot cure — a bare `Condition.native`
// outside any scope ("wrap it in a scope"), or a native-carrying group
// whose args fail serialization (unswappable AND unsendable). Args that
// fail serialization WITHOUT a native are not an error: the group stays
// lowered — its complete, correct meaning — and simply doesn't get backend
// authority (a whitelist backend makes that loud).
//
// Mount-order note: the annex survives object spreads but not from-scratch
// rebuilds, so forward-scopes sits OUTERMOST; condition-rewriting cures
// don't belong on a forwarder anyway (the backend mounts them). Mounting it
// WITH flatten-scopes on one adapter is contradictory (flat vs by-name).

// ---- args serializability --------------------------------------------------
// The wire arm is plain JSON; an arg is sendable exactly when a JSON round
// trip preserves it — finite numbers, strings, booleans, null, and arrays/
// plain objects of those. undefined is NOT sendable (JSON drops object
// entries and nulls array elements — the mangling the stable serializer
// exists to sidestep), nor are functions, symbols, bigints, or class
// instances (Temporal values, Dates).

const unserializable = (value: unknown): boolean => {
  if (value === null) return false;
  switch (typeof value) {
    case "string":
    case "boolean":
      return false;
    case "number":
      return !Number.isFinite(value);
    case "object": {
      if (Array.isArray(value)) return value.some(unserializable);
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return true;
      return Object.values(value).some(unserializable);
    }
    default:
      return true; // undefined, function, symbol, bigint
  }
};

const unserializableIndex = (args: readonly unknown[]): number =>
  args.findIndex(unserializable);

// ---- the swap --------------------------------------------------------------

/** The nearest enclosing group that could NOT swap (unsendable args) — a
 * native met under one has a different diagnosis than a bare native: the
 * author DID wrap it in a scope, but the scope cannot travel. */
type Kept = {
  readonly name: string;
  readonly model: string;
  readonly arg: number;
};

/** One condition, outermost-first: an annexed group with sendable args
 * swaps for its arm, contents discarded WHOLESALE (a native inside never
 * reaches the wire — that is the cure); one with unsendable args stays
 * lowered and DESCENDS (inner calls still swap), carrying the `kept`
 * context so a native met inside refuses with the args named; a native met
 * under no kept group is the bare case — "wrap it in a scope". */
const condition = (
  c: Query.Condition,
  kept: Kept | undefined,
): Query.Condition => {
  if ("and" in c) {
    const call = c[Query.scope];
    if (call !== undefined) {
      const bad = unserializableIndex(call.args);
      if (bad === -1)
        return {
          scope: { name: call.name, args: call.args },
          model: call.model,
        };
      kept = { name: call.name, model: call.model, arg: bad };
    }
    // The spread keeps the annex on a kept group (inert provenance).
    return { ...c, and: c.and.map((m) => condition(m, kept)) };
  }
  if ("or" in c) return { or: c.or.map((m) => condition(m, kept)) };
  if ("not" in c) return { not: condition(c.not, kept) };
  if ("exists" in c)
    return {
      exists: {
        ...c.exists,
        conditions: c.exists.conditions.map((m) => condition(m, kept)),
      },
    };
  if ("subquery" in c)
    return {
      ...c,
      subquery: {
        ...c.subquery,
        conditions: c.subquery.conditions.map((m) => condition(m, kept)),
      },
    };
  if (Query.Condition.operands(c).some(Query.Operand.hasScalar))
    return Query.Condition.mapScalars(c, (scalar) => ({
      ...scalar,
      conditions: scalar.conditions.map((m) => condition(m, kept)),
    }));
  if ("native" in c)
    // The cure this plugin cannot apply (the partial-cure rule — it
    // contributed `nativeConditions`, so the gate let the statement
    // through; refuse before the round trip).
    throw new Adapter.Refusal(
      kept === undefined
        ? `forward-scopes: this statement carries a forwarded native ` +
          `predicate (Condition.native on "${c.table}") outside any scope. ` +
          `A native function cannot travel to a backend — wrap it in a ` +
          `scope, so the scope's NAME travels and the backend's definition ` +
          `resolves it.`
        : `forward-scopes: the scope call "${kept.name}" on ${kept.model} ` +
          `carries a native predicate, and its argument #${kept.arg} does ` +
          `not survive JSON — the group can neither stay lowered (a native ` +
          `function cannot travel) nor travel by name (the args are ` +
          `unsendable). Make the scope's args plain JSON.`,
    );
  return c;
};

const conditions = (
  cs: readonly Query.Condition[],
): readonly Query.Condition[] => cs.map((c) => condition(c, undefined));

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
 * scalar entry's target-side conditions swap in place. */
const annotations = (a: Query.Annotations): Query.Annotations =>
  Query.Annotations.mapScalarConditions(a, conditions);

/** Include nodes keep their `scope` field untouched (the SERVING identity,
 * a different consumer); their conditions swap like every other position. */
const node = (n: Query.IncludeNode): Query.IncludeNode =>
  n.kind === "aggregate"
    ? {
        ...n,
        scalar: { ...n.scalar, conditions: conditions(n.scalar.conditions) },
      }
    : Query.IncludeNode.mapBranches(n, (branch) => ({
        ...branch,
        conditions: conditions(branch.conditions),
        ...Query.First.mapFilter(branch.first, conditions),
        children: branch.children.map(node),
        ...(branch.annotations === undefined
          ? {}
          : { annotations: annotations(branch.annotations) }),
      }));

// Synchronous: the transformed request goes straight to `next`, so the
// hop stays on the calling fiber (no promise adoption, no nested fiber).
const execute = (
  request: Adapter.Request,
  next: (request: Adapter.Request) => Adapter.Outcome<unknown>,
): Adapter.Outcome<unknown> => {
  // An insert carries no conditions: nothing here to rewrite.
  if (request.kind === "insert") return next(request);
  if (request.kind === "select" || request.kind === "count") {
    const query = request.query;
    return next({
      ...request,
      query: {
        ...query,
        conditions: conditions(query.conditions),
        order: query.order.map(orderEntry),
        includes: query.includes.map(node),
        ...Query.First.mapFilter(query.first, conditions),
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

/** Ship in a forwarding adapter's default plugin set (or mount on one):
 * `plugins: [forwardScopes()]`. Statements leave with every scope call
 * traveling by NAME + ARGS; the backend mounts lower-scopes to resolve
 * them against its own definitions. */
export const forwardScopes = (): Adapter.Plugin => ({
  name: "forward-scopes",
  // A cure-with-a-gate-flag: natives inside annexed groups never reach the
  // wire (the swap discards them with the group), so the gate must not
  // refuse them up front; what the swap cannot cure throws above.
  capabilities: { nativeConditions: true },
  execute: Adapter.middleware((request, next) => execute(request, next)),
});
