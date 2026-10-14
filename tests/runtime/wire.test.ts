import { describe, expect, test } from "vitest";
import Wire from "../../src/query/Wire.js";
// Installs the Temporal global the test values below need.
import "../../src/query/Temporal.js";

// The wire-form contract: rows, condition values, group keys, and update
// changes are JSON values. Anything else never went through its column's
// codec, and is refused by name rather than stringified into something the
// database silently mismatches.

class Money {
  constructor(readonly cents: number) {}
}

describe("Wire.isJson", () => {
  test("accepts JSON values, bigint included", () => {
    for (const value of [null, "text", 1, 1.5, NaN, true, 10n, [], [1, "a", null], {}, { a: [{ b: 2 }] }])
      expect(Wire.isJson(value)).toBe(true);
  });

  test("refuses instances, Dates, Temporal values, undefined, functions, symbols, at any depth", () => {
    for (const value of [
      new Money(5),
      new Date(0),
      Temporal.Instant.from("2026-01-01T00:00:00Z"),
      undefined,
      () => 1,
      Symbol("s"),
      [1, new Money(5)],
      { a: { b: new Date(0) } },
    ])
      expect(Wire.isJson(value)).toBe(false);
  });
});

describe("Wire.assert", () => {
  test("passes JSON through silently", () => {
    expect(() => Wire.assert({ a: [1, "b"] }, "test")).not.toThrow();
  });

  test("names the first offending leaf and the position, and says unencoded", () => {
    expect(() => Wire.assert(new Money(5), "KyselyAdapter")).toThrow(
      /^KyselyAdapter: a Money instance reached the wire unencoded/,
    );
    expect(() => Wire.assert([1, new Date(0)], "KyselyAdapter")).toThrow(/a Date instance/);
    expect(() => Wire.assert({ at: Temporal.Instant.from("2026-01-01T00:00:00Z") }, "x")).toThrow(
      /an Instant instance/,
    );
    expect(() => Wire.assert(undefined, "x")).toThrow(/undefined reached the wire/);
  });
});
