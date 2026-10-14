import type { Schema } from "effect";
import type Column from "./Column.js";
import type JsonPath from "./JsonPath.js";

/** The types of `Column.sortKey`'s pick surface. The pick receives the
 * json base's stored shape as the keys-only path proxy (JsonPath), typed
 * from the schema exactly as the query-site `at` is, and returns one leaf
 * token or a tuple of them. A subtree token fails to compile here for
 * the same reason it does in a query. The runtime half lives in Column.ts
 * (it needs only jsonFieldAt and jsonPathOutput). */
namespace SortKey {
  /** One stored path and the leaf's output column, what the column stores
   * and what the relation turns into an `orm.json.at` operand. */
  export type Path = {
    readonly path: readonly (string | number)[];
    readonly output: Column.Any;
  };
  export type Pick = JsonPath.LeafToken | readonly [JsonPath.LeafToken, ...JsonPath.LeafToken[]];

  /** The pick's argument for a json base declared with schema `S`: the
   * keys-only proxy; `never` for anything else, so a scalar base fails to
   * compile. */
  export type Refs<S> = S extends Schema.Top ? JsonPath.Root<S> : never;
}

export default SortKey;
