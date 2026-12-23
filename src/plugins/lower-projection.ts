import Adapter from "../query/Adapter.js";
import Distinct from "../query/Distinct.js";
import Evaluate from "../query/Evaluate.js";
import Polymorphic from "../query/Polymorphic.js";
import Query from "../query/Query.js";

// The client-side plan for COLUMN projection entries, as statement
// middleware (`Adapter.Plugin`) — the lower-uncorrelated-subqueries
// precedent, one plan per plugin. An adapter that cannot project natively
// mounts this plugin (`plugins: [lowerProjection()]`); a projected select
// then arrives with `projection` stripped: the plain select runs (SELECT *,
// full rows — bandwidth is the price), and the plugin maps each entry out
// by index under the positional aliases (`$p:<index>`) the decode side
// expects. A derivation over a column is evaluated over the fetched row
// through the adapter's matcher (Evaluate.operandOver); an opaque one is
// refused by name before the round trip. With `distinct`, it dedupes the
// mapped raw tuples (SQL DISTINCT semantics — NULLs equal, jsonb
// structural; Distinct.rows). Semantics identical everywhere; an adapter
// with NEITHER native projection nor this plugin must throw on the field
// (the Adapter IR contract), never return unprojected rows.
//
// This plan covers COLUMN-ROOTED entries ONLY — scalar entries
// intercept-and-throw (the partial-cure rule, plugins.md "Planned
// plugins"): a scalar's value cannot be recomputed from fetched rows, and
// blind strip-and-map would return silently-undefined values — the
// forbidden failure class. Under composition the throw is only a backstop:
// the lower-scalar-aggregates cure, mounted OUTERMOST of this plugin,
// intercepts scalar-carrying projections first and delegates the
// column-only residue inward.
//
// The annotation arm (annotations.md) lowers the same way at EVERY level:
// `annotations` is stripped from the select and from each branch of the
// include tree (a record node, or one target of a polymorphic node), the
// plain select runs, and column-rooted entries map onto the rows under
// `$a:<index>` (root rows and nested child rows alike). Scalar
// entries intercept-and-throw exactly as projection's do.

const NAME = "lower-projection";

const hasAnnotations = (query: Query.Select): boolean =>
  query.annotations !== undefined || query.includes.some(nodeHasAnnotations);

const nodeHasAnnotations = (node: Query.IncludeNode): boolean =>
  Query.IncludeNode.branches(node).some(
    (branch) => branch.annotations !== undefined || branch.children.some(nodeHasAnnotations),
  );

/** Strips the arm at every level (the node keeps everything else). */
const stripNode = (node: Query.IncludeNode): Query.IncludeNode =>
  node.kind === "aggregate"
    ? node
    : Query.IncludeNode.mapBranches(node, (branch) => {
        const { annotations: _dropped, ...rest } = branch;
        return { ...rest, children: branch.children.map(stripNode) } as unknown as typeof branch;
      });

const refuseScalars = (
  adapter: Adapter,
  entries: readonly Query.StatementOperand[],
): void => {
  if (entries.some(Query.Operand.hasScalar))
    throw new Adapter.Refusal(
      `${NAME}: this annotation carries an association scalar (a ` +
        `per-outer-row computed value), which cannot be recomputed from ` +
        `fetched rows. Execute through an adapter with native annotations ` +
        `and \`scalarSubqueries\`, or mount the lower-scalar-aggregates ` +
        `cure OUTERMOST of this plugin.`,
    );
  for (const entry of entries) Evaluate.assertEvaluable(adapter, entry, NAME);
};

const refuseNode = (adapter: Adapter, node: Query.IncludeNode): void => {
  for (const branch of Query.IncludeNode.branches(node)) {
    if (branch.annotations !== undefined) refuseScalars(adapter, branch.annotations.entries);
    for (const child of branch.children) refuseNode(adapter, child);
  }
};

/** Maps entries onto rows in place (rows are fresh per query), then
 * descends each branch's children with their own lists. A belongsTo child may be
 * ONE object shared by several parents (the kysely adapter attaches by
 * id), so each object is annotated once per plan. */
