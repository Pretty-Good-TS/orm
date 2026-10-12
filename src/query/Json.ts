import { Schema } from "effect";
import Column from "../model/Column.js";
import type Condition from "../model/Condition.js";
import Derivation from "../model/Derivation.js";
import type { CustomWhereExpr } from "../model/Relation.js";
import CustomCondition from "./CustomCondition.js";
import Derived from "./Derived.js";
import JsonText from "./JsonText.js";

// The json vocabulary shared by the column (its wire encoder), the
// polymorphic json layout, and applications writing json outside the ORM:
// one canonical text form, so a byte-comparing dialect sees equal bytes for
// equal values (json.md "Equality by dialect"). The VALUE type is effect's
// own `Schema.Json`; this namespace adds no type of its own.
namespace Json {
  /** Canonical JSON text: keys sorted recursively, arrays in order, no
   * whitespace, after a refusal scan of anything `JSON.stringify` would
   * silently alter (JsonText.canonical). */
  export const canonical = JsonText.canonical;

  // ---- the predicates (json.md grain 2) ----

  /** The path derivation's public carrier, what an adapter binds against
   * (`KyselyAdapter.Derivation.define(Json.at, ...)`) and the plain door
   * for a freeform column: `Json.at.output(Column.Int32)(r.data, { path })`.
   * Pending (its output is named at the use); the typed-path sugar on a
   * json ref is the other route to the same node. The definition lives in
   * query/Derived.ts beside the built-in registry. Built on first access:
   * Derivation.ts reaches this module through Relation.ts, so a top-level
   * call would run before `Derivation` has evaluated when that module is
   * the entry. */
  export type At = Derivation.Pending<
    { readonly path: readonly (string | number)[] },
    Column.Branded<unknown, "json">
  >;
  export declare const at: At;
  let atCarrier: At | undefined;
  Object.defineProperty(Json, "at", {
    enumerable: true,
    get: (): At =>
      (atCarrier ??= Derivation.pending(Derived.at, [Column.Json(Schema.Json)])),
  });

  // ---- the custom conditions (json.md grain 2) ----
  // Built in the Condition.custom shape by hand: Condition.ts imports the
  // model layer, which imports this module, so the definitions live here
  // and the constructor is the same `{ custom, args, [ref] }` carrier.

  const parseStored = (value: unknown): unknown => {
    if (value === null || value === undefined) return undefined;
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return undefined;
    }
  };
  const isObject = (value: unknown): value is { readonly [key: string]: unknown } =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  const isPrimitive = (value: unknown): boolean => !Array.isArray(value) && !isObject(value);

  /** jsonb `@>`, quirk for quirk (json.md grain 2's table, verified
   * against PGlite): recursive subset for objects; every needle element
   * contained in some haystack element for arrays; a primitive needle
   * contained in a TOP-LEVEL array that holds it, nowhere deeper. */
  const containsValue = (haystack: unknown, needle: unknown, top: boolean): boolean => {
    if (Array.isArray(needle))
      return (
        Array.isArray(haystack) &&
        needle.every((element) =>
          haystack.some((candidate) => containsValue(candidate, element, false)),
        )
      );
    if (isObject(needle))
      return (
        isObject(haystack) &&
        Object.keys(needle).every(
          (key) => Object.hasOwn(haystack, key) && containsValue(haystack[key], needle[key], false),
        )
      );
    if (Array.isArray(haystack))
      return top && haystack.some((candidate) => isPrimitive(candidate) && candidate === needle);
    return isPrimitive(haystack) && haystack === needle;
  };

  // Both predicates name their column in `args.column`, so adapters
  // qualify it under joins; registered as built-ins for rehydrated IR.
  const customCondition = <Args extends { readonly column: string }>(
    name: string,
    matches: CustomCondition.Evaluator<Args>,
  ): Condition.Custom<Args> => {
    const definition: CustomCondition.Definition<Args> = { name, matches, columns: ["column"] };
    CustomCondition.register(definition);
    const construct = (args: Args) =>
      ({ custom: name, args, [CustomCondition.ref]: definition }) as unknown as CustomWhereExpr;
    return Object.assign(construct, { [CustomCondition.ref]: definition }) as Condition.Custom<Args>;
  };

  /** `orm.json.contains`, jsonb `@>`. Args: the DB column name and the
   * needle as canonical text (the json column's subset encoder). A null
   * column is UNKNOWN. The builder sugar is `r.col.contains(needle)`. */
  export const contains = customCondition<{ readonly column: string; readonly value: string }>(
    "orm.json.contains",
    (row, args) => {
      const haystack = parseStored(row[args.column]);
      return haystack === undefined ? undefined : containsValue(haystack, needleOf(args), true);
    },
  );

  // The needle is one constant per condition and `matches` runs per row, so
  // its parse is kept on the args object the condition carries.
  const needles = new WeakMap<object, unknown>();
  const needleOf = (args: { readonly value: string }): unknown => {
    if (needles.has(args)) return needles.get(args);
    const parsed = JSON.parse(args.value) as unknown;
    needles.set(args, parsed);
    return parsed;
  };

  /** `orm.json.has`, jsonb `?`: the key is a top-level object key, a
   * string element of an array, or the string scalar itself. A null
   * column is UNKNOWN. The builder sugar is `r.col.has(key)`. */
  export const has = customCondition<{ readonly column: string; readonly key: string }>(
    "orm.json.has",
    (row, { column, key }) => {
      const value = parseStored(row[column]);
      if (value === undefined) return undefined;
      if (isObject(value)) return Object.hasOwn(value, key);
      if (Array.isArray(value)) return value.includes(key);
      return value === key;
    },
  );
}

export default Json;
