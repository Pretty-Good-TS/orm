import type { Schema, SchemaAST as AST } from "effect";

// The type-level walk over a json column's schema (json.md "json is
// json"). Dispatches on `S["ast"]`, the AST class every effect schema
// interface carries, which is the same decision the runtime makes on a
// node's `_tag`: Objects and Arrays are structural, a Union looks through
// to its value members, Suspend recurses, everything else is a leaf. A
// codec (`decodeTo`) is tested first, since its `ast` is its TARGET's: it
// is a leaf whatever its target's shape, as the runtime treats any node
// with an encoding link. The two sides cannot disagree, since both read
// the node. Nothing here reads the shape of a value.
namespace JsonShape {
  type Top = Schema.Top;

  /** A struct field's wrapper (`Schema.optional`, `Schema.mutable`)
   * carries its wrapped node's `ast`; the walk reads through it. */
  type Unwrap<S extends Top> = S extends Schema.optionalKey<infer Inner extends Top>
    ? Inner
    : S extends Schema.mutableKey<infer Inner extends Top>
      ? Inner
      : S;

  /** A freeform json schema (`Schema.Json`): any path, read as text. */
  export type IsFreeform<S> = S extends Top
    ? Schema.JsonObject extends S["Type"]
      ? true
      : false
    : false;

  /** A codec: a leaf at both levels. */
  export type IsCodec<S> = S extends Top
    ? Unwrap<S> extends Schema.decodeTo<any, any, any, any>
      ? true
      : false
    : false;

  type ValueMembers<M> = M extends Schema.Null | Schema.Undefined ? never : M;

  /** A struct node's own fields object (through a field wrapper), `never`
   * for every other node. The path proxy maps over it homomorphically, so
   * a rename of a struct field reaches every picker that names it; the
   * `Keys` walk below cannot carry that link (an `Extract` over `keyof`
   * breaks the mapped type's homomorphism). */
  export type Fields<S> = S extends Top
    ? IsFreeform<S> extends true
      ? never
      : IsCodec<S> extends true
        ? never
        : Unwrap<S> extends Schema.Struct<infer F>
          ? F
          : never
    : never;

  /** The keys a schema node offers as the next path step. The walk's
   * results are unconstrained (a step may yield nothing), so each entry
   * guards for a schema first. */
  export type Keys<S> = S extends Top
    ? IsFreeform<S> extends true
      ? string | number
      : IsCodec<S> extends true
        ? never
        : KeysOf<Unwrap<S>>
    : never;
  type KeysOf<S extends Top> = S["ast"] extends AST.Objects
    ? S extends Schema.Struct<infer Fields>
      ? Extract<keyof Fields, string>
      : S extends Schema.$Record<infer Key, any>
        ? Extract<Key["Type"], string>
        : never
    : S["ast"] extends AST.Arrays
      ? number
      : S["ast"] extends AST.Union
        ? S extends Schema.Union<infer Members>
          ? Keys<ValueMembers<Members[number]>>
          : never
        : S["ast"] extends AST.Suspend
          ? S extends Schema.suspend<infer Inner>
            ? Keys<Inner>
            : never
          : never;

  /** The schema node one step down. */
  export type NodeAt<S, K> = S extends Top
    ? IsFreeform<S> extends true
      ? S
      : IsCodec<S> extends true
        ? never
        : NodeAtOf<Unwrap<S>, K>
    : never;
  type NodeAtOf<S extends Top, K> = S["ast"] extends AST.Objects
    ? S extends Schema.Struct<infer Fields>
      ? K extends keyof Fields
        ? Fields[K]
        : never
      : S extends Schema.$Record<any, infer Value>
        ? Value
        : never
    : S["ast"] extends AST.Arrays
      ? S extends Schema.$Array<infer Element>
        ? Element
        : S extends Schema.Tuple<infer Elements>
          ? K extends keyof Elements
            ? Elements[K]
            : never
          : never
      : S["ast"] extends AST.Union
        ? S extends Schema.Union<infer Members>
          ? NodeAt<ValueMembers<Members[number]>, K>
          : never
        : S["ast"] extends AST.Suspend
          ? S extends Schema.suspend<infer Inner>
            ? NodeAt<Inner, K>
            : never
          : never;

  /** What a leaf reads as on the wire: its encoded side's JSON primitive.
   * A structural node, or a codec encoded as one, is a subtree. `never`
   * when the schema says nothing scalar there (a union of different
   * primitives, a null). */
  export type Leaf<S> = S extends Top
    ? IsFreeform<S> extends true
      ? "text"
      : IsCodec<S> extends true
        ? Scalar<S["Encoded"]>
        : LeafOf<Unwrap<S>>
    : never;
  type LeafOf<S extends Top> = S["ast"] extends AST.Objects | AST.Arrays
    ? "subtree"
    : S["ast"] extends AST.Union
      ? S extends Schema.Union<infer Members>
        ? Leaf<ValueMembers<Members[number]>>
        : // `Schema.Literals` is a union of literal nodes without the Union
          // interface: every member is the same primitive or it is nothing.
          Scalar<S["Encoded"]>
      : S["ast"] extends AST.Suspend
        ? S extends Schema.suspend<infer Inner>
          ? Leaf<Inner>
          : never
        : Scalar<S["Encoded"]>;
  type Scalar<E> = [E] extends [string]
    ? "text"
    : [E] extends [number]
      ? "float64"
      : [E] extends [boolean]
        ? "boolean"
        : [E] extends [object]
          ? "subtree"
          : never;

  /** Any subset of the schema's shape, for `contains`: object members
   * optional, array elements any subset, a leaf as its decoded type (a
   * codec's instance, encoded through its node at the door). */
  export type Subset<S> = S extends Top
    ? IsFreeform<S> extends true
      ? S["Type"]
      : IsCodec<S> extends true
        ? S["Type"]
        : SubsetOf<Unwrap<S>>
    : never;
  type SubsetOf<S extends Top> = S["ast"] extends AST.Objects
    ? S extends Schema.Struct<infer Fields>
      ? { readonly [K in keyof Fields]?: Subset<Fields[K]> }
      : S extends Schema.$Record<infer Key, infer Value>
        ? { readonly [K in Key["Type"] & PropertyKey]?: Subset<Value> }
        : S["Type"]
    : S["ast"] extends AST.Arrays
      ? S extends Schema.$Array<infer Element>
        ? readonly Subset<Element>[]
        : S extends Schema.Tuple<infer Elements>
          ? { readonly [I in keyof Elements]?: Elements[I] extends Top ? Subset<Elements[I]> : never }
          : S["Type"]
      : S["ast"] extends AST.Union
        ? S extends Schema.Union<infer Members>
          ? Members[number] extends infer M
            ? M extends Top
              ? Subset<M>
              : never
            : never
          : S["Type"]
        : S["ast"] extends AST.Suspend
          ? S extends Schema.suspend<infer Inner>
            ? Subset<Inner>
            : S["Type"]
          : S["Type"];

  /** What `contains` accepts at the top level: a subset, or, for an
   * array-shaped schema, one element whose wire form is a JSON scalar
   * (jsonb's one exception: a primitive is contained in a top-level array
   * holding it; an object or array element is not). */
  export type Needle<S> =
    | Subset<S>
    | (S extends Schema.$Array<infer Element>
        ? Leaf<Element> extends "text" | "float64" | "boolean"
          ? Element["Type"]
          : never
        : never);
}

export default JsonShape;
