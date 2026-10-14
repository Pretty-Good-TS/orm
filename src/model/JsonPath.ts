import type { Schema } from "effect";
import Derived from "../query/Derived.js";
import type JsonShape from "./JsonShape.js";

// The keys-only json path proxy (renamable-references.md "Json paths"): a
// picker receives a Proxy that records each property access as a path
// step and is TYPED by the JsonShape walk, so a struct node exposes its
// keys, an array node a numeric index (negatives included), a freeform
// node an open string index, and a codec leaf nothing. No node carries an
// operator: `at(picker)` turns the recorded path into the ref with the
// leaf's operators, so a field named `gt` or `at` is just a field. The
// IR is unchanged: the steps feed the same `jsonFieldAt` validation and
// the same `orm.json.at` node.
//
// Under `noUncheckedIndexedAccess` an index step (array, record, freeform)
// reads as `Node | undefined`, as any index read does; a one-step pick
// still compiles because `at` and `sortKey` accept the undefined union,
// and a longer chain past an index takes `!` (`f.flags[2]!.on`).
namespace JsonPath {
  type Top = Schema.Top;

  declare const pathNode: unique symbol;
  declare const pathLeaf: unique symbol;

  /** What every node is at the type level: the schema node it stands at
   * and what the walk says it reads as, so `at` infers the node and a
   * sort-key pick can require a leaf. */
  export type Token<N> = {
    readonly [pathNode]: N;
    readonly [pathLeaf]: JsonShape.Leaf<N>;
  };
  export type AnyToken = { readonly [pathNode]: unknown };
  /** A token whose node reads as a JSON scalar: what a sort key orders by. */
  export type LeafToken = { readonly [pathLeaf]: "text" | "float64" | "boolean" } | undefined;

  /** A freeform node (`Schema.Json`): any key, each a freeform node. */
  export interface Freeform<N> extends Token<N> {
    readonly [key: string]: Freeform<N>;
  }
  /** An array node: a numeric index to its element. */
  export interface Indexed<N, E> extends Token<N> {
    readonly [index: number]: Node<E>;
  }
  /** A record node: a string key to its value. */
  export interface Keyed<N, E> extends Token<N> {
    readonly [key: string]: Node<E>;
  }
  /** A struct node's keys: a homomorphic mapped type over the schema's own
   * fields object, which is what lets the editor rename a field through
   * every picker (the rename test pins it). */
  type Struct<Fields> = { readonly [K in keyof Fields]: Node<Fields[K]> };

  /** The node one step offers, by the walk's reading of its schema. */
  export type Node<N> = JsonShape.IsFreeform<N> extends true
    ? Freeform<N>
    : JsonShape.IsCodec<N> extends true
      ? Token<N>
      : [JsonShape.Fields<N>] extends [never]
        ? [JsonShape.Keys<N>] extends [never]
          ? Token<N>
          : number extends JsonShape.Keys<N>
            ? Indexed<N, JsonShape.NodeAt<N, number>>
            : string extends JsonShape.Keys<N>
              ? Keyed<N, JsonShape.NodeAt<N, string>>
              : Token<N> & { readonly [K in JsonShape.Keys<N>]: Node<JsonShape.NodeAt<N, K>> }
        : Token<N> & Struct<JsonShape.Fields<N>>;

  /** The picker's argument for a column declared with schema `S`: the
   * root's keys, never itself a token (a pick needs at least one step). */
  export type Root<S extends Top> = JsonShape.IsFreeform<S> extends true
    ? { readonly [key: string]: Freeform<S> }
    : [JsonShape.Fields<S>] extends [never]
      ? number extends JsonShape.Keys<S>
        ? { readonly [index: number]: Node<JsonShape.NodeAt<S, number>> }
        : string extends JsonShape.Keys<S>
          ? { readonly [key: string]: Node<JsonShape.NodeAt<S, string>> }
          : { readonly [K in JsonShape.Keys<S>]: Node<JsonShape.NodeAt<S, K>> }
      : Struct<JsonShape.Fields<S>>;

  export type Steps = readonly (string | number)[];

  const stepsKey = Symbol("orm.jsonPath.steps");

  const node = (steps: Steps): unknown =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === stepsKey) return steps;
          if (typeof key === "symbol") return undefined;
          // An integer-looking key is an index step; the walk reads an
          // object's "0" property and an array's element 0 the same way.
          return node([...steps, Derived.arrayStep(key) ?? key]);
        },
      },
    );

  /** A fresh root proxy. */
  export const root = (): any => node([]);

  /** The steps a value records, undefined for anything that is not a node. */
  export const stepsOf = (value: unknown): Steps | undefined => {
    if (value === null || (typeof value !== "object" && typeof value !== "function"))
      return undefined;
    const steps = (value as { readonly [stepsKey]?: unknown })[stepsKey];
    return Array.isArray(steps) ? (steps as Steps) : undefined;
  };

  /** Runs a picker and returns the path it recorded; a non-function, a
   * non-node result, or the root (no steps) is refused by name. */
  export const pick = (picker: unknown, what: string): Steps => {
    if (typeof picker !== "function")
      throw new Error(`${what} takes a picker over the column's fields ((f) => f.someField).`);
    const steps = stepsOf((picker as (fields: unknown) => unknown)(root()));
    if (steps === undefined)
      throw new Error(`${what}: the picker must return a field of its argument.`);
    if (steps.length === 0) throw new Error(`${what} needs at least one path step.`);
    return steps;
  };
}

export default JsonPath;
