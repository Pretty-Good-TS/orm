import Column from "../model/Column.js";
import type Query from "./Query.js";
import type Polymorphic from "./Polymorphic.js";
import Decimal from "./Decimal.js";

/**
 * The shared machinery of DERIVATIONS (`Derivation.define`), the
 * dialect-independent half: what the public authoring surface
 * (model/Derivation.ts), the matcher (evaluation), the builders (node
 * construction with the input-kind check), and adapters (identity-first
 * binding lookup) reference. Internal: apps and packages touch only
 * `Derivation.define` and the adapters' mounting surfaces.
 */
namespace Derived {
  /** In-memory semantics of one derivation, under the wire-form contract:
   * `value` is the wire form of one of the declared input kinds (json
   * text, ISO text, a number), `output` the column the node yields (what
   * the result must be the wire form of; `at`'s cast reads its kind), the
   * result is that wire form. Never called with null (the framework
   * returns null first) unless the definition is `calledOnNull`; returning
   * `undefined` means SQL UNKNOWN, carried
   * as null. `input` is the column the value was read from, for a
   * derivation whose result depends on more than its input's kind (an
   * array's element); undefined when it is not known: the node crossed a
   * JSON boundary and the matcher has no `columns` hook. `order` is the
   * matcher's comparison of two non-null values of a kind, which it always
   * passes; a direct caller may leave it out. */
  export type Evaluator<Args, In = unknown> = (
    value: In,
    args: Args,
    output: Column.Any,
    input: Column.Any | undefined,
    order?: Order,
  ) => unknown;
  export type Order = (kind: Column.Kind | undefined, a: unknown, b: unknown) => number;

  /** What a builder must know to build a node: the wire name and the
   * accepted kinds. Core holds only this for an operator whose definition
   * arrives with a plugin (`Adapter.Plugin.definitions`, or a binding's
   * own definition); executors then find the definition by wire name. */
  export type Signature = {
    readonly name: string;
    /** The kinds this derivation accepts; the builder refuses a node whose
     * operand yields anything else. */
    readonly input: readonly Column.Kind[];
  };

  declare const argsType: unique symbol;

  /** One definition, the identity unit bindings and built nodes reference.
   * The phantom keeps `Args` invariant so binding sites infer the exact
   * authored type even when `evaluate` is absent. */
  export interface Definition<Args> extends Signature {
    readonly evaluate?: Evaluator<Args>;
    /** Refuses arguments no executor could run, when a node is built
     * (`node` below), by throwing an error that starts with `what`. Core's
     * own definitions only: `Derivation.define` does not offer it. */
    readonly check?: (args: Args, what: string) => void;
    /** Evaluated on a NULL input too, with `null` as the value (Postgres'
     * "called on null input"), where every other derivation of NULL is
     * NULL. Not offered by `Derivation.define`. */
    readonly calledOnNull?: true;
    /** The result is the first or last of several values under their order,
     * so of texts only the database's collation has it: a matcher without
     * `compareText` reports such a node unsupported. Not offered by
     * `Derivation.define`. */
    readonly picksByOrder?: true;
    readonly [argsType]?: (args: Args) => Args;
  }

  /** The symbol a built node (`node.derived`) and a `Derivation.Defined`
   * value carry their definition under. Symbol-keyed so JSON.stringify
   * never sees it: the enumerable IR stays plain JSON. */
  export const ref = Symbol("orm.derived");

  /** What an evaluation takes from a definition. */
  export type Evaluable = Pick<Definition<any>, "calledOnNull" | "picksByOrder"> & {
    readonly evaluate: Evaluator<any>;
  };

  export type Carrier<Args> = { readonly [ref]: Definition<Args> };

  export const of = (value: object): Definition<any> | undefined =>
    (value as any)[ref];

  /** The output column annex on a built node, beside `ref`: the column the
   * author named (`.output`, or at the use), what the application encodes
   * comparison values through and every decoding position decodes
   * through. In process only; the wire carries `kind`. */
  export const output = Symbol("orm.derived.output");
  export const outputOf = (node: object): Column.Any | undefined => (node as any)[output];

