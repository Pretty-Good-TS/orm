import { Effect, Option, Schema } from "effect";
import * as Issue from "effect/SchemaIssue";
import TemporalValues from "../query/Temporal.js";

// Column definitions. A column IS an effect Schema — the model property type
// is the schema's decoded Type, and database column names are the
// snake_cased property names (see Reflect.columnName). Expressive metadata
// (primary key, generated, defaults, physical db type) rides the schema's
// own annotations under "orm/"-prefixed keys, so a column never stops being
// a plain Schema: every constructor below is (or returns) a stock effect
// schema, and the combinators are identity at the type level.
//
// Metadata is CARRIED and introspectable (Column.meta, Model.columns);
// what the runtime consumes today is deliberately narrow — see Meta.
namespace Column {
  export type Any = Schema.Top;

  export type Props<Columns> = {
    [K in keyof Columns]: Schema.Schema.Type<Columns[K]>;
  };

  // ----------------------------- constructors ----------------------------
  // Explicit `typeof` annotations so declaration emit names the alias.

  export const Number: typeof Schema.Number = Schema.Number;
  export const String: typeof Schema.String = Schema.String;
  export const Boolean: typeof Schema.Boolean = Schema.Boolean;
  /** A literal-union column — the ones criteria equality narrows on. */
  export const Literal = <
    const L extends readonly (string | number | boolean)[],
  >(
    ...literals: L
  ): Schema.Literals<L> => Schema.Literals(literals);
  export const Nullable = <S extends Schema.Top>(schema: S): Schema.NullOr<S> =>
    Schema.NullOr(schema);

  // --------------------------- temporal columns --------------------------
  // Time is Temporal, not JS Date — one Temporal type per database column
  // type, so the model type SAYS what the column stores (an absolute
  // instant vs. a wall-clock datetime vs. a calendar date vs. a clock
  // time). Decoding accepts every spelling drivers actually hand back: the
  // Temporal type itself, the driver's JS Date, or database text (Temporal
  // parses SQL-style timestamps — space separator, bare-hour offsets —
  // natively). Encoding to the database is the SQL adapters' job: they bind
  // Temporal values as canonical ISO text, which Postgres casts.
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
   * decoder. Encoding stays identity: the ORM only decodes through column
   * schemas today. */
  const temporal = <T>(decode: (input: unknown) => T | undefined) =>
    Schema.declareConstructor<T>()([], () => (input, ast) => {
      const decoded = decode(input);
      return decoded === undefined
        ? Effect.fail(new Issue.InvalidType(ast, Option.some(input)))
        : Effect.succeed(decoded);
    });

  /** An absolute point in time — `timestamptz` (Postgres) / any UTC-stored
   * datetime. Decodes the driver's Date by epoch, text by ISO/SQL parse.
   * (Not ZonedDateTime: timestamptz stores NO zone — see the section note.) */
  export const Instant = temporal<Temporal.Instant>((input) => {
    if (TemporalValues.kindOf(input) === "Temporal.Instant")
      return input as Temporal.Instant;
    if (input instanceof globalThis.Date)
      return Temporal.Instant.fromEpochMilliseconds(input.getTime());
    if (typeof input === "string")
      return parsed(() => Temporal.Instant.from(input));
    return undefined;
  });

  /** A wall-clock datetime with no zone — `timestamp` (without time zone).
   * (Not an Instant: without a zone it has no instant identity — see the
   * section note.) Drivers that mint a JS Date for these parse the text in
   * LOCAL time (node-postgres, PGlite alike), so the local components ARE
   * the wall clock — read them back out. */
  export const PlainDateTime = temporal<Temporal.PlainDateTime>((input) => {
    if (TemporalValues.kindOf(input) === "Temporal.PlainDateTime")
      return input as Temporal.PlainDateTime;
    if (input instanceof globalThis.Date)
      return new Temporal.PlainDateTime(
        input.getFullYear(),
        input.getMonth() + 1,
        input.getDate(),
        input.getHours(),
        input.getMinutes(),
        input.getSeconds(),
        input.getMilliseconds(),
      );
    if (typeof input === "string")
      return parsed(() => Temporal.PlainDateTime.from(input));
    return undefined;
  });

