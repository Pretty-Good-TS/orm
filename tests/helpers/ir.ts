/** The IR's WIRE view, for pins: a JSON round trip sheds the symbol-keyed
 * scope annex (`Query.scope`) on the groups scope calls emit — exactly what
 * JSON.stringify sheds on a real wire hop. Pins that care about the annex
 * itself read `condition[Query.scope]` directly instead. */
export const json = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** The condition a boolean derivation over one own column is, as JSON. */
export const predicate = (name: string, column: string, args: object) => ({
  predicate: { derived: { of: { column }, name, args, kind: "boolean" } },
});
