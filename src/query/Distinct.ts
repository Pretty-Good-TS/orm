import { RecordTuple } from "record-tuple";
import type Adapter from "./Adapter.js";
// Side-effect import: registers the Temporal kinds with record-tuple —
// deep's interning of in-memory adapters' Temporal values depends on it.
import "./Temporal.js";

// SQL DISTINCT semantics over projected rows, for every CLIENT-SIDE executor
// (the lower-projection plugin, the lower-scalar-aggregates cure's hoisted
// distinct, FakeAdapter): key the mapped RAW value tuples with
// RecordTuple.deep — the groupBy bucket-keying precedent (projection.md).
// NULLs-equal falls out (SQL DISTINCT semantics; `null` interns as itself);
// parsed jsonb objects compare structurally with key order canonicalized by
// record interning (the jsonb-equality alignment json.md pins). Staying at
// the RAW layer keeps one driver's uniform per-value representation
// self-consistent — a SQL driver's temporal values are the wire's ISO text;
// an in-memory adapter's are Temporal objects, registered canonical kinds
// (src/query/Temporal.ts) that deep interns by value at any depth. A JS
// Date is refused loudly by deep itself: it is a client parser default,
// never wire data (pg-types and PGlite's types module both mint Dates from
// temporal wire text — configure the parser to pass text through), and
// converting one here would inherit the parser's midnight choice for date
// columns.
namespace Distinct {
  /** Dedupes projected rows (keyed `$p:<index>`, `count` entries per row)
   * by their full value tuple, keeping the first occurrence. */
  export const rows = (
    projected: readonly Adapter.Row[],
    count: number
  ): readonly Adapter.Row[] => {
    const seen = new Set<unknown>();
    return projected.filter((row) => {
      const key = RecordTuple.deep(
        Array.from({ length: count }, (_, index) => row[`$p:${index}`] ?? null)
      );
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
}

export default Distinct;
