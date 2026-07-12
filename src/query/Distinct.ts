import { RecordTuple } from "record-tuple";
import type Adapter from "./Adapter.js";
import TemporalValues from "./Temporal.js";

// SQL DISTINCT semantics over projected rows, for every CLIENT-SIDE executor
// (the lower-projection plugin, the lower-scalar-aggregates cure's hoisted
// distinct, FakeAdapter): key the mapped RAW value tuples with
// RecordTuple.deep — the groupBy bucket-keying precedent (projection.md).
// NULLs-equal falls out (SQL DISTINCT semantics; `null` interns as itself);
// parsed jsonb objects compare structurally with key order canonicalized by
// record interning (the jsonb-equality alignment json.md pins). Staying at
// the RAW layer keeps one driver's uniform per-value representation
// self-consistent — a SQL driver's temporal values are ISO text here; an
// in-memory adapter's are Temporal objects, which canonicalize to tagged
// sentinels below (the FakeAdapter group-normalize precedent: Temporal
// values and Dates carry their state in internal slots, so entry-wise
// interning would read them all as `{}` and silently collapse distinct
// values).
namespace Distinct {
  const canonical = (value: unknown): unknown =>
    value instanceof Date
      ? { $date: value.getTime() }
      : TemporalValues.is(value)
        ? { $temporal: `${TemporalValues.kindOf(value)}:${value.toString()}` }
        : Array.isArray(value)
          ? value.map(canonical)
          : value !== null && typeof value === "object"
            ? Object.fromEntries(
                Object.keys(value).map((key) => [
                  key,
                  canonical((value as { [k: string]: unknown })[key]),
                ]),
              )
            : value;

  /** Dedupes projected rows (keyed `$p:<index>`, `count` entries per row)
   * by their full value tuple, keeping the first occurrence. */
  export const rows = (
    projected: readonly Adapter.Row[],
    count: number,
  ): readonly Adapter.Row[] => {
    const seen = new Set<unknown>();
    return projected.filter((row) => {
      const key = RecordTuple.deep(
        Array.from({ length: count }, (_, index) =>
          canonical(row[`$p:${index}`] ?? null),
        ),
      );
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
}

export default Distinct;
