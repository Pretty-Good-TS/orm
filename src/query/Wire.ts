// The wire-form contract (docs/designing/custom-columns.md, principle 4):
// a row, a condition value, a group key, and an update change are JSON
// values. Anything else at those positions is a value that never went
// through its column's codec at the door, and it is refused by name so a
// stray instance is never JSON.stringified into something the database
// silently mismatches (a class instance stringifies to its own fields and
// a text comparison returns zero rows with no error anywhere).
namespace Wire {
  /** Whether a value is a JSON value: null, a string, a number, a boolean,
   * a bigint (an int64 parameter), an array of JSON values, or a plain
   * object of them. A class instance, a Date, a Temporal value, a
   * function, a symbol, and undefined are not. */
  export const isJson = (value: unknown): boolean => offender(value) === none;

  /** Refuses a value that is not JSON, naming the first offending leaf
   * (so an instance inside an `in` list or under a key is the one named)
   * and the position. The message says "unencoded": the cure is always
   * the column's codec at the door. */
  export const assert = (value: unknown, position: string): void => {
    const found = offender(value);
    if (found === none) return;
    throw new Error(
      `${position}: ${describe(found)} reached the wire unencoded. Wire ` +
        `values are JSON; encode through the column at the door (Column.encode).`,
    );
  };

  // A sentinel distinct from every value, including undefined, which is
  // itself an offender.
  const none = Symbol("Wire.none");

  /** The first non-JSON leaf in a value, or `none`. */
  const offender = (value: unknown): unknown => {
    if (value === null) return none;
    switch (typeof value) {
      case "string":
      case "number":
      case "boolean":
      case "bigint":
        return none;
      case "object":
        break;
      default:
        return value;
    }
    if (Array.isArray(value)) {
      for (const element of value) {
        const found = offender(element);
        if (found !== none) return found;
      }
      return none;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) return value;
    for (const member of Object.values(value as object)) {
      const found = offender(member);
      if (found !== none) return found;
    }
    return none;
  };

  const describe = (value: unknown): string => {
    if (value === undefined) return "undefined";
    if (typeof value === "function") return "a function";
    if (typeof value === "symbol") return "a symbol";
    const name = (value as { constructor?: { name?: string } }).constructor?.name;
    return name ? `${/^[AEIOU]/.test(name) ? "an" : "a"} ${name} instance` : "a non-JSON value";
  };
}

export default Wire;
