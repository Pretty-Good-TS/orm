import TemporalValues from "./Temporal.js";

/**
 * Canonical JSON text, the leaf half of the json vocabulary: what the json
 * column's encoder (model/Column.ts) and the polymorphic json layout need,
 * with no dependency on the model layer. `Json.canonical` re-exports it;
 * the predicates and the `at` carrier live in Json.ts, which reaches the
 * model layer (Derivation) and so cannot be imported by Column.ts.
 */
namespace JsonText {
  const pathAt = (path: string | undefined, key: string | number): string =>
    typeof key === "number"
      ? `${path ?? ""}[${key}]`
      : path === undefined
        ? key
        : `${path}.${key}`;

  const refuse = (path: string | undefined, what: string): never => {
    throw new Error(`${path ?? "value"}: ${what} is not JSON`);
  };

  /** The refusal scan: anything `JSON.stringify` would silently alter or
   * reject. Runs on the authored value, before stringify, so the path it
   * names is the author's. A Temporal value is refused: json holds JSON,
   * and a Temporal that reaches the scan means no codec encoded it. */
  const check = (value: unknown, path: string | undefined): void => {
    if (value === null) return;
    switch (typeof value) {
      case "string":
      case "boolean":
        return;
      case "number":
        if (Number.isNaN(value)) refuse(path, "NaN");
        if (!Number.isFinite(value)) refuse(path, `${value}`);
        return;
      case "undefined":
        return refuse(path, "undefined");
      case "bigint":
        return refuse(path, "bigint");
      case "function":
        return refuse(path, "a function");
      case "symbol":
        return refuse(path, "a symbol");
    }
    if (TemporalValues.is(value)) {
      throw new Error(
        `${path ?? "value"}: Temporal values are not JSON; store ISO text explicitly`,
      );
    }
    if (value instanceof Date) refuse(path, "a Date");
    if (Array.isArray(value)) {
      value.forEach((element, index) => check(element, pathAt(path, index)));
      return;
    }
    if (typeof (value as { toJSON?: unknown }).toJSON === "function")
      refuse(path, "a value with its own toJSON");
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) refuse(path, "a class instance");
    const members = value as { readonly [key: string]: unknown };
    for (const key of Object.keys(members)) check(members[key], pathAt(path, key));
  };

  // The replacer sees each value AFTER its own toJSON ran, so sorting a
  // plain object's keys is safe.
  const sorted = (_key: string, value: unknown): unknown =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value as object)
            .sort()
            .map((key) => [key, (value as { [k: string]: unknown })[key]]),
        )
      : value;

  /** Canonical JSON text: keys sorted recursively, arrays in order, no
   * whitespace, after the refusal scan above. `path` names the root in
   * refusals. */
  export const canonical = (value: unknown, options?: { readonly path?: string }): string => {
    check(value, options?.path);
    return JSON.stringify(value, sorted);
  };
}

export { JsonText };
export default JsonText;