  /** The input column annex, beside `output`: the column the operand was
   * read from, as the builder's ref knew it. An evaluator reads its input
   * through it wherever rows are read with no `columns` hook (the
   * client-side plugins over a database adapter). In process only. */
  const inputColumn = Symbol("orm.derived.input");

  /** Core's own derivations by wire name, so a node that crossed a JSON
   * boundary (no reference) still evaluates with no configuration. Third
   * party names resolve through the matcher's `derivations` override
   * table or report unsupported. */
  const registry = new Map<string, Definition<any>>();
  export const builtins: ReadonlyMap<string, Definition<any>> = registry;
  export const register = (definition: Definition<any>): void => {
    registry.set(definition.name, definition);
  };

  /** Core's declaration-order derivation: the position of a value in a
   * literal list, 0-based; a miss is UNKNOWN (SQL NULL, matching
   * `array_position`). Defined HERE, beside the registry, so the built-in
   * table is populated by the module every consumer already depends on
   * and never by import order; `Derivation.among` is its public carrier. */
  export const among: Definition<{
    readonly list: readonly (string | number | boolean)[];
  }> = {
    name: "orm.list.among",
    input: ["text", "boolean", "int16", "int32", "int64"],
    evaluate: (value, { list }) => {
      const index = list.indexOf(value as string | number | boolean);
      return index === -1 ? undefined : index;
    },
  };
  register(among);

  /** One path step read against an array, as Postgres reads a `#>>` path
   * element: an integer, which a numeric-text step counts as; anything
   * else is no index. Shared with the schema walk (`Column.jsonFieldAt`)
   * so the two agree on which steps index an array. */
  export const arrayStep = (step: string | number): number | undefined => {
    const index =
      typeof step === "number" ? step : /^-?\d+$/.test(step) ? Number(step) : undefined;
    return index === undefined || !Number.isInteger(index) ? undefined : index;
  };

  /** The array step resolved against a length: negative counts from the end. */
  const arrayIndex = (step: string | number, length: number): number | undefined => {
    const index = arrayStep(step);
    return index === undefined ? undefined : index < 0 ? length + index : index;
  };

  /** A json number with the text it was written as. jsonb stores numbers
   * as numeric and `#>>` hands the cast numeric's rendering (`1.0` stays
   * `1.0`, which integer refuses; `1e2` prints `100`), so the matcher must
   * read the source text rather than JavaScript's rendering of the parsed
   * number. The reviver's source text is JSON.parse's third argument on
   * runtimes that have it (Node 21 and later); without it the number
   * stays a number and renders as JavaScript does. */
  class JsonNumber {
    constructor(readonly source: string) {}
  }
  const parseKeepingNumberText = (text: string): unknown =>
    JSON.parse(text, function (_key: string, value: unknown, context?: { source?: string }) {
      return typeof value === "number" && context?.source !== undefined
        ? new JsonNumber(context.source)
        : value;
    } as (key: string, value: unknown) => unknown);

  const integerKinds: ReadonlySet<Column.Kind> = new Set(["int16", "int32", "int64"]);
  const floatKinds: ReadonlySet<Column.Kind> = new Set(["float32", "float64"]);
  const temporalParsers: { readonly [kind: string]: (text: string) => { toString(): string } } = {
    instant: (text) => Temporal.Instant.from(text),
    plainDateTime: (text) => Temporal.PlainDateTime.from(text),
    plainDate: (text) => Temporal.PlainDate.from(text),
    plainTime: (text) => Temporal.PlainTime.from(text),
    duration: (text) => Temporal.Duration.from(text),
  };
  const booleanText: { readonly [text: string]: boolean } = {
    true: true,
    t: true,
    yes: true,
    y: true,
    on: true,
    "1": true,
    false: false,
    f: false,
    no: false,
    n: false,
    off: false,
    "0": false,
  };

