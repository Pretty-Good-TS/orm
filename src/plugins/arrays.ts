import Column from "../model/Column.js";
import type Adapter from "../query/Adapter.js";
import ArrayOperators from "../query/ArrayOperators.js";
import Derived from "../query/Derived.js";

/** An operator's in-memory semantics over an array already read as its wire
 * form: a list of the element column's wire forms, null for a null element.
 * `same` is the element type's equality, never asked about a null. */
type Semantics<Args> = (
  elements: readonly unknown[],
  args: Args,
  same: (a: unknown, b: unknown) => boolean,
  output: Column.Any,
) => unknown;

const define = <Args>(
  signature: Derived.Signature,
  semantics: Semantics<Args>,
): Derived.Carrier<Args> => ({
  [Derived.ref]: {
    ...signature,
    evaluate: (value, args, output, input) => {
      // Array text is read through the column; it is still text here only
      // where the column is unknown.
      if (!Array.isArray(value))
        throw new Error(
          `The derivation "${signature.name}" read ${JSON.stringify(value)}, which is not an ` +
            `array. A row that holds Postgres array text is read through its column: give the ` +
            `matcher a \`columns\` hook that covers the table.`,
        );
      const kind = input === undefined ? undefined : Column.kindedOf(input)?.element;
      return semantics(value, args, (a, b) => Column.sameElement(kind, a, b), output);
    },
  },
});

const isNull = (value: unknown): boolean => value === null || value === undefined;

/**
 * The array operators' definitions: name, accepted kind and in-memory
 * semantics, equal to Postgres' (array-columns.md "Matcher semantics"). A
 * null element matches nothing, on either side. What the author of an
 * adapter that compiles SQL binds
 * (`SomeAdapter.Derivation.define(Arrays.has, ...)`); arguments are element
 * wire forms.
 */
export namespace Arrays {
  /** True when the array holds the element. */
  export const has = define<ArrayOperators.Element>(
    ArrayOperators.has,
    (elements, { value }, same) =>
      !isNull(value) && elements.some((element) => !isNull(element) && same(element, value)),
  );

  /** True when the array holds every element of the list, in any order and
   * whatever the counts: `[1]` contains `[1, 1]`, and any array `[]`. */
  export const contains = define<ArrayOperators.Elements>(
    ArrayOperators.contains,
    (elements, { list }, same) =>
      list.every(
        (needle) =>
          !isNull(needle) && elements.some((element) => !isNull(element) && same(element, needle)),
      ),
  );

  /** True when the list holds every element of the array; false when the
   * array has a null element. */
  export const containedBy = define<ArrayOperators.Elements>(
    ArrayOperators.containedBy,
    (elements, { list }, same) =>
      elements.every(
        (element) =>
          !isNull(element) && list.some((allowed) => !isNull(allowed) && same(element, allowed)),
      ),
  );

  /** True when the array and the list have an element in common. */
  export const overlaps = define<ArrayOperators.Elements>(
    ArrayOperators.overlaps,
    (elements, { list }, same) =>
      elements.some(
        (element) =>
          !isNull(element) && list.some((needle) => !isNull(needle) && same(element, needle)),
      ),
  );

  /** The number of elements, null ones included. */
  export const length = define<ArrayOperators.NoArgs>(
    ArrayOperators.length,
    (elements) => elements.length,
  );

  /** The element at a zero-based index, from the end for a negative one;
   * NULL out of range. Canonical, so a comparison of the result reads a
   * driver's temporal text as the value it is. */
  export const at = define<ArrayOperators.Index>(
    ArrayOperators.at,
    (elements, { index }, _same, output) =>
      Column.canonicalElement(Column.info(output).kind, elements.at(index)),
  );
}

/**
 * The array operators for an adapter that compiles nothing itself: an
 * in-memory one, or one that sends queries over HTTP and serves preloads
 * from records it has loaded. It carries no SQL and claims no capability.
 * The kysely adapter on Postgres mounts `postgresArrays()`, which carries
 * the same definitions.
 */
export const arrays = (): Adapter.Plugin => ({
  name: "orm.arrays",
  definitions: Object.values(Arrays),
});
