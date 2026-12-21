import { expect, test } from "vitest";
import Derived from "../../src/query/Derived.js";
import Matcher from "../../src/query/Matcher.js";
import type Query from "../../src/query/Query.js";

// Core's derivations resolve by name after a JSON round trip with no
// configuration and no particular import order: a process that only ever
// meets rehydrated IR (a matcher fed from the wire) never imports the
// authoring namespace, so the built-in table must be populated by the
// module the matcher itself depends on. This file deliberately imports
// neither Derivation nor the package root.

test("a rehydrated orm.list.among evaluates with only the matcher loaded", () => {
  expect(Derived.builtins.has("orm.list.among")).toBe(true);
  const condition: Query.Condition = {
    operand: {
      derived: {
        of: { column: "kind" },
        name: "orm.list.among",
        args: { list: ["card", "bank"] },
        kind: "int32",
      },
    },
    op: "eq",
    value: 1,
  };
  const m = Matcher.create();
  expect(m.supports([condition])).toBe(true);
  expect(m.evaluate(condition, { kind: "bank" })).toBe(true);
});

test("a rehydrated orm.time.startOf evaluates with only the matcher loaded", () => {
  expect(Derived.builtins.has("orm.time.startOf")).toBe(true);
  const condition: Query.Condition = {
    operand: {
      derived: {
        of: { column: "at" },
        name: "orm.time.startOf",
        args: { unit: "month", timeZone: "America/Chicago" },
        kind: "instant",
      },
    },
    op: "eq",
    value: "2026-03-01T06:00:00Z",
  };
  const m = Matcher.create();
  expect(m.supports([condition])).toBe(true);
  expect(m.evaluate(condition, { at: "2026-03-08T07:30:00Z" })).toBe(true);
  expect(m.evaluate(condition, { at: "2026-04-01T07:30:00Z" })).toBe(false);
});

test("a rehydrated orm.time.startOf with arguments that cannot run is UNKNOWN, never a guess", () => {
  const node = (args: object, value: string): Query.Condition =>
    ({
      operand: { derived: { of: { column: "at" }, name: "orm.time.startOf", args, kind: "instant" } },
      op: "eq",
      value,
    }) as unknown as Query.Condition;
  const m = Matcher.create();
  const row = { at: "2026-03-08T07:30:00Z" };
  expect(m.evaluate(node({ unit: "day", timeZone: "UTC" }, "2026-03-08T00:00:00Z"), row)).toBe(true);
  // an unknown unit is not read as a year, and an offset is not read at all
  expect(m.evaluate(node({ unit: "quarter", timeZone: "UTC" }, "2026-01-01T00:00:00Z"), row)).not.toBe(true);
  expect(m.evaluate(node({ unit: "day", timeZone: "+05:00" }, "2026-03-07T19:00:00Z"), row)).not.toBe(true);
});
