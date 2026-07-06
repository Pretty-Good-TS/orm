import type Query from "./Query.js";

// Reading and constructing polymorphic references across the three storage
// layouts (see Query.PolymorphicRef). Shared by the model layer and adapters
// so every consumer of the IR parses refs identically.
namespace Polymorphic {
  export type Parsed = {
    readonly type: string;
    /** Raw id as stored: native for columns/json, TEXT for delimited (use
     * `convertId` with the matched target's `idKind` before comparing). */
    readonly id: unknown;
  };

  const malformed = (ref: Query.PolymorphicRef, value: unknown): never => {
    throw new Error(
      `Malformed polymorphic reference ${JSON.stringify(value)} in column ` +
        `"${ref.layout === "columns" ? ref.typeColumn : ref.column}" ` +
        `(${ref.layout} layout).`,
    );
  };

  /** Reads a row's polymorphic reference; null when absent (either half of
   * the pair, or the single column). Malformed values throw — a ref that
   * exists but cannot name a target is data corruption, not absence. */
  export const read = (
    ref: Query.PolymorphicRef,
    row: { readonly [column: string]: unknown },
  ): Parsed | null => {
    if (ref.layout === "columns") {
      const type = row[ref.typeColumn];
      const id = row[ref.idColumn];
      if (type === null || type === undefined || id === null || id === undefined)
        return null;
      return { type: String(type), id };
    }
    const value = row[ref.column];
    if (value === null || value === undefined) return null;
    if (ref.layout === "delimited") {
      if (typeof value !== "string") return malformed(ref, value);
      // Split on the FIRST delimiter: type values are model names (never
      // contain it); ids may.
      const at = value.indexOf(ref.delimiter);
      if (at <= 0 || at === value.length - ref.delimiter.length)
        return malformed(ref, value);
      return {
        type: value.slice(0, at),
        id: value.slice(at + ref.delimiter.length),
      };
    }
    // json — drivers return parsed objects for jsonb, text for plain json.
    const parsed =
      typeof value === "string"
        ? (() => {
            try {
              return JSON.parse(value) as unknown;
            } catch {
              return malformed(ref, value);
            }
          })()
        : value;
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      typeof (parsed as { type?: unknown }).type !== "string" ||
      (parsed as { id?: unknown }).id === null ||
      (parsed as { id?: unknown }).id === undefined
    )
      return malformed(ref, value);
    return {
      type: (parsed as { type: string }).type,
      id: (parsed as { id: unknown }).id,
    };
  };

  /** The stored value referencing (type, id) under a SINGLE-COLUMN layout —
   * what an `as` has-side matches against. */
  export const refValue = (
    ref: Extract<Query.PolymorphicRef, { column: string }>,
    type: string,
    id: unknown,
  ): unknown =>
    ref.layout === "delimited" ? `${type}${ref.delimiter}${String(id)}` : { type, id };

  /** Restores a delimited ref's text id to the target's native id type. */
  export const convertId = (
    idKind: "number" | "string",
    id: unknown,
  ): unknown => (idKind === "number" ? Number(id) : String(id));

  // Canonical string form for map keys: JSON layouts compare semantically
  // (key order canonicalizes, like jsonb), so grouping keys must too.
  const canonical = (value: unknown): unknown =>
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value as object)
            .sort()
            .map((k) => [k, canonical((value as { [k: string]: unknown })[k])]),
        )
      : Array.isArray(value)
        ? value.map(canonical)
        : value;

  /** A grouping key under which equal refs collide regardless of layout:
   * delimited strings pass through; JSON objects key by sorted-key JSON. */
  export const key = (value: unknown): string =>
    typeof value === "string" ? value : JSON.stringify(canonical(value));
}

export default Polymorphic;
