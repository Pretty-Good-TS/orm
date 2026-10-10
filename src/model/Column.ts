import { Effect, Option, Schema } from "effect";
import type * as Brand from "effect/Brand";
import * as Issue from "effect/SchemaIssue";
import type Orm from "../Orm.js";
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
    | "duration";

  // ----------------------------- constructors ----------------------------
  // Explicit `typeof` annotations so declaration emit names the alias.

  export const String: typeof Schema.String = Schema.String.annotate({
    "orm/kind": "text",
  });
  export const Boolean: typeof Schema.Boolean = Schema.Boolean.annotate({
    "orm/kind": "boolean",
  });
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
  ): Schema.Literals<L> => {
    const schema = Schema.Literals(literals);
    const kind = literals.every((l) => typeof l === "string")
      ? "text"
      : literals.every((l) => typeof l === "boolean")
        ? "boolean"
        : undefined;
    return kind === undefined ? schema : schema.annotate({ "orm/kind": kind });
  };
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
  export const Int16: typeof Schema.Number = Schema.Number.annotate({
    "orm/kind": "int16",
  });
  /** 32-bit integer. */
  export const Int32: typeof Schema.Number = Schema.Number.annotate({
    "orm/kind": "int32",
  });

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

  const int64Number = Schema.declareConstructor<number>()(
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
  ).annotate({ "orm/kind": "int64" });

  const int64Bigint = Schema.declareConstructor<bigint>()(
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
  ).annotate({ "orm/kind": "int64" });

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
  export const Float32: typeof Schema.Number = Schema.Number.annotate({
    "orm/kind": "float32",
  });
  /** 64-bit floating point. */
  export const Float64: typeof Schema.Number = Schema.Number.annotate({
    "orm/kind": "float64",
  });

  /** Arbitrary-precision decimal, decoding to string, because a JS number
   * would silently misrepresent values a decimal column exists to keep
   * exact. (Drivers deliver these as text.) Precision and scale are
   * carried as data (`meta.numeric`) for DDL; a dedicated decimal
   * representation is future work. */
  export const Numeric = (
    precision?: number,
    scale?: number,
  ): typeof Schema.String =>
    Schema.String.annotate({
      "orm/kind": "numeric",
      "orm/numeric": { precision, scale },
    });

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
  const temporal = <T>(kind: Kind, decode: (input: unknown) => T | undefined) =>
    Schema.declareConstructor<T>()([], () => (input, ast) => {
      const decoded = decode(input);
      return decoded === undefined
        ? Effect.fail(new Issue.InvalidType(ast, Option.some(input)))
        : Effect.succeed(decoded);
    }).annotate({
      "orm/kind": kind,
      "orm/encode": (value: unknown) =>
        TemporalValues.is(value) ? TemporalValues.encode(value) : value,
    });

  /** An absolute point in time — `timestamptz` (Postgres) / any UTC-stored
   * datetime. Decodes the Temporal value or database text (`Temporal.Instant`
   * parses SQL-style timestamps natively — space separator, bare-hour
   * offsets). (Not ZonedDateTime: timestamptz stores NO zone — see the
   * section note.) */
  export const Instant = temporal<Temporal.Instant>("instant", (input) => {
    if (TemporalValues.kindOf(input) === "Temporal.Instant")
      return input as Temporal.Instant;
    if (typeof input === "string")
      return parsed(() => Temporal.Instant.from(input));
    return undefined;
  });

  /** A wall-clock datetime with no zone — `timestamp` (without time zone).
   * (Not an Instant: without a zone it has no instant identity — see the
   * section note.) Decodes the Temporal value or database text. */
  export const PlainDateTime = temporal<Temporal.PlainDateTime>(
    "plainDateTime",
    (input) => {
      if (TemporalValues.kindOf(input) === "Temporal.PlainDateTime")
        return input as Temporal.PlainDateTime;
      if (typeof input === "string")
        return parsed(() => Temporal.PlainDateTime.from(input));
      return undefined;
    },
  );

  /** A calendar date — `date`. Decodes the Temporal value or database text. */
  export const PlainDate = temporal<Temporal.PlainDate>("plainDate", (input) => {
    if (TemporalValues.kindOf(input) === "Temporal.PlainDate")
      return input as Temporal.PlainDate;
    if (typeof input === "string")
      return parsed(() => Temporal.PlainDate.from(input));
    return undefined;
  });

  /** A clock time — `time` (without time zone). Decodes the Temporal value
   * or database text. */
  export const PlainTime = temporal<Temporal.PlainTime>("plainTime", (input) => {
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
  export const Duration = temporal<Temporal.Duration>("duration", (input) => {
    if (TemporalValues.kindOf(input) === "Temporal.Duration")
      return input as Temporal.Duration;
    if (typeof input === "string")
      return parsed(() => Temporal.Duration.from(input));
    return undefined;
  });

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
  export type TagOf<V> = V extends Brand.Brand<infer K> ? K : never;

  /** The value type with its identity tags stripped: what criteria and
   * comparison positions accept, so literals and plain values keep
   * working against tagged columns. */
  export type Untagged<V> = V extends Brand.Brand<string>
    ? Brand.Brand.Unbranded<V>
    : V;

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
    readonly tags?: readonly string[];
    readonly meta?: Meta;
    readonly encode?: (value: unknown) => unknown;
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
      tags?: readonly string[];
      meta?: Meta;
      encode?: (value: unknown) => unknown;
    } = {};
    if (typeof merged["orm/encode"] === "function")
      out.encode = merged["orm/encode"] as (value: unknown) => unknown;
    if (merged["orm/primaryKey"] === true) out.primaryKey = true;
    if (merged["orm/generated"] === true) out.generated = true;
    if ("orm/default" in merged) out.default = merged["orm/default"];
    if (typeof merged["orm/kind"] === "string")
      out.kind = merged["orm/kind"] as Kind;
    if (typeof merged["orm/numeric"] === "object" && merged["orm/numeric"] !== null)
      out.numeric = merged["orm/numeric"] as { precision?: number; scale?: number };
    if (typeof merged["orm/dbType"] === "string")
      out.dbType = merged["orm/dbType"];
    if (Array.isArray(merged["brands"]))
      out.tags = merged["brands"] as readonly string[];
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

  /** A decoded value in wire form, through the column's `orm/encode`;
   * identity for columns without one, and for null. `column` may be
   * undefined (a property that is not a column), which is also identity. */
  export const encode = (column: Any | undefined, value: unknown): unknown => {
    if (column === undefined || value === null || value === undefined) return value;
    const encoder = info(column).encode;
    return encoder === undefined ? value : encoder(value);
  };

  const temporalKinds = {
    instant: Temporal.Instant,
    plainDateTime: Temporal.PlainDateTime,
    plainDate: Temporal.PlainDate,
    plainTime: Temporal.PlainTime,
    duration: Temporal.Duration,
  } as const;

  /** Same-kind ORDER comparison of two values in wire OR decoded form
   * (`Temporal.X.from` accepts both). `undefined` is SQL UNKNOWN: a
   * malformed value, a mismatch, or operands with no order. Temporal kinds
   * compare through the type's own total order (durations by magnitude,
   * see TemporalValues.compare); every other kind, and an unknown kind,
   * compares as the primitives do (number with number, string with
   * string). Equality is NOT here: wire forms compare by value directly. */
  export const compare = (
    kind: Kind | undefined,
    a: unknown,
    b: unknown,
  ): number | undefined => {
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
