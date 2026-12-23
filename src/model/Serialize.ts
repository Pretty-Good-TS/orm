import type { Brand } from "effect";
import type Association from "./Association.js";
import type Class from "./Class.js";
import Column from "./Column.js";
import {
  $state,
  type AnnotationEntry,
  type AnnotationsOf,
  type entriesKey,
  type EntryOf,
  type UnscopedEntries,
  type IsAssociationKey,
  type IsColumnKey,
  type Refuse,
  type RefuseValue,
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
   * own conversions: a bigint as a string (JSON.stringify throws on a
   * bigint), everything else as is. Scalars only, by design: a temporal
   * column converts through its codec, a json column through its schema and
   * an array column element by element (`column`), so a value-shape walk
   * here would be a second, divergent conversion path.
   * Applied on the explicit call too, so an explicit `toJSON()` and the
   * protocol yield the same object. */
  export const value = (input: unknown): unknown =>
    typeof input === "bigint" ? input.toString() : input;

  /** One column's serialized value: the wire form through the column's
   * own codec (`Column.encode`), then by kind: a json column's canonical
   * text parsed back to its object form (the schema's encoded side, unknown
   * keys kept, as the json encode keeps them), an array column's elements
   * each through `value`, every other kind through
   * `value` (ISO text for a temporal column, the base's wire form for a
   * custom column, identity for a plain one). */
  export const column = (schema: Column.Any, input: unknown): unknown => {
    if (input === null || input === undefined) return input;
    const wire = Column.encode(schema, input);
    const { kind } = Column.info(schema);
    if (kind === "json") return JSON.parse(wire as string) as unknown;
    return kind === "array" ? (wire as readonly unknown[]).map(value) : value(wire);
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
    if (state !== undefined) {
      for (const [key, branch] of state.preloads)
        if (branch.dnf === "all") out[key] = branchValue(branch.value);
      // Every annotation, enumerable or not (annotations.md): the loaded
      // value, encoded back through the schema it decoded through.
      for (const [key, { value: loaded, entry }] of state.annotations)
        out[key] = column(entry.schema, loaded);
    }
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
   * `ids()` yields, so a serialized id is still an id), then the kind's
   * wire type when the decoded type is not already it (a Temporal, a
   * custom column's value) and bigint to string always, the tag riding
   * the result. An array column is an array of its element's serialized
   * type. A value with no kind is left as it is. */
  export type Value<V> = "json" extends Column.KindOf<V>
    ? (V extends null ? null : never) | Column.JsonSchemaOf<V>["Encoded"]
    : "array" extends Column.KindOf<V>
    ? (V extends null ? null : never) | readonly Value<Column.ElementOf<V>>[]
    : Column.Unkinded<V> extends infer U
      ? U extends null
        ? null
        : U extends bigint
          ? Tagged<string, V>
          : [Column.KindOf<V>] extends [never]
            ? U
            : U extends Wire<ScalarKindOf<V>>
              ? U
              : Tagged<Wire<ScalarKindOf<V>>, V>
      : never;
  type Tagged<T, V> = [Column.TagOf<V>] extends [never] ? T : T & Brand.Brand<Column.TagOf<V>>;
  /** A kind's JSON wire type: numbers for the number kinds (int64's
   * number form included; its bigint form is caught above), boolean,
   * else text. */
  type ScalarKindOf<V> = Extract<Column.KindOf<V>, Column.ScalarKind>;
  type Wire<K extends Column.ScalarKind> = K extends "int16" | "int32" | "float32" | "float64"
    ? number
    : K extends "int64"
      ? number | string
      : K extends "boolean"
        ? boolean
        : string;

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
          : // a polymorphic member with a scoped entry is unloaded whole
            RecordPart<IV> extends { readonly [entriesKey]: any }
            ? RecordPart<IV> extends UnscopedEntries
              ? true
              : false
            : true;

  /** A key survives when it is a loaded association or a column, by NAME
   * against the chain-carried key sets (Record_.IsColumnKey); a method, an
   * instance field, or a getter the walk never emits has no key. */
  type Key<Inst, K, IV> = IsAssociationKey<Inst, K> extends true
    ? Loaded<IV> extends true
      ? K
      : never
    : IsColumnKey<Inst, K> extends true
      ? K
      : never;

  /** A polymorphic member's record: each target with what its own entry
   * loads. */
  type OfTargets<T extends Class, IV> = T extends Class ? Record<InstanceType<T>, EntryOf<IV, T>> : never;

  /** A singular member serializes as the record, `| null` only when the
   * member is optional (writes.md §7: presence flows to toJSON). */
  type MaybeNull<Inst, K extends PropertyKey, V> = Association.IsRequired<V, Inst, K> extends true
    ? never
    : null;
  type Member<V, IV, Inst, K extends PropertyKey> = V extends {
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
      ? Record<InstanceType<T>, RecordPart<IV>> | MaybeNull<Inst, K, V>
      : V extends {
            readonly [Association.brand]: true;
            readonly kind: "polymorphicBelongsTo";
            readonly targets: readonly (() => infer T extends Class)[];
          }
        ? OfTargets<T, RecordPart<IV>> | MaybeNull<Inst, K, V>
        : Value<V>;

  /** What `record.toJSON()` returns for a record of `Inst` loaded with the
   * include tree `I`. (Shadows the global `Record` utility inside this
   * namespace; the runtime walk is the lowercase `record`.) */
  export type Record<Inst, I = {}> = {
    readonly [K in keyof Inst as Refuse<Inst, Key<Inst, K, BranchOf<I, K>>>]: RefuseValue<
      Inst,
      Member<Inst[K], BranchOf<I, K>, Inst, K>
    >;
  } & {
    readonly [K in keyof AnnotationsOf<I>]: AnnotationsOf<I>[K] extends AnnotationEntry<infer T>
      ? Value<T>
      : never;
  };
}

/** The serialized shape of a record (json.md grain 3). */
export type Serialized<Inst, I = {}> = Serialize.Record<Inst, I>;
export type SerializedValue<V> = Serialize.Value<V>;

export default Serialize;
