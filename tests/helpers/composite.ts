// The row-value comparison fixtures shared by the matcher suite
// (tests/runtime/composite.test.ts) and the PGlite parity suite
// (tests/integration/kysely.test.ts): the same rows and the same expected
// ids on both executors.

export const pointRows = [
  { id: 1, a: 1, b: null },
  { id: 2, a: 1, b: 2 },
  { id: 3, a: 2, b: 0 },
  { id: 4, a: 0, b: 5 },
  { id: 5, a: null, b: 1 },
];

/** The null table, verified against PGlite (custom-columns.md), as
 * (op, row, expected ids). The ordering operators compare left to right
 * and stop at the first unequal or null pair (null there is UNKNOWN);
 * equality is the AND of the pairs, so one non-null unequal pair decides
 * `eq` false and `neq` true whatever the other pairs hold, which is why
 * `neq` selects row 5, `(NULL, 1)`. */
export const nullTable: readonly [
  "eq" | "neq" | "gt" | "gte" | "lt" | "lte",
  readonly [number | null, number | null],
  readonly number[],
][] = [
  ["gt", [0, 5], [1, 2, 3]],
  ["gt", [1, 5], [3]],
  ["gte", [1, 2], [2, 3]],
  ["eq", [1, 2], [2]],
  ["eq", [1, null], []],
  ["neq", [1, 2], [3, 4, 5]],
  ["lt", [1, 2], [4]],
  ["lte", [1, 2], [2, 4]],
];
