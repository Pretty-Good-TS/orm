import { Clock, Effect, Schema, SchemaAST, SchemaGetter, SchemaParser } from "effect";
import type * as Brand from "effect/Brand";
import * as Issue from "effect/SchemaIssue";
import type Orm from "../Orm.js";
import ArrayOperators from "../query/ArrayOperators.js";
import ArrayText from "../query/ArrayText.js";
import JsonText from "../query/JsonText.js";
import Chainable from "../utils/Chainable.mts";
import Collation from "../query/Collation.js";
import Decimal from "../query/Decimal.js";
import Derived from "../query/Derived.js";
import JsonPath from "./JsonPath.js";
import type Class from "./Class.js";
import { isSelf, type Self } from "./Self.js";
import type SortKey from "./SortKey.js";
import TemporalValues from "../query/Temporal.js";

// Column definitions. A column IS an effect Schema — the model property type
// is the schema's decoded Type, and a database column name is the
// snake_cased property name unless the column states its own
// (`Column.name`, see Reflect_.columnName). Expressive metadata
// (primary key, generated, defaults, physical db type) rides the schema's
// own annotations under "orm/"-prefixed keys, so a column never stops being
// a plain Schema: every constructor below is (or returns) a stock effect
// schema, and the combinators are identity at the type level.
//
// Every constructor also declares its logical KIND (`orm/kind`), the ORM's
// own database-agnostic vocabulary for what a column stores (an instant, a
// 32-bit int, arbitrary-precision decimal, text). Core never names a
// physical SQL type: mapping a kind to a dialect's spelling (`int32` →
// Postgres `integer`, MySQL `INT`) is the adapter's/DDL tooling's job, and
// `Column.dbType(...)` is the escape hatch for pinning a physical type per
// column when the kind doesn't capture it. A column definition still
// carries enough to generate DDL (kind plus, for numeric, its
// precision/scale), just without baking one database's names into core.
//
// Metadata is CARRIED and introspectable (Column.info, Model.columns); what
// the runtime consumes today is deliberately narrow — see Info. The app's own
// metadata rides one reserved key (Column.meta), declared as Orm.ColumnMeta:
// core never sniffs the annotation bag for keys it doesn't own, which keeps
// effect's own vocabulary (brands, titles, JSON Schema hints) out of what the
// ORM reports as the author's declarations.
// The structure phantom: what a structured value was declared with rides the
// value type under this key so the ref surface and the serializer read it
// from the type alone. A json value carries its `schema` (`at`, `contains`);
// an array value carries its `element` column's value type (`has`, `at`).
// `decoded` beside it is what `Untagged` yields: always there for an array,
// and for a custom column over a json base (Column.decodeTo), whose decoded
// value is not the stored shape.
// Type-level only: no value ever has the property.
declare const structureKey: unique symbol;
// The generator phantom (writes.md §5): an app-generated column carries its
// generator's E and R on the value type under this key, beside the
// `orm/generate` brand, so the write verbs read them off the instance type.
// Type-level only, like the json phantom.
declare const generateKey: unique symbol;

namespace Column {
  export type Any = Schema.Top;

  export type Props<Columns> = {
    [K in keyof Columns]: Schema.Schema.Type<Columns[K]>;
  };

  /** The ORM's own database-agnostic column types (`orm/kind`). A dialect
   * maps each to a physical SQL type; core never names one. Mirrors
   * `Association.Kind`. */
  export type Kind =
    | "int16"
    | "int32"
    | "int64"
    | "float32"
    | "float64"
    | "numeric"
    | "text"
    | "boolean"
    | "instant"
    | "plainDateTime"
    | "plainDate"
    | "plainTime"
    | "duration"
    | "json" // a JSON document; wire form is canonical text (json.md)
    | "array"; // an array of one element column (array-columns.md); its element's kind rides beside it (Kinded)

  /** The kinds an array's element can have: every kind but json and array. */
  export type ScalarKind = Exclude<Kind, "json" | "array">;

  /** A kind that may be an array, with the element's kind beside it: what
   * anything that names a value's kind without naming its column carries
   * (`Query.Derived`). An array kind with no element, and an element on
   * any other kind, do not compile. */
  export type Kinded =
    | { readonly kind: Exclude<Kind, "array">; readonly element?: never }
    | { readonly kind: "array"; readonly element: ScalarKind };

  // ----------------------------- constructors ----------------------------
  // Every constructor declares its kind twice: as the `orm/kind` annotation
  // (what the runtime reads) and as an `orm/<kind>` brand on the value type
  // (what the types read through `KindOf`). A record field carries the
  // brand; every value door strips it through `Untagged`.

  export type Branded<T, K extends Kind> = T & Brand.Brand<`orm/${K}`>;

  /** The kind a value type was declared with, read from its `orm/<kind>`
   * brand (every constructor applies one; `Untagged` strips it at value
   * doors). `never` for a plain value, which is how the refs tell a
   * declared column from an arbitrary number. */
  export type KindOf<V> = V extends null | undefined
    ? never
    : V extends Brand.Brand<infer B>
      ? B extends `orm/${infer K}`
        ? K extends Kind
          ? K
          : never
        : never
      : never;

  const kinded = <S extends Schema.Top, K extends Kind>(
    schema: S,
    kind: K,
  ): Schema.brand<S["Rebuild"], `orm/${K}`> =>
    // `brand` refuses a non-literal key at the type level; the key is one literal per kind.
    schema.annotate({ "orm/kind": kind }).pipe(Schema.brand<`orm/${K}`>(`orm/${kind}` as never));

  export const String: Schema.brand<typeof Schema.String, "orm/text"> = kinded(
    Schema.String,
    "text",
  );
  export const Boolean: Schema.brand<typeof Schema.Boolean, "orm/boolean"> = kinded(
    Schema.Boolean,
    "boolean",
  );
  /** A literal-union column — the ones criteria equality narrows on. The
   * kind derives from the declared literals where it is unambiguous (all
   * strings: text, all booleans: boolean). Integer and mixed unions leave
   * the kind unset: an integer literal's width is genuinely undetermined,
   * so declare it (`Column.dbType`, or a numeric constructor beside the
   * check) rather than assume one. */
  export const Literal = <
    const L extends readonly (string | number | boolean)[],
  >(
    ...literals: L
  ): LiteralColumn<L> => {
    const kind = literals.every((l) => typeof l === "string")
      ? "text"
      : literals.every((l) => typeof l === "boolean")
        ? "boolean"
        : undefined;
    // The literal list is a declaration in its own right (`Info.literals`):
    // `Column.declarationOrder` reads it, and it is what the list's order
    // means when a column opts in.
    const schema = Schema.Literals(literals).annotate({ "orm/literals": literals });
    return (kind === undefined ? schema : kinded(schema, kind)) as LiteralColumn<L>;
  };
  /** A literal union's column: branded with its kind when the literals
   * decide one (all strings, all booleans), bare otherwise. */
  export type LiteralColumn<L extends readonly (string | number | boolean)[]> =
    L[number] extends string
      ? Schema.brand<Schema.Literals<L>, "orm/text">
      : L[number] extends boolean
        ? Schema.brand<Schema.Literals<L>, "orm/boolean">
        : Schema.Literals<L>;
  export const Nullable = <S extends Schema.Top>(schema: S): Schema.NullOr<S> =>
    Schema.NullOr(schema);

  // ---------------------------- numeric columns --------------------------
  // Every numeric column names its logical representation. There is no bare
  // `Column.Number`, because "number" doesn't say what is stored, and the
  // declaration is what migrations and driver-translation read. Integer
  // constructors are named by bit width (Int16/Int32/Int64), never
  // Postgres's byte-count jargon (pg's `int8` is 8 bytes); the kind a
  // dialect maps to `smallint`/`integer`/`bigint` (or another database's
  // spelling) lives in the adapter, not here.

  /** 16-bit integer. */
  export const Int16: Schema.brand<typeof Schema.Number, "orm/int16"> = kinded(
    Schema.Number,
    "int16",
  );
  /** 32-bit integer. */
  export const Int32: Schema.brand<typeof Schema.Number, "orm/int32"> = kinded(
    Schema.Number,
    "int32",
  );

  // int64 values overflow a JS double above 2^53, so drivers hand these
  // columns back as text and the decode domain is an explicit choice.
  // `Column.Int64` is deliberately not a schema itself, only its two modes
  // are. Both decode the same inputs (text, number, bigint).
  const int64Text = /^-?\d+$/;
  const int64 = (input: unknown): number | bigint | undefined =>
    typeof input === "number" || typeof input === "bigint"
      ? input
      : typeof input === "string" && int64Text.test(input)
        ? BigInt(input)
        : undefined;

  const int64NumberBase = Schema.declareConstructor<number>()(
    [],
    () => (input, ast) => {
      const raw = int64(input);
      if (raw === undefined)
        return Effect.fail(new Issue.InvalidType(ast, input));
      const value = globalThis.Number(raw);
      if (
        !globalThis.Number.isSafeInteger(value) ||
        (typeof raw === "bigint" && BigInt(value) !== raw)
      )
        return Effect.fail(
          new Issue.InvalidValue({
            message:
              `Int64.number holds only safe integers (|n| <= 2^53 - 1); ` +
              `${globalThis.String(raw)} would silently round. Store genuine ` +
              `64-bit values with Column.Int64.bigint.`,
          }, input),
        );
      return Effect.succeed(value);
    },
  );
  const int64Number = kinded(int64NumberBase.annotate({ "orm/int64Mode": "number" }), "int64");

  const int64BigintBase = Schema.declareConstructor<bigint>()(
    [],
    () => (input, ast) => {
      const raw = int64(input);
      if (raw === undefined)
        return Effect.fail(new Issue.InvalidType(ast, input));
      if (typeof raw === "number" && !globalThis.Number.isInteger(raw))
        return Effect.fail(
          new Issue.InvalidValue({
            message: `Int64.bigint holds integers; received ${raw}.`,
          }, input),
        );
      return Effect.succeed(typeof raw === "bigint" ? raw : BigInt(raw));
    },
  );
  const int64Bigint = kinded(int64BigintBase.annotate({ "orm/int64Mode": "bigint" }), "int64");

  /** 64-bit integer, decode domain chosen explicitly.
   *
   * - `Int64.number` decodes to `number` and refuses values outside
   *   `Number.isSafeInteger`, so the failure at 2^53 is a loud decode
   *   error instead of silent rounding. Recommended for ids: they flow
   *   opaquely (JSON-safe, arithmetic-safe), and 9 quadrillion is not a
   *   realistic id ceiling.
   * - `Int64.bigint` decodes to `bigint`, the honest full-range domain,
   *   for columns storing genuine 64-bit values. Mind that `bigint` breaks
   *   `JSON.stringify` and mixed arithmetic at every use site. */
  export const Int64: {
    readonly number: typeof int64Number;
    readonly bigint: typeof int64Bigint;
  } = { number: int64Number, bigint: int64Bigint };

  /** 32-bit floating point. */
  export const Float32: Schema.brand<typeof Schema.Number, "orm/float32"> = kinded(
    Schema.Number,
    "float32",
  );
  /** 64-bit floating point. */
  export const Float64: Schema.brand<typeof Schema.Number, "orm/float64"> = kinded(
    Schema.Number,
    "float64",
  );

  /** Arbitrary-precision decimal, decoding to string, because a JS number
   * would silently misrepresent values a decimal column exists to keep
   * exact. (Drivers deliver these as text.) Precision and scale are
   * carried as data (`meta.numeric`) for DDL; a dedicated decimal
   * representation is future work. */
  export const Numeric = (
    precision?: number,
    scale?: number,
  ): Schema.brand<typeof Schema.String, "orm/numeric"> =>
    kinded(Schema.String.annotate({ "orm/numeric": { precision, scale } }), "numeric");

  // --------------------------- temporal columns --------------------------
  // Time is Temporal, not JS Date — one Temporal type per database column
  // type, so the model type SAYS what the column stores (an absolute
  // instant vs. a wall-clock datetime vs. a calendar date vs. a clock
  // time). Each is a text codec (the primitive below): decoding reads
  // database text only, the wire form (Temporal parses SQL-style timestamps
  // natively: space separator, bare-hour offsets), and anything else at
  // decode, a JS Date or a Temporal instance a driver minted, is a decode
  // issue. Drivers that would mint Dates are configured to pass temporal
  // text through instead, or a translation plugin converts them to text at
  // the boundary (docs/designing/driver-dates.md). Encoding is the codec's
  // own direction: canonical ISO text, which Postgres casts, applied by the
  // builders at the door (Column.encode).
  //
  // Two mappings here contradict what the SQL names suggest, on purpose:
  //
  // - `timestamptz` is NOT a ZonedDateTime. Despite the name, "with time
  //   zone" describes input/output CONVERSION, not storage: Postgres
  //   normalizes the offset away and stores a bare UTC instant; the offset
  //   you wrote is discarded, and reads render in the SESSION's TimeZone.
  //   A zoneless absolute time is exactly Temporal.Instant — decoding to
  //   ZonedDateTime would stamp every value with a zone the database never
  //   stored.
  // - `timestamp` (without time zone) is NOT an Instant. It is wall-clock
  //   fields with no instant identity — the same value is a different
  //   absolute time in every zone — which is exactly PlainDateTime.
  //   Reading it as an Instant means silently assuming a zone (usually
  //   UTC), the lie Temporal exists to make unrepresentable. If a column
  //   MEANS an absolute time, fix the schema: make it timestamptz.
  //
  // There is deliberately NO Column.ZonedDateTime: no standard SQL type
  // stores instant + zone. Persist one as TWO columns — a timestamptz
  // (Column.Instant) plus a text zone name (Column.String) — and rebuild at
  // the edge: `record.at.toZonedDateTimeISO(record.tz)`. The constructor's
  // absence is the reminder that a single column cannot hold it.

  /** Swallow-parse: Temporal `from` throws on malformed text; `compare`
   * turns that into UNKNOWN. */
  const parsed = <T>(parse: () => T): T | undefined => {
    try {
      return parse();
    } catch {
      return undefined;
    }
  };

  // ---------------------------- the codec primitive ----------------------------
  // Every column family is the same idea, "a codec from a wire node to a
  // decoded value, with a kind" (docs/designing/custom-columns.md "One
  // codec primitive"). This builds one: effect's `decodeTo` from the wire
  // schema to the target, the author's two functions as the transformation,
  // then the kind annotation and the `orm/<kind>` brand re-applied, because
  // the composed schema's top node is the TARGET's and would otherwise carry
  // neither. `Column.encode` runs the codec's own encode direction. A
  // throwing `decode` becomes a decode issue naming the column; `encode`
  // is not guarded, since it runs on values the type itself produced.

  const codec = <From extends Schema.Top, To extends Schema.Top, K extends Kind>(
    wire: From,
    target: To,
    kind: K,
    label: string,
    transformation: {
      readonly decode: (encoded: From["Type"]) => To["Encoded"];
      readonly encode: (decoded: To["Encoded"]) => From["Type"];
    },
  ): Schema.brand<Schema.decodeTo<To, From>, `orm/${K}`> =>
    kinded(
      Schema.decodeTo<To, From>(target, {
        decode: SchemaGetter.transformEffect((input: From["Type"]) => {
          try {
            return Effect.succeed(transformation.decode(input));
          } catch (error) {
            return Effect.fail(
              new Issue.InvalidValue({
                message: `${label}: ${error instanceof Error ? error.message : globalThis.String(error)}`,
              }, input),
            );
          }
        }),
        encode: SchemaGetter.transform(transformation.encode),
      })(wire),
      kind,
    );

  /** One Temporal column: a text codec whose target is the Temporal class
   * the ORM's own global provides (src/query/Temporal.ts installs it; the
   * interim before Temporal is native everywhere is short, so no second
   * implementation is tolerated and `instanceOf` is the guard). Decodes
   * database TEXT only, the wire form: `from` parses SQL spellings
   * natively (space separator, bare-hour offset). Encodes the canonical
   * ISO text `toString` gives, which Postgres casts. A driver that mints
   * Temporal values itself has its rows refused by the codec; the cure is
   * the parser passing text through (docs/designing/driver-dates.md). The
   * target carries the column's name as its identifier, so a value the
   * encode direction refuses (text, a Date) is refused as the column's:
   * "Expected Column.Instant, got ...". */
  const temporal = <K extends Kind, T extends { toString(): string }>(
    kind: K,
    type: (abstract new (...args: never[]) => T) & { readonly from: (text: string) => T },
    label: string,
  ) =>
    codec(Schema.String, Schema.instanceOf(type, { identifier: label }) as Schema.instanceOf<T>, kind, label, {
      decode: (text) => type.from(text),
      encode: (value) => value.toString(),
    });