const annotateRows = (
  adapter: Adapter,
  rows: readonly Adapter.Row[],
  table: string,
  annotations: Query.Annotations | undefined,
  nodes: readonly Query.IncludeNode[],
  visited: WeakSet<object> = new WeakSet(),
): void => {
  for (const row of rows) {
    if (visited.has(row)) continue;
    visited.add(row);
    const mutable = row as { [key: string]: unknown };
    annotations?.entries.forEach((entry, index) => {
      mutable[`$a:${index}`] = Evaluate.operandOver(adapter, entry, row, table) ?? null;
    });
    for (const node of nodes) {
      if (node.kind === "aggregate") continue;
      const child = mutable[node.key];
      const children = Array.isArray(child)
        ? (child as Adapter.Row[])
        : child !== null && typeof child === "object"
          ? [child as Adapter.Row]
          : [];
      if (children.length === 0) continue;
      // A polymorphic child is a row of the target its parent's reference
      // names, with that target's own list.
      const named =
        node.kind === "polymorphicBelongsTo" ? Polymorphic.read(node.ref, row)?.type : undefined;
      const branch =
        node.kind === "polymorphicBelongsTo"
          ? node.targets.find((target) => target.type === named)
          : node;
      if (branch === undefined) continue;
      annotateRows(adapter, children, branch.table, branch.annotations, branch.children ?? [], visited);
    }
  }
};

/** The pass-through decision is synchronous, so an untouched statement
 * hands the dual value straight back (the hop stays on the calling
 * fiber); only the two lowering paths await. */
const execute = (
  request: Adapter.Request,
  next: Adapter.Next,
  context: { readonly adapter: Adapter },
): Adapter.Outcome<unknown> => {
  if (
    request.kind === "select" &&
    request.query.projection === undefined &&
    hasAnnotations(request.query)
  )
    return annotate(request.query, next, context);
  if (request.kind !== "select" || request.query.projection === undefined)
    return next(request);
  return project(request.query, next, context);
};

const annotate = async (
  query: Query.Select,
  next: Adapter.Next,
  context: { readonly adapter: Adapter },
): Promise<unknown> => {
  if (query.annotations !== undefined)
    refuseScalars(context.adapter, query.annotations.entries);
  for (const node of query.includes) refuseNode(context.adapter, node);
  const { annotations: _dropped, ...stripped } = query;
  const rows = (await next({
    kind: "select",
    query: { ...stripped, includes: query.includes.map(stripNode) },
  })) as readonly Adapter.Row[];
  annotateRows(context.adapter, rows, query.table, query.annotations, query.includes);
  return rows;
};

const project = async (
  full: Query.Select,
  next: Adapter.Next,
  context: { readonly adapter: Adapter },
): Promise<unknown> => {
  const { projection, ...query } = full;
  if (projection === undefined) return next({ kind: "select", query: full });
  if (projection.entries.some((entry) => Query.Operand.hasScalar(entry.value)))
    throw new Adapter.Refusal(
      `${NAME}: this projection carries an association scalar (a ` +
        `per-outer-row computed value), which cannot be recomputed from ` +
        `fetched rows. Execute through an adapter with native projection ` +
        `and \`scalarSubqueries\`, or mount the lower-scalar-aggregates ` +
        `cure OUTERMOST of this plugin.`,
    );
  // Refusals fire BEFORE the round trip (the plugin stack's discipline):
  // every entry is a column or a derivation over one, and each derivation
  // must have in-memory semantics here.
  for (const entry of projection.entries)
    Evaluate.assertEvaluable(context.adapter, entry.value, NAME);
  const rows = (await next({
    kind: "select",
    query,
  })) as readonly Adapter.Row[];
  const mapped = rows.map((row) => {
    const out: { [alias: string]: unknown } = {};
    projection.entries.forEach((entry, index) => {
      out[`$p:${index}`] =
        Evaluate.operandOver(context.adapter, entry.value, row, query.table) ?? null;
    });
    return out;
  });
  return projection.distinct === true
    ? Distinct.rows(mapped, projection, query.table, Evaluate.matcherOf(context.adapter))
    : mapped;
};

/** Mount on an adapter that cannot project natively:
 * `plugins: [lowerProjection()]`. */
export const lowerProjection = (): Adapter.Plugin => ({
  name: NAME,
  execute: Adapter.middleware((request, next, context) => execute(request, next, context)),
});
