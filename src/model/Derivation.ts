import Column from "./Column.js";
import Derived from "../query/Derived.js";
import { applyDerivation, type DerivedRef, type InputRef, type RootOf } from "./Relation.js";

/**
 * Derivation authoring, its own public namespace like `Condition`: a
 * derivation is a named, portable, unary function from one column kind to
 * another that the IR can name in any value position (derived-values.md).
 * `define` (not `custom`: a condition is custom because built-in conditions
 * exist beside it; every derivation is a definition) declares the
 * dialect-independent half; adapters bind the dialect-bound half through
 * `Plugin.derivations`. The defined value is APPLICABLE: `twice(r.amount,
 * { by: 2 })` is a derived ref over any ref whose kind is in `input`.
 */
namespace Derivation {
  declare const opaque: unique symbol;

  /** The value type the input columns share, brands kept: what the
   * application's ref parameter is constrained to, so a Float64 ref does
   * not satisfy an integer derivation at compile time (the kind brands);
   * the construction check covers refs the types cannot see. */
  export type InputValue<In> = In extends readonly (infer C)[]
    ? C extends Column.Any
      ? NonNullable<C["Type"]>
      : never
    : In extends Column.Any
      ? NonNullable<In["Type"]>
      : never;

  export type OutputValue<Out extends Column.Any> = NonNullable<Out["Type"]>;

  /** The application: a function from an input ref (and args) to a derived
   * ref rooted where the input is rooted. Args are optional when empty. */
  export type Apply<Args, In, Out extends Column.Any, Opaque extends boolean> =
    Record<string, never> extends Args
      ? <R extends InputRef<In>>(ref: R, args?: Args) => DerivedRef<OutputValue<Out>, RootOf<R>, Opaque>
      : <R extends InputRef<In>>(ref: R, args: Args) => DerivedRef<OutputValue<Out>, RootOf<R>, Opaque>;

  /** A definition whose output is applied: the carrier adapters bind
   * against and the function builders call. `Opaque` is true for a
   * definition without `evaluate`: the matcher cannot evaluate its nodes,
   * so conditions built over them are opaque (derived preload serving
   * degrades to a lazy query), statically through the ref's operators. */
  export type Defined<
    Args,
    In,
    Out extends Column.Any,
    Opaque extends boolean = false,
  > = Derived.Carrier<Args> &
    Apply<Args, In, Out, Opaque> & {
      readonly name: string;
      readonly input: readonly Column.Any[];
      readonly output: Out;
      readonly [opaque]?: Opaque;
    };

  /** A definition before its output: not applicable; `.output(column)`
   * makes it so, at the definition (`among`) or at the use (`at`). */
  export type Pending<Args, In, Opaque extends boolean = false> = Derived.Carrier<Args> & {
    readonly name: string;
    readonly input: readonly Column.Any[];
    readonly [opaque]?: Opaque;
    output<Out extends Column.Any>(column: Out): Defined<Args, In, Out, Opaque>;
  };

  const columnsOf = (
    input: Column.Any | readonly Column.Any[],
    name: string,
  ): readonly Column.Any[] => {
    const columns = Array.isArray(input) ? (input as readonly Column.Any[]) : [input as Column.Any];
    if (columns.length === 0) throw new Error(`Derivation "${name}" declares no input columns.`);
    return columns;
  };

  const kindsOf = (columns: readonly Column.Any[], name: string): Column.Kind[] =>
    columns.map((column) => {
      const kind = Column.info(column).kind;
      if (kind === undefined)
        throw new Error(
          `Derivation "${name}": an input column declares no column kind; use a ` +
            `Column constructor (Column.Int32, Column.String).`,
        );
      return kind;
    });

  /** The pending carrier over a definition object; `Derivation.among` and
   * `Json.at` are built from core's definitions through this, naming the
   * input columns the definition's kinds stand for. */
  export const pending = <Args, In, Opaque extends boolean = false>(
    definition: Derived.Definition<Args>,
    input: readonly Column.Any[] = definition.input.map(Column.ofKind),
  ): Pending<Args, In, Opaque> => ({
    name: definition.name,
    input,
    [Derived.ref]: definition,
    output: <Out extends Column.Any>(column: Out) =>
      applicable<Args, In, Out, Opaque>(definition, input, column),
  });