  /** A calendar date — `date`. Drivers disagree on how a date becomes a JS
   * Date: node-postgres mints LOCAL midnight, PGlite UTC midnight. The
   * fork below is unambiguous: exactly-UTC-midnight reads as UTC, anything
   * else as local — wherever the two conventions coincide (offset zero)
   * both readings agree. */
  export const PlainDate = temporal<Temporal.PlainDate>((input) => {
    if (TemporalValues.kindOf(input) === "Temporal.PlainDate")
      return input as Temporal.PlainDate;
    if (input instanceof globalThis.Date)
      return input.getUTCHours() === 0 &&
        input.getUTCMinutes() === 0 &&
        input.getUTCSeconds() === 0 &&
        input.getUTCMilliseconds() === 0
        ? new Temporal.PlainDate(
            input.getUTCFullYear(),
            input.getUTCMonth() + 1,
            input.getUTCDate(),
          )
        : new Temporal.PlainDate(
            input.getFullYear(),
            input.getMonth() + 1,
            input.getDate(),
          );
    if (typeof input === "string")
      return parsed(() => Temporal.PlainDate.from(input));
    return undefined;
  });

  /** A clock time — `time` (without time zone). Drivers hand these back as
   * text; a Date input reads its local clock components. */
  export const PlainTime = temporal<Temporal.PlainTime>((input) => {
    if (TemporalValues.kindOf(input) === "Temporal.PlainTime")
      return input as Temporal.PlainTime;
    if (input instanceof globalThis.Date)
      return new Temporal.PlainTime(
        input.getHours(),
        input.getMinutes(),
        input.getSeconds(),
        input.getMilliseconds(),
      );
    if (typeof input === "string")
      return parsed(() => Temporal.PlainTime.from(input));
    return undefined;
  });

  // ------------------------------ metadata -------------------------------
  // Combinators pipe onto any column and attach one annotation each — they
  // merge key-by-key, so chaining stacks:
  // `id: Column.Number.pipe(Column.primaryKey, Column.generated)`.
  // Apply them OUTERMOST (after `Nullable(...)`, after checks): annotations
  // are read from the top schema node, so metadata piped onto an inner
  // schema that then gets wrapped is invisible to `Column.meta`.

  /** What a column declares beyond its value schema. All of it is
   * introspectable; consumption is explicit and narrow:
   * - `primaryKey` — asserted at definition time to sit on the `id`
   *   property, which is the identity the runtime fixes today (the query
   *   IR's include/anchor contract assumes it). Marking anything else is a
   *   loud error rather than a silently ignored declaration; honoring
   *   arbitrary primary keys is future work gated here.
   * - `generated`, `default`, `dbType` — carried for tooling (DDL, insert
   *   payload typing when writes land); nothing consumes them yet. */
  export interface Meta {
    readonly primaryKey?: true;
    readonly generated?: true;
    readonly default?: unknown;
    readonly dbType?: string;
  }

  /** Marks the identity column: `id: Column.Number.pipe(Column.primaryKey)`. */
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

  /** Names the physical column type where the schema alone is ambiguous
   * (`"uuid"` vs `"text"`, `"numeric(12,2)"`). Free-form: it is the
   * adapter's/DDL tooling's vocabulary, not the ORM's. */
  export const dbType =
    (type: string) =>
    <S extends Schema.Top>(column: S): S["Rebuild"] =>
      column.annotate({ "orm/dbType": type });

  /** Reads a column's metadata back. Scans the schema node AND its checks:
   * effect attaches `.annotate(...)` to the last check when checks exist,
   * so metadata piped before or after a `.check(...)` both surface. */
  export const meta = (column: Any): Meta => {
    const ast = column.ast as {
      readonly annotations?: { readonly [key: string]: unknown };
      readonly checks?: readonly {
        readonly annotations?: { readonly [key: string]: unknown };
      }[];
    };
    const merged: { [key: string]: unknown } = { ...ast.annotations };
    for (const check of ast.checks ?? [])
      Object.assign(merged, check.annotations);
    const out: {
      primaryKey?: true;
      generated?: true;
      default?: unknown;
      dbType?: string;
    } = {};
    if (merged["orm/primaryKey"] === true) out.primaryKey = true;
    if (merged["orm/generated"] === true) out.generated = true;
    if ("orm/default" in merged) out.default = merged["orm/default"];
    if (typeof merged["orm/dbType"] === "string")
      out.dbType = merged["orm/dbType"];
    return out;
  };
}

export default Column;
