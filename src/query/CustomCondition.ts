/**
 * The shared machinery of CUSTOM conditions (`Condition.custom`) — the
 * dialect-independent half of a definition, referenced by the public
 * authoring surface (model/Condition.ts), the matcher (evaluation via
 * `matches`), and adapters (identity-first binding lookup). Internal: apps
 * and packages touch only `Condition.custom` and the adapters' mounting
 * surfaces.
 */
namespace CustomCondition {
  /** In-memory semantics of one custom condition, under the matcher's
   * three-valued contract (`undefined` = SQL UNKNOWN: the row is not
   * selected, and `not` keeps it unselected). `row` is the same row object
   * the matcher's operators read — DB column names (snake_case), decoded
   * values: the same side of the model ↔ schema seam the compilers live
   * on. */
  export type Evaluator<Args> = (
    row: { readonly [column: string]: unknown },
    args: Args,
  ) => boolean | undefined;

  declare const argsType: unique symbol;

  /** One definition — the IDENTITY unit: bindings and constructed
   * conditions reference this object, and the wire name only matters where
   * the object cannot travel (HTTP rehydration; evaluator overrides). The
   * phantom keeps `Args` invariant so binding sites infer the exact
   * authored type even when `matches` is absent. */
  export interface Definition<Args> {
    readonly name: string;
    readonly matches?: Evaluator<Args>;
    /** The arg keys that hold a DATABASE COLUMN NAME of the condition's
     * own table: what an adapter qualifies with the table or alias when
     * the condition is composed into a join (`filter`/`filterAs`). Every
     * other arg is opaque to the adapter. */
    readonly columns?: readonly string[];
    readonly [argsType]?: (args: Args) => Args;
  }

  /** The symbol a `Condition.Custom` constructor (and every condition it
   * constructs) carries its definition under. Symbol-keyed so
   * `JSON.stringify` never sees it — the enumerable IR stays plain JSON. */
  export const ref = Symbol("orm.condition.custom");

  /** Anything carrying a definition — what adapter binding surfaces accept
   * (structurally, so they need not import the public constructor type). */
  export type Carrier<Args> = { readonly [ref]: Definition<Args> };

  /** The definition an in-process value carries, if any. A condition
   * rehydrated from JSON carries none — adapters then fall back to the
   * wire name, and the matcher to configured overrides. */
  export const of = (value: object): Definition<any> | undefined =>
    (value as any)[ref];

  /** Core's own definitions by wire name, for a condition that crossed a
   * JSON boundary (no reference): what an adapter reads `columns` from
   * then. Third-party definitions are not registered; their conditions
   * resolve through the adapter's mounted bindings. */
  const registry = new Map<string, Definition<any>>();
  export const builtins: ReadonlyMap<string, Definition<any>> = registry;
  export const register = (definition: Definition<any>): void => {
    registry.set(definition.name, definition);
  };
}

export { CustomCondition };
export default CustomCondition;
