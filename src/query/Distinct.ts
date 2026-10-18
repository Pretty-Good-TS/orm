import { RecordTuple } from "record-tuple";
import type Adapter from "./Adapter.js";
// Side-effect import: installs the Temporal global and registers its types
// with record-tuple, which the ORM owns (src/query/Temporal.ts).
import "./Temporal.js";

// SQL DISTINCT semantics over projected rows, for every CLIENT-SIDE executor
// (the lower-projection plugin, the lower-scalar-aggregates cure's hoisted
// distinct, FakeAdapter): key the mapped RAW value tuples with
// RecordTuple.deep, the groupBy precedent (projection.md; group buckets key
// by wire form through the column, model/Buckets.ts). NULLs-equal falls out
// (SQL DISTINCT semantics; `null` interns as itself); parsed jsonb objects
// compare structurally with key order canonicalized by record interning
// (the jsonb-equality alignment json.md pins). Rows are wire forms (a
// temporal value is ISO text on every adapter), so nothing opaque reaches
// deep; a JS Date is refused loudly by deep itself: it is a client parser
// default, never wire data (configure the parser to pass text through).
namespace Distinct {
  /** Distinct non-null values in first-seen order: the id list a batched
   * side statement selects by (`fk IN (...)`), shared by the lowering
   * plugins. SameValueZero identity, like SQL's IN over scalars. */
  export const values = (list: readonly unknown[]): unknown[] => [
    ...new Set(list.filter((value) => value !== null && value !== undefined)),
  ];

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
