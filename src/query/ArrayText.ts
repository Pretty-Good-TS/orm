/**
 * Postgres array text (`{a,"b c",NULL}`), read and written: what a driver
 * hands back for an array type it does not parse, and what the kysely
 * adapter binds an array parameter as (array-columns.md "Wire form, codec,
 * driver, binding"). One dimension with lower bound 1, the only shape
 * `Column.Array` declares; anything else is refused by name. The public
 * door is `Column.Array.parse` / `Column.Array.format`.
 */
namespace ArrayText {
  // Postgres' array_in drops these around an unquoted element.
  const isSpace = (c: string | undefined): boolean =>
    c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\v" || c === "\f";

  /** The element texts, null for an unquoted `NULL` (any case). A quoted
   * `"NULL"` is the text. Throws on text that is not a one-dimensional
   * array literal. */
  export const parse = (text: string): readonly (string | null)[] => {
    const fail = (why: string): never => {
      throw new Error(`malformed array text ${JSON.stringify(text)}: ${why}`);
    };
    let at = 0;
    const skip = (): void => {
      while (isSpace(text[at])) at++;
    };
    skip();
    if (text[at] === "[")
      fail(
        "it states its bounds; only an array whose lower bound is 1 is supported",
      );
    if (text[at] !== "{") fail("it does not start with {");
    at++;
    const out: (string | null)[] = [];
    skip();
    if (text[at] === "}") at++;
    else
      for (;;) {
        skip();
        if (text[at] === "{") fail("it is nested; only one-dimensional arrays are supported");
        out.push(text[at] === '"' ? quoted() : bare());
        skip();
        const separator = text[at++];
        if (separator === "}") break;
        if (separator !== ",") fail(`expected , or } at position ${at - 1}`);
      }
    skip();
    if (at !== text.length) fail(`unexpected text after the closing }`);
    return out;

    function quoted(): string {
      let element = "";
      for (at++; text[at] !== '"'; at++) {
        if (text[at] === "\\") at++;
        if (at >= text.length) fail("a quoted element is not closed");
        element += text[at];
      }
      at++;
      return element;
    }

    function bare(): string | null {
      let element = "";
      // Length up to the last character that is not dropped whitespace; an
      // escaped space is kept.
      let kept = 0;
      let escaped = false;
      for (; at < text.length && text[at] !== "," && text[at] !== "}"; at++) {
        const c = text[at]!;
        if (c === "{" || c === '"') fail(`unexpected ${c} inside an element`);
        if (c === "\\") {
          escaped = true;
          at++;
          if (at >= text.length) fail("it ends inside an escape");
          element += text[at];
          kept = element.length;
          continue;
        }
        element += c;
        if (!isSpace(c)) kept = element.length;
      }
      if (at >= text.length) fail("it is not closed");
      const value = element.slice(0, kept);
      if (value === "") fail("an element is empty; an empty string is written \"\"");
      return !escaped && value.toLowerCase() === "null" ? null : value;
    }
  };

  /** Array literal text over element wire forms: every element
   * double-quoted with `"` and `\` escaped, so no text can read as NULL, a
   * brace or a separator; a null element is an unquoted `NULL`. An element
   * that is itself an array or an object has no such form and is refused. */
  export const format = (elements: readonly unknown[]): string =>
    `{${elements
      .map((element, index) => {
        if (element === null || element === undefined) return "NULL";
        if (typeof element === "object")
          throw new Error(
            `Column.Array.format: element ${index} is an ${Array.isArray(element) ? "array" : "object"}; ` +
              `every element is a scalar's wire form or null.`,
          );
        return `"${String(element).replace(/["\\]/g, "\\$&")}"`;
      })
      .join(",")}}`;
}

export { ArrayText };
export default ArrayText;
