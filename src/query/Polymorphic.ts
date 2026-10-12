import Json from "./Json.js";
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
    // json: canonical text from the ORM's own writes and the configured
    // driver; a parsed object from a hand-seeded row still reads.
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

  /** The stored value referencing (type, id) under a SINGLE-COLUMN layout,
   * in WIRE form: delimited text, or canonical json text (the json column
   * rule, json.md), which is what an `as` has-side matches against. */
  export const refValue = (
    ref: Extract<Query.PolymorphicRef, { column: string }>,
    type: string,
    id: unknown,
  ): unknown =>
    ref.layout === "delimited"
      ? `${type}${ref.delimiter}${String(id)}`
      : // JSON holds no bigint: a bigint id is written as its decimal string,
        // and `convertId` restores it through the target's id kind.
        Json.canonical({ type, id: typeof id === "bigint" ? id.toString() : id });

  /** Restores a single-column ref's id to the target's native id type:
   * delimited text, or the json string a bigint id was written as. */
  export const convertId = (
    idKind: "number" | "bigint" | "string",
    id: unknown,
  ): unknown =>
    idKind === "number" ? Number(id) : idKind === "bigint" ? bigintId(id) : String(id);

  /** A bigint id from its decimal string (what the json layout writes) or
   * a safe integer. A JSON number beyond 2^53 has already lost precision
   * in JSON.parse, and anything else is not an id: refused by name. */
  const bigintId = (id: unknown): bigint => {
    if (typeof id === "bigint") return id;
    const refuse = () => {
      throw new Error(
        `Polymorphic reference id ${JSON.stringify(id)} cannot be read as a bigint; ` +
          `write a bigint id as its decimal string.`,
      );
    };
    if (typeof id === "number" && !Number.isSafeInteger(id)) return refuse();
    try {
      return BigInt(id as string | number);
    } catch {
      return refuse();
    }
  };

  /** A grouping key under which equal refs collide: delimited text as is;
   * json by the canonical text of the ref it reads (`read`, so stored text
   * in any spacing or key order, a hand-seeded object, and corruption all
   * get the same treatment the lazy path gives them: a malformed ref is
   * refused by name). An absent ref keys as json null, which no owner's
   * key ever equals. */
  export const key = (
    ref: Extract<Query.PolymorphicRef, { column: string }>,
    value: unknown,
  ): string => {
    if (ref.layout === "delimited") return String(value);
    const parsed = read(ref, { [ref.column]: value });
    return Json.canonical(parsed === null ? null : { type: parsed.type, id: parsed.id });
  };
}

export default Polymorphic;
