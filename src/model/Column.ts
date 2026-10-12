import { Effect, Option, Schema } from "effect";
import type * as Brand from "effect/Brand";
import * as Issue from "effect/SchemaIssue";
import * as SchemaParser from "effect/SchemaParser";
import type Orm from "../Orm.js";
import JsonText from "../query/JsonText.js";
import Decimal from "../query/Decimal.js";
import Derived from "../query/Derived.js";
import TemporalValues from "../query/Temporal.js";

// Column definitions. A column IS an effect Schema — the model property type
// is the schema's decoded Type, and database column names are the
// snake_cased property names (see Reflect.columnName). Expressive metadata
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
/** The phantom key a json value type carries its schema under (see
 * Column.Json). Type-level only: no value ever has the property. */
declare const jsonSchemaKey: unique symbol;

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
    | "json"; // a JSON document; wire form is canonical text (json.md)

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
    schema.annotate({ "orm/kind": kind }).pipe(Schema.brand(`orm/${kind}` as `orm/${K}`));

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
        return Effect.fail(new Issue.InvalidType(ast, Option.some(input)));
      const value = globalThis.Number(raw);
      if (
        !globalThis.Number.isSafeInteger(value) ||
        (typeof raw === "bigint" && BigInt(value) !== raw)
      )
        return Effect.fail(
          new Issue.InvalidValue(Option.some(input), {
            message:
              `Int64.number holds only safe integers (|n| <= 2^53 - 1); ` +
              `${globalThis.String(raw)} would silently round. Store genuine ` +
              `64-bit values with Column.Int64.bigint.`,
          }),
        );
      return Effect.succeed(value);
    },
  );
  const int64Number = kinded(int64NumberBase, "int64");

  const int64BigintBase = Schema.declareConstructor<bigint>()(
    [],
    () => (input, ast) => {
      const raw = int64(input);
      if (raw === undefined)
        return Effect.fail(new Issue.InvalidType(ast, Option.some(input)));
      if (typeof raw === "number" && !globalThis.Number.isInteger(raw))
        return Effect.fail(
          new Issue.InvalidValue(Option.some(input), {
            message: `Int64.bigint holds integers; received ${raw}.`,
          }),
        );
      return Effect.succeed(typeof raw === "bigint" ? raw : BigInt(raw));
    },
  );
  const int64Bigint = kinded(int64BigintBase, "int64");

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
  // time). Decoding accepts the Temporal type itself or database text
  // (Temporal parses SQL-style timestamps — space separator, bare-hour
  // offsets — natively); a JS Date is NOT accepted (a Date reaching decode
  // is an InvalidType issue). Drivers that would mint Dates are configured
  // to pass temporal text through instead, or a translation plugin converts
  // them at the boundary — core stays Date-free (docs/designing/driver-dates.md).
  // Encoding to the database is the SQL adapters' job: they bind Temporal
  // values as canonical ISO text, which Postgres casts.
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

  /** Swallow-parse: Temporal `from` throws on malformed text; the schema
   * turns that into its own InvalidType issue. */
  const parsed = <T>(parse: () => T): T | undefined => {
    try {
      return parse();
    } catch {
      return undefined;
    }
  };

  /** A declared schema over one Temporal type with a driver-tolerant
   * decoder, and the column's ENCODE as an `orm/encode` annotation: the
   * builders call it at the door (Column.encode) so the IR and the adapter
   * carry canonical ISO text, never an instance. The encoder tolerates text
   * already in wire form, the same two inputs decode accepts. (A declared
   * schema has no encode direction of its own, which is why this is an
   * annotation rather than an effect transform.) */
  const temporal = <T, K extends Kind>(kind: K, decode: (input: unknown) => T | undefined) =>
    kinded(
      Schema.declareConstructor<T>()([], () => (input, ast) => {
        const decoded = decode(input);
        return decoded === undefined
          ? Effect.fail(new Issue.InvalidType(ast, Option.some(input)))
          : Effect.succeed(decoded);
      }).annotate({
        "orm/encode": (value: unknown) =>
          TemporalValues.is(value) ? TemporalValues.encode(value) : value,
      }),
      kind,
    );

  /** An absolute point in time — `timestamptz` (Postgres) / any UTC-stored
   * datetime. Decodes the Temporal value or database text (`Temporal.Instant`
   * parses SQL-style timestamps natively — space separator, bare-hour
   * offsets). (Not ZonedDateTime: timestamptz stores NO zone — see the
   * section note.) */
  export const Instant = temporal("instant", (input): Temporal.Instant | undefined => {
    if (TemporalValues.kindOf(input) === "Temporal.Instant")
      return input as Temporal.Instant;
    if (typeof input === "string")
      return parsed(() => Temporal.Instant.from(input));
    return undefined;
  });

  /** A wall-clock datetime with no zone — `timestamp` (without time zone).
   * (Not an Instant: without a zone it has no instant identity — see the
   * section note.) Decodes the Temporal value or database text. */
  export const PlainDateTime = temporal(
    "plainDateTime",
    (input): Temporal.PlainDateTime | undefined => {
      if (TemporalValues.kindOf(input) === "Temporal.PlainDateTime")
        return input as Temporal.PlainDateTime;
      if (typeof input === "string")
        return parsed(() => Temporal.PlainDateTime.from(input));
      return undefined;
    },
  );

  /** A calendar date — `date`. Decodes the Temporal value or database text. */
  export const PlainDate = temporal("plainDate", (input): Temporal.PlainDate | undefined => {
    if (TemporalValues.kindOf(input) === "Temporal.PlainDate")
      return input as Temporal.PlainDate;
    if (typeof input === "string")
      return parsed(() => Temporal.PlainDate.from(input));
    return undefined;
  });

  /** A clock time — `time` (without time zone). Decodes the Temporal value
   * or database text. */
  export const PlainTime = temporal("plainTime", (input): Temporal.PlainTime | undefined => {
    if (TemporalValues.kindOf(input) === "Temporal.PlainTime")
      return input as Temporal.PlainTime;
    if (typeof input === "string")
      return parsed(() => Temporal.PlainTime.from(input));
    return undefined;
  });

  /** A span of time — `interval` on Postgres, a text column elsewhere.
   * Decodes a `Temporal.Duration` or an ISO-8601 duration string
   * (`"PT1H30M"`, `"P1M"`); a driver that hands back an interval OBJECT
   * (node-postgres, PGlite) is converted by the translate plugin or
   * driver config, not here (docs/designing/driver-dates.md).
   *
   * The portable surface is storage plus BY-FORM equality. `eq`, `neq`,
   * and `in` compare by the written form (`"P1M"` equals `"P1M"`, not
   * `"P30D"`); groupBy/distinct bucket the same way. There is no portable
   * ORDER: comparing durations needs a convention (a month as 30 days, a
   * day as 24 hours) that is Postgres-specific, and non-Postgres databases
   * store durations as text, which cannot be ordered as a duration. So
   * `gt`/`lt`/`min`/`max` are unavailable at the type level and `order`
   * refuses a duration at build time; order intervals through the native
   * query surface on Postgres.
   *
   * Two Postgres facts to know (verified against PGlite). First, Postgres
   * NORMALIZES on write within each of its three stored fields (months,
   * days, microseconds), using exact identities only: `PT60M` is stored
   * and read back as `PT1H`, `P1W` as `P7D`, `P14M` as `P1Y2M`. Cross-field
   * forms are preserved (`P30D` stays `P30D`, `PT24H` stays `PT24H`), so a
   * written form survives a round trip only across field boundaries.
   * Second, Postgres's `=` and `GROUP BY` apply the 30-day/24-hour
   * convention, so `'1 mon' = '30 days'` and `'1 day' = '24 hours'` are
   * true and collapse to one group. The matcher applies no convention, so
   * on Postgres it diverges from SQL exactly on those cross-field pairs
   * and nowhere else; a text backend agrees with the matcher exactly. */
  export const Duration = temporal("duration", (input): Temporal.Duration | undefined => {
    if (TemporalValues.kindOf(input) === "Temporal.Duration")
      return input as Temporal.Duration;
    if (typeof input === "string")
      return parsed(() => Temporal.Duration.from(input));
    return undefined;
  });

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
    const encode = Schema.encodeUnknownSync(Schema.make(node as any) as any) as (
      value: unknown,
    ) => unknown;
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
  const constructorNames: { readonly [kind in Kind]: string } = {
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
  };

  /** A JSON column, wire form canonical text, kind `"json"`. The parsed
   * text decodes through `schema` (unknown keys preserved, so a decoded
   * value still equals its stored row); condition values and record values
   * encode back through it (a codec field becomes its encoded form), then
   * stringify canonically, and the scan refuses what is still not JSON,
   * naming the path. The decoded type is the schema's minus top-level
   * null, carrying the reserved `orm/json` brand the ref surface reads to
   * narrow operators, and the schema itself as an optional phantom the
   * json predicates and the serializer read; every value position strips
   * both (Column.Untagged). A column constructor inside the schema is
   * refused: json holds JSON values. Freeform: `Column.Json(Schema.Json)`. */
  export const Json = <S extends Schema.Top>(
    schema: S,
  ): Schema.brand<
    Schema.declareConstructor<
      JsonValue<S> & { readonly [jsonSchemaKey]?: S },
      JsonValue<S> & { readonly [jsonSchemaKey]?: S },
      readonly [S]
    >,
    "orm/json"
  > => {
    type T = JsonValue<S> & { readonly [jsonSchemaKey]?: S };
    refuseColumnConstructors(schema.ast as Node, undefined);
    // Both directions keep unknown keys (effect's default strips them), so
    // a decoded value encodes back to the text it was read from.
    const encodeThrough = (value: unknown): unknown =>
      Schema.encodeUnknownSync(schema as any)(value, { onExcessProperty: "preserve" });
    return Schema.declareConstructor<T>()([schema], ([codec]) => (input, ast, options) => {
      if (typeof input !== "string")
        return Effect.fail(new Issue.InvalidType(ast, Option.some(input)));
      let parsed: unknown;
      try {
        parsed = JSON.parse(input) as unknown;
      } catch {
        return Effect.fail(
          new Issue.InvalidValue(Option.some(input), {
            message: "Column.Json: malformed JSON text",
          }),
        );
      }
      if (parsed === null)
        return (ast as { readonly annotations?: { readonly [key: string]: unknown } })
          .annotations?.["orm/jsonNull"] === "asNull"
          ? Effect.succeed(null as unknown as T)
          : Effect.fail(
              new Issue.InvalidValue(Option.some(input), { message: jsonNullMessage }),
            );
      return SchemaParser.decodeUnknownEffect(codec as any)(parsed, {
        ...options,
        onExcessProperty: "preserve",
      }) as Effect.Effect<T, Issue.Issue>;
    })
      .annotate({
        "orm/kind": "json",
        // The schema's encode direction first (a codec field becomes its
        // encoded form), then canonical text; the scan refuses what is
        // still not JSON at its path.
        "orm/encode": (value: unknown) => JsonText.canonical(encodeThrough(value)),
        // The containment needle: any subset of the shape, each leaf
        // through its own node, then canonical text.
        "orm/encodeSubset": (value: unknown) =>
          JsonText.canonical(encodeSubset(schema.ast as Node, value)),
      })
      .pipe(Schema.brand("orm/json"));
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
      const structural = Array.isArray(value)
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
      if (!Array.isArray(value)) return encodeSubset(elements[0] ?? rest[0], value);
      return value.map((element, index) => encodeSubset(elements[index] ?? rest[0], element));
    }
    if (node._tag === "Objects") {
      if (typeof value !== "object" || Array.isArray(value)) return value;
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

  export type JsonSchemaKey = typeof jsonSchemaKey;

  /** The schema a json value type was declared with: what the builder's
   * json predicates and the serializer walk. `never` for any other value. */
  export type JsonSchemaOf<V> = NonNullable<V> extends { readonly [jsonSchemaKey]?: infer S }
    ? S extends Schema.Top
      ? S
      : never
    : never;

  /** The schema a json column was declared with, through `Nullable`;
   * undefined for a column that is not a json column. */
  export const jsonSchema = (column: Any): Any | undefined => {
    const declaration = descend(column.ast as Node);
    if (declaration?.annotations?.["orm/kind"] !== "json") return undefined;
    const inner = declaration.typeParameters?.[0];
    return inner === undefined ? undefined : (Schema.make(inner as any) as Any);
  };

  /** A json column's encoder to its JSON object form, through the schema
   * the column was declared with (the developer's codecs decide the form,
   * unknown keys are kept), built once per column; undefined for any
   * other column. What the serializer runs a json column through. */
  export const jsonEncoder = (column: Any): ((value: unknown) => unknown) | undefined => {
    if (jsonEncoders.has(column)) return jsonEncoders.get(column);
    const schema = jsonSchema(column);
    const encode = schema === undefined ? undefined : Schema.encodeUnknownSync(schema as any);
    const encoder =
      encode === undefined
        ? undefined
        : (value: unknown): unknown => encode(value, { onExcessProperty: "preserve" });
    jsonEncoders.set(column, encoder);
    return encoder;
  };
  const jsonEncoders = new WeakMap<Any, ((value: unknown) => unknown) | undefined>();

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
  // tag manually with the target's string. The substrate is effect's own
  // `Schema.brand`: the tag intersects the column's decoded Type with a
  // nominal brand and rides the AST annotations (introspectable as
  // `Column.info(...).tags`), so everything downstream inherits it through
  // `Column.Props` with no extra machinery.
  //
  // Tags are assignability guards only: no runtime validation, no wire
  // effect, no bearing on dbType. An untagged value (a literal, a plain
  // number) still flows into tagged positions. The guard catches values
  // that carry a different model's tag, not raw data.

  /** Tags a column with the identity it stores:
   * `userId: Column.Int64.number.pipe(Column.tag("User.id"))`. For a
   * nullable foreign key, tag the inner schema,
   * `Column.Nullable(Column.Int32.pipe(Column.tag("User.id")))`, so the
   * tag intersects the value type, not the union with null. */
  export const tag: typeof Schema.brand = Schema.brand;

  /** The tag names a value's type carries (`"User.id"`), `never` when
   * untagged. Distributes over unions, so a nullable column reports its
   * value member's tags. */
  export type TagOf<V> = V extends Brand.Brand<infer K> ? Exclude<K, `orm/${string}`> : never;

  /** Strips the json schema phantom off a value type. The intersection
   * splitting trick `Brand.Unbranded` uses does not factor an optional
   * key out, but the phantom carries the schema, and the schema's own
   * type minus top-level null IS the plain value type, exact for a
   * literal union or a tuple too. */
  type StripJsonSchema<U> = U extends { readonly [jsonSchemaKey]?: infer S }
    ? S extends Schema.Top
      ? JsonValue<S>
      : U
    : U;

  /** The value type with its identity tags, kind brand, and json schema
   * phantom stripped: what criteria and comparison positions accept, so
   * literals and plain values keep working against tagged columns. */
  export type Untagged<V> = StripJsonSchema<
    V extends Brand.Brand<string> ? Brand.Brand.Unbranded<V> : V
  >;

  /** The value type with its KIND brand and json schema phantom stripped
   * and its identity tags kept: what `ids()` yields (an id stays an id). */
  export type Unkinded<V> = StripJsonSchema<
    V extends Brand.Brand<string>
      ? [TagOf<V>] extends [never]
        ? Brand.Brand.Unbranded<V>
        : Brand.Brand.Unbranded<V> & Brand.Brand<TagOf<V>>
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
   * - `generated`, `default` — carried for tooling (DDL, insert payload
   *   typing when writes land); nothing consumes them yet.
   * - `tags` — the identity tags (`Column.tag`, define's automatic
   *   `${modelName}.id`). Association declarations are checked against
   *   them at runtime.
   * - `literals` — a `Column.Literal` column's declared list, in declared
   *   order.
   * - `order` — `"declaration"` when the column opted into its declaration
   *   order (`Column.declarationOrder`); absent means by value.
   * - `meta` — the app's own metadata (`Column.meta({ ... })`), carried and
   *   never read by core.
   * - `encode` — the column's wire encoder (`orm/encode`), present on the
   *   temporal columns and on any column whose decoded values are not
   *   already their wire form. Builders apply it at the door (see
   *   `Column.encode`); absent means identity. */
  export interface Info {
    readonly primaryKey?: true;
    readonly generated?: true;
    readonly default?: unknown;
    readonly kind?: Kind;
    readonly numeric?: { readonly precision?: number; readonly scale?: number };
    readonly dbType?: string;
    readonly literals?: readonly (string | number | boolean)[];
    readonly order?: "declaration";
    /** `"asNull"` when the column reads a stored top-level json null as
     * null (`Column.jsonNullAsNull`). */
    readonly jsonNull?: "asNull";
    readonly tags?: readonly string[];
    readonly meta?: Meta;
    readonly encode?: (value: unknown) => unknown;
    /** A json column's needle encoder: canonical text of any SUBSET of its
     * shape (`contains`), which the schema's own encode would refuse. */
    readonly encodeSubset?: (value: unknown) => string;
  }

  /** Marks the identity column: `id: Column.Int32.pipe(Column.primaryKey)`. */
  export const primaryKey = <S extends Schema.Top>(column: S): S["Rebuild"] =>
    column.annotate({ "orm/primaryKey": true });

  /** Marks a database-generated column (serial ids, computed columns). */
  export const generated = <S extends Schema.Top>(column: S): S["Rebuild"] =>
    column.annotate({ "orm/generated": true });

  /** Declares the column's database-side default. The value is carried as
   * data (untyped — nothing consumes it yet); use the decoded
   * representation. */
  export const defaultTo =
    (value: unknown) =>
    <S extends Schema.Top>(column: S): S["Rebuild"] =>
      column.annotate({ "orm/default": value });

  /** Pins a physical database type where the logical kind doesn't capture
   * it (`"uuid"` for a text-shaped id, `"citext"`, a domain type). This is
   * the one dialect-specific column channel, authored deliberately;
   * free-form, and the adapter's/DDL tooling's vocabulary, not the ORM's. */
  export const dbType =
    (type: string) =>
    <S extends Schema.Top>(column: S): S["Rebuild"] =>
      column.annotate({ "orm/dbType": type });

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
      primaryKey?: true;
      generated?: true;
      default?: unknown;
      kind?: Kind;
      numeric?: { precision?: number; scale?: number };
      dbType?: string;
      literals?: readonly (string | number | boolean)[];
      order?: "declaration";
      jsonNull?: "asNull";
      tags?: readonly string[];
      meta?: Meta;
      encode?: (value: unknown) => unknown;
      encodeSubset?: (value: unknown) => string;
    } = {};
    if (typeof merged["orm/encode"] === "function")
      out.encode = merged["orm/encode"] as (value: unknown) => unknown;
    if (typeof merged["orm/encodeSubset"] === "function")
      out.encodeSubset = merged["orm/encodeSubset"] as (value: unknown) => string;
    if (merged["orm/primaryKey"] === true) out.primaryKey = true;
    if (merged["orm/generated"] === true) out.generated = true;
    if ("orm/default" in merged) out.default = merged["orm/default"];
    if (typeof merged["orm/kind"] === "string")
      out.kind = merged["orm/kind"] as Kind;
    if (typeof merged["orm/numeric"] === "object" && merged["orm/numeric"] !== null)
      out.numeric = merged["orm/numeric"] as { precision?: number; scale?: number };
    if (typeof merged["orm/dbType"] === "string")
      out.dbType = merged["orm/dbType"];
    if (Array.isArray(merged["orm/literals"]))
      out.literals = merged["orm/literals"] as readonly (string | number | boolean)[];
    if (merged["orm/order"] === "declaration") out.order = "declaration";
    if (merged["orm/jsonNull"] === "asNull") out.jsonNull = "asNull";
    // Reserved `orm/` brands (the json column's) are the ORM's, not tags.
    if (Array.isArray(merged["brands"])) {
      const tags = (merged["brands"] as readonly string[]).filter(
        (brand) => !brand.startsWith("orm/"),
      );
      if (tags.length > 0) out.tags = tags;
    }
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
  const canonicalColumns = new Map<Kind, Any>();
  const canonicalColumn = (kind: Kind): Any => {
    switch (kind) {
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
    }
  };
  export const ofKind = (kind: Kind): Any => {
    // One canonical column per kind: the numeric and json constructors
    // build a schema, and the matcher asks per row.
    const cached = canonicalColumns.get(kind);
    if (cached !== undefined) return cached;
    const column = canonicalColumn(kind);
    canonicalColumns.set(kind, column);
    return column;
  };

  /** A wire value decoded through a column: the one entry point every
   * position that holds only a column (an aggregate result, a derived
   * value, a group key) decodes with. */
  export const decode = (column: Any, value: unknown): unknown =>
    Schema.decodeUnknownSync(column as any)(value);

  /** A decoded value in wire form, through the column's `orm/encode`;
   * identity for columns without one, and for null. `column` may be
   * undefined (a property that is not a column), which is also identity. */
  export const encode = (column: Any | undefined, value: unknown): unknown => {
    if (column === undefined || value === null || value === undefined) return value;
    const encoder = info(column).encode;
    return encoder === undefined ? value : encoder(value);
  };

  /** Same-kind ORDER comparison of two values in wire OR decoded form
   * (`Temporal.X.from` accepts both). `undefined` is SQL UNKNOWN: a
   * malformed value, a mismatch, or operands with no order. Temporal kinds
   * compare through the type's own total order (durations by magnitude,
   * see TemporalValues.compare); every other kind, and an unknown kind,
   * compares as the primitives do (number with number, string with
   * string). Equality is NOT here: wire forms compare by value directly. */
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

  export const compare = (
    kind: Kind | undefined,
    a: unknown,
    b: unknown,
  ): number | undefined => {
    if (kind === "json") return undefined; // a json document has no order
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
