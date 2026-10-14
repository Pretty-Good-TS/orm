import type { Schema } from "effect";
import type Column from "./Column.js";
import type JsonShape from "./JsonShape.js";
import type Orm from "../Orm.js";

/** The types of `Column.sortKey`'s pick surface. The pick receives the
 * json base's stored shape as a ref with `at`, typed from the schema
 * exactly as the query-site `at` is (the same JsonShape walk), and returns
 * one path or a tuple of paths. A subtree pick fails to compile here for
 * the same reason it does in a query. The runtime half lives in Column.ts
 * (it needs only jsonFieldAt and jsonPathOutput). */
namespace SortKey {
  /** One stored path and the leaf's output column, what the column stores
   * and what the relation turns into an `orm.json.at` operand. */
  export type Path = {
    readonly path: readonly (string | number)[];
    readonly output: Column.Any;
  };
  export type Pick = Path | readonly [Path, ...Path[]];

  type PathToken<N> = N extends Schema.Top
    ? JsonShape.Leaf<N> extends "subtree"
      ? Orm.TypeError<"This path yields a json value; a sort key orders by a scalar field">
      : JsonShape.Leaf<N> extends "text" | "float64" | "boolean"
        ? Path
        : Orm.TypeError<"The schema says nothing scalar at this path">
    : Orm.TypeError<"The schema says nothing scalar at this path">;

  type TypedRefs<S extends Schema.Top> = {
    at<K1 extends JsonShape.Keys<S>>(k1: K1): PathToken<JsonShape.NodeAt<S, K1>>;
    at<K1 extends JsonShape.Keys<S>, K2 extends JsonShape.Keys<JsonShape.NodeAt<S, K1>>>(
      k1: K1,
      k2: K2,
    ): PathToken<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>>;
    at<
      K1 extends JsonShape.Keys<S>,
      K2 extends JsonShape.Keys<JsonShape.NodeAt<S, K1>>,
      K3 extends JsonShape.Keys<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>>,
    >(
      k1: K1,
      k2: K2,
      k3: K3,
    ): PathToken<JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>, K3>>;
    at<
      K1 extends JsonShape.Keys<S>,
      K2 extends JsonShape.Keys<JsonShape.NodeAt<S, K1>>,
      K3 extends JsonShape.Keys<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>>,
      K4 extends JsonShape.Keys<JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>, K3>>,
    >(
      k1: K1,
      k2: K2,
      k3: K3,
      k4: K4,
    ): PathToken<
      JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>, K3>, K4>
    >;
  };

  type FreeformRefs = {
    at(...path: readonly [string | number, ...(string | number)[]]): Path;
  };

  /** The pick's argument for a json base declared with schema `S`; `never`
   * for anything else, so a scalar base fails to compile. */
  export type Refs<S> = S extends Schema.Top
    ? JsonShape.IsFreeform<S> extends true
      ? FreeformRefs
      : TypedRefs<S>
    : never;
}

export default SortKey;