  /** An absolute point in time, `timestamptz` (Postgres) / any UTC-stored
   * datetime. (Not ZonedDateTime: timestamptz stores NO zone, see the
   * section note.) */
  export const Instant = temporal("instant", Temporal.Instant, "Column.Instant");

  /** A wall-clock datetime with no zone, `timestamp` (without time zone).
   * (Not an Instant: without a zone it has no instant identity, see the
   * section note.) */
  export const PlainDateTime = temporal("plainDateTime", Temporal.PlainDateTime, "Column.PlainDateTime");

  /** A calendar date, `date`. */
  export const PlainDate = temporal("plainDate", Temporal.PlainDate, "Column.PlainDate");

  /** A clock time, `time` (without time zone). */
  export const PlainTime = temporal("plainTime", Temporal.PlainTime, "Column.PlainTime");

  /** A span of time, `interval` on Postgres, a text column elsewhere.
   * Decodes an ISO-8601 duration string (`"PT1H30M"`, `"P1M"`); a driver
   * that hands back an interval OBJECT (node-postgres, PGlite) is converted
   * by driver config (`intervalstyle = iso_8601` plus a text parser), not
   * here (docs/designing/driver-dates.md).
   *
   * EQUALITY is by length: `eq`, `neq`, `in`, `groupBy` and a distinct
   * projection hold `PT90M` equal to `PT1H30M`, and `P1M` to `P30D`, with a
   * month as 30 days and a day as 24 hours. That is Postgres' `=` on an
   * interval. A database that stores durations as text compares the text, so
   * there two spellings of one length are different to SQL, `groupBy`
   * included, and equal to an in-memory filter: write durations in one
   * spelling on MySQL and SQLite.
   *
   * ORDER needs an interval type in the database, so `gt`/`lt`/`min`/`max`
   * and `order` are gated on the dialect capability (`orderableDurations`);
   * order durations through the native query surface elsewhere.
   *
   * Postgres normalizes on write within each of its three stored fields
   * (months, days, microseconds): `PT60M` reads back as `PT1H`, `P1W` as
   * `P7D`, `P14M` as `P1Y2M`. `P30D` and `PT24H` stay as they are. */
  export const Duration = temporal("duration", Temporal.Duration, "Column.Duration");

  // ------------------------------ custom columns -----------------------------
  // A custom column is a codec piped onto a base column
  // (docs/designing/custom-columns.md "The declaration"): the base supplies
  // the wire node and the kind, the author supplies decode and encode as two
  // plain functions, and the result is built through the same primitive the
  // temporal columns use, so every seam reads it the same way. The base's
  // kind rides on top (`kinded` re-applies the annotation and the brand,
  // which effect's own decodeTo would drop: the composed schema's top node
  // is the target's), and two facts about the stored value ride along as
  // annotations: the numeric parameters and the json needle encoder. The
  // literals and a declared order do not: they speak about decoded values.

  /** A custom column's schema type: the target under the base's kind
   * brand, and for a json base the schema phantom with the decoded type
   * beside it, so `at`/`contains`/`has` stay typed from the base schema and
   * `Untagged` yields the decoded value rather than the stored shape. */
  export type DecodedTo<From extends Any, To extends Schema.Top> = Schema.brand<
    Schema.decodeTo<Retargeted<From, To>, From>,
    `orm/${KindOf<From["Type"]>}`
  >;
  type Retargeted<From extends Any, To extends Schema.Top> = "json" extends KindOf<From["Type"]>
    ? To & {
        readonly Type: To["Type"] & {
          readonly [structureKey]?: {
            readonly schema: JsonSchemaOf<From["Type"]>;
            readonly decoded: To["Type"];
          };
        };
      }
    : "array" extends KindOf<From["Type"]>
      ? To & {
          readonly Type: To["Type"] & {
            readonly [structureKey]?: {
              readonly element: ElementOf<From["Type"]>;
              readonly decoded: To["Type"];
            };
          };
        }
      : To;

  // What a codec inherits from its base: the numeric parameters, the
  // encode subset, an array's element column, and the Int64 mode (the constructor the value-type rule
  // compares, and the id kind a single-column polymorphic layout restores
  // through).
  const inheritedKeys = ["orm/numeric", "orm/encodeSubset", "orm/element", "orm/int64Mode"] as const;

  /** Pipes a codec onto a base column: `Column.String.pipe(Column.decodeTo(
   * Schema.instanceOf(RRule), { decode, encode }))`. `decode` receives the
   * base's decoded value (text for a text base, a number for a numeric
   * one, a Temporal for a temporal one, the stored shape for a json one)
   * and returns the target's encoded side; `encode` is the reverse. A
   * throwing `decode` is a decode issue naming the column; `encode` is not
   * guarded. The base must be a column constructor (it supplies the kind)
   * and must not be `Column.Nullable`: nullability wraps outside the codec,
   * so null never reaches `decode` or `encode`. */
  export const decodeTo =
    <To extends Schema.Top, From extends Any>(
      target: To,
      transformation: {
        readonly decode: (stored: NoInfer<Untagged<From["Type"]>>) => NoInfer<To["Encoded"]>;
        readonly encode: (decoded: NoInfer<To["Encoded"]>) => NoInfer<Untagged<From["Type"]>>;
      },
    ) =>
    (base: From): DecodedTo<From, To> => {
      const ast = base.ast as Parameters<typeof nullableMember>[0] &
        Parameters<typeof nodeAnnotations>[0];
      if (nullableMember(ast) !== undefined)
        throw new Error(
          `Column.decodeTo: the base is Column.Nullable; wrap Nullable outside ` +
            `the codec instead: Column.Nullable(Column.String.pipe(Column.decodeTo(...))).`,
        );
      const kind = info(base).kind;
      if (kind === undefined)
        throw new Error(
          `Column.decodeTo: the base must be a column constructor (Column.String, ` +
            `Column.Int32, Column.Json(schema), ...), which supplies the kind; ` +
            `this schema declares none.`,
        );
      // The codec's top node is the target's, so a sort key on the base would
      // vanish with the base's annotations; the order belongs after the codec.
      if (info(base).sortKey !== undefined)
        throw new Error(
          `Column.decodeTo: the base declares a sort key; pipe Column.sortKey after ` +
            `Column.decodeTo so the order rides the custom column.`,
        );
      const built = codec(base, target, kind, `Column.decodeTo over ${constructorNames[kind]}`, {
        decode: transformation.decode as (encoded: From["Type"]) => To["Encoded"],
        encode: transformation.encode as (decoded: To["Encoded"]) => From["Type"],
      });
      const annotations = nodeAnnotations(ast);
      const inherited: { [key: string]: unknown } = {};
      for (const key of inheritedKeys)
        if (annotations[key] !== undefined) inherited[key] = annotations[key];
      return (
        Object.keys(inherited).length === 0 ? built : built.annotate(inherited)
      ) as unknown as DecodedTo<From, To>;
    };

  // -------------------------------- sort keys --------------------------------

  /** One sort-key path validated against the column's own schema at
   * declaration: the steps the picker recorded, and the leaf's output
   * column. */
  const sortKeyPath = (column: Any, steps: JsonPath.Steps): SortKey.Path => {
    const shown = steps.join(".");
    const field = jsonFieldAt(column, steps);
    if (field === "subtree")
      throw new Error(
        `Column.sortKey: path "${shown}" yields a json value; a sort key orders by a scalar field.`,
      );
    if (field === undefined)
      throw new Error(`Column.sortKey: the schema says nothing about path "${shown}".`);
    return { path: steps, output: field === "freeform" ? String : jsonPathOutput(field) };
  };

  /** Declares an order over a json base's stored shape:
   * `Column.Json(Shape).pipe(Column.sortKey((f) => f.points))` or a tuple
   * of paths (`(f) => [f.major, f.minor]`), ordered lexicographically; the
   * pick's argument is the keys-only path proxy (JsonPath). Usable on a plain json
   * column or on a custom column over one; piped inside `Column.Nullable`.
   * The paths are validated against the schema here, at declaration. The
   * relation lowers them through `orm.json.at`: `order` emits one entry per
   * path, `gt`/`lt` compare the paths read off the encoded value (one path
   * directly, a tuple through `Condition.composite`), `eq`/`in`/group stay
   * by value, `min`/`max` are refused by name. A scalar base is refused:
   * it orders as itself. */
  export const sortKey =
    <S extends Any & { readonly Type: Brand.Brand<"orm/json"> }>(
      pick: (stored: SortKey.Refs<JsonSchemaOf<S["Type"]>>) => SortKey.Pick,
    ) => {
      if (typeof pick !== "function")
        throw new Error(
          `Column.sortKey takes a pick over the stored shape ((f) => f.someField, or a tuple of them).`,
        );
      return sortKeyOver(pick);
    };
  const sortKeyOver =
    <S extends Any & { readonly Type: Brand.Brand<"orm/json"> }>(
      pick: (stored: SortKey.Refs<JsonSchemaOf<S["Type"]>>) => SortKey.Pick,
    ) =>
    (column: S): Schema.brand<S["Rebuild"], "orm/sortKey"> => {
      if (nullableMember(column.ast as Parameters<typeof nullableMember>[0]) !== undefined)
        throw new Error(`Column.sortKey: pipe it onto the json column, inside Column.Nullable.`);
      const kind = info(column).kind;
      if (kind !== "json")
        throw new Error(
          `Column.sortKey declares an order over a json base's stored shape; this column is ` +
            `${kind === undefined ? "not a column constructor" : constructorNames[kind]}, which ` +
            `${kind === "array" ? "has no order as a whole; order by an element, at(i), or by length()" : "orders as itself"}.`,
        );
      const picked = pick(JsonPath.root()) as unknown;
      const tokens = globalThis.Array.isArray(picked) ? picked : [picked];
      if (tokens.length === 0)
        throw new Error(`Column.sortKey: an empty tuple orders by nothing; pick at least one path.`);
      const stored: readonly SortKey.Path[] = tokens.map((token) => {
        const steps = JsonPath.stepsOf(token);
        if (steps === undefined || steps.length === 0)
          throw new Error(
            `Column.sortKey: the pick must return a field of its argument (or a tuple of them).`,
          );
        return sortKeyPath(column, steps);
      });
      return column.annotate({ "orm/sortKey": stored }).pipe(Schema.brand("orm/sortKey")) as Schema.brand<
        S["Rebuild"],
        "orm/sortKey"
      >;
    };

  // ----------------------- polymorphic reference columns -----------------------
  // A polymorphic belongsTo stores (type, id) in one of three layouts
  // (Query.PolymorphicRef), and the COLUMNS declare which
  // (renamable-references.md "Column.PolymorphicRef"): a single text column
  // ("User:7", the delimited layout), a single json column
  // ({"type":"User","id":7}), or a pair, a discriminator plus an id
  // column, which the `columns` spread emits under the keys the caller
  // names. The single-column presets carry the
  // reserved `orm/polymorphicRef` brand, which the ref surface reads to
  // offer isNull/isNotNull and nothing else: the association member is the
  // one way to read or filter a reference. The pair's discriminator is a
  // text column whose RECORD TYPE is the literal union of the targets'
  // names, read from a thunk the babel transform splits like an
  // association target (so the names are not available at define time:
  // the stored value is checked against the targets when the association
  // resolves them, never at decode). `Model.self` in the thunk stands for
  // the model being defined; `define` rewrites it in the type, the
  // association substitutes its owner at resolution.
  export namespace PolymorphicRef {
    /** The single text column, `"<type><delimiter><id>"`. */
    export type Delimited = Schema.brand<
      Schema.brand<typeof Schema.String, "orm/text">,
      "orm/polymorphicRef"
    >;
    // The single-column presets declare their targets like the spread
    // (`orm/polymorphicTargets`, the thunk the babel transform splits);
    // the association checks the list against its own at resolution, the
    // way it checks the spread's discriminator. A missing thunk is refused
    // by name: the targets are declared, never inferred from the member.
    const targetsThunk = (preset: string, targets: unknown): (() => readonly Target[]) => {
      if (typeof targets !== "function")
        throw new Error(
          `Column.PolymorphicRef.${preset} takes a thunk of the target classes (() => [User, Team]), ` +
            `with Model.self for the model's own class.`,
        );
      return targets as () => readonly Target[];
    };
    const delimitedFactory =
      ({ delimiter }: { readonly delimiter?: string }) =>
      (targets: () => readonly Target[]): Delimited =>
        String.annotate({
          "orm/polymorphicRef": "delimited",
          "orm/polymorphicTargets": targetsThunk("delimited", targets),
          ...(delimiter === undefined ? {} : { "orm/delimiter": delimiter }),
        }).pipe(Schema.brand("orm/polymorphicRef")) as unknown as Delimited;
    /** The delimited preset's surface: the targets thunk, and the
     * `delimiter` modifier returning the same callable. Written by hand
     * since the chainable's inferred type would carry the factory's
     * loose parameter. */
    export type DelimitedPreset = ((targets: () => readonly Target[]) => Delimited) & {
      readonly delimiter: (text: string) => DelimitedPreset;
    };
    /** `Column.PolymorphicRef.delimited(() => [User, Team])`, or
     * `Column.PolymorphicRef.delimited.delimiter("|")(() => [User, Team])`.
     * Without the modifier the delimiter is the configured default
     * (`Orm.configure({ polymorphic: { delimiter } })`, built-in ":"), read
     * when the association resolves its layout. Nullability is
     * `Column.Nullable(...)` outside, like every column. */
    export const delimited: DelimitedPreset = Chainable.create(
      Chainable.wrapFactory(delimitedFactory),
      {
        delimiter: (options) => (text: string) => ({ ...options, delimiter: text }),
      },
    ) as unknown as DelimitedPreset;

    /** The single json column's shape: the type name and the id (a bigint
     * id as its decimal string, json.md). */
    export const RefShape = Schema.Struct({
      type: Schema.String,
      id: Schema.Union([Schema.Number, Schema.String]),
    });
    export type Json = Schema.brand<JsonColumn<typeof RefShape>, "orm/polymorphicRef">;
    /** `Column.PolymorphicRef.json(() => [User, Team])`: `{"type":"User","id":7}`. */
    export const json = (targets: () => readonly Target[]): Json =>
      Column.Json(RefShape)
        .annotate({
          "orm/polymorphicRef": "json",
          "orm/polymorphicTargets": targetsThunk("json", targets),
        })
        .pipe(Schema.brand("orm/polymorphicRef")) as unknown as Json;

    /** A class list's model-name union; `Model.self` reads as the sentinel
     * that `define` rewrites to the model's own name. */
    export type TargetNames<Targets> = Targets extends readonly (infer C)[]
      ? C extends { readonly modelName: infer N extends string }
        ? N
        : C extends Self
          ? "orm/self"
          : never
      : never;
    /** The discriminator column: text-kinded, typed as the names union,
     * carrying the `orm/discriminator` phantom beside the kind brand so the
     * record types can tell it from any other literal-union column
     * (`KeptNarrowing` in Record.ts, immutable-records.md). An `orm/` brand
     * like the kind's: `TagOf` excludes it, `KindOf` reads past it. */
    export type Discriminator<Names extends string> = Schema.brand<
      Schema.brand<Schema.Literals<readonly Names[]>, "orm/text">,
      "orm/discriminator"
    >;
    type Target = { readonly modelName: string } | Self;
    /** `Column.PolymorphicRef.discriminator(() => [User, Team])`: the type
     * column of the columns layout on its own, for a hand-written pair. */
    export const discriminator = <const Targets extends readonly Target[]>(
      targets: () => Targets,
    ): Discriminator<TargetNames<Targets>> =>
      String.annotate({ "orm/polymorphicTargets": targets }).pipe(
        Schema.brand("orm/discriminator"),
      ) as unknown as Discriminator<TargetNames<Targets>>;

