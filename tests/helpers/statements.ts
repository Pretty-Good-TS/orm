import type Adapter from "../../src/query/Adapter.js";
import EffectPromise from "../../src/query/EffectPromise.js";
import Execute from "../../src/query/Execute.js";
import type Query from "../../src/query/Query.js";

/** Thenable views over the execution seam for tests that run raw
 * statements against an adapter (`await Statements.select(adapter, ir)`)
 * or build forwarding adapters over a backend. The library itself yields
 * `Execute.*` directly. */
namespace Statements {
  export const select = (adapter: Adapter, query: Query.Select) =>
    EffectPromise.make(() => Execute.select(adapter, query));
  export const count = (adapter: Adapter, query: Query.Select) =>
    EffectPromise.make(() => Execute.count(adapter, query));
  export const group = (adapter: Adapter, query: Query.Group) =>
    EffectPromise.make(() => Execute.group(adapter, query));
  export const insert = <Q extends Query.Insert>(adapter: Adapter, query: Q) =>
    EffectPromise.make(() => Execute.insert(adapter, query));
  export const update = <Q extends Query.Update>(adapter: Adapter, query: Q) =>
    EffectPromise.make(() => Execute.update(adapter, query));
  export const delete_ = (adapter: Adapter, query: Query.Delete) =>
    EffectPromise.make(() => Execute.delete_(adapter, query));
}

export default Statements;
