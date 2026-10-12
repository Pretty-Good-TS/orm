import type { Brand } from "effect";
import TemporalValues from "../query/Temporal.js";
import type Association from "./Association.js";
import type Class from "./Class.js";
import Column from "./Column.js";
import {
  $state,
  type NormalizeValue,
  type RecordPartOfValue,
  type RecordState,
} from "./Record.js";
import Reflect_ from "./Reflect.js";
// A value import: the brands below are `typeof Scope.exprBrand` symbol
// types. Record.ts already imports Scope, so this adds no cycle.
import Scope from "./Scope.js";

/** The serializer behind every record's `toJSON` (json.md grain 3). The
 * rule: serialize exactly what synchronous access would give you. Own
 * columns always, by property name; an association branch iff its bare
 * access is served (a full-set record load), recursively; a scoped-only
 * load serializes nothing under its key, since the bare access there is
 * lazy and serialization must never run a query. No cycles by
 * construction: records materialize per include-tree node and install no
 * back-references, so the walk needs no visited set. */
namespace Serialize {
  /** One column value as JSON.stringify would render it after the ORM's
   * own conversions: a Temporal value as its ISO text, a bigint as a
   * string (JSON.stringify throws on a bigint), everything else as is.
   * Scalars only, by design: a non-json column never holds a composite,
   * and a json column converts through its schema (`column`), so a
   * value-shape walk here would be a second, divergent conversion path.
   * Applied on the explicit call too, so an explicit `toJSON()` and the
   * protocol yield the same object. */
  export const value = (input: unknown): unknown => {
    if (typeof input === "bigint") return input.toString();
    if (TemporalValues.is(input)) return TemporalValues.encode(input);
    return input;
  };

  /** One column's serialized value: a json column through its schema's
   * encode (the developer's codecs decide its JSON form, and unknown keys
   * are kept as the column's own encode keeps them; the encoder is built
   * once per column), anything else through `value`. */
  export const column = (schema: Column.Any, input: unknown): unknown => {
    const encode = Column.jsonEncoder(schema);
    if (encode !== undefined && input !== null && input !== undefined) return encode(input);
    return value(input);
  };

  /** The record's serialization: columns by property name, then every
   * branch whose bare access is served. An instance built outside a query
   * (no materialization state) serializes its column properties as they
   * are. */
  export const record = (rec: object): { [key: string]: unknown } => {
    const meta = Reflect_.of((rec as { constructor: unknown }).constructor as any);
    const out: { [key: string]: unknown } = {};
    for (const prop of meta.columnNames.keys())
      if (prop in rec)
        out[prop] = column(meta.columns[prop]!, (rec as { [key: string]: unknown })[prop]);
    const state = (rec as { [$state]?: RecordState })[$state];
    if (state !== undefined)
      for (const [key, branch] of state.preloads)
        if (branch.dnf === "all") out[key] = branchValue(branch.value);
    return out;
  };

  const branchValue = (stored: unknown): unknown =>
    Array.isArray(stored)
      ? stored.map((member) => member_(member as object))
      : stored === null || stored === undefined
        ? null
        : member_(stored as object);

  /** A branch member through its own `toJSON` when it has one (a model's
   * override is not the convention, but the protocol would honor it at
   * the top level, so the walk honors it at every level), else the walk. */
  const member_ = (member: object): unknown =>
    typeof (member as { toJSON?: unknown }).toJSON === "function"
      ? (member as { toJSON: () => unknown }).toJSON()
      : record(member);

  // ----------------------------- the typed twin -----------------------------
  // Mirrors the walk above over the include tree `I`: a column member maps
  // through Value, an association member is present iff the branch's
  // include value is a full-set record load (the same test the runtime
  // applies to `dnf === "all"`), recursing with the branch's children.
  // Everything else (methods, the include door, handle verbs) is absent.

  /** One column value's serialized type. A json column serializes
   * through its schema's encode, and the schema rides the value type as a
   * phantom (json.md "json is json"), so the serialized shape is the
   * schema's encoded side, exact (`Column.JsonSchemaOf<V>["Encoded"]`,
   * with null kept when the column is nullable). Every other column: the
   * kind brand off and the identity tag kept (`Column.Unkinded`, what
   * `ids()` yields, so a serialized id is still an id), Temporal to
   * string, bigint to string, the tag riding the string. */
  export type Value<V> = "json" extends Column.KindOf<V>
    ? (V extends null ? null : never) | Column.JsonSchemaOf<V>["Encoded"]
    : Column.Unkinded<V> extends infer U
      ? U extends TemporalValues.Any
        ? Tagged<string, V>
        : U extends bigint
          ? Tagged<string, V>
          : U
      : never;
  type Tagged<T, V> = [Column.TagOf<V>] extends [never] ? T : T & Brand.Brand<Column.TagOf<V>>;

  type BranchOf<I, K> = K extends keyof I ? NonNullable<I[K]> : never;
  type RecordPart<IV> = RecordPartOfValue<NormalizeValue<IV>>;
  /** True iff the include value loads the full record set: not absent,
   * not aggregate-only, not a scope expression, not a scoped entry. */
  type Loaded<IV> = [IV] extends [never]
    ? false
    : [RecordPart<IV>] extends [never]
      ? false
      : RecordPart<IV> extends { readonly [Scope.exprBrand]: any }
        ? false
        : RecordPart<IV> extends { readonly [Scope.scopedKey]: any }
          ? false
          : true;

  type IsAssociation<V> = V extends { readonly [Association.brand]: true } ? true : false;
  /** A key survives when it is a loaded association or a column (a kind
   * brand on the value, the same test the refs use to tell a column from
   * a plain value); a method, an instance field, or a getter the walk
   * never emits has no key. */
  type Key<V, IV, K> = IsAssociation<V> extends true
    ? Loaded<IV> extends true
      ? K
      : never
    : [Column.KindOf<V>] extends [never]
      ? never
      : K;

  type OfTargets<T extends Class> = T extends Class ? Record<InstanceType<T>> : never;

  type Member<V, IV> = V extends {
    readonly [Association.brand]: true;
    readonly kind: "hasMany" | "hasManyThrough";
    readonly target: () => infer T extends Class;
  }
    ? readonly Record<InstanceType<T>, RecordPart<IV>>[]
    : V extends {
          readonly [Association.brand]: true;
          readonly kind: "hasOne" | "hasOneThrough" | "belongsTo";
          readonly target: () => infer T extends Class;
        }
      ? Record<InstanceType<T>, RecordPart<IV>> | null
      : V extends {
            readonly [Association.brand]: true;
            readonly kind: "polymorphicBelongsTo";
            readonly targets: readonly (() => infer T extends Class)[];
          }
        ? OfTargets<T> | null
        : Value<V>;

  /** What `record.toJSON()` returns for a record of `Inst` loaded with the
   * include tree `I`. (Shadows the global `Record` utility inside this
   * namespace; the runtime walk is the lowercase `record`.) */
  export type Record<Inst, I = {}> = {
    readonly [K in keyof Inst as Key<Inst[K], BranchOf<I, K>, K>]: Member<Inst[K], BranchOf<I, K>>;
  };
}

/** The serialized shape of a record (json.md grain 3). */
export type Serialized<Inst, I = {}> = Serialize.Record<Inst, I>;
export type SerializedValue<V> = Serialize.Value<V>;

export default Serialize;