  const applicable = <Args, In, Out extends Column.Any, Opaque extends boolean>(
    definition: Derived.Definition<Args>,
    input: readonly Column.Any[],
    column: Out,
  ): Defined<Args, In, Out, Opaque> => {
    if (Column.info(column).kind === undefined)
      throw new Error(
        `Derivation "${definition.name}": the output column declares no column kind; ` +
          `use a Column constructor (Column.Int32, Column.String).`,
      );
    const apply = (ref: unknown, args: unknown = {}) =>
      applyDerivation(definition, column, ref, args, `applying "${definition.name}"`);
    // A function's own `name` is read-only; the wire name goes on by descriptor.
    Object.defineProperty(apply, "name", { value: definition.name, enumerable: true });
    return Object.assign(apply, {
      input,
      output: column,
      [Derived.ref]: definition,
    }) as unknown as Defined<Args, In, Out, Opaque>;
  };

  /**
   * Declare a derivation (derived-values.md "The definition contract"):
   *
   *     export const twice = Derivation.define("app.twice", [Column.Int32, Column.Int64])<{
   *       by: number;
   *     }>((value, { by }) => value * by).output(Column.Int64);
   *
   * Name and inputs, then arguments and behavior, then result. Three rules
   * the framework enforces: the builder refuses a node whose operand kind
   * is not in the inputs; `evaluate` never sees null and its `undefined`
   * is SQL UNKNOWN; values in and out are wire forms of the declared
   * kinds. `evaluate` is optional: without it the definition is opaque to
   * the matcher. The two calls are separate because an explicit `<Args>`
   * disables inference of everything else in the same call.
   */
  export function define<N extends string, const In extends Column.Any | readonly Column.Any[]>(
    name: N,
    input: In,
  ) {
    if (name === "")
      throw new Error(
        `Derivation.define needs a wire name, package-prefixed by ` +
          `convention, e.g. "app.twice".`,
      );
    const columns = columnsOf(input, name);
    const kinds = kindsOf(columns, name);
    function declare<Args extends object = Record<string, never>>(
      evaluate: Derived.Evaluator<Args, InputValue<In>>,
    ): Pending<Args, InputValue<In>>;
    function declare<Args extends object = Record<string, never>>(): Pending<
      Args,
      InputValue<In>,
      true
    >;
    function declare<Args extends object>(
      evaluate?: Derived.Evaluator<Args, InputValue<In>>,
    ): unknown {
      const definition: Derived.Definition<Args> = {
        name,
        input: kinds,
        ...(evaluate ? { evaluate: evaluate as Derived.Evaluator<Args> } : {}),
      };
      return pending(definition, columns);
    }
    return declare;
  }

  /** Core's declaration-order derivation, applicable: the position of a
   * value in a literal list, 0-based; a miss is UNKNOWN (SQL NULL, matching
   * `array_position`). The definition object lives in query/Derived.ts
   * (registered there as a built-in, by the module every consumer depends
   * on rather than by import order); this is its public carrier. The
   * kysely adapter binds it in its default plugin set, and
   * `Column.declarationOrder` is the builder surface that emits it. */
  export const among = pending<
    { readonly list: readonly (string | number | boolean)[] },
    | Column.Branded<string, "text">
    | Column.Branded<boolean, "boolean">
    | Column.Branded<number, "int16" | "int32" | "int64">
  >(Derived.among, [
    Column.String,
    Column.Boolean,
    Column.Int16,
    Column.Int32,
    Column.Int64.number,
  ]).output(
    Column.Int32,
  );

  /** Core's calendar truncation, applicable: the instant at which the
   * `unit` containing an instant begins in `timeZone`.
   *
   *     Derivation.startOf(r.someInstant, { unit: "day", timeZone: "America/Chicago" })
   *
   * A week starts on Monday. `timeZone` is required and is a named zone
   * (an IANA name, or "UTC"), and both arguments are checked when the node
   * is built. Use it to bucket rows by day, week or month in a zone, in
   * any position a derived value goes. The kysely adapter binds it on
   * Postgres only (`date_trunc` with a zone). The other dialects have no
   * portable equivalent and refuse a statement that carries it. */
  export const startOf = pending<
    { readonly unit: Derived.StartOfUnit; readonly timeZone: string },
    InputValue<typeof Column.Instant>
  >(Derived.startOf, [Column.Instant]).output(Column.Instant);
}

export { Derivation };
export default Derivation;
