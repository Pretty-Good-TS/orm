import type Adapter from "../query/Adapter.js";
import Distinct from "../query/Distinct.js";

// The client-side plan for COLUMN projection entries, as statement
// middleware (`Adapter.Plugin`) — the lower-uncorrelated-subqueries
// precedent, one plan per plugin. An adapter that cannot project natively
// mounts this plugin (`plugins: [lowerProjection()]`); a projected select
// then arrives with `projection` stripped: the plain select runs (SELECT *,
// full rows — bandwidth is the price), and the plugin maps each entry out
// by index under the positional aliases (`$p:<index>`) the decode side
// expects. With `distinct`, it dedupes the mapped raw tuples (SQL DISTINCT
// semantics — NULLs equal, jsonb structural; Distinct.rows). Semantics
// identical everywhere; an adapter with NEITHER native projection nor this
// plugin must throw on the field (the Adapter IR contract), never return
// unprojected rows.
//
// This plan covers COLUMN entries ONLY — scalar entries intercept-and-throw
// (the partial-cure rule, plugins.md "Planned plugins"): a scalar's value
// cannot be recomputed from fetched rows, and blind strip-and-map would
// return silently-undefined values — the forbidden failure class. Under
// composition the throw is only a backstop: the lower-scalar-aggregates
// cure, mounted OUTERMOST of this plugin, intercepts scalar-carrying
// projections first and delegates the column-only residue inward.

const execute = async (
  request: Adapter.Request,
  next: (request: Adapter.Request) => Promise<unknown>,
): Promise<unknown> => {
  if (request.kind !== "select" || request.query.projection === undefined)
    return next(request);
  const { projection, ...query } = request.query;
  if (projection.entries.some((entry) => "scalar" in entry.value))
    throw new Error(
      `lower-projection: this projection carries an association scalar (a ` +
        `per-outer-row computed value), which cannot be recomputed from ` +
        `fetched rows. Execute through an adapter with native projection ` +
        `and \`scalarSubqueries\`, or mount the lower-scalar-aggregates ` +
        `cure OUTERMOST of this plugin.`,
    );
  const rows = (await next({
    kind: "select",
    query,
  })) as readonly Adapter.Row[];
  const mapped = rows.map((row) => {
    const out: { [alias: string]: unknown } = {};
    projection.entries.forEach((entry, index) => {
      out[`$p:${index}`] =
        ("column" in entry.value ? row[entry.value.column] : undefined) ?? null;
    });
    return out;
  });
  return projection.distinct === true
    ? Distinct.rows(mapped, projection.entries.length)
    : mapped;
};

/** Mount on an adapter that cannot project natively:
 * `plugins: [lowerProjection()]`. */
export const lowerProjection = (): Adapter.Plugin => ({
  name: "lower-projection",
  // Written over the Request union; the cast records that it preserves each
  // request's kind (transform-in-place), which the generic signature
  // promises — the lower-uncorrelated-subqueries precedent.
  execute: ((
    request: Adapter.Request,
    next: (request: Adapter.Request) => Promise<unknown>,
  ) => execute(request, next)) as Adapter.Plugin["execute"],
});