  /** The scalar at the path, read as the declared kind the way Postgres
   * reads it: `#>>` renders the json scalar as text (a number's digits,
   * `true`/`false`, the string itself) and the cast parses that text. A
   * value the kind cannot read is UNKNOWN here; Postgres raises instead
   * (derived-values.md "Dialect notes"). A temporal read comes back in the
   * kind's canonical wire form, the text the door encodes a comparison
   * value to, so the matcher's text equality is equality by value, as the
   * cast's is on Postgres. */
  const castScalar = (kind: Column.Kind, value: unknown): unknown => {
    if (value === null || (typeof value === "object" && !(value instanceof JsonNumber)))
      return undefined;
    const text =
      value instanceof JsonNumber
        ? (Decimal.normalize(value.source) ?? value.source)
        : (typeof value === "string" ? value : String(value)).trim();
    if (kind === "text") return typeof value === "string" ? value : text;
    if (integerKinds.has(kind)) {
      const n = Number(text);
      return /^[+-]?\d+$/.test(text) && Number.isSafeInteger(n) ? n : undefined;
    }
    if (floatKinds.has(kind)) {
      const n = Number(text);
      return text !== "" && Number.isFinite(n) ? n : undefined;
    }
    if (kind === "numeric") return Decimal.normalize(text);
    if (kind === "boolean") return booleanText[text.toLowerCase()];
    const parse = temporalParsers[kind];
    if (parse !== undefined) {
      try {
        return parse(text).toString();
      } catch {
        return undefined;
      }
    }
    return undefined; // json and any kind without a text cast: not a scalar read
  };

  /** Core's json path derivation (json.md grain 2): the scalar at a path
   * inside a json column, read as a declared kind. Wire in (the column's
   * canonical text), wire out (the output kind's wire form). Absent path,
   * json null, and a non-scalar hit are UNKNOWN, matching `#>>` yielding
   * SQL NULL. The public carrier is `Json.at`. */
  export const at: Definition<{ readonly path: readonly (string | number)[] }> = {
    name: "orm.json.at",
    input: ["json"],
    evaluate: (text, { path }, output) => {
      if (typeof text !== "string") return undefined;
      let value: unknown;
      try {
        value = parseKeepingNumberText(text);
      } catch {
        return undefined;
      }
      for (const step of path) {
        if (value === null || typeof value !== "object" || value instanceof JsonNumber)
          return undefined;
        if (Array.isArray(value)) {
          const index = arrayIndex(step, value.length);
          value = index === undefined ? undefined : value[index];
        } else value = (value as { readonly [key: string]: unknown })[String(step)];
        if (value === undefined) return undefined;
      }
      return castScalar(Column.info(output).kind!, value);
    },
  };
  register(at);

