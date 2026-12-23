import Column from "../model/Column.js";
import Derivation from "../model/Derivation.js";
import type { CanUse, DerivedRef, InputRef, RootOf } from "../model/Relation.js";
import type Orm from "../Orm.js";
import type Adapter from "../query/Adapter.js";
import type Derived from "../query/Derived.js";
import "../query/Temporal.js";

/**
 * Derivations over time that not every database can compute, so they are a
 * plugin's and not core's (derived-values.md, principle 3). The definitions
 * and their in-memory semantics are here; `postgresTime()`, which the
 * kysely adapter mounts by default on Postgres, holds the SQL.
 */
export namespace Time {
  /** The calendar units `startOf` truncates to. */
  export const units = ["hour", "day", "week", "month", "year"] as const;
  export type Unit = (typeof units)[number];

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

  export type StartOf = { readonly unit: Unit; readonly timeZone: string };

  /** Why `startOf`'s arguments cannot run, or undefined when they can. Read
   * when a node is built, and again by each executor, since a node that
   * crossed a JSON boundary was never built here. */
  export const refusal = (args: StartOf): string | undefined =>
    !units.includes(args?.unit)
      ? `the unit ${JSON.stringify(args?.unit)} is not one of ${units.join(", ")}.`
      : !isNamedTimeZone(args.timeZone)
        ? `the time zone ${JSON.stringify(args.timeZone)} is not a named time zone. Pass an IANA ` +
          `name such as "America/Chicago", or "UTC". A UTC offset and a bare abbreviation are ` +
          `refused because the database does not read them as Temporal does.`
        : undefined;

  const hourNanos = 3_600_000_000_000n;

  /** What `startOf` returns where the registered adapter has no binding
   * for it. */
  export type Refused =
    Orm.TypeError<"The registered adapter does not truncate an instant in a time zone: register the kysely adapter on Postgres, declare timeDerivations with Adapter.Contributes if yours mounts time(), or load the records and use Temporal">;

  type InstantValue = Derivation.InputValue<typeof Column.Instant>;

  const definition: Derived.Definition<StartOf> = {
    name: "orm.time.startOf",
    input: ["instant"],
    check: (args, what) => {
      const reason = refusal(args);
      if (reason !== undefined) throw new Error(`${what}: ${reason}`);
    },
    evaluate: (value, args) => {
      if (refusal(args) !== undefined) return undefined;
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

  /** The instant at which the `unit` containing an instant begins in
   * `timeZone`.
   *
   *     Time.startOf(r.someInstant, { unit: "day", timeZone: "America/Chicago" })
   *
   * Use it to bucket rows by day, week or month in a zone, in any position
   * a derived value goes. A week starts on Monday. `timeZone` is required
   * and is a named zone (an IANA name, or "UTC"); both arguments are
   * checked when the node is built.
   *
   * It follows Postgres `date_trunc(unit, value, zone)`, so the database
   * and the matcher agree on a daylight-saving change day too. A day, week,
   * month or year starts at local midnight of its first calendar day in the
   * zone; where the clocks change at midnight that local time is read as
   * Postgres reads it. An hour is truncated at the offset the instant has.
   * Arguments that cannot run, which a node that crossed a JSON boundary
   * can hold, are UNKNOWN in the matcher and a refusal in the binding. */
  export const startOf: Derived.Carrier<StartOf> & {
    readonly name: string;
    readonly input: readonly Column.Any[];
    readonly output: typeof Column.Instant;
    <R extends InputRef<InstantValue>>(
      ref: R,
      args: StartOf,
    ): CanUse<"timeDerivations"> extends true
      ? DerivedRef<Derivation.OutputValue<typeof Column.Instant>, RootOf<R>>
      : Refused;
  } = Derivation.pending<StartOf, InstantValue>(definition, [Column.Instant]).output(
    Column.Instant,
  ) as never;
}

/**
 * The time derivations for an adapter that compiles nothing itself: an
 * in-memory one, or one that sends queries over HTTP and serves preloads
 * from records it has loaded. It carries no SQL and claims no capability.
 * The kysely adapter on Postgres mounts `postgresTime()`, which carries the
 * same definitions.
 */
export const time = (): Adapter.Plugin => ({ name: "orm.time", definitions: [Time.startOf] });