    type Wrap<S extends Any, Nullable extends boolean> = Nullable extends true
      ? Schema.NullOr<S>
      : S;
    /** The two roles the spread's keys take. */
    export type Role = "type" | "id";
    type KeysWithRole<Names, R extends Role> = {
      [K in keyof Names]: Names[K] extends R ? K : never;
    }[keyof Names];
    /** Whether a key set is exactly one key (`All` is the undistributed
     * set, compared against each member). */
    type IsOne<K, All = K> = [K] extends [never]
      ? false
      : (K extends unknown ? ([All] extends [K] ? true : false) : never) extends true
        ? true
        : false;
    /** Exactly one `"type"` key and one `"id"` key, refused by name
     * otherwise (a type-level refusal, never a silent `never`). */
    export type ExactlyOneEach<Names> = IsOne<KeysWithRole<Names, "type">> extends true
      ? IsOne<KeysWithRole<Names, "id">> extends true
        ? [Exclude<keyof Names, KeysWithRole<Names, Role>>] extends [never]
          ? unknown
          : { 'the spread takes exactly one "type" key and one "id" key; this key has neither role': Exclude<keyof Names, KeysWithRole<Names, Role>> }
        : { 'the spread takes exactly one "id" key ({ subjectType: "type", subjectId: "id" })': KeysWithRole<Names, "id"> }
      : { 'the spread takes exactly one "type" key ({ subjectType: "type", subjectId: "id" })': KeysWithRole<Names, "type"> };
    /** What the spread emits, under the keys the caller named: the
     * discriminator under the `"type"` key and the picked base tagged with
     * every target (the list form of `Column.foreignKey`) under the `"id"`
     * key. A homomorphic mapped type over the names object, so the keys
     * are property keys the editor renames into the pickers and payloads. */
    export type Spread<Names, Targets, Id extends Any, Nullable extends boolean> = {
      readonly [K in keyof Names]: Names[K] extends "type"
        ? Wrap<Discriminator<TargetNames<Targets>>, Nullable>
        : ForeignKeyChecked<
            Id,
            Targets extends readonly (infer T)[] ? T : never,
            Wrap<Schema.brand<Id["Rebuild"], TagNames<Targets>>, Nullable>
          >;
    };
    /** The spread's chainable: the modifiers change the output type, so the
     * type is written by hand (typescript-conventions, Chainable edge case
     * 1): `nullable` wraps both columns, `id(constructor)` picks the id
     * column (default `Column.Int32`). */
    export type Columns<Id extends Any, Nullable extends boolean> = (<
      const Names extends Record<string, Role>,
      const Targets extends readonly Target[],
    >(
      names: Names & ExactlyOneEach<Names>,
      targets: () => Targets,
    ) => Spread<Names, Targets, Id, Nullable>) & {
      readonly nullable: Columns<Id, true>;
      readonly id: <I extends Any>(id: I) => Columns<I, Nullable>;
    };
    // Both columns keep the targets thunk and read it lazily: the
    // discriminator at resolution, the id column's tags on the first read
    // of `Column.info(...).tags`, so a class declared below the model, or
    // a split import, is never reached at define time.
    const columnsFactory =
      ({ nullable = false, id = Int32 as Any }: { readonly nullable?: boolean; readonly id?: Any }) =>
      (names: { readonly [key: string]: Role }, targets: () => readonly Target[]) => {
        const entries = typeof names === "object" && names !== null ? Object.entries(names) : [];
        const roles = entries.map(([, role]) => role);
        if (
          entries.length !== 2 ||
          roles.filter((role) => role === "type").length !== 1 ||
          roles.filter((role) => role === "id").length !== 1
        )
          throw new Error(
            `Column.PolymorphicRef.columns names its columns by property key with the roles "type" and "id", ` +
              `exactly one of each ({ subjectType: "type", subjectId: "id" }); got ` +
              `${typeof names === "object" && names !== null ? JSON.stringify(names) : globalThis.String(names)}.`,
          );
        const wrap = (column: Any): Any => (nullable ? Nullable(column) : column);
        return Object.fromEntries(
          entries.map(([key, role]) => [
            key,
            wrap(
              role === "type"
                ? (discriminator(targets) as unknown as Any)
                : id.pipe(foreignKey(targets as () => readonly { readonly modelName: string }[])),
            ),
          ]),
        );
      };
    /** `...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [User, Team])`
     * and its modifier forms, `columns.nullable(...)`,
     * `columns.id(Column.Int64.number)(...)`, `columns.nullable.id(...)(...)`. */
    export const columns: Columns<typeof Int32, false> = Chainable.create(
      Chainable.wrapFactory(columnsFactory),
      {
        nullable: { nullable: true },
        id: (options) => (id: Any) => ({ ...options, id }),
      },
    ) as unknown as Columns<typeof Int32, false>;
  }

  const temporalKinds = {
    instant: Temporal.Instant,
    plainDateTime: Temporal.PlainDateTime,
    plainDate: Temporal.PlainDate,
    plainTime: Temporal.PlainTime,
    duration: Temporal.Duration,
  } as const;

  // ------------------------------ json columns -----------------------------
  // A json column's WIRE FORM is its canonical text (keys sorted, no
  // whitespace): the encoder below produces it, the builders apply it at
  // the door, the adapter binds it raw (Postgres infers jsonb from the
  // compared column and parses), the driver is configured to hand json back
  // as text, and decode is text ONLY. A parsed object reaching decode is
  // refused: text is a member of the json domain, so "tolerating" a parsed
  // value would re-parse a stored json string ("123" the string would read
  // as 123 the number). Every json column has a schema; freeform is said
  // explicitly with effect's own `Schema.Json`. Top-level null is excluded
  // from the value type whatever the schema says: `Column.Nullable` means
  // SQL NULL and nothing else, and a stored json null is refused unless the
  // Nullable column is piped through `Column.jsonNullAsNull`.

  const jsonNullMessage =
    `Column.Json: a stored top-level json null is not a value; pipe ` +
    `Column.jsonNullAsNull onto the Column.Nullable json column to read it as null.`;

  type Node = {
    readonly _tag?: string;
    readonly annotations?: { readonly [key: string]: unknown };
    readonly typeParameters?: readonly Node[];
    readonly types?: readonly Node[];
    readonly elements?: readonly Node[];
    readonly rest?: readonly Node[];
    readonly propertySignatures?: readonly { readonly name: PropertyKey; readonly type: Node }[];
    readonly indexSignatures?: readonly { readonly type: Node }[];
    readonly thunk?: () => Node;
    /** A codec node's encoding links; the last link's `to` is the encoded
     * side's node. */
    readonly encoding?: readonly { readonly to: Node }[];
    /** A declaration's parser, kept across `annotate`. */
    readonly run?: unknown;
  };

  // The walkers below (jsonSchema, jsonFieldAt, primitiveOf, encodeSubset)
  // share one reading of a node, the runtime twin of JsonShape's: a node
  // with an encoding link is a codec and a leaf whatever its target
  // (checked FIRST, since its tag is its target's); a suspend resolves; a
  // union's value members are the ones that are not null or undefined.

  /** A union's value members. */
  const valueMembers = (node: Node): readonly Node[] =>
    (node.types ?? []).filter((member) => member._tag !== "Null" && member._tag !== "Undefined");

  /** A freeform node: `Schema.Json` (or an annotated copy of it, which
   * keeps the declaration's parser), `Schema.Unknown`, or `Schema.Any`;
   * any path under it reads as text, as JsonShape.IsFreeform says. */
  const isFreeform = (node: Node | undefined): boolean =>
    node !== undefined &&
    (node === (Schema.Json.ast as Node) ||
      (node._tag === "Declaration" && node.run === (Schema.Json.ast as Node).run) ||
      node._tag === "Unknown" ||
      node._tag === "Any");

  /** The node a path step descends from: a codec stays itself, a suspend
   * resolves, a union with one value member reads as that member, a union
   * with several stays a union (no single node to step into). */
  const descend = (node: Node | undefined): Node | undefined => {
    if (node === undefined || node.encoding !== undefined) return node;
    if (node.thunk !== undefined) return descend(node.thunk());
    if (node.types !== undefined) {
      const members = valueMembers(node);
      return members.length === 1 ? descend(members[0]) : node;
    }
    return node;
  };

  /** A node's encoder, built once per node: the nodes are immutable and
   * long-lived, so every needle leaf and every path output reuses it. */
  const encoders = new WeakMap<Node, (value: unknown) => unknown>();
  const encoderOf = (node: Node): ((value: unknown) => unknown) => {
    const cached = encoders.get(node);
    if (cached) return cached;
    const run = Schema.encodeUnknownSync(Schema.make(node as any) as any) as (
      value: unknown,
      options: { readonly reportInput: true },
    ) => unknown;
    const encode = (value: unknown): unknown => run(value, { reportInput: true });
    encoders.set(node, encode);
    return encode;
  };

  /** The leaf at the end of a path: as `descend`, except a union with
   * several value members becomes the union of exactly those members (a
   * literal union encodes and decodes every member; null and undefined
   * are the ref's own null). */
  const leafOf = (node: Node | undefined): Node | undefined => {
    if (node === undefined || node.encoding !== undefined) return node;
    if (node.thunk !== undefined) return leafOf(node.thunk());
    if (node.types !== undefined) {
      const members = valueMembers(node);
      return members.length === 1
        ? leafOf(members[0])
        : (Schema.Union(members.map((member) => Schema.make(member as any))).ast as Node);
    }
    return node;
  };

  /** Walks a json schema's AST at construction and refuses a column
   * constructor anywhere inside it, naming it and its path: json holds
   * JSON values, a column constructor names a database column type, and
   * the two are different things. Conversion inside json is a codec
   * (`Schema.decodeTo`). A node under `Schema.suspend` is not reachable
   * here; a Temporal there is refused by the canonical scan when a value
   * meets it. */
  const refuseColumnConstructors = (node: Node, path: string | undefined): void => {
    const kind = node.annotations?.["orm/kind"];
    if (typeof kind === "string") {
      const name = constructorNames[kind as Kind];
      throw new Error(
        `Column.Json: a column constructor (${name}) at ` +
          `${path === undefined ? "the top level" : `path "${path}"`}; json holds JSON ` +
          `values, so a json schema takes plain Schema nodes, and conversion is a codec ` +
          `(Schema.decodeTo).`,
      );
    }
    const under = (step: string | number) => (path === undefined ? `${step}` : `${path}.${step}`);
    for (const member of node.types ?? []) refuseColumnConstructors(member, path);
    (node.elements ?? []).forEach((element, index) =>
      refuseColumnConstructors(element, under(index)),
    );
    for (const rest of node.rest ?? []) refuseColumnConstructors(rest, under("*"));
    for (const property of node.propertySignatures ?? [])
      refuseColumnConstructors(property.type, under(`${property.name as string | number}`));
    for (const index of node.indexSignatures ?? []) refuseColumnConstructors(index.type, under("*"));
  };

  /** The constructor a kind was declared with, for refusal messages.
   * Exhaustive over `Kind`, so a new kind cannot be forgotten. */
  const constructorNames = {
    int16: "Column.Int16",
    int32: "Column.Int32",
    int64: "Column.Int64",
    float32: "Column.Float32",
    float64: "Column.Float64",
    numeric: "Column.Numeric",
    text: "Column.String",
    boolean: "Column.Boolean",
    instant: "Column.Instant",
    plainDateTime: "Column.PlainDateTime",
    plainDate: "Column.PlainDate",
    plainTime: "Column.PlainTime",
    duration: "Column.Duration",
    json: "Column.Json",
    array: "Column.Array",
  } as const satisfies { readonly [kind in Kind]: string };
  /** The constructor a column was declared with, as a refusal names it
   * (`Column.Int64.number` by its mode); undefined for an unkinded column. */
  export const constructorOf = (column: Any): string | undefined => {
    const { kind, int64Mode } = info(column);
    if (kind === undefined) return undefined;
    return kind === "int64" && int64Mode !== undefined ? `Column.Int64.${int64Mode}` : constructorNames[kind];
  };

  /** The schema's AST with every plain object node (a struct, a struct
   * inside an array or a union; not a codec, which is a leaf) given an
   * open rest index signature, so effect keeps the keys the schema does
   * not declare instead of stripping them (effect 4 has no preserve mode).
   * The rest's value type is unknown, and a freeform node (`Schema.Json`)
   * reads as unknown too: the json scan, not the schema, judges what is
   * JSON at encode, naming the path and the reason (effect's own check
   * would refuse first, with the value and no inner path). */
  const keepingUnknownKeys = (ast: SchemaAST.AST): SchemaAST.AST => {
    if (isFreeform(ast as Node)) return Schema.Unknown.ast;
    if (ast.encoding !== undefined) return ast;
    if (SchemaAST.isObjects(ast))
      return new SchemaAST.Objects(
        ast.propertySignatures.map(
          (p) => new SchemaAST.PropertySignature(p.name, keepingUnknownKeys(p.type)),
        ),
        ast.indexSignatures.length > 0
          ? ast.indexSignatures
          : [new SchemaAST.IndexSignature(Schema.String.ast, Schema.Unknown.ast)],
        ast.annotations,
        ast.checks,
        ast.encoding,
        ast.context,
        ast.encodingChecks,
      );
    if (ast._tag === "Arrays")
      return new SchemaAST.Arrays(
        ast.isMutable,
        ast.elements.map(keepingUnknownKeys),
        ast.rest.map(keepingUnknownKeys),
        ast.annotations,
        ast.checks,
        ast.encoding,
        ast.context,
        ast.encodingChecks,
      );
    if (ast._tag === "Union")
      return new SchemaAST.Union(
        ast.types.map(keepingUnknownKeys),
        ast.options,
        ast.annotations,
        ast.checks,
        ast.encoding,
        ast.context,
        ast.encodingChecks,
      );
    if (ast._tag === "Suspend") {
      // A recursive schema resolves lazily; the rewrite follows it on
      // first resolution and is kept for the node's lifetime.
      let resolved: SchemaAST.AST | undefined;
      return new SchemaAST.Suspend(
        () => (resolved ??= keepingUnknownKeys(ast.thunk())),
        ast.annotations,
        ast.checks,
        ast.encoding,
        ast.context,
      );
    }
    return ast;
  };

  /** The json column's schema type: a text codec whose target is the
   * decoded json value under the `orm/json` brand, carrying the declared
   * schema as a phantom. */
  export type JsonColumn<S extends Schema.Top> = Schema.brand<
    Schema.decodeTo<
      Schema.declareConstructor<
        JsonValue<S> & { readonly [structureKey]?: { readonly schema: S } },
        JsonValue<S> & { readonly [structureKey]?: { readonly schema: S } },
        readonly [S]
      >,
      typeof Schema.String
    >,
    "orm/json"
  >;