  const parseStored = (value: unknown): unknown => {
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value) as unknown;
    } catch {
      return undefined;
    }
  };
  const isObject = (value: unknown): value is { readonly [key: string]: unknown } =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  const isPrimitive = (value: unknown): boolean => !Array.isArray(value) && !isObject(value);

  /** jsonb `@>`, quirk for quirk (json.md grain 2's table, verified
   * against PGlite): recursive subset for objects; every needle element
   * contained in some haystack element for arrays; a primitive needle
   * contained in a TOP-LEVEL array that holds it, nowhere deeper. */
  const containsValue = (haystack: unknown, needle: unknown, top: boolean): boolean => {
    if (Array.isArray(needle))
      return (
        Array.isArray(haystack) &&
        needle.every((element) =>
          haystack.some((candidate) => containsValue(candidate, element, false)),
        )
      );
    if (isObject(needle))
      return (
        isObject(haystack) &&
        Object.keys(needle).every(
          (key) => Object.hasOwn(haystack, key) && containsValue(haystack[key], needle[key], false),
        )
      );
    if (Array.isArray(haystack))
      return top && haystack.some((candidate) => isPrimitive(candidate) && candidate === needle);
    return isPrimitive(haystack) && haystack === needle;
  };

  // The needle is one constant per condition and the evaluator runs per
  // row, so its parse is kept on the args object the node carries.
  const needles = new WeakMap<object, unknown>();
  const needleOf = (args: { readonly value: string }): unknown => {
    if (needles.has(args)) return needles.get(args);
    const parsed = JSON.parse(args.value) as unknown;
    needles.set(args, parsed);
    return parsed;
  };

  /** Core's json containment, jsonb `@>`: the needle is canonical text (the
   * json column's subset encoder). The public carrier is `Json.contains`;
   * the builder sugar is `r.col.contains(needle)`. */
  export const jsonContains: Definition<{ readonly value: string }> = {
    name: "orm.json.contains",
    input: ["json"],
    evaluate: (stored, args) => {
      const haystack = parseStored(stored);
      return haystack === undefined ? undefined : containsValue(haystack, needleOf(args), true);
    },
  };
  register(jsonContains);

  /** Core's json key test, jsonb `?`: the key is a top-level object key, a
   * string element of an array, or the string scalar itself. The public
   * carrier is `Json.has`; the builder sugar is `r.col.has(key)`. */
  export const jsonHas: Definition<{ readonly key: string }> = {
    name: "orm.json.has",
    input: ["json"],
    evaluate: (stored, { key }) => {
      const value = parseStored(stored);
      if (value === undefined) return undefined;
      if (isObject(value)) return Object.hasOwn(value, key);
      if (Array.isArray(value)) return value.includes(key);
      return value === key;
    },
  };
  register(jsonHas);

  /** The calendar units `startOf` truncates to. */
  export const startOfUnits = ["hour", "day", "week", "month", "year"] as const;
  export type StartOfUnit = (typeof startOfUnits)[number];

  /** Whether `timeZone` names a zone both executors read the same way: an
   * IANA `Area/Location` name Temporal resolves, or "UTC". A UTC offset is
   * out because Postgres reads `+05:00` as a POSIX zone, with the sign the
   * other way round from ISO 8601. A bare abbreviation (`CET`, `EST`) is
   * out because Postgres reads some of them as fixed offsets where
   * Temporal reads a zone with daylight saving. */
  const isNamedTimeZone = (timeZone: unknown): timeZone is string => {
    if (typeof timeZone !== "string") return false;
    if (timeZone !== "UTC" && !/^[A-Za-z_]+\/[A-Za-z0-9_+\-/]+$/.test(timeZone)) return false;
    try {
      Temporal.Instant.fromEpochMilliseconds(0).toZonedDateTimeISO(timeZone);
      return true;
    } catch {
      return false;
    }
  };

  type StartOfArgs = { readonly unit: StartOfUnit; readonly timeZone: string };

  /** Why `startOf` arguments cannot run, or undefined when they can. Read
   * when a node is built, and again by each executor, since a node that
   * crossed a JSON boundary was never built here. */
  export const startOfRefusal = (args: StartOfArgs): string | undefined =>
    !startOfUnits.includes(args?.unit)
      ? `the unit ${JSON.stringify(args?.unit)} is not one of ${startOfUnits.join(", ")}.`
      : !isNamedTimeZone(args.timeZone)
        ? `the time zone ${JSON.stringify(args.timeZone)} is not a named time zone. Pass an IANA ` +
          `name such as "America/Chicago", or "UTC". A UTC offset and a bare abbreviation are ` +
          `refused because the database does not read them as Temporal does.`
        : undefined;

  const hourNanos = 3_600_000_000_000n;

  /** Core's calendar truncation: the instant at which the unit containing
   * the input begins in a time zone. The public carrier is
   * `Derivation.startOf`. It follows Postgres `date_trunc(unit, value,
   * zone)`, so the two agree on a daylight-saving change day too. A day,
   * week (from Monday), month or year starts at local midnight of its
   * first calendar day in the zone. Where the clocks change at midnight
   * that local time is read as Postgres reads it (see `evaluate`). An hour
   * is truncated at the offset the instant has. Arguments that cannot run
   * are UNKNOWN here and a refusal in the database binding. */
  export const startOf: Definition<StartOfArgs> = {
    name: "orm.time.startOf",
    input: ["instant"],
    check: (args, what) => {
      const refusal = startOfRefusal(args);
      if (refusal !== undefined) throw new Error(`${what}: ${refusal}`);
    },
    evaluate: (value, args) => {
      if (startOfRefusal(args) !== undefined) return undefined;
      const { unit, timeZone } = args;
      let zoned: Temporal.ZonedDateTime;
      try {
        zoned = Temporal.Instant.from(value as string).toZonedDateTimeISO(timeZone);
      } catch {
        return undefined;
      }
      // An hour is plain arithmetic at the offset the instant has, so the
      // second 01:30 of a day the clocks go back starts its own hour, and
      // a zone whose clocks change by half an hour stays on its own grid.
      if (unit === "hour") {
        const local = zoned.epochNanoseconds + BigInt(zoned.offsetNanoseconds);
        const into = ((local % hourNanos) + hourNanos) % hourNanos;
        return Temporal.Instant.fromEpochNanoseconds(zoned.epochNanoseconds - into).toString();
      }
      const date = zoned.toPlainDate();
      const start =
        unit === "day"
          ? date
          : unit === "week"
            ? date.subtract({ days: date.dayOfWeek - 1 })
            : unit === "month"
              ? date.with({ day: 1 })
              : date.with({ month: 1, day: 1 });
      // Midnight read as Postgres reads a local time on a change day: one
      // that never occurs moves forward by the gap, and one that occurs
      // twice is the later instant. "later" is both.
      return start
        .toPlainDateTime()
        .toZonedDateTime(timeZone, { disambiguation: "later" })
        .toInstant()
        .toString();
    },
  };
  register(startOf);

  // ---- a polymorphic reference stored in one column ----

  /** How the reference is written, and which target's id to read out of it.
   * `dbType` is the target id column's own (`Column.dbType("uuid")`), for a
   * dialect whose operators need the declared type. */
  export type PolymorphicIdArgs = (
    | { readonly layout: "json" }
    | { readonly layout: "delimited"; readonly delimiter: string }
  ) & {
    readonly type: string;
    readonly idKind: Polymorphic.IdKind;
    readonly dbType?: "uuid";
  };

  /** Why `orm.polymorphic.id` arguments cannot run, or undefined when they
   * can. Core builds them; a node that crossed a JSON boundary is read by
   * each executor through this. */
  export const polymorphicIdRefusal = (args: PolymorphicIdArgs): string | undefined =>
    args?.layout !== "json" && args?.layout !== "delimited"
      ? `the layout ${JSON.stringify((args as { layout?: unknown } | undefined)?.layout)} is not "json" or "delimited".`
      : args.layout === "delimited" && (typeof args.delimiter !== "string" || args.delimiter === "")
        ? `the delimited layout needs its delimiter.`
        : typeof args.type !== "string"
          ? `the target's model name is missing.`
          : args.idKind !== "number" && args.idKind !== "bigint" && args.idKind !== "string"
            ? `the id kind ${JSON.stringify(args.idKind)} is not "number", "bigint" or "string".`
            : args.dbType !== undefined && args.dbType !== "uuid"
              ? `the id type ${JSON.stringify(args.dbType)} is not "uuid".`
              : undefined;

  /** The id an id's text stands for, when the ORM writes that id as exactly
   * this text. A `uuid` id is text here, in any spelling: only a dialect
   * with a uuid type has one spelling for it. */
  const idFromText = (text: string, { idKind }: PolymorphicIdArgs): unknown => {
    if (idKind === "string") return text;
    if (!/^(?:0|-?[1-9]\d*)$/.test(text)) return undefined;
    if (idKind === "bigint") {
      const id = BigInt(text);
      return BigInt.asIntN(64, id) === id ? id : undefined;
    }
    return Number.isSafeInteger(Number(text)) ? Number(text) : undefined;
  };
  /** A number id out of a json number, which may be written `7.0` or `70e-1`:
   * read from its source text, since `7.0000000000000000001` is not 7. An
   * exponent past a double's range is no id, and writing the number out
   * would take that many digits. */
  const idFromJsonNumber = (value: unknown): number | undefined => {
    if (value instanceof JsonNumber && Math.abs(Number(/e(.+)$/i.exec(value.source)?.[1] ?? 0)) > 400) return undefined;
    const text = value instanceof JsonNumber ? Decimal.normalize(value.source) : String(value);
    const whole = /^(-?\d+)(?:\.0*)?$/.exec(text ?? "")?.[1];
    if (whole === undefined || !Number.isSafeInteger(Number(whole))) return undefined;
    return Number(whole) + 0; // no negative zero
  };

  /** Core's parse of a polymorphic reference held in one column, for one
   * target (polymorphic-narrowing.md "Delimited and JSON layouts"): the id
   * of the target it names. Strict: an id comes back exactly when the
   * reference the ORM writes for it (`Polymorphic.refValue`) equals the
   * stored value, and everything else (another target, a malformed value, an
   * id spelled another way) is UNKNOWN. So `parse(ref) = target.id` and
   * `ref = build(target.id)` are one condition. Not public API: the model
   * layer builds it for `member.is(Target)`. */
  export const polymorphicId: Definition<PolymorphicIdArgs> = {
    name: "orm.polymorphic.id",
    input: ["text", "json"],
    evaluate: (stored, args) => {
      if (polymorphicIdRefusal(args) !== undefined) return undefined;
      if (args.layout === "delimited") {
        const prefix = `${args.type}${args.delimiter}`;
        return typeof stored === "string" && stored.startsWith(prefix)
          ? idFromText(stored.slice(prefix.length), args)
          : undefined;
      }
      let value: unknown = stored;
      if (typeof stored === "string")
        try {
          value = parseKeepingNumberText(stored);
        } catch {
          return undefined;
        }
      if (!isObject(value) || value["type"] !== args.type) return undefined;
      if (!Object.hasOwn(value, "id") || Object.keys(value).length !== 2) return undefined;
      const { id } = value;
      if (args.idKind === "number")
        return typeof id === "number" || id instanceof JsonNumber ? idFromJsonNumber(id) : undefined;
      return typeof id === "string" ? idFromText(id, args) : undefined;
    },
  };
  register(polymorphicId);

  /** One node's in-memory step: strict null first, then the evaluator,
   * whose UNKNOWN (`undefined`) is carried as null to the next node. `known`
   * is the input column as the matcher knows it, for a node that does not
   * carry its own. */
  export const evaluate = (
    node: Query.Derived<unknown>,
    inner: unknown,
    { evaluate: evaluator, calledOnNull }: Evaluable,
    known: Column.Any | undefined,
    order: Order,
  ): unknown => {
    if ((inner === null || inner === undefined) && calledOnNull !== true) return null;
    const input = ((node as any)[inputColumn] as Column.Any | undefined) ?? known;
    const value = Column.wireOf(() => input, inner ?? null);
    return (
      evaluator(value, node.args, outputOf(node) ?? Column.ofKind(node), input, order) ?? null
    );
  };

  /** Builds a derived operand over `of` from its signature, refusing an
   * input kind the signature does not accept (`ofKind` undefined means the
   * operand's kind is undeclared, refused too: declared over inferred). The
   * output column decides the node's kind and rides the annex, as the
   * operand's own column does where the builder knows it. The node carries
   * no definition: executors resolve it by wire name, as they do a node
   * that crossed a JSON boundary. */
  export const named = <Leaf>(
    signature: Signature,
    args: unknown,
    of: Query.Operand<Leaf>,
    ofKind: Column.Kind | undefined,
    outputColumn: Column.Any,
    what: string,
    ofColumn?: Column.Any,
  ): Query.Operand<Leaf> => {
    if (ofKind === undefined || !signature.input.includes(ofKind))
      throw new Error(
        `${what}: the derivation "${signature.name}" takes ` +
          `${signature.input.join("/")} input, and the operand yields ` +
          `${ofKind ?? "an undeclared kind"}.`,
      );
    const kinded = Column.kindedOf(outputColumn);
    if (kinded === undefined)
      throw new Error(
        `${what}: the output column of "${signature.name}" declares no column ` +
          `kind; pass a Column constructor (Column.Int32, Column.String).`,
      );
    const derived = Object.assign(
      { of, name: signature.name, args, ...kinded },
      { [output]: outputColumn, ...(ofColumn === undefined ? {} : { [inputColumn]: ofColumn }) },
    );
    return { derived } as Query.Operand<Leaf>;
  };

  /** `named`, for a builder that holds the definition: the node carries it,
   * and the definition's own argument check runs. */
  export const node = <Leaf>(
    definition: Definition<any>,
    args: unknown,
    of: Query.Operand<Leaf>,
    ofKind: Column.Kind | undefined,
    outputColumn: Column.Any,
    what: string,
    ofColumn?: Column.Any,
  ): Query.Operand<Leaf> => {
    const built = named(definition, args, of, ofKind, outputColumn, what, ofColumn);
    definition.check?.(args, what);
    Object.assign((built as { readonly derived: object }).derived, { [ref]: definition });
    return built;
  };
}

export { Derived };
export default Derived;
