import type Derived from "./Derived.js";

/**
 * The array operators as core knows them: the wire name, the accepted kind
 * and the argument shape of each, which is all a ref method needs to build
 * a node (array-columns.md "How a core method builds a node for a
 * definition it does not have"). The definitions, with their in-memory
 * semantics, are the plugin's (`Arrays` in
 * `@pretty-good/orm/plugins/arrays`); an executor finds them by wire name.
 * Element arguments are wire forms, encoded through the element column when
 * the node is built.
 */
namespace ArrayOperators {
  export type Element = { readonly value: unknown };
  export type Elements = { readonly list: readonly unknown[] };
  export type Index = { readonly index: number };
  export type Removed = { readonly value: unknown };
  export type NoArgs = Record<string, never>;

  /** The key an array ref holds its containment tests under as derived
   * booleans: what `Column.Array.has(ref, ...)` returns, where the ref's own
   * `has(...)` returns a filter. */
  export const tests: unique symbol = Symbol("orm.array.tests");

  /** An array read as its wire form, for `what`; array text is read through
   * its column, so it is still text only where the column is unknown. */
  export const elementsOf = (value: unknown, what: string): readonly unknown[] => {
    if (Array.isArray(value)) return value;
    throw new Error(
      `${what} read ${JSON.stringify(value)}, which is not an array. A row that holds Postgres ` +
        `array text is read through its column: give the matcher a \`columns\` hook that ` +
        `covers the table.`,
    );
  };

  const signature = (name: string): Derived.Signature => ({
    name: `orm.array.${name}`,
    input: ["array"],
  });

  /** The array holds the element. */
  export const has = signature("has");
  /** The array holds every element of the list. */
  export const contains = signature("contains");
  /** The array holds nothing outside the list. */
  export const containedBy = signature("containedBy");
  /** The array holds at least one element of the list. */
  export const overlaps = signature("overlaps");
  /** The number of elements, null ones included. */
  export const length = signature("length");
  /** The element at a zero-based index, from the end for a negative one. */
  export const at = signature("at");
  /** The array with the list's elements added at its end. */
  export const concat = signature("concat");
  /** The array without the elements that are not distinct from the value. */
  export const remove = signature("remove");
  /** The folds of the elements that are not null. */
  export const min = signature("min");
  export const max = signature("max");
  export const sum = signature("sum");
  export const avg = signature("avg");
}

export { ArrayOperators };
export default ArrayOperators;
