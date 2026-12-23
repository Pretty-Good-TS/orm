import { Arrays } from "../plugins/arrays.js";
import Adapter from "../query/Adapter.js";
import ArrayText from "../query/ArrayText.js";
import type { NativeExpression, NativePredicate } from "./kysely.js";

/** The name an array's elements are selected under, as the one column
 * `value`. The element's own column is always written qualified with it, so
 * a column of the row called `value` is not mistaken for it. */
export const ELEMENTS = "$e";

/** The largest `int4`, the type of a Postgres subscript. */
const MAX_SUBSCRIPT = 2 ** 31 - 1;

/** Zero-based to Postgres' one-based; a node that crossed a JSON boundary
 * was never checked. Held within `int4`: no array has an element that far
 * out, so the nearest subscript is NULL as well. */
const subscript = (index: unknown): number => {
  if (typeof index !== "number" || !Number.isSafeInteger(index))
    throw new Adapter.Refusal(
      `KyselyAdapter: orm.array.at takes a whole number, got ${JSON.stringify(index)}.`,
    );
  return Math.max(-MAX_SUBSCRIPT, Math.min(MAX_SUBSCRIPT, index + 1));
};

/**
 * The array operators on Postgres (array-columns.md "Postgres SQL"): the
 * definitions of `@pretty-good/orm/plugins/arrays` with their SQL, and the
 * `arrayColumns` capability. The kysely adapter mounts it by default when
 * its dialect is `postgres`.
 *
 * Element arguments bind as array text, so Postgres infers their type from
 * the column and enum arrays work. `has` is `@>` with one element rather
 * than `= ANY`: it is false, not NULL, over an array with a null element
 * that does not hold the needle, and a GIN index on the column serves it.
 */
export const postgresArrays = (): Adapter.Plugin<
  NativePredicate<any, any>,
  NativeExpression<any, any>
> => {
  const { define } = Adapter.Derivations.binder<NativeExpression<any, any>>();
  const fold =
    (verb: "min" | "max" | "sum" | "avg", cast = "") =>
    (of: NativeExpression<any, any>): NativeExpression<any, any> =>
    (eb, sql) =>
      sql`(select ${sql.raw(verb)}(${sql.id(ELEMENTS, "value")})${sql.raw(cast)} from unnest(${of(
        eb,
        sql,
      )}) as ${sql.id(ELEMENTS)}(${sql.id("value")}))`;
  return {
    name: "orm.arrays",
    capabilities: { arrayColumns: true },
    derivations: [
      define(Arrays.has, ({ value }) => (of) => (eb, sql) =>
        sql`(${of(eb, sql)} @> ${ArrayText.format([value])})`),
      define(Arrays.contains, ({ list }) => (of) => (eb, sql) =>
        sql`(${of(eb, sql)} @> ${ArrayText.format(list)})`),
      define(Arrays.containedBy, ({ list }) => (of) => (eb, sql) =>
        sql`(${of(eb, sql)} <@ ${ArrayText.format(list)})`),
      define(Arrays.overlaps, ({ list }) => (of) => (eb, sql) =>
        sql`(${of(eb, sql)} && ${ArrayText.format(list)})`),
      define(Arrays.length, () => (of) => (eb, sql) => sql`cardinality(${of(eb, sql)})`),
      define(Arrays.at, ({ index }) => {
        // Written into the text rather than bound: SELECT DISTINCT and GROUP
        // BY match an expression repeated in ORDER BY only by its text.
        const from = subscript(index);
        return (of) => (eb, sql) =>
          index >= 0
            ? sql`(${of(eb, sql)})[${sql.lit(from)}]`
            : sql`(${of(eb, sql)})[cardinality(${of(eb, sql)}) + ${sql.lit(from)}]`;
      }),
      define(Arrays.concat, ({ list }) => (of) => (eb, sql) =>
        sql`array_cat(${of(eb, sql)}, ${ArrayText.format(list)})`),
      define(Arrays.remove, ({ value }) => (of) => (eb, sql) =>
        sql`array_remove(${of(eb, sql)}, ${value})`),
      define(Arrays.min, () => fold("min")),
      define(Arrays.max, () => fold("max")),
      define(Arrays.sum, (_args, kind) =>
        fold("sum", kind === "int64" ? "::bigint" : "::double precision")),
      define(Arrays.avg, () => fold("avg", "::double precision")),
    ],
  };
};
