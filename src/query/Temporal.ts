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
  /** The Temporal types that map to database column types: `Instant` ↔
   * timestamptz, `PlainDateTime` ↔ timestamp, `PlainDate` ↔ date,
   * `PlainTime` ↔ time. (`ZonedDateTime` has no database type — despite
   * its name, timestamptz stores a bare UTC instant and no zone; see the
   * section note in model/Column.ts. `Duration`/interval is future work.) */
  export type Any =
    | Temporal.Instant
    | Temporal.PlainDateTime
    | Temporal.PlainDate
    | Temporal.PlainTime;

  const kinds = {
    "Temporal.Instant": Temporal.Instant,
    "Temporal.PlainDateTime": Temporal.PlainDateTime,
    "Temporal.PlainDate": Temporal.PlainDate,
    "Temporal.PlainTime": Temporal.PlainTime,
  } as const;

  export type Kind = keyof typeof kinds;

  export const kindOf = (value: unknown): Kind | undefined => {
    if (value === null || typeof value !== "object") return undefined;
    const tag = (value as { [Symbol.toStringTag]?: unknown })[Symbol.toStringTag];
    return typeof tag === "string" && tag in kinds ? (tag as Kind) : undefined;
  };

  export const is = (value: unknown): value is Any => kindOf(value) !== undefined;

  /** Same-kind comparison through the type's own total order (never
   * lexicographic toString comparison — fractional seconds break it).
   * Mixed kinds and non-Temporal operands are `undefined` — the matcher's
   * SQL-UNKNOWN convention. */
  export const compare = (a: unknown, b: unknown): number | undefined => {
    const kind = kindOf(a);
    if (kind === undefined || kindOf(b) !== kind) return undefined;
    return (kinds[kind].compare as (x: unknown, y: unknown) => number)(a, b);
  };

  /** Canonical ISO text — what SQL adapters bind as the parameter value
   * (the database casts text to the column's type; every form here is
   * valid Postgres input). */
  export const encode = (value: Any): string => value.toString();
}

export default TemporalValues;
