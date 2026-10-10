// Installs the Temporal GLOBAL — the library (and apps) then just use
// `Temporal`, exactly as they will once it is native.
//
// TODO(node >= 26): Temporal ships natively in Node 26. When the minimum
// supported Node version reaches 26, DROP the `temporal-polyfill`
// dependency and this import — everything already reads the global, and
// the types already come from the TypeScript lib.
import "temporal-polyfill/global";
import { registerTemporal } from "record-tuple/kinds";

// Registers the Temporal types as canonical record-tuple kinds. Their
// state lives in internal slots, where structural traversal reads
// nothing, so interning (RecordTuple.deep, RecordTuple.Map keys) needs
// the registry to key them by value — this is what lets a Temporal value
// key a groupBy bucket. Registration is process-wide and first-wins, so
// an application that also registers Temporal is a no-op.
registerTemporal(Temporal);

// Runtime discrimination and comparison for the Temporal value types the
// column vocabulary produces (see Column.Instant and friends). Detection is
// by Symbol.toStringTag — spec-defined on every Temporal type, so it works
// across realms and across polyfill/native mixes; `instanceof` against one
// implementation's classes would not.
namespace TemporalValues {
  /** The Temporal types with a total order: `Instant` ↔ timestamptz,
   * `PlainDateTime` ↔ timestamp, `PlainDate` ↔ date, `PlainTime` ↔ time.
   * Drives the comparison (gt/lt) and min/max surfaces. (`ZonedDateTime`
   * has no database type — despite its name, timestamptz stores a bare UTC
   * instant and no zone; see the section note in model/Column.ts.) */
  export type Orderable =
    | Temporal.Instant
    | Temporal.PlainDateTime
    | Temporal.PlainDate
    | Temporal.PlainTime;

  /** Every Temporal value a column can hold: the orderable four plus
   * `Duration` ↔ interval. `Duration` is NOT `Orderable` — it has no total
   * order without a relativeTo, so an interval column carries equality
   * only. This is what `is` detects and `encode` binds. */
  export type Any = Orderable | Temporal.Duration;

  const kinds = {
    "Temporal.Instant": Temporal.Instant,
    "Temporal.PlainDateTime": Temporal.PlainDateTime,
    "Temporal.PlainDate": Temporal.PlainDate,
    "Temporal.PlainTime": Temporal.PlainTime,
    "Temporal.Duration": Temporal.Duration,
  } as const;

  export type Kind = keyof typeof kinds;

  export const kindOf = (value: unknown): Kind | undefined => {
    if (value === null || typeof value !== "object") return undefined;
    const tag = (value as { [Symbol.toStringTag]?: unknown })[Symbol.toStringTag];
    return typeof tag === "string" && tag in kinds ? (tag as Kind) : undefined;
  };

  export const is = (value: unknown): value is Any => kindOf(value) !== undefined;

  // A duration's magnitude in nanoseconds under Postgres's interval
  // convention: 1 year = 12 months, 1 week = 7 days, 1 month = 30 days,
  // 1 day = 24 hours. BigInt so the reduction is exact, and so the
  // in-memory order matches what Postgres computes in SQL (extract(epoch)
  // and interval comparison both use these factors). Duration components
  // share one sign, so the signed sum is the signed magnitude.
  const durationNanos = (d: Temporal.Duration): bigint => {
    const days =
      BigInt(d.years) * 360n +
      BigInt(d.months) * 30n +
      BigInt(d.weeks) * 7n +
      BigInt(d.days);
    const seconds =
      days * 86400n +
      BigInt(d.hours) * 3600n +
      BigInt(d.minutes) * 60n +
      BigInt(d.seconds);
    return (
      seconds * 1_000_000_000n +
      BigInt(d.milliseconds) * 1_000_000n +
      BigInt(d.microseconds) * 1_000n +
      BigInt(d.nanoseconds)
    );
  };

  /** Same-kind ORDER comparison through the type's own total order, never
   * lexicographic toString comparison: `...T00:00:01.5Z` sorts before
   * `...T00:00:01Z` as text because `.` sorts under `Z`. Mixed kinds and
   * non-Temporal operands are `undefined`, the matcher's SQL-UNKNOWN
   * convention. `Duration` orders by magnitude under Postgres's
   * 30-day/24-hour convention, so `P1M` and `P30D` compare 0 here while
   * encoding differently; equality is by wire form (the ISO text
   * Column.encode produces at the door) and so is by form. Per dialect the two agree
   * (Postgres is magnitude for both; a text backend is form for equality
   * and offers no order). They diverge only in these portable defaults,
   * which must pick one equality while this comparator encodes Postgres's
   * convention. */
  export const compare = (a: unknown, b: unknown): number | undefined => {
    const kind = kindOf(a);
    if (kind === undefined || kindOf(b) !== kind) return undefined;
    if (kind === "Temporal.Duration") {
      const na = durationNanos(a as Temporal.Duration);
      const nb = durationNanos(b as Temporal.Duration);
      return na < nb ? -1 : na > nb ? 1 : 0;
    }
    return (kinds[kind].compare as (x: unknown, y: unknown) => number)(a, b);
  };

  // There is deliberately no `equals` here. Equality is by WIRE form: the
  // builders encode temporal values to ISO text at the door (Column.encode)
  // and the matcher compares text with text. For the ordered four that
  // coincides with `compare === 0`, since canonical `toString` is injective
  // on ISO-calendar values. For `Duration` it is by written form (`P1M` is
  // not `P30D`), which is what a text backend's `=` does and what
  // record-tuple interns by; Postgres compares by magnitude instead, and
  // that difference is a dialect override's job, not this module's.

  /** Canonical ISO text — what SQL adapters bind as the parameter value
   * (the database casts text to the column's type; every form here,
   * including a Duration's `P…` string, is valid Postgres input). */
  export const encode = (value: Any): string => value.toString();
}

export default TemporalValues;
