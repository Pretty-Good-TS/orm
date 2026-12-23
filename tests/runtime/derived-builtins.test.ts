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

