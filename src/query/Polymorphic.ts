import Failure from "./Failure.js";
import Json from "./Json.js";
import type Query from "./Query.js";

// Reading and constructing polymorphic references across the three storage
// layouts (see Query.PolymorphicRef). Shared by the model layer and adapters
// so every consumer of the IR parses refs identically.
namespace Polymorphic {
  export type Parsed = {
    readonly type: string;
    /** Raw id as stored: native for columns/json, TEXT for delimited (use
     * `targetId` with the matched target's `idKind` before comparing). */
    readonly id: unknown;
  };

  const malformed = (ref: Query.PolymorphicRef, value: unknown): never => {
    throw new Failure.DecodeFailed.MalformedPolymorphicRef({
      column: ref.layout === "columns" ? ref.typeColumn : ref.column,
      layout: ref.layout,
      value,
    });
  };

  /** Reads a row's polymorphic reference; null when absent (either half of
   * the pair, or the single column). A malformed value throws
   * `Failure.DecodeFailed.MalformedPolymorphicRef`: a ref that exists but cannot name a
   * target is data corruption, not absence, and the caller that knows the
   * row's model wraps it into `DecodeFailed` (`Failure.decoding` does). */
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
      // Split on the FIRST delimiter: type values are model names, which
      // never contain it (reflection refuses a target whose name does,
      // Reflect_ checkDelimitedNames); ids may.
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
   * rule, json.md), which is what a has side riding a polymorphic inverse matches against. */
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

  export type IdKind = "number" | "bigint" | "string";

  /** Integer text, the grammar the Int64 codecs accept (a driver's int8
   * strings): the one text form a number or bigint id may take in a ref. */
  const integerText = /^-?\d+$/;

  /** The id a parsed reference names, as the matched target's id column
   * holds it, by layout and id kind. The columns layout stores the id in a
   * native column, so it is taken as is. The delimited layout stores the
   * whole ref as text, so a number or bigint id is parsed from integer
   * text (the one text parse). The json layout is written with the native
   * type (a bigint as its decimal string, since JSON has none), so the
   * native type is required: a string where a number belongs, a number
   * where a string belongs, a fraction, or an integer already rounded by
   * JSON.parse is a reference the ORM never wrote, refused as
   * `Failure.DecodeFailed.UnreadablePolymorphicId`. The caller that knows
   * the row's model wraps it into `DecodeFailed`. `idKind` is absent under
   * the columns layout (never read there) and required otherwise. */
  export const targetId = (
    ref: Query.PolymorphicRef,
    parsed: Parsed,
    idKind: IdKind | undefined,
  ): unknown => {
    const id = parsed.id;
    if (ref.layout === "columns") return id;
    if (idKind === undefined)
      throw new Error(
        `A ${ref.layout} polymorphic reference needs the target's idKind to restore its id; ` +
          `the include node carries none (core always emits it for single-column layouts).`,
      );
    const refuse = (): never => {
      throw new Failure.DecodeFailed.UnreadablePolymorphicId({ idKind, layout: ref.layout, id });
    };
    if (idKind === "string") return typeof id === "string" ? id : refuse();
    if (ref.layout === "delimited") {
      if (typeof id !== "string" || !integerText.test(id)) return refuse();
      return idKind === "bigint" ? BigInt(id) : Number(id);
    }
    // json
    if (idKind === "number") return typeof id === "number" && Number.isInteger(id) ? id : refuse();
    if (typeof id === "bigint") return id;
    if (typeof id === "string") return integerText.test(id) ? BigInt(id) : refuse();
    return typeof id === "number" && Number.isSafeInteger(id) ? BigInt(id) : refuse();
  };

  /** A grouping key under which equal refs collide: delimited text as is;
   * json by the canonical text of the ref it reads (`read`, so stored text
   * in any spacing or key order, a hand-seeded object, and corruption all
   * get the same treatment the lazy path gives them: a malformed ref is
   * refused by name). An absent ref keys as json null, which no owner's
   * key ever equals. */
  /** `key`, or undefined for a stored value that is not a reference: the
   * has side batches by `ref IN (owner refs)`, which is false for such a
   * row in SQL, so a client-side walk skips it the same way (the row's own
   * reads surface it by name). */
  export const tryKey = (
    ref: Extract<Query.PolymorphicRef, { column: string }>,
    value: unknown,
  ): string | undefined => {
    try {
      return key(ref, value);
    } catch (error) {
      if (error instanceof Failure.DecodeFailed.MalformedPolymorphicRef) return undefined;
      throw error;
    }
  };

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
