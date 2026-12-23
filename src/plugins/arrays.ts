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
  kinds: { readonly element: Column.ScalarKind | undefined },
  /** Which of two elements is first under the element column's order. */
  order: (a: unknown, b: unknown) => number,
) => unknown;

const plainOrder: Derived.Order = (column, a, b) =>
  Column.compare(column === undefined ? undefined : Column.info(column).kind, a, b) ?? 0;

const define = <Args>(
  signature: Derived.Signature,
  semantics: Semantics<Args>,
  traits: Pick<Derived.Definition<Args>, "calledOnNull"> = {},
): Derived.Carrier<Args> => ({
  [Derived.ref]: {
    ...signature,
    ...traits,
    evaluate: (value, args, output, input, order = plainOrder) => {
      // Null reaches only a definition that is called on it, to which a
      // NULL array is an empty one.
      const elements =
        value === null
          ? []
          : ArrayOperators.elementsOf(value, `The derivation "${signature.name}"`);
      const element = input === undefined ? undefined : Column.kindedOf(input)?.element;
      const column = (input === undefined ? undefined : Column.elementOf(input)) ?? output;
      return semantics(
        elements,
        args,
        (a, b) => Column.sameValue(element, a, b),
        output,
        { element },
        (a, b) => order(column, a, b),
      );
    },
  },
});

const isNull = (value: unknown): boolean => value === null || value === undefined;

/** The first of the non-null elements under their order, the last for a
 * `sign` of -1; null when there is none. */
const extreme =
  (sign: 1 | -1): Semantics<ArrayOperators.NoArgs> =>
  (elements, _args, _same, output, _kinds, order) => {
    const { kind } = Column.info(output);
    const values = elements
      .filter((value) => !isNull(value))
      .map((value) => Column.canonicalElement(kind, value));
    return values.length === 0
      ? null
      : values.reduce((a, b) => (sign * order(b, a) < 0 ? b : a));
  };

/** The sum of the non-null elements and their count: exact for integers of
 * any size, as Postgres adds them. */
const total = (elements: readonly unknown[], element: Column.ScalarKind | undefined) => {
  const values = elements
    .filter((value) => !isNull(value))
    .map((value) => Column.numberOf(element, value) ?? Number(value));
  const sum = values.every((value) => typeof value === "bigint" || Number.isSafeInteger(value))
    ? values.reduce((a: bigint, b) => a + BigInt(b), 0n)
    : values.reduce((a: number, b) => a + Number(b), 0);
  return { sum, count: values.length };
};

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

  /** The array with the list's elements at its end. A NULL array counts as
   * an empty one, as Postgres' `array_cat` and `array_append` have it. */
  export const concat = define<ArrayOperators.Elements>(
    ArrayOperators.concat,
    (elements, { list }) => [...elements, ...list],
    { calledOnNull: true },
  );

  /** The array without the elements equal to the value; for null, without
   * its null elements. */
  export const remove = define<ArrayOperators.Removed>(
    ArrayOperators.remove,
    (elements, { value }, same) =>
      elements.filter((element) =>
        isNull(value) || isNull(element) ? isNull(value) !== isNull(element) : !same(element, value),
      ),
  );

  /** The least element, null ones skipped; NULL when there is none. */
  export const min = define<ArrayOperators.NoArgs>(ArrayOperators.min, extreme(1));

  /** The greatest element, null ones skipped; NULL when there is none. */
  export const max = define<ArrayOperators.NoArgs>(ArrayOperators.max, extreme(-1));

  /** The sum of the elements, null ones skipped; NULL when there is none. */
  export const sum = define<ArrayOperators.NoArgs>(
    ArrayOperators.sum,
    (elements, _args, _same, _output, { element }) => {
      const { sum: value, count } = total(elements, element);
      if (count === 0) return null;
      return typeof value === "bigint" && Number.isSafeInteger(Number(value))
        ? Number(value)
        : typeof value === "bigint"
          ? value.toString()
          : value;
    },
  );

  /** The mean of the elements, null ones skipped; NULL when there is none. */
  export const avg = define<ArrayOperators.NoArgs>(
    ArrayOperators.avg,
    (elements, _args, _same, _output, { element }) => {
      const { sum: value, count } = total(elements, element);
      return count === 0 ? null : Number(value) / count;
    },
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