  /** A JSON column, wire form canonical text, kind `"json"`, built on the
   * codec primitive: decode parses the text and runs the schema with
   * unknown keys preserved (so a decoded value still equals its stored
   * row); encode runs the schema's encode (a codec field becomes its
   * encoded form), then stringifies canonically, and the scan refuses what
   * is still not JSON, naming the path. The target is an identity
   * declaration with one job: a stored top-level null is refused unless
   * the column is piped through `Column.jsonNullAsNull`, which annotates
   * the declaration the parser receives. The decoded type is the schema's
   * minus top-level null, carrying the reserved `orm/json` brand the ref
   * surface reads to narrow operators, and the schema itself as a phantom
   * the json predicates and the serializer read; every value position
   * strips both (Column.Untagged). A column constructor inside the schema
   * is refused: json holds JSON values. Freeform: `Column.Json(Schema.Json)`. */
  export const Json = <S extends Schema.Top>(schema: S): JsonColumn<S> => {
    type T = JsonValue<S> & { readonly [structureKey]?: { readonly schema: S } };
    refuseColumnConstructors(schema.ast as Node, undefined);
    // Both directions run the schema with every object node given an open
    // rest (`[key: string]: unknown`), so unknown keys survive decode and
    // encode and a decoded value still equals its stored row; the scan
    // judges what those values are at encode.
    const preserving = Schema.make(keepingUnknownKeys(schema.ast as SchemaAST.AST) as any) as Any;
    const decodeThrough = Schema.decodeUnknownSync(preserving as any) as (
      value: unknown,
      options: { readonly reportInput: true },
    ) => unknown;
    const encodeThrough = Schema.encodeUnknownSync(preserving as any) as (
      value: unknown,
      options: { readonly reportInput: true },
    ) => unknown;
    const target = Schema.declareConstructor<T>()([schema], () => (input, ast) =>
      input === null
        ? (ast as { readonly annotations?: { readonly [key: string]: unknown } }).annotations?.[
            "orm/jsonNull"
          ] === "asNull"
          ? Effect.succeed(null as unknown as T)
          : Effect.fail(new Issue.InvalidValue({ message: jsonNullMessage }, input))
        : Effect.succeed(input as T),
    );
    return codec(Schema.String, target, "json", "Column.Json", {
      decode: (text) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text) as unknown;
        } catch {
          throw new Error("malformed JSON text");
        }
        return (parsed === null ? null : decodeThrough(parsed, { reportInput: true })) as T;
      },
      encode: (value) => JsonText.canonical(encodeThrough(value, { reportInput: true })),
    }).annotate({
      "orm/jsonSchema": schema,
      // The containment needle: any subset of the shape, each leaf
      // through its own node, then canonical text.
      "orm/encodeSubset": (value: unknown) =>
        JsonText.canonical(encodeSubset(schema.ast as Node, value)),
    }) as unknown as JsonColumn<S>;
  };

  // ------------------------------ array columns -----------------------------
  // An array column's WIRE FORM is a JS array of its element column's wire
  // forms, null for a null element (array-columns.md). It is built on the
  // codec primitive like every other family: the wire node accepts the two
  // forms a driver hands back, which are disjoint (a parsed array, or
  // Postgres array text for an array type the driver does not know; an array
  // value is never a string), and the target runs every element through the
  // element column, so an element that fails is an issue whose path is its
  // index in both directions.

  /** An array column's decoded value: the element's plain value type, the
   * element column's own value type riding as a phantom. */
  export type ArrayValue<V> = ReadonlyArray<Untagged<V>> & {
    readonly [structureKey]?: {
      readonly element: V;
      readonly decoded: ReadonlyArray<Untagged<V>>;
    };
  };

  /** The array column's schema type. */
  export type ArrayColumn<E extends Any> = Schema.brand<
    Schema.decodeTo<
      Schema.declareConstructor<
        ArrayValue<E["Type"]>,
        ReadonlyArray<E["Encoded"]>,
        readonly [Schema.$Array<E>]
      >,
      typeof arrayWire
    >,
    "orm/array"
  >;

  /** The value type of an array value's element column, brands and null
   * kept: what the ref surface reads needles and `at` from. `never` for any
   * other value. */
  export type ElementOf<V> = NonNullable<V> extends { readonly [structureKey]?: infer P }
    ? P extends { readonly element: infer E }
      ? E
      : never
    : never;

  /** `unknown` for a column that can be an array's element, else the
   * refusal naming the cure. */
  export type ElementAccepts<E extends Any> = [KindOf<E["Type"]>] extends [never]
    ? Orm.TypeError<"Column.Array: the element declares no column kind; pass a Column constructor (Column.String, Column.Int32)">
    : [KindOf<E["Type"]>] extends ["json"]
      ? Orm.TypeError<"Column.Array: an array of json documents is not supported; declare Column.Json with an array schema">
      : [KindOf<E["Type"]>] extends ["array"]
        ? Orm.TypeError<"Column.Array: a nested array is not supported; declare Column.Json with an array schema">
        : unknown;

  const arrayWire = Schema.Union([Schema.String, Schema.Array(Schema.Unknown)]);

  const scalarKindOf = (element: Any): ScalarKind => {
    const { kind } = info(element);
    if (kind === undefined)
      throw new Error(
        `Column.Array: the element declares no column kind; pass a Column ` +
          `constructor (Column.String, Column.Int32).`,
      );
    if (kind === "json" || kind === "array")
      throw new Error(
        `Column.Array: ${kind === "json" ? "an array of json documents" : "a nested array"} is ` +
          `not supported; declare Column.Json with an array schema.`,
      );
    return kind;
  };

  /** One element's array text as the wire form its column decodes: what the
   * driver hands a scalar column of the same kind. Text the kind cannot be
   * read from stays text, which the element column refuses by its index. */
  const elementWire = (kind: ScalarKind, text: string): unknown => {
    if (kind === "boolean") return text === "t" || text === "true" ? true : text === "f" || text === "false" ? false : text;
    if (kind === "int64" || !numericKinds.has(kind)) return text;
    const number = globalThis.Number(text);
    return text === "" || (globalThis.Number.isNaN(number) && text !== "NaN") ? text : number;
  };

  const elementsOf = (kind: ScalarKind, value: string | readonly unknown[]): readonly unknown[] =>
    typeof value === "string"
      ? ArrayText.parse(value).map((text) => (text === null ? null : elementWire(kind, text)))
      : parsedElements(kind, value);

  /** An array the driver parsed. node-postgres 8 reads `numeric[]` into
   * numbers by default, though it returns a scalar `numeric` as text; the
   * digits are lost by then, so it is refused with the cure. */
  const parsedElements = (kind: ScalarKind, elements: readonly unknown[]): readonly unknown[] => {
    if (kind === "numeric" && elements.some((element) => typeof element === "number"))
      throw new Error(
        `the driver parsed numeric[] into JavaScript numbers, which loses digits. Have it ` +
          `return the text: node-postgres, types.setTypeParser(1231, (text) => text).`,
      );
    return elements;
  };

  const arrayFunctions = {
    /** Whether the array holds the element. */
    has: <N, D>(ref: ArrayRefWith<"has", N, D>, args: { readonly value: NoInfer<N> }): D =>
      testsOf(ref, "has").has(args.value),
    /** Whether the array holds every element of the list. */
    contains: <N, D>(ref: ArrayRefWith<"contains", N, D>, args: { readonly list: NoInfer<N> }): D =>
      testsOf(ref, "contains").contains(args.list),
    /** Whether the array holds nothing outside the list. */
    containedBy: <N, D>(ref: ArrayRefWith<"containedBy", N, D>, args: { readonly list: NoInfer<N> }): D =>
      testsOf(ref, "containedBy").containedBy(args.list),
    /** Whether the array holds at least one element of the list. */
    overlaps: <N, D>(ref: ArrayRefWith<"overlaps", N, D>, args: { readonly list: NoInfer<N> }): D =>
      testsOf(ref, "overlaps").overlaps(args.list),
    /** The number of elements, as `ref.length()`. */
    length: <D>(ref: ArrayRef & { length(): D }): D => {
      testsOf(ref, "length");
      return ref.length();
    },
    /** The element at a zero-based index, as `ref.at(index)`. */
    at: <D>(ref: ArrayRef & { at(index: number): D }, args: { readonly index: number }): D => {
      testsOf(ref, "at");
      return ref.at(args.index);
    },
    /** Postgres array text (`{a,"b c",NULL}`) read into its elements' texts,
     * null for a NULL element: for text read outside the ORM. */
    parse: ArrayText.parse,
    /** Elements written as Postgres array text, each a wire form: for text
     * written outside the ORM. */
    format: ArrayText.format,
  };

  /** An array of one element column: `Column.Array(Column.String)`,
   * `Column.Array(Column.Literal("card", "cash"))`. `Column.Nullable` on the
   * element allows null elements; on the array, a NULL column. The decoded
   * array is frozen: records share row objects. The element is any scalar
   * column constructor, a custom column included; a nested array, a json
   * element and an element with no kind are refused.
   *
   * On an array ref, `r.tags.has("a")` is a filter; the functions here give
   * the same tests as derived values, to select or group by
   * (`Column.Array.has(r.tags, { value: "a" })`). */
  // By descriptor: a function's own `length` is read-only.
  export const Array = Object.defineProperties(
    arrayColumn,
    Object.getOwnPropertyDescriptors(arrayFunctions),
  ) as typeof arrayColumn & typeof arrayFunctions;

  type ArrayRef = { readonly [ArrayOperators.tests]: object };
  type ArrayRefWith<Verb extends string, N, D> = {
    readonly [ArrayOperators.tests]: { readonly [verb in Verb]: (needle: N) => D };
  };
  const testsOf = <T extends object>(ref: { readonly [ArrayOperators.tests]: T }, verb: string): T => {
    const tests = (ref as { readonly [ArrayOperators.tests]?: T } | null | undefined)?.[
      ArrayOperators.tests
    ];
    if (tests === undefined)
      throw new Error(
        `Column.Array.${verb} takes a reference to an array column (r.tags), of its own ` +
          `model or through a singular association.`,
      );
    return tests;
  };

  // A declaration, so `Array` above can be assembled from it.
  function arrayColumn<E extends Any>(element: E & ElementAccepts<E>): ArrayColumn<E> {
    const kind = scalarKindOf(element);
    const target = Schema.declareConstructor<
      ArrayValue<E["Type"]>,
      ReadonlyArray<E["Encoded"]>
    >()([Schema.Array(element as E)], ([items]) => (input, _ast, options) =>
      Effect.map(
        SchemaParser.decodeUnknownEffect(items)(input, options),
        (decoded) => Object.freeze(decoded) as ArrayValue<E["Type"]>,
      ),
    );
    return codec(arrayWire, target, "array", "Column.Array", {
      decode: (value) => elementsOf(kind, value) as ReadonlyArray<E["Encoded"]>,
      encode: (value) => value,
    }).annotate({ "orm/element": element }) as unknown as ArrayColumn<E>;
  }

  /** The element column of an array column, through `Nullable`; undefined
   * for any other column. */
  export const elementOf = (column: Any): Any | undefined => {
    const ast = column.ast as Parameters<typeof nodeAnnotations>[0] &
      Parameters<typeof nullableMember>[0];
    const member = (nullableMember(ast) as Parameters<typeof nodeAnnotations>[0]) ?? ast;
    return nodeAnnotations(member)["orm/element"] as Any | undefined;
  };

  /** A value as it stands in a row, in its column's wire form: array text
   * read into the elements' wire forms, anything else as it is. For a
   * consumer that reads rows without decoding them. */
  export const wireOf = (columnOf: () => Any | undefined, value: unknown): unknown => {
    // Asked of every text a matcher reads, so the cheap test is first and
    // the column is looked up only for text that can be an array's.
    if (typeof value !== "string" || (value[0] !== "{" && value[0] !== "[")) return value;
    const column = columnOf();
    const element = column === undefined ? undefined : elementOf(column);
    return element === undefined ? value : elementsOf(scalarKindOf(element), value);
  };

  /** Encodes any SUBSET of a json schema's shape, the runtime twin of
   * JsonShape.Subset: recurses through structs (declared keys only; an
   * unknown key passes as is for the scan to judge) and arrays (elements
   * by position, the rest node otherwise; a non-array value under an array
   * node is the containment needle's one-element form and walks as the
   * element would), looks through nullable and optional unions, and
   * encodes every leaf through its own node, so a codec field's instance
   * becomes its encoded form while a partial never meets whole-value
   * validation. A codec node (any node with an encoding link) is a leaf,
   * encoded whole, whatever its target's shape. */
  const encodeSubset = (node: Node | undefined, value: unknown): unknown => {
    if (node === undefined || value === null || value === undefined) return value;
    // Freeform: any JSON, and the scan (naming the path) judges what is.
    if (isFreeform(node)) return value;
    if (node.encoding !== undefined)
      return encoderOf(node)(value);
    if (node.thunk !== undefined) return encodeSubset(node.thunk(), value);
    if (node.types !== undefined) {
      const members = valueMembers(node);
      if (members.length === 1) return encodeSubset(members[0], value);
      // A structural value walks the member of its shape; a primitive
      // encodes through the whole union, whichever member it is.
      const structural = globalThis.Array.isArray(value)
        ? members.find((candidate) => candidate._tag === "Arrays")
        : typeof value === "object"
          ? members.find((candidate) => candidate._tag === "Objects")
          : undefined;
      return structural === undefined
        ? encoderOf(node)(value)
        : encodeSubset(structural, value);
    }
    if (node._tag === "Arrays") {
      const elements = node.elements ?? [];
      const rest = node.rest ?? [];
      if (!globalThis.Array.isArray(value)) return encodeSubset(elements[0] ?? rest[0], value);
      return value.map((element, index) => encodeSubset(elements[index] ?? rest[0], element));
    }
    if (node._tag === "Objects") {
      if (typeof value !== "object" || globalThis.Array.isArray(value)) return value;
      const members = value as { readonly [key: string]: unknown };
      const out: { [key: string]: unknown } = {};
      const index = node.indexSignatures?.[0];
      for (const key of Object.keys(members)) {
        const property = node.propertySignatures?.find((p) => p.name === key);
        out[key] = encodeSubset(property?.type ?? index?.type, members[key]);
      }
      return out;
    }
    return encoderOf(node)(value);
  };

  /** A json column's decoded value: the schema's type minus top-level
   * null. Nothing under it is a column, so nothing under it is branded. */
  export type JsonValue<S extends Schema.Top> = Exclude<S["Type"], null>;

  /** The schema a json value type was declared with: what the builder's
   * json predicates and the serializer walk. `never` for any other value. */
  export type JsonSchemaOf<V> = NonNullable<V> extends { readonly [structureKey]?: infer P }
    ? P extends { readonly schema: infer S extends Schema.Top }
      ? S
      : never
    : never;

  /** The json declaration under a column: the column's own codec node when
   * it is a json column, else the first node down its encoding links that
   * is one (a custom column over a json base); through `Nullable`. */
  const jsonDeclaration = (node: Node | undefined): Node | undefined => {
    const start = descend(node);
    if (start === undefined) return undefined;
    if (nodeAnnotations(start)["orm/jsonSchema"] !== undefined) return start;
    for (const link of start.encoding ?? []) {
      const found = jsonDeclaration(link.to);
      if (found !== undefined) return found;
    }
    return undefined;
  };

  /** The schema a json column was declared with, through `Nullable` and
   * through a codec over it; undefined for a column that is not json. */
  export const jsonSchema = (column: Any): Any | undefined => {
    const declaration = jsonDeclaration(column.ast as Node);
    return declaration === undefined
      ? undefined
      : (nodeAnnotations(declaration)["orm/jsonSchema"] as Any | undefined);
  };

  /** The output column for a json path: the leaf node itself, kinded by
   * the wire primitive its encoded side is, so a comparison value encodes
   * through the leaf's own codec at the door and a result decodes back
   * through it. Built once per leaf node (jsonFieldAt memoizes the node). */
  export const jsonPathOutput = (field: {
    readonly node: Any;
    readonly kind: "text" | "float64" | "boolean";
  }): Any => {
    const cached = pathOutputs.get(field.node);
    if (cached) return cached;
    const output = field.node.annotate({ "orm/kind": field.kind });
    pathOutputs.set(field.node, output);
    return output;
  };
  const pathOutputs = new WeakMap<Any, Any>();

  /** Reads a stored top-level json null as null, the value SQL NULL
   * decodes to, on a `Column.Nullable(Column.Json(...))` column:
   * `Column.Nullable(Column.Json(S)).pipe(Column.jsonNullAsNull)`. A
   * compatibility flag for data written outside the ORM, which never writes
   * one; the documented cost is that the matcher's `isNull()` then matches
   * such a row while SQL does not. The decoder reads the flag off the json
   * declaration node, which is the wrapper's member, so this pipe takes the
   * wrapper apart, annotates the member, and rebuilds it; anything else is
   * refused here, naming the requirement. */
  export const jsonNullAsNull = <S extends Schema.NullOr<Schema.Top>>(
    column: S,
  ): S["Rebuild"] => {
    const members = (column as unknown as { readonly members?: readonly Schema.Top[] })
      .members;
    const member = members?.find((candidate) => candidate.ast._tag !== "Null");
    if (column.ast._tag !== "Union" || members?.length !== 2 || member === undefined)
      throw new Error(
        `Column.jsonNullAsNull applies to Column.Nullable(Column.Json(...)) only; ` +
          `this column is not Column.Nullable.`,
      );
    if (info(member).kind !== "json")
      throw new Error(
        `Column.jsonNullAsNull applies to Column.Nullable(Column.Json(...)) only; ` +
          `the wrapped column is not a json column.`,
      );
    // The wrapper's own annotations (meta, tags, a default) ride onto the
    // rebuilt wrapper; only the member changes.
    const wrapperAnnotations =
      (column.ast as { readonly annotations?: { readonly [key: string]: unknown } })
        .annotations ?? {};
    return Schema.NullOr(member.annotate({ "orm/jsonNull": "asNull" })).annotate(
      wrapperAnnotations,
    ) as S["Rebuild"];
  };

  /** What a json column's schema says at a path, the runtime twin of
   * JsonShape: the leaf node with the wire primitive its encoded side is
   * (a codec's last encoding link decides; a string literal union is text),
   * `"subtree"` for a struct or array node or a codec encoded as one,
   * `"freeform"` once the walk enters a `Schema.Json` node (any path there
   * reads as text), or undefined when the schema says nothing (a missing
   * key, a scalar reached early, a codec leaf stepped into, an encoded
   * side that is not a JSON scalar). Walks `Objects`, `Arrays`, the value
   * member of unions, and `Suspend`; never steps into a codec. */
  export const jsonFieldAt = (
    column: Any,
    path: readonly (string | number)[],
  ):
    | { readonly node: Any; readonly kind: "text" | "float64" | "boolean" }
    | "subtree"
    | "freeform"
    | undefined => {
    // Memoized per column and path: the result is read on every `at`
    // call, and the leaf node (a fresh union for a multi-member union)
    // must be one object so the output built over it can be memoized too.
    const paths = fieldsAt.get(column) ?? new Map<string, FieldAt>();
    fieldsAt.set(column, paths);
    const key = JSON.stringify(path);
    if (paths.has(key)) return paths.get(key);
    const found = fieldAt(column, path);
    paths.set(key, found);
    return found;
  };
  type FieldAt = ReturnType<typeof jsonFieldAt>;
  const fieldsAt = new WeakMap<Any, Map<string, FieldAt>>();

  const fieldAt = (column: Any, path: readonly (string | number)[]): FieldAt => {
    let node: Node | undefined = jsonSchema(column)?.ast as Node | undefined;
    for (const step of path) {
      node = descend(node);
      if (node === undefined) return undefined;
      if (isFreeform(node)) return "freeform";
      if (node.encoding !== undefined) return undefined; // a codec is a leaf
      if (node._tag === "Objects") {
        const property = node.propertySignatures?.find((p) => p.name === `${step}`);
        node = property?.type ?? node.indexSignatures?.[0]?.type;
      } else if (node._tag === "Arrays") {
        const index = Derived.arrayStep(step);
        if (index === undefined) return undefined;
        node = (index >= 0 ? node.elements?.[index] : undefined) ?? node.rest?.[0];
      } else return undefined;
    }
    const leaf = leafOf(node);
    if (isFreeform(leaf)) return "freeform";
    const kind = primitiveOf(leaf);
    return kind === undefined
      ? undefined
      : kind === "subtree"
        ? "subtree"
        : { node: Schema.make(leaf as any) as Any, kind };
  };

  /** The wire primitive a node's encoded side is, every union member
   * agreeing; `"subtree"` for a structural node. */
  const primitiveOf = (
    node: Node | undefined,
  ): "text" | "float64" | "boolean" | "subtree" | undefined => {
    if (node === undefined) return undefined;
    if (isFreeform(node)) return "text";
    if (node.encoding !== undefined)
      return primitiveOf(node.encoding[node.encoding.length - 1]!.to);
    if (node.thunk !== undefined) return primitiveOf(node.thunk());
    if (node.types !== undefined) {
      const members = valueMembers(node).map(primitiveOf);
      return members.length > 0 && members.every((member) => member === members[0])
        ? members[0]
        : undefined;
    }
    switch (node._tag) {
      case "String":
        return "text";
      case "Number":
        return "float64";
      case "Boolean":
        return "boolean";
      case "Literal": {
        const literal = (node as { readonly literal?: unknown }).literal;
        return typeof literal === "string"
          ? "text"
          : typeof literal === "number"
            ? "float64"
            : typeof literal === "boolean"
              ? "boolean"
              : undefined;
      }
      case "Objects":
      case "Arrays":
        return "subtree";
      default:
        return undefined;
    }
  };

  // ----------------------------- identity tags ---------------------------
  // Ids should not be assignable across models. `define` tags the id
  // column's type with `${modelName}.id` automatically, and foreign keys
  // tag with a THUNK of the target class (`Column.foreignKey(() => User)`) or
  // `Model.self`. The substrate is effect's own `Schema.brand`: the tag
  // intersects the column's decoded Type with a nominal brand and rides
  // the AST annotations (introspectable as `Column.info(...).tags`), so
  // everything downstream inherits it through `Column.Props`.
  //
  // The thunk is the code-splitting constraint (renamable-references.md):
  // the class is read after module load, never in the TDZ, and the babel
  // transform rewrites it into a dynamic import exactly as it does an
  // association target. So the runtime tag resolves LAZILY: a static thunk
  // resolves on the first read of `tags`, a settled split import resolves,
  // an unsettled one is omitted (and the fk check skips it), never guessed.
  // The self token brands with the reserved sentinel `orm/self`, which
  // `define` rewrites to the model's own id tag (type and runtime).
  //
  // Tags are assignability guards only: no runtime validation, no wire
  // effect, no bearing on dbType. An untagged value (a literal, a plain
  // number) still flows into tagged positions.

  /** The tags a targets list declares: `${modelName}.id` per class, the
   * `orm/self` sentinel for `Model.self` (rewritten by `define`). */
  export type TagNames<Targets> = Targets extends readonly (infer T)[]
    ? T extends { readonly modelName: infer N extends string }
      ? `${N}.id`
      : T extends Self
        ? "orm/self"
        : never
    : never;

  // The value-type rule (2026-10-24): a foreign key holds its target's id,
  // so the column's value type must equal each target's id type, read as
  // the kind brand plus the decoded value (the two `Int64` modes share a
  // kind and differ in value; `Int16` and `Int32` share a value and differ
  // in kind). Null is set aside: `Nullable` wraps outside the tag. The
  // combinator compares the class targets of a thunk; `Model.self` is
  // compared by `define` (`Define.SelfIdAgrees`), since a column cannot
  // read its own model's id during its own definition. Refused by name
  // where the column schema would be, so the error reads at the
  // declaration (the project's refusal shape, `Orm.TypeError`).
  /** The constructor a value type was declared with ("Column.Int32"), as
   * the runtime's `constructorOf` names it. */
  type ConstructorName<V> = KindOf<V> extends "int64"
    ? [V] extends [bigint]
      ? "Column.Int64.bigint"
      : "Column.Int64.number"
    : (typeof constructorNames)[KindOf<V>];
  /** The same with its article, as the refusal reads it ("a Column.Int32
   * column", "an unkinded column"). */
  type ConstructorOf<V> = [KindOf<V>] extends [never] ? "an unkinded column" : `a ${ConstructorName<V>} column`;
  /** The value a column stores, null set aside. */
  type StoredValue<S extends Any> = NonNullable<S["Type"]>;
  type Eq<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
  /** Whether a column may hold an id of value type `Id`: the same kind and
   * the same decoded value. The runtime compares the constructor alone
   * (`constructorOf`); the decoded value is the type's own, stricter,
   * comparison, so a literal, a codec or a refinement on one side is
   * refused here and passes at runtime (the safe direction). */
  export type ForeignKeyAgrees<S extends Any, Id> = Eq<KindOf<StoredValue<S>>, KindOf<Id>> extends true
    ? Eq<Untagged<StoredValue<S>>, Untagged<Id>>
    : false;
  /** The refusal of the value-type rule, naming the target whose id
   * disagrees and what disagreed: the constructors when they differ, else
   * the decoded values (the constructors agree, so naming them twice would
   * read as a contradiction), with the cure. */
  export type ForeignKeyRefusal<S extends Any, N extends string, Id> = Eq<
    ConstructorOf<Id>,
    ConstructorOf<StoredValue<S>>
  > extends true
    ? Orm.TypeError<`a foreign key holds its target's id: ${N}'s id and this column are both ${ConstructorName<Id>} columns but decode to different values (a literal, a codec or a refinement on one side); declare the column exactly as ${N}'s id`>
    : Orm.TypeError<`a foreign key holds its target's id: ${N}'s id is ${ConstructorOf<Id>} and this column is ${ConstructorOf<StoredValue<S>>}; declare the column with ${N}'s id constructor`>;
  /** `never` when the column may hold `Id`, else the refusal: the one
   * reader `foreignKey`'s overloads (per target) and `define`'s `Model.self`
   * comparison share. */
  export type RefusedFor<S extends Any, N extends string, Id> = ForeignKeyAgrees<S, Id> extends true
    ? never
    : ForeignKeyRefusal<S, N, Id>;
  type IdOf<C extends Class> = NonNullable<InstanceType<C>["id" & keyof InstanceType<C>]>;
  /** The class targets among `C` whose id disagrees with the column; a
   * target without an id column, or `Model.self`, is not compared here. */
  type Disagreeing<S extends Any, C> = C extends Class
    ? "id" extends keyof InstanceType<C>
      ? ForeignKeyAgrees<S, IdOf<C>> extends true
        ? never
        : C
      : never
    : never;
  /** `Out` when every class target's id agrees with the column, else the
   * refusal for the first that disagrees. */
  export type ForeignKeyChecked<S extends Any, C, Out> = 0 extends 1 & C
    ? Out
    : [Disagreeing<S, C>] extends [never]
      ? Out
      : Disagreeing<S, C> extends infer D extends Class & { readonly modelName: string }
        ? ForeignKeyRefusal<S, D["modelName"], IdOf<D>>
        : never;

  /** Tags a column with the identity it stores:
   * `userId: Column.Int64.number.pipe(Column.foreignKey(() => User))`, or
   * `Column.foreignKey(Model.self)` for the model's own id. A nullable
   * foreign key reads the same with the tag inside `Column.Nullable`
   * (`Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => User)))`)
   * or piped after it: the tag is put on the value inside the union with
   * null either way. A brand that is not a model's id tag is
   * `Schema.brand` directly.
   *
   * The list form, `Column.foreignKey(() => [User, Team])`, is a column
   * storing the id of ONE of several models (a polymorphic id column):
   * one brand whose key is the union of the targets' tags, so the value
   * may be either identity and `TagOf` reads both. `Model.self` may be
   * listed. Stacking two single forms instead means "both" (a shared
   * primary key is every identity it is tagged with).
   *
   * A foreign key holds its target's id: the column's value type must
   * equal every target's id type (`ForeignKeyChecked`), refused by name at
   * the declaration; `define` compares `Model.self`. */
  export const foreignKey: {
    <C extends { readonly modelName: string }>(
      target: () => C,
    ): <S extends Any>(column: S) => ForeignKeyChecked<S, C, Marked<S, `${C["modelName"]}.id`>>;
    (self: Self): <S extends Any>(column: S) => Marked<S, "orm/self">;
    <const Targets extends readonly ({ readonly modelName: string } | Self)[]>(
      targets: () => Targets,
    ): <S extends Any>(column: S) => ForeignKeyChecked<S, Targets[number], Marked<S, TagNames<Targets>>>;
  } = (target: unknown) => {
    if (!isSelf(target) && typeof target !== "function")
      throw new Error(
        `Column.foreignKey takes a thunk of the model class (() => User) or Model.self; ` +
          `a brand that is not a model's id tag is Schema.brand.`,
      );
    const tagged = (column: Any): Any => {
      // The sentinel rides as an annotation (effect 4 keeps a brand on the
      // schema object only, never in the AST) and as the type-level brand.
      if (isSelf(target)) return column.annotate({ "orm/self": true }).pipe(Schema.brand("orm/self"));
      const existing = nodeAnnotations(column.ast as Parameters<typeof nodeAnnotations>[0])[
        "orm/tagTargets"
      ];
      return column.annotate({
        "orm/tagTargets": [...(globalThis.Array.isArray(existing) ? existing : []), target],
      });
    };
    return (column: Any): any => onNullableMember(column, tagged) ?? tagged(column);
  };

  /** A `Nullable` column with `apply` run on the schema inside the union
   * and the wrapper's own checks and annotations kept; undefined for a column that is
   * no such union (a `Schema.brand` over one included). */
  const onNullableMember = (column: Any, apply: (member: Any) => Any): Any | undefined => {
    if (nullableMember(column.ast as Parameters<typeof nullableMember>[0]) === undefined) return undefined;
    const member = (column as unknown as { readonly members?: readonly Any[] }).members?.find(
      (candidate) => candidate.ast._tag !== "Null",
    );
    if (member === undefined) return undefined;
    const applied = apply(member);
    if (applied === member) return column;
    const checks = (column.ast as SchemaAST.AST).checks;
    const union = Schema.NullOr(applied);
    return (checks === undefined ? union : union.check(...(checks as unknown as Parameters<typeof union.check>))).annotate(
      nodeAnnotations(column.ast as Parameters<typeof nodeAnnotations>[0]),
    ) as Any;
  };

  /** A thunk's model names, resolved once per thunk: a class answers at
   * once; a promise (the babel transform's dynamic import) answers when
   * it settles and is omitted until then; a thunk whose class is still in
   * its TDZ (read at define time) is retried on the next read. A thunk
   * that yields anything but a model class (or, in the list form, a list
   * of classes and `Model.self`), or an import that fails, is refused by
   * name on the read that learns it: a tag that silently reported nothing
   * would let the fk check pass on a wrong declaration. `Model.self` in a
   * list stands for the owner, whose name `define` stamps on the column
   * (`orm/owner`); outside a model nothing names it and it is omitted. A
   * target listed twice is refused by name once both names are known. */
  type TagItem = { name?: string; self?: true; error?: Error; pending?: Promise<void> };
  const tagTargets = new WeakMap<() => unknown, readonly TagItem[]>();
  const modelNameOf = (value: unknown): string | undefined =>
    typeof value === "function" &&
    typeof (value as { readonly modelName?: unknown }).modelName === "string"
      ? (value as unknown as { readonly modelName: string }).modelName
      : undefined;
  const notAModel = (value: unknown): Error =>
    new Error(
      `Column.foreignKey: the thunk returned something that is not a model class (a class with a ` +
        `static modelName): ${typeof value === "function" ? (value as { name?: string }).name || "a function" : globalThis.String(value)}.`,
    );
  const tagItem = (value: unknown, listed: boolean): TagItem => {
    if (listed && isSelf(value)) return { self: true };
    const item: TagItem = { name: modelNameOf(value) };
    if (item.name !== undefined) return item;
    if (typeof (value as PromiseLike<unknown> | undefined)?.then !== "function") throw notAModel(value);
    item.pending = Promise.resolve(value).then(
      (cls) => {
        item.name = modelNameOf(cls);
        if (item.name === undefined) item.error = notAModel(cls);
      },
      (error: unknown) => {
        item.error = new Error(
          `Column.foreignKey: the target import failed: ${error instanceof Error ? error.message : globalThis.String(error)}`,
          { cause: error },
        );
      },
    );
    return item;
  };
  /** A tags read on a column naming `Model.self` that no model owns yet:
   * nothing names the model, so the read refuses by name rather than
   * omit the tag (`define` owns the column before it reads tags). */
  const unownedSelf = (): never => {
    throw new Error(
      `Column.foreignKey: Model.self names the model that owns the column; ` +
        `declare the column inside Model.define, or name the class.`,
    );
  };
  /** The tag thunks a column declares (its own and its `Nullable`
   * member's), with the owner `define` stamped, and whether the single
   * self form is still unowned (`orm/self` not yet rewritten). */
  const tagThunksOf = (
    column: Any,
  ): {
    readonly brands: readonly string[];
    readonly thunks: readonly (() => unknown)[];
    readonly owner: string | undefined;
    readonly unownedSelf: boolean;
  } => {
    const ast = column.ast as Parameters<typeof nodeAnnotations>[0] & Parameters<typeof nullableMember>[0];
    const member = nullableMember(ast);
    const merged = {
      ...(member === undefined ? undefined : nodeAnnotations(member as Parameters<typeof nodeAnnotations>[0])),
      ...nodeAnnotations(ast),
    };
    return {
      brands: globalThis.Array.isArray(merged["orm/tags"]) ? (merged["orm/tags"] as readonly string[]) : [],
      thunks: globalThis.Array.isArray(merged["orm/tagTargets"]) ? (merged["orm/tagTargets"] as readonly (() => unknown)[]) : [],
      owner: typeof merged["orm/owner"] === "string" ? merged["orm/owner"] : undefined,
      unownedSelf: merged["orm/self"] === true,
    };
  };
  /** The column's tags when every element of its thunks is known without
   * waiting (a class, a settled split import), undefined while one is
   * still pending or a thunk's class is still in its TDZ: `settledTags`'s
   * synchronous sibling, for a reader (`ref`). A refusal the read raises
   * is thrown. */
  export const peekTags = (column: Any): readonly string[] | undefined => {
    const { brands, thunks, owner, unownedSelf: unowned } = tagThunksOf(column);
    if (unowned) unownedSelf();
    // resolved once: the names read here are the ones `info` would read
    const names = resolvedTagNames(thunks, owner);
    for (const thunk of thunks) {
      const items = tagTargets.get(thunk);
      if (items === undefined) return undefined;
      for (const item of items)
        if (item.pending !== undefined && item.name === undefined && item.error === undefined) return undefined;
    }
    return [...new Set([...brands, ...names])];
  };
  /** The column's tags once every split element of its thunks has
   * settled: the lazy read, awaited, for a check that must see a
   * code-split target (a polymorphic id column's tags against the
   * member's targets at resolution). A refusal the read raises is thrown. */
  export const settledTags = async (column: Any): Promise<readonly string[]> => {
    const { thunks, owner, unownedSelf: unowned } = tagThunksOf(column);
    if (unowned) unownedSelf();
    resolvedTagNames(thunks, owner);
    await Promise.all(thunks.flatMap((thunk) => (tagTargets.get(thunk) ?? []).map((item) => item.pending ?? Promise.resolve())));
    return [...(info(column).tags ?? [])];
  };
  const resolvedTagNames = (thunks: readonly (() => unknown)[], owner: string | undefined): string[] => {
    const names: string[] = [];
    for (const thunk of thunks) {
      let items = tagTargets.get(thunk);
      if (items === undefined) {
        let value: unknown;
        try {
          value = thunk();
        } catch (error) {
          if (error instanceof ReferenceError) continue;
          throw error;
        }
        if (globalThis.Array.isArray(value) && value.length === 0)
          throw new Error(`Column.foreignKey: the targets list is empty; list at least one target.`);
        items = globalThis.Array.isArray(value) ? value.map((element) => tagItem(element, true)) : [tagItem(value, false)];
        tagTargets.set(thunk, items);
      }
      const resolved: string[] = [];
      for (const item of items) {
        if (item.error !== undefined) throw item.error;
        const name = item.self === true ? (owner ?? unownedSelf()) : item.name;
        if (name === undefined) continue;
        if (resolved.includes(name))
          throw new Error(`Column.foreignKey: the targets list names ${name} twice; list each target once.`);
        resolved.push(name);
      }
      for (const name of resolved) names.push(`${name}.id`);
    }
    return names;
  };

  /** The column with one more tag in its `orm/tags` annotation (the
   * runtime side of a tag; the type-level brand is the caller's). Only
   * the declared tags are copied, never a thunk's resolved name, which
   * keeps resolving on its own. */
  export const withTag = (column: Any, tag: string): Any => {
    const existing = nodeAnnotations(column.ast as Parameters<typeof nodeAnnotations>[0])["orm/tags"];
    const tags = globalThis.Array.isArray(existing) ? (existing as readonly string[]) : [];
    return tags.includes(tag) ? column : column.annotate({ "orm/tags": [...tags, tag] });
  };

  /** `define`'s runtime half of ownership: the reserved `orm/self` brand
   * becomes the model's own id tag, and a column whose tag thunks may list
   * `Model.self` learns the owner's name (`orm/owner`), which the lazy
   * resolution substitutes for the token. The two are independent (a
   * stacked self form over a list naming `Model.self` gets both), and both
   * apply on the column and on its `Nullable` member (rebuilt, the
   * wrapper's own annotations kept, a `Schema.brand` over the wrapper
   * branded again); untouched when neither applies. */
  // `Schema.brand` for a key read at runtime (its signature wants a literal)
  const rebrand = Schema.brand as unknown as (identifier: string) => (schema: Any) => Any;
  export const own = (column: Any, name: string): Any => {
    const annotations = nodeAnnotations(column.ast as Parameters<typeof nodeAnnotations>[0]);
    let owned = column;
    if (annotations["orm/tagTargets"] !== undefined) owned = owned.annotate({ "orm/owner": name });
    if (annotations["orm/self"] === true) owned = withTag(owned.annotate({ "orm/self": false }), `${name}.id`);
    const nullable = onNullableMember(owned, (member) => own(member, name));
    if (nullable !== undefined) return nullable;
    if (nullableMember(column.ast as Parameters<typeof nullableMember>[0]) === undefined) return owned;
    // `Schema.brand` wraps the union without members of its own: the
    // brand's schema is owned and branded again
    const shape = column as unknown as { readonly schema?: Any; readonly identifier?: string };
    if (shape.schema === undefined || typeof shape.identifier !== "string") return owned;
    const inner = own(shape.schema, name);
    return inner === shape.schema
      ? owned
      : rebrand(shape.identifier)(inner).annotate(nodeAnnotations(owned.ast as Parameters<typeof nodeAnnotations>[0]));
  };

  /** The tag names a value's type carries (`"User.id"`), `never` when
   * untagged. Distributes over unions, so a nullable column reports its
   * value member's tags. */
  export type TagOf<V> = V extends Brand.Brand<infer K> ? Exclude<K, `orm/${string}`> : never;

  /** The key-name stamp: `define` re-brands every TAGGED column, every
   * discriminator and every single-column polymorphic reference with
   * `orm/prop:<property>` (through `Nullable`), so a picked key
   * (`foreignKey: () => this.payRef`, `{ type, id }`, `{ ref }`) carries
   * its own name at the type level and the payload types read it
   * (`NameOf`) instead of guessing from column tags. A plain column gets
   * no stamp (a picked belongsTo key must carry its target's tag,
   * `Association.OwnForeignKey`; stamping every column would put the
   * brand in every hover); `Untagged` strips it with every other `orm/`
   * brand and `TagOf` never reports it. Type-level only, like every stamp
   * `define` applies. */
  export type Named<C, P extends string> = C extends Schema.Top
    ? Stamped<C["Type"]> extends true
      ? C extends Schema.NullOr<infer I extends Schema.Top>
        ? Schema.NullOr<Schema.brand<I["Rebuild"], `orm/prop:${P}`>>
        : Schema.brand<C["Rebuild"], `orm/prop:${P}`>
      : C
    : C;
  /** Which columns the stamp covers (polymorphic-tags design point 5): a
   * column carrying an identity tag, the `orm/discriminator` brand or the
   * `orm/polymorphicRef` brand, so every column a reference member can
   * pick carries its name. */
  type Stamped<V> = [TagOf<NonNullable<V>>] extends [never]
    ? IsDiscriminator<V> extends true
      ? true
      : IsPolymorphicRef<V>
    : true;
  /** The property name a stamped value type carries, `never` when the
   * value is unstamped (untagged, or not a model's column). Distributes
   * over a union of values (a narrowed literal union), null and undefined
   * set aside. */
  export type NameOf<V> = V extends null | undefined
    ? never
    : V extends Brand.Brand<infer K>
      ? K extends `orm/prop:${infer P}`
        ? P
        : never
      : never;

  /** The stored column name a value type carries (`Column.name`), `never`
   * when the column takes the snake_case rule. Read like `NameOf`. */
  export type ColumnNameOf<V> = V extends null | undefined
    ? never
    : V extends Brand.Brand<infer K>
      ? K extends `orm/column:${infer N}`
        ? N
        : never
      : never;

  /** Whether a value type carries the `orm/<B>` brand (on its non-null
   * member); a wide brand key names nothing. */
  type HasBrand<V, B extends string> = [NonNullable<V>] extends [Brand.Brand<infer K>]
    ? string extends K
      ? false
      : B extends K
        ? true
        : false
    : false;

  // The write-side declarations (writes.md §3), read off a value type.
  /** Database-generated (`Column.generated`). */
  export type IsGenerated<V> = HasBrand<V, "orm/generated">;
  /** Declares a database default (`Column.defaultTo`). */
  export type IsDefaulted<V> = HasBrand<V, "orm/default">;
  /** App-generated (`Column.generate`, the timestamp presets, a `.generate`
   * block). */
  export type IsGenerate<V> = HasBrand<V, "orm/generate">;
  /** Generated by a `.generate` step (the model's, or a trait's that
   * `.with` applies to the host), as opposed to a generator piped on the
   * column (`Column.generate`). `.with`'s collision check reads it to
   * find the trait's own generators: a piped generator is stored on the
   * column schema, and spreading `...T.columns` copies it into the host's
   * column. */
  export type IsGenerateBlock<V> = HasBrand<V, "orm/generateBlock">;
  /** Written once (`Column.immutable`, `Column.createdAt`). */
  export type IsImmutable<V> = HasBrand<V, "orm/immutable">;
  /** The optimistic lock (`Column.lockVersion`). */
  export type IsLockVersion<V> = HasBrand<V, "orm/lockVersion">;
  /** The generator's `{ e, r }` pair for an app-generated column, read off
   * the phantom; `never` for every other column. */
  // Both phantom readers test the brand first: a function type (a method
  // on the instance) satisfies an all-optional object type, so the phantom
  // alone cannot tell a generated column from a hook.
  export type GeneratorOf<V> = IsGenerate<V> extends true
    ? NonNullable<V> extends { readonly [generateKey]?: infer P }
      ? P extends { readonly e: infer E; readonly r: infer R }
        ? { readonly e: E; readonly r: R }
        : never
      : never
    : never;
  /** Whether the column is filled from the ROW on update (a `.generate`
   * block entry with `onUpdate`): a bulk update has no row to offer it,
   * so `updateAll` and the upsert update arm refuse the model unless the
   * changes supply the column (writes.md §2). */
  export type IsRowUpdateGenerated<V> = IsGenerate<V> extends true
    ? NonNullable<V> extends { readonly [generateKey]?: infer P }
      ? P extends { readonly row: true }
        ? true
        : false
      : false
    : false;
  /** Whether the column form's generator runs on update too
   * (`Column.generate(make, { onUpdate: true })`, `Column.updatedAt`): the
   * column is written on every update and on the conflict branch of an
   * upsert, so a supplied value counts as written there
   * (`Payload.DefaultUpdateSet`). */
  export type IsUpdateGenerated<V> = IsGenerate<V> extends true
    ? NonNullable<V> extends { readonly [generateKey]?: infer P }
      ? P extends { readonly onUpdate: true }
        ? true
        : false
      : false
    : false;

  /** Whether a value type is a polymorphic discriminator (the columns
   * layout's type column, `Column.PolymorphicRef.discriminator` or the
   * spread): it carries the `orm/discriminator` brand. Not a kind, so
   * `KindOf` reads past it; `orm/`-prefixed, so `TagOf` excludes it. */
  export type IsDiscriminator<V> = HasBrand<V, "orm/discriminator">;
  /** Whether a value type is a single-column polymorphic reference
   * (`Column.PolymorphicRef.delimited` or `.json`): the
   * `orm/polymorphicRef` brand. */
  export type IsPolymorphicRef<V> = HasBrand<V, "orm/polymorphicRef">;

  /** Strips the json schema phantom off a value type. The intersection
   * splitting trick `Brand.Unbranded` uses does not factor an optional
   * key out, but the phantom carries the schema, and the schema's own
   * type minus top-level null IS the plain value type, exact for a
   * literal union or a tuple too. */
  type StripStructure<U> = U extends { readonly [structureKey]?: infer P }
    ? P extends { readonly decoded: infer D }
      ? D
      : P extends { readonly schema: infer S extends Schema.Top }
        ? JsonValue<S>
        : U
    : U;

  /** The generator phantom as the exact constituent the value type
   * carries (`unknown` when it carries none), so it can be split off
   * beside the brands. */
  type GeneratePhantomOf<V> = V extends { readonly [generateKey]?: infer P }
    ? { readonly [generateKey]?: P }
    : unknown;

  /** Every brand key a value type carries, `orm/` ones included. */
  export type BrandKeys<V> = V extends Brand.Brand<infer K> ? K : never;

  /** `define`'s type-level half of `Model.self` (Define.ts `Owned`): the
   * brand whose key is the sentinel (`Column.foreignKey(Model.self)`) or
   * includes it (the list form, `Column.foreignKey(() => [Model.self,
   * User])`) is rebuilt with the sentinel replaced by the model's id tag
   * and the other keys kept; brands piped on top are rebuilt around it.
   * The generate wrapper (`Generated`: a brand over the schema beside a
   * `Type` override carrying the phantom) is walked by reading the inner
   * brand back through `schema` and the keys it added, never by inferring
   * through the intersection, and rebuilt in the same shape. A wrapper the
   * walk cannot see through stacks the tag instead. */
  export type OwnSelf<C extends Schema.Top, Tag extends string> = C extends Schema.brand<
    infer I extends Schema.Top,
    infer K extends string
  >
    ? "orm/self" extends K
      ? // the sentinel rewritten here, AND beneath: a single self form may
        // be stacked over a list that names the self too (the shape
        // single-table inheritance wants, both resolving to the owner)
        Schema.brand<OwnSelfInner<I, Tag>, Exclude<K, "orm/self"> | Tag>
      : Schema.brand<OwnSelfInner<I, Tag>, K>
    : // a Nullable beneath a brand (`define` unwraps only the outermost one)
      C extends Schema.NullOr<infer I extends Schema.Top>
      ? Schema.NullOr<OwnSelf<I, Tag>>
      : [NonNullable<C["Type"]>] extends [Brand.Brand<"orm/self">]
        ? Schema.brand<C["Rebuild"], Tag>
        : C;
  type OwnSelfInner<I extends Schema.Top, Tag extends string> = I["Type"] extends {
    readonly [generateKey]?: infer P;
  }
    ? I extends { readonly schema: infer S extends Schema.Top }
      ? OwnSelf<Schema.brand<S, Exclude<BrandKeys<I["Type"]>, BrandKeys<S["Type"]>> & string>, Tag> & {
          readonly Type: OwnSelf<
            Schema.brand<S, Exclude<BrandKeys<I["Type"]>, BrandKeys<S["Type"]>> & string>,
            Tag
          >["Type"] & { readonly [generateKey]?: P };
        }
      : OwnSelf<I, Tag>
    : OwnSelf<I, Tag>;
  /** The tags a value carries as a brand of their own, one brand per key:
   * a stacked tag (a shared primary key, `id: Int32.pipe(foreignKey(() =>
   * Import))`) makes the value BOTH identities. Read per key against the
   * whole value, so a union of values claims only what every member
   * carries. */
  export type StackedTags<V> = BrandKeys<NonNullable<V>> extends infer K
    ? K extends `orm/${string}`
      ? never
      : K extends string
        ? [NonNullable<V>] extends [Brand.Brand<K>]
          ? K
          : never
        : never
    : never;
  /** The tags the value may be ONE of: the keys of a union-keyed brand
   * (the list form of `Column.foreignKey`), and the tags of a union of
   * values. `TagOf` is the two together. */
  export type ListedTags<V> = Exclude<TagOf<V>, StackedTags<V>>;
  /** The intersection of a union's members (shared by Record.ts and
   * Relation.ts, which build branch objects and served-pick signatures
   * from it). */
  export type UnionToIntersection<U> = (U extends unknown ? (member: U) => void : never) extends (
    member: infer I,
  ) => void
    ? I
    : never;
  /** The value's brands as the constituents it actually carries, read off
   * the brand map itself: effect's `Brand<K>` is `{ [TypeId]: { [k in K]:
   * K } }`, so under key `k` the map holds the WHOLE key set of the
   * constituent that contributed it (a stacked brand's single key, a
   * union-keyed list brand's union; a key both contribute intersects to
   * the single one). One `Brand` per distinct key set is exactly the
   * intersection the value was built from, which is what the
   * intersection-splitting trick needs handed to it: effect's own
   * `Brand.Brands` builds a brand per key and never matches a union-keyed
   * constituent, and deriving the list's keys as "every key the value
   * does not carry as a stacked brand" lost a key the list shared with a
   * stacked brand (`foreignKey(() => [User, Model.self])` under
   * `foreignKey(Model.self)`), after which the split failed. */
  type Brands<V> = UnionToIntersection<
    V extends Brand.Brand<string> ? BrandConstituents<V[typeof brandTypeId]> : never
  >;
  type BrandConstituents<M> = { [K in keyof M]: M[K] extends string ? Brand.Brand<M[K]> : never }[keyof M];
  // effect's brand map key (`Brand.d.ts` declares it, a non-exported const)
  declare const brandTypeId: "~effect/Brand";
  /** `Brand.Unbranded` over the brands as carried, extended to split the
   * generator phantom off in the same step: the intersection-splitting
   * trick matches every constituent it is handed at once, and (probed
   * 2026-10-21) an optional-key constituent splits only when handed
   * together with the brands, never alone. Narrowing intersections
   * survive (`V & "a"` yields `"a"`). */
  type Unbranded<V extends Brand.Brand<string>> = V extends infer U & (Brands<V> & GeneratePhantomOf<V>)
    ? U
    : V;

  /** The brand keys of a value type read by index, with no conditional. */
  export type OwnBrandKeys<V> = keyof NonNullable<V>[typeof brandTypeId & keyof NonNullable<V>];

  /** The value type with its identity tags, kind brand, write-side brands,
   * generator phantom and json schema phantom stripped: what criteria and
   * comparison positions accept, so literals and plain values keep working
   * against tagged columns. */
  export type Untagged<V> = StripStructure<V extends Brand.Brand<string> ? Unbranded<V> : V>;

  /** The value type with its KIND brand, write-side brands and phantoms
   * stripped and its identity tags kept: what `ids()` yields (an id stays
   * an id). */
  export type Unkinded<V> = StripStructure<
    V extends Brand.Brand<string>
      ? [TagOf<V>] extends [never]
        ? Unbranded<V>
        : Unbranded<V> & Brand.Brand<TagOf<V>>
      : V
  >;

  // ------------------------------ metadata -------------------------------
  // Combinators pipe onto any column and attach one annotation each — they
  // merge key-by-key, so chaining stacks:
  // `id: Column.Int32.pipe(Column.primaryKey, Column.generated)`.
  // Apply them OUTERMOST (after `Nullable(...)`, after checks): annotations
  // are read from the top schema node, so metadata piped onto an inner
  // schema that then gets wrapped is invisible to `Column.info`, with one
  // reading exception: `info` sees through `Nullable` to the wrapped
  // member's annotations (the constructor defaults live there), the
  // wrapper's own annotations winning key-by-key.

  /** App-declared column metadata — whatever the app registered as
   * [[Orm.ColumnMeta]] (open when it registered nothing). Core carries it and
   * reads no key of it; the fields core does speak are `Info`'s own. */
  export type Meta = Orm.ColumnMeta;

  /** What a column declares beyond its value schema. All of it is
   * introspectable; consumption is explicit and narrow:
   * - `primaryKey` — asserted at definition time to sit on the `id`
   *   property, which is the identity the runtime fixes today (the query
   *   IR's include/anchor contract assumes it). Marking anything else is a
   *   loud error rather than a silently ignored declaration; honoring
   *   arbitrary primary keys is future work gated here.
   * - `kind` — the column's logical type in the ORM's own vocabulary
   *   (see Kind), set by every built-in constructor. Database-agnostic:
   *   the channel a dialect / DDL tooling / driver-translation plugin
   *   keys on to reach a physical type.
   * - `numeric` — precision and scale for a `numeric`-kind column, carried
   *   for DDL fidelity.
   * - `dbType` — a physical database type name, present only when the
   *   author pinned one with `Column.dbType(...)`; the escape hatch for
   *   specifics the kind doesn't capture (`uuid`, `citext`).
   * - `columnName` — the stored column name, present only when the author
   *   stated one with `Column.name(...)`; every statement, row read and
   *   column reference uses it in place of the snake_cased property name.
   * - `generated`, `default` — the write side reads them: a generated
   *   column is optional in `Model.Values` and absent from `Model.Changes`,
   *   a defaulted one optional in both (writes.md §3). Carried for DDL too.
   * - `immutable` — written once (`Column.immutable`): absent from
   *   `Model.Changes`.
   * - `lockVersion` — the optimistic lock (`Column.lockVersion`): `update`
   *   and `delete` condition on it and `update` increments it (writes.md §8).
   * - `generate` — the app-side generator (`Column.generate`): `make` runs
   *   on create when the payload leaves the column out, and on update too
   *   when `onUpdate` is set (writes.md §5).
   * - `tags`: the identity tags (`Column.foreignKey`, define's automatic
   *   `${modelName}.id`), resolved lazily from the thunks on read; an
   *   unsettled split import is omitted. Association declarations are
   *   checked against them at runtime.
   * - `literals` — a `Column.Literal` column's declared list, in declared
   *   order.
   * - `order` — `"declaration"` when the column opted into its declaration
   *   order (`Column.declarationOrder`); absent means by value.
   * - `meta` — the app's own metadata (`Column.meta({ ... })`), carried and
   *   never read by core.
   * - `element`: an array column's element column, its own declarations
   *   (kind, literals, meta).
   * - `sortKey`: a json column's declared order (`Column.sortKey`), the
   *   stored paths in priority order.
   * - `polymorphicRef`, `delimiter`, `polymorphicTargets`: the
   *   `Column.PolymorphicRef` presets' declarations (the single-column
   *   layout, its delimiter, the discriminator's target thunk).
   * No encoder rides here: `Column.encode` runs a codec column's own
   * encode direction, and a plain column is its wire form. */
  export interface Info {
    /** The column holds SQL NULL: declared with `Column.Nullable` (what
     * `Column.isNullable` answers). Absent on a NOT NULL column. */
    readonly nullable?: true;
    readonly primaryKey?: true;
    readonly generated?: true;
    readonly default?: unknown;
    readonly immutable?: true;
    readonly lockVersion?: true;
    readonly generate?: Generator;
    readonly kind?: Kind;
    /** An `int64` column's decode domain (`Int64.number` or `Int64.bigint`),
     * the declaration a polymorphic target's id kind is read from. */
    readonly int64Mode?: "number" | "bigint";
    readonly numeric?: { readonly precision?: number; readonly scale?: number };
    readonly dbType?: string;
    readonly columnName?: string;
    /** The column's own collation, when stated (`Column.collation`): the
     * database's name for it, or the comparison. */
    readonly collation?: string | Collation;
    readonly literals?: readonly (string | number | boolean)[];
    readonly order?: "declaration";
    /** `"asNull"` when the column reads a stored top-level json null as
     * null (`Column.jsonNullAsNull`). */
    readonly jsonNull?: "asNull";
    readonly tags?: readonly string[];
    readonly meta?: Meta;
    readonly sortKey?: readonly SortKey.Path[];
    /** An array column's element column, as declared (`Column.Array`). */
    readonly element?: Info;
    /** A json column's needle encoder: canonical text of any SUBSET of its
     * shape (`contains`), which the schema's own encode would refuse. */
    readonly encodeSubset?: (value: unknown) => string;
    /** A single-column polymorphic reference preset's layout. */
    readonly polymorphicRef?: "delimited" | "json";
    /** The delimited preset's declared delimiter (`delimited.delimiter(text)`). */
    readonly delimiter?: string;
    /** The discriminator preset's target thunk (`PolymorphicRef.columns`). */
    readonly polymorphicTargets?: () => readonly unknown[];
  }

  /** Marks the identity column: `id: Column.Int32.pipe(Column.primaryKey)`. */
  export const primaryKey = <S extends Schema.Top>(column: S): S["Rebuild"] =>
    column.annotate({ "orm/primaryKey": true });

  /** A column with one more `orm/` brand on its value type, applied inside
   * `Nullable` (a brand on the union with null would drop the null). The
   * write-side combinators return this; the runtime half is the matching
   * annotation on the top node, which `info` reads through `Nullable`. */
  export type Marked<S extends Any, B extends string> = S extends Schema.NullOr<
    infer I extends Schema.Top
  >
    ? Schema.NullOr<Schema.brand<I["Rebuild"], B>>
    : Schema.brand<S["Rebuild"], B>;

  /** Marks a database-generated column (serial ids, computed columns):
   * optional in `Model.Values` (an explicit value is allowed, for seeding),
   * absent from `Model.Changes`. */
  export const generated = <S extends Any>(column: S): Marked<S, "orm/generated"> =>
    column.annotate({ "orm/generated": true }) as never;

  /** Declares the column's database-side default, carried as data in the
   * decoded representation: the column is optional in `Model.Values` and
   * `Model.Changes`. */
  export const defaultTo =
    (value: unknown) =>
    <S extends Any>(column: S): Marked<S, "orm/default"> =>
      column.annotate({ "orm/default": value }) as never;

  /** Marks a column written once: present in `Model.Values` as its base
   * says, absent from `Model.Changes`. */
  export const immutable = <S extends Any>(column: S): Marked<S, "orm/immutable"> =>
    column.annotate({ "orm/immutable": true }) as never;

  /** Marks an integer column as the optimistic lock (writes.md §8):
   * `update` and `delete` condition on its current value and `update`
   * increments it; zero affected rows is `Orm.StaleRecord`. Optional in
   * `Model.Values` (zero when absent), absent from `Model.Changes`. */
  export const lockVersion = <S extends Any & { readonly Type: number }>(
    column: S,
  ): Marked<S, "orm/lockVersion"> => column.annotate({ "orm/lockVersion": true }) as never;

  // ------------------------------ generation -----------------------------
  // An app-side generator rides the column (writes.md §5): `make` runs on
  // the write's fiber when the payload leaves the column out, and with
  // `onUpdate` on updates too. The value type carries the `orm/generate`
  // brand plus the generator's E and R under the phantom key, so a
  // terminal's E and R tell the truth about what the write needs.

  /** The runtime half of `Column.generate`, read back as `Info.generate`. */
  export interface Generator {
    readonly make: () => unknown;
    readonly onUpdate: boolean;
  }

  /** An app-generated column's schema: the base under the `orm/generate`
   * brand, the generator's E and R on the value type. Applied inside
   * `Nullable` like every write-side brand. */
  export type Generate<
    S extends Any,
    E,
    R,
    Row extends boolean = false,
    OnUpdate extends boolean = false,
  > = S extends Schema.NullOr<infer I extends Schema.Top>
    ? Schema.NullOr<Generated<I, E, R, Row, OnUpdate>>
    : Generated<S, E, R, Row, OnUpdate>;
  // The phantom rides a type ARGUMENT of the brand (the json precedent,
  // `Retargeted`): a later combinator rebuilds through `S["Rebuild"]`,
  // which a brand declares as itself with its arguments intact, so an
  // intersection on the outside would be lost at the next pipe. `Row`
  // marks a `.generate` block entry with `onUpdate` (see
  // `IsRowUpdateGenerated`); `OnUpdate` the column form's flag (see
  // `IsUpdateGenerated`).
  type Generated<S extends Any, E, R, Row extends boolean, OnUpdate extends boolean> = Schema.brand<
    S["Rebuild"] & {
      readonly Type: S["Type"] & {
        readonly [generateKey]?: { readonly e: E; readonly r: R; readonly row: Row; readonly onUpdate: OnUpdate };
      };
    },
    "orm/generate"
  >;

  /** The check every generator door makes (`Column.generate`, the model's
   * and the trait's `.generate` step): `T`, the generator's value, must be
   * the column's own decoded type `V` (untagged), else the named error.
   *
   * It must decide while `T` or `V` depends on a type parameter (a column
   * built per prefix inside a trait factory, `${Prefix}${string}`).
   * `Untagged` strips the brands with an `infer` conditional, which the
   * compiler leaves unresolved over a generic `V`, and nothing is
   * assignable to an unresolved conditional. So the first test copies the
   * column's brand map onto `T` instead (`Rebranded`, an indexed `Pick`
   * with no conditional) and compares the result with `V` as it stands:
   * when the comparison is unresolved, the compiler accepts it if it
   * holds with the type parameters held fixed (its rule for relating to a
   * deferred conditional), which is exactly "`T` is the column's type".
   * Over concrete types the two tests agree on every column the suite
   * declares; the `Untagged` test stays second as a floor, so a concrete
   * column accepts at least what it accepted before, whatever its brand
   * layout (the `Pick` merges the brand maps of a union's members). */
  export type GeneratorFits<V, T, Message extends string> = [Rebranded<T, V>] extends [V]
    ? unknown
    : [T] extends [Untagged<V>]
      ? unknown
      : Orm.TypeError<Message>;
  // null and undefined stay as they are: branding them would intersect to
  // never and pass every column.
  type Rebranded<T, V> =
    | (T & Pick<NonNullable<V>, typeof brandTypeId & keyof NonNullable<V>>)
    | (T & null)
    | (T & undefined);
  /** `Refusal` when the column's type `V` records a generator, `unknown`
   * when it does not, decidable while `V` is an unresolved schema type: a
   * value carrying a probe under the generator key is `V` only if `V`
   * records nothing there. A `T` of only null (or `any`) carries no probe
   * and passes, so a caller tests the brand keys first where they
   * resolve, and the runtime refuses what remains. */
  export type UngeneratedFits<V, T, Refusal> = [Rebranded<T, V> & { readonly [generateKey]?: "probe" }] extends [V]
    ? unknown
    : Refusal;
  /** The value a generator function produces: its return, or the success
   * type of the Effect it returns. Read by inference over both arms at
   * once, which resolves over a generic return where a conditional on
   * the return would not. */
  export type GeneratorValue<F> = F extends (...args: never[]) => infer T | Effect.Effect<infer T, any, any>
    ? T
    : never;

  type GenerateAccepts<S extends Any, T> = GeneratorFits<
    S["Type"],
    T,
    "Column.generate: the generator does not return this column's type"
  >;

  /** Declares an app-side generator for the column:
   * `Column.String.pipe(Column.generate(() => crypto.randomUUID()))`.
   * `make` returns the column's decoded type or an Effect of it; it runs on
   * create when the payload leaves the column out, and with
   * `{ onUpdate: true }` on `update`, `updateAll` and the update arm of
   * `upsert` when the changes leave it out. An explicit value always wins.
   * A return that is not the column's type is refused at the pipe. */
  export const generate =
    <T, E = never, R = never, const OnUpdate extends boolean = false>(
      make: () => T | Effect.Effect<T, E, R>,
      options?: { readonly onUpdate?: OnUpdate },
    ) =>
    <S extends Any>(column: S & GenerateAccepts<S, T>): Generate<S, E, R, false, OnUpdate> =>
      column.annotate({
        "orm/generate": { make, onUpdate: options?.onUpdate === true } satisfies Generator,
      }) as never;

  /** The current instant off the Effect `Clock`, so `TestClock` drives the
   * timestamp presets. */
  const now: Effect.Effect<Temporal.Instant> = Effect.map(Clock.currentTimeMillis, (millis) =>
    Temporal.Instant.fromEpochMilliseconds(millis),
  );

  /** A creation timestamp: an Instant generated from the Clock on create
   * and never written again (`Column.generate(now)` plus
   * `Column.immutable`). Instant only: a zoneless kind needs a zone the
   * column cannot know. */
  export const createdAt = Instant.pipe(
    generate(() => now),
    immutable,
  );

  /** A modification timestamp: an Instant generated from the Clock on
   * create and on every non-empty update (`Column.generate(now, { onUpdate:
   * true })`). */
  export const updatedAt = Instant.pipe(generate(() => now, { onUpdate: true }));

  /** Pins a physical database type where the logical kind doesn't capture
   * it (`"uuid"` for a text-shaped id, `"citext"`, a domain type). This is
   * the one dialect-specific column channel, authored deliberately;
   * free-form, and the adapter's/DDL tooling's vocabulary, not the ORM's. */
  export const dbType =
    (type: string) =>
    <S extends Schema.Top>(column: S): S["Rebuild"] =>
      column.annotate({ "orm/dbType": type });

  /** States the collation a text column has in the database, when it is
   * not the database's own (text-ordering.md): the database's name for it
   * (`Column.collation("de-x-icu")`, `"C"`, `"utf8mb4_bin"`, `"NOCASE"`),
   * or the comparison itself (`Column.collation({ compare })`). The
   * in-memory evaluator then orders and compares this column's text by
   * it, in place of the adapter's collation. It says what the database
   * has: it writes no DDL and adds no `COLLATE` to a statement. */
  export const collation =
    (stated: string | Collation) =>
    <S extends Any>(schema: S): S => {
      if (
        (typeof stated !== "string" || stated.length === 0) &&
        (typeof stated !== "object" || stated === null || typeof stated.compare !== "function")
      )
        throw new Error(
          `Column.collation: takes the database's name for a collation, or a comparison ({ compare }).`,
        );
      return schema.annotate({ "orm/collation": stated }) as never;
    };

  /** The door check for `Column.name`: the stored name must be a string
   * literal, because the types build column references and the schema
   * seam from it. */
  type NameAccepts<N extends string> = string extends N
    ? Orm.TypeError<"Column.name: the stored column name must be a string literal">
    : unknown;

  /** States the stored column name where the snake_case rule does not
   * produce it: `addressLine1: Column.String.pipe(Column.name("address_line_1"))`
   * (the rule gives `address_line1`). The property keeps its name on the
   * record, in criteria, payloads and `toJSON`; statements, row reads,
   * foreign keys, polymorphic layouts and `Model.cols` use the stored name.
   * The name rides the value type as the `orm/column:<name>` brand
   * (`Column.ColumnNameOf`), so `Model.cols` and the kysely schema seam
   * read it too. Apply it outermost, like every combinator. */
  export const name =
    <const N extends string>(column: N & NameAccepts<N>) =>
    <S extends Any>(schema: S): Marked<S, `orm/column:${N}`> => {
      if (typeof column !== "string" || column.length === 0)
        throw new Error(`Column.name: the stored column name must be a non-empty string.`);
      return schema.annotate({ "orm/columnName": column }) as never;
    };

  /** Opts a literal column into its DECLARATION order: `order()` sorts by
   * position in the list, `gt`/`lt` compare by position, `min`/`max` are
   * refused (they would return a position, not the literal), and
   * `eq`/`in`/group keys stay by value. Lowers to core's `orm.list.among`
   * derivation (derived-values.md), so it works on every dialect and in
   * memory. The name says which order it is. */
  export const declarationOrder = <S extends Schema.Top>(column: S): S["Rebuild"] => {
    const current = info(column);
    if (current.literals === undefined)
      throw new Error(
        `Column.declarationOrder applies to Column.Literal columns only; ` +
          `this column declares no literals.`,
      );
    if (current.kind === undefined)
      throw new Error(
        `Column.declarationOrder: this integer literal union has no ` +
          `declared kind (Column.Literal leaves integer widths undetermined), ` +
          `so its order cannot be derived. Declare string or boolean literals.`,
      );
    return column.annotate({ "orm/order": "declaration" });
  };

  // One AST node's annotations, merged with its checks': effect attaches
  // `.annotate(...)` to the last check when checks exist, so metadata piped
  // before or after a `.check(...)` both surface.
  const nodeAnnotations = (ast: {
    readonly annotations?: { readonly [key: string]: unknown };
    readonly checks?: readonly {
      readonly annotations?: { readonly [key: string]: unknown };
    }[];
  }): { [key: string]: unknown } => {
    const merged: { [key: string]: unknown } = { ...ast.annotations };
    for (const check of ast.checks ?? [])
      Object.assign(merged, check.annotations);
    return merged;
  };

  // The wrapped member of a `Nullable(...)` node (the two-member union
  // with `null` that Column.Nullable builds), undefined for anything else.
  const nullableMember = (ast: {
    readonly _tag?: string;
    readonly types?: readonly { readonly _tag?: string }[];
  }): { readonly _tag?: string } | undefined => {
    if (ast._tag !== "Union" || ast.types?.length !== 2) return undefined;
    const value = ast.types.filter((member) => member._tag !== "Null");
    return value.length === 1 ? value[0] : undefined;
  };

  // The `orm/meta` bag out of one annotation set, undefined when absent.
  const metaBag = (
    annotations: { readonly [key: string]: unknown } | undefined,
  ): { readonly [key: string]: unknown } | undefined => {
    const bag = annotations?.["orm/meta"];
    return typeof bag === "object" && bag !== null
      ? (bag as { readonly [key: string]: unknown })
      : undefined;
  };

  /** Attaches the app's own metadata — whatever shape it declared as
   * [[Orm.ColumnMeta]]: `email: Column.String.pipe(Column.meta({ label }))`.
   * Carried for enumeration-driven tooling (`Column.info`, `Model.columns`)
   * and read by nothing in core. Stacks: piping twice merges the two bags
   * key-by-key, the later pipe winning. */
  export const meta =
    (values: Meta) =>
    <S extends Schema.Top>(column: S): S["Rebuild"] =>
      column.annotate({
        "orm/meta": {
          ...metaBag(
            nodeAnnotations(column.ast as Parameters<typeof nodeAnnotations>[0]),
          ),
          ...values,
        },
      });

  /** Whether the column is `Column.Nullable(...)`: its top node is the
   * two-member union with null. The runtime half of `null extends Type`. */
  export const isNullable = (column: Any): boolean =>
    nullableMember(column.ast as Parameters<typeof nullableMember>[0]) !== undefined;

  /** Reads a column's declarations back from the top schema node (and its
   * checks), seeing through `Nullable` to the wrapped member. */
  export const info = (column: Any): Info => {
    const ast = column.ast as Parameters<typeof nodeAnnotations>[0] &
      Parameters<typeof nullableMember>[0];
    const member = nullableMember(ast);
    const memberAnnotations =
      member === undefined
        ? undefined
        : nodeAnnotations(member as Parameters<typeof nodeAnnotations>[0]);
    const ownAnnotations = nodeAnnotations(ast);
    const merged = { ...memberAnnotations, ...ownAnnotations };
    const out: {
      nullable?: true;
      primaryKey?: true;
      generated?: true;
      default?: unknown;
      immutable?: true;
      lockVersion?: true;
      generate?: Generator;
      kind?: Kind;
      int64Mode?: "number" | "bigint";
      numeric?: { precision?: number; scale?: number };
      dbType?: string;
      columnName?: string;
      collation?: string | Collation;
      literals?: readonly (string | number | boolean)[];
      order?: "declaration";
      jsonNull?: "asNull";
      tags?: readonly string[];
      meta?: Meta;
      sortKey?: readonly SortKey.Path[];
      element?: Info;
      encodeSubset?: (value: unknown) => string;
      polymorphicRef?: "delimited" | "json";
      delimiter?: string;
      polymorphicTargets?: () => readonly unknown[];
    } = {};
    if (member !== undefined) out.nullable = true;
    if (merged["orm/polymorphicRef"] === "delimited" || merged["orm/polymorphicRef"] === "json")
      out.polymorphicRef = merged["orm/polymorphicRef"];
    if (typeof merged["orm/delimiter"] === "string") out.delimiter = merged["orm/delimiter"];
    if (typeof merged["orm/polymorphicTargets"] === "function")
      out.polymorphicTargets = merged["orm/polymorphicTargets"] as () => readonly unknown[];
    if (typeof merged["orm/encodeSubset"] === "function")
      out.encodeSubset = merged["orm/encodeSubset"] as (value: unknown) => string;
    if (merged["orm/primaryKey"] === true) out.primaryKey = true;
    if (merged["orm/generated"] === true) out.generated = true;
    if ("orm/default" in merged) out.default = merged["orm/default"];
    if (merged["orm/immutable"] === true) out.immutable = true;
    if (merged["orm/lockVersion"] === true) out.lockVersion = true;
    if (typeof merged["orm/generate"] === "object" && merged["orm/generate"] !== null)
      out.generate = merged["orm/generate"] as Generator;
    if (typeof merged["orm/kind"] === "string")
      out.kind = merged["orm/kind"] as Kind;
    if (merged["orm/int64Mode"] === "number" || merged["orm/int64Mode"] === "bigint")
      out.int64Mode = merged["orm/int64Mode"];
    if (typeof merged["orm/numeric"] === "object" && merged["orm/numeric"] !== null)
      out.numeric = merged["orm/numeric"] as { precision?: number; scale?: number };
    if (typeof merged["orm/dbType"] === "string")
      out.dbType = merged["orm/dbType"];
    if (typeof merged["orm/columnName"] === "string")
      out.columnName = merged["orm/columnName"];
    if (typeof merged["orm/collation"] === "string" || typeof merged["orm/collation"] === "object")
      out.collation = merged["orm/collation"] as string | Collation;
    if (globalThis.Array.isArray(merged["orm/literals"]))
      out.literals = merged["orm/literals"] as readonly (string | number | boolean)[];
    if (merged["orm/order"] === "declaration") out.order = "declaration";
    if (globalThis.Array.isArray(merged["orm/sortKey"])) out.sortKey = merged["orm/sortKey"] as readonly SortKey.Path[];
    if (merged["orm/element"] !== undefined) out.element = info(merged["orm/element"] as Any);
    if (merged["orm/jsonNull"] === "asNull") out.jsonNull = "asNull";
    // Tags ride the `orm/tags` annotation (the type-level brand is not in
    // the AST). Thunk tags resolve on read, so `tags` is a getter: a
    // define-time read (the id dedupe) never calls a thunk whose class is
    // still in its TDZ. `Model.self` in a list resolves to the owner
    // `define` stamped.
    const brands = globalThis.Array.isArray(merged["orm/tags"]) ? (merged["orm/tags"] as readonly string[]) : [];
    const thunks = globalThis.Array.isArray(merged["orm/tagTargets"])
      ? (merged["orm/tagTargets"] as readonly (() => unknown)[])
      : [];
    const owner = typeof merged["orm/owner"] === "string" ? merged["orm/owner"] : undefined;
    // the single self form before `define` owns it: refused at the read
    const unowned = merged["orm/self"] === true;
    if (brands.length > 0 || thunks.length > 0 || unowned)
      Object.defineProperty(out, "tags", {
        enumerable: true,
        get: () => {
          if (unowned) unownedSelf();
          // each tag once: a stacked self form and a list naming
          // `Model.self` both resolve to the owner's tag
          const tags = [...new Set([...brands, ...resolvedTagNames(thunks, owner)])];
          return tags.length > 0 ? tags : undefined;
        },
      });
    // The one DEEP-merged key: `Nullable(String.pipe(meta(a))).pipe(meta(b))`
    // reports both bags, matching how the two pipes read.
    const memberBag = metaBag(memberAnnotations);
    const ownBag = metaBag(ownAnnotations);
    if (memberBag !== undefined || ownBag !== undefined)
      out.meta = { ...memberBag, ...ownBag } as Meta;
    return out;
  };

  // ------------------------------ the codec ------------------------------
  // The two operations every execution seam needs from a column, keyed by
  // the COLUMN rather than by the value: builders encode condition values
  // and update changes at the door, so the IR carries wire forms and no
  // adapter or matcher has to recognize a rich value by inspecting it. The
  // matcher compares wire forms with the column's declared kind, which is
  // what makes temporal ordering correct (ISO text does not sort as the
  // values do: `...01.5Z` precedes `...01Z` because `.` sorts under `Z`).

  /** The canonical column of a kind: what a value that carries only a kind
   * (an aggregate result, a derived node rehydrated from JSON) decodes and
   * compares through. Closed over `Kind`; `int64` is the number reading. */
  const canonicalColumns = new Map<string, Any>();
  const canonicalColumn = (of: Kinded): Any => {
    switch (of.kind) {
      case "int16":
        return Int16;
      case "int32":
        return Int32;
      case "int64":
        return Int64.number;
      case "float32":
        return Float32;
      case "float64":
        return Float64;
      case "numeric":
        return Numeric();
      case "text":
        return String;
      case "boolean":
        return Boolean;
      case "instant":
        return Instant;
      case "plainDateTime":
        return PlainDateTime;
      case "plainDate":
        return PlainDate;
      case "plainTime":
        return PlainTime;
      case "duration":
        return Duration;
      case "json":
        return Json(Schema.Json);
      // Null elements allowed: the kind does not say, and a value read back
      // must not be refused for one.
      case "array":
        return Array(Nullable(ofKind(of.element)) as never);
    }
  };
  export const ofKind = (kinded: Kinded | Exclude<Kind, "array">): Any => {
    const of: Kinded = typeof kinded === "string" ? { kind: kinded } : kinded;
    // One canonical column per kind: the numeric, json and array
    // constructors build a schema, and the matcher asks per row.
    const key = of.kind === "array" ? `array/${of.element}` : of.kind;
    const cached = canonicalColumns.get(key);
    if (cached !== undefined) return cached;
    const column = canonicalColumn(of);
    canonicalColumns.set(key, column);
    return column;
  };

  /** The kind a column declares, with its element's beside it for an array;
   * undefined for a column that declares none. */
  export const kindedOf = (column: Any): Kinded | undefined => {
    const { kind } = info(column);
    if (kind === undefined) return undefined;
    return kind === "array" ? { kind, element: scalarKindOf(elementOf(column)!) } : { kind };
  };

  /** A wire value decoded through a column: the one entry point every
   * position that holds only a column (an aggregate result, a derived
   * value, a group key) decodes with. */
  export const decode = (column: Any, value: unknown): unknown =>
    Schema.decodeUnknownSync(column as any)(value, { reportInput: true });

  /** A decoded value in wire form through the column's full encode
   * direction: a codec's encoder (the temporal columns, the json column, a
   * custom column) and every check the schema declares, so a plain
   * column's literal set or refinement refuses a value that fails it
   * (writes.md §8: validation on write is symmetric with decode on read).
   * Throws the schema's error; the write pipeline turns it into
   * `Orm.ValidationFailed`. Identity for null and undefined, and when
   * `column` is undefined (a property that is not a column). Sees through
   * `Nullable`. */
  export const encode = (column: Any | undefined, value: unknown): unknown => {
    if (column === undefined || value === null || value === undefined) return value;
    const ast = column.ast as Node;
    const member = (nullableMember(ast) as Node | undefined) ?? ast;
    return encoderOf(member)(value);
  };

  /** Same-kind ORDER comparison of two values in wire OR decoded form
   * (`Temporal.X.from` accepts both). `undefined` is SQL UNKNOWN: a
   * malformed value, a mismatch, or operands with no order. Temporal kinds
   * compare through the type's own total order (durations by magnitude,
   * see TemporalValues.compare); every other kind, and an unknown kind,
   * compares as the primitives do (number with number, string with
   * string). Equality is `sameValue`. */
  const numericKinds: ReadonlySet<Kind> = new Set([
    "int16",
    "int32",
    "int64",
    "float32",
    "float64",
  ]);
  const numericText = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;

  const integerText = /^[+-]?\d+$/;

  /** A numeric kind's wire value as the number it denotes: the number (or
   * bigint) itself, or its text (what a driver hands back for int8, and
   * what `Int64.number` decodes); undefined for any other kind or value.
   * An int64 reads as a BigInt, so values beyond 2^53 stay distinct; the
   * other numeric kinds read as numbers. The matcher's equality and order
   * for these kinds go through this, so a text rendering compares as the
   * number it is. */
  export const numberOf = (
    kind: Kind | undefined,
    value: unknown,
  ): number | bigint | undefined => {
    if (kind === undefined || !numericKinds.has(kind)) return undefined;
    if (kind === "int64") {
      if (typeof value === "bigint") return value;
      if (typeof value === "number")
        return globalThis.Number.isInteger(value) ? BigInt(value) : undefined;
      return typeof value === "string" && integerText.test(value.trim())
        ? BigInt(value.trim())
        : undefined;
    }
    if (typeof value === "number") return value;
    if (typeof value === "bigint") return globalThis.Number(value);
    return typeof value === "string" && numericText.test(value.trim())
      ? globalThis.Number(value)
      : undefined;
  };

  /** Whether two wire forms of a scalar kind are one value, as the type's `=`
   * says on Postgres: numbers and `numeric` by value (NaN equals itself),
   * temporal values by value and durations by magnitude, text and booleans
   * as they are. Neither side is null. */
  export const sameValue = (kind: ScalarKind | undefined, a: unknown, b: unknown): boolean => {
    const left = numberOf(kind, a);
    const right = numberOf(kind, b);
    if (left !== undefined && right !== undefined)
      return left === right || Object.is(left, right);
    // An unknown kind compares as text would: never by a parse.
    return a === b || (kind !== undefined && kind !== "text" && compare(kind, a, b) === 0);
  };

  /** An element of an array read from a row, in its kind's canonical wire
   * form: a driver's temporal text (`2026-01-01 00:00:00+00`) as the ISO text
   * a comparison value is encoded to. Anything else, and text the kind
   * cannot read, as it is. */
  export const canonicalElement = (kind: Kind | undefined, value: unknown): unknown => {
    if (kind === undefined || !(kind in temporalKinds) || typeof value !== "string") return value;
    const type = temporalKinds[kind as keyof typeof temporalKinds] as {
      from: (value: unknown) => { toString(): string };
    };
    return parsed(() => type.from(value))?.toString() ?? value;
  };

  /** Whether the kind is one of the five temporal ones. */
  export const isTemporalKind = (kind: Kind | undefined): boolean =>
    kind !== undefined && kind in temporalKinds;

  /** Reads what `sameValue` does: a value in wire or decoded form. */
  const scalarKey = (kind: Kind | undefined, value: unknown): unknown => {
    if (value === null || value === undefined || !isTemporalKind(kind)) return value;
    const type = temporalKinds[kind as keyof typeof temporalKinds] as { from: (value: unknown) => object };
    const temporal = parsed(() => type.from(value));
    if (temporal === undefined) return value;
    return temporal instanceof Temporal.Duration
      ? TemporalValues.durationNanos(temporal).toString()
      : temporal.toString();
  };

  /** What a wire value is looked up by where equal values must meet: a group
   * key, a distinct row. A temporal value has one key for every spelling,
   * and durations of one length share theirs, as in `sameValue`; an array is
   * keyed element by element. Any other value is its own key, `numeric` text
   * included: `1.0` and `1` are equal and have two keys (gaps.md §4). */
  export const keyOf = (column: Any | undefined, value: unknown): unknown => {
    if (column === undefined) return value;
    const { kind, element } = info(column);
    return kind === "array" && globalThis.Array.isArray(value)
      ? value.map((entry) => scalarKey(element?.kind, entry))
      : scalarKey(kind, value);
  };

  export const compare = (
    kind: Kind | undefined,
    a: unknown,
    b: unknown,
  ): number | undefined => {
    // a json document has no order, and ordering whole arrays is not offered
    if (kind === "json" || kind === "array") return undefined;
    if (kind === "numeric" || (kind !== undefined && numericKinds.has(kind))) {
      // Postgres' order: NaN equals itself and is greater than any number
      const [left, right] = [a, b].map((value) => value === "NaN" || globalThis.Number.isNaN(value));
      if (left || right) return left && right ? 0 : left ? 1 : -1;
    }
    if (kind !== undefined && numericKinds.has(kind)) {
      const left = numberOf(kind, a);
      const right = numberOf(kind, b);
      // Both sides read as the same representation for one kind (BigInt
      // for int64, number otherwise), so `<` and `===` are exact.
      return left === undefined || right === undefined
        ? undefined
        : left === right
          ? 0
          : left < right
            ? -1
            : 1;
    }
    // numeric is decimal text on the wire, ordered as a number
    if (kind === "numeric")
      return (typeof a === "string" || typeof a === "number") &&
        (typeof b === "string" || typeof b === "number")
        ? Decimal.compare(`${a}`, `${b}`)
        : undefined;
    if (kind !== undefined && kind in temporalKinds) {
      const type = temporalKinds[kind as keyof typeof temporalKinds] as {
        from: (value: unknown) => unknown;
      };
      const left = parsed(() => type.from(a));
      const right = parsed(() => type.from(b));
      return left === undefined || right === undefined
        ? undefined
        : TemporalValues.compare(left, right);
    }
    if (typeof a === "number" && typeof b === "number")
      return a === b ? 0 : a < b ? -1 : 1;
    if (typeof a === "string" && typeof b === "string")
      return a === b ? 0 : a < b ? -1 : 1;
    return undefined;
  };
}

export default Column;
