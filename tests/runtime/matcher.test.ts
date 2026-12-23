import { describe, expect, expectTypeOf, test } from "vitest";
import Column from "../../src/model/Column.js";
import Matcher from "../../src/query/Matcher.js";
import type Query from "../../src/query/Query.js";

// Rows and condition values are WIRE forms: a temporal column holds the ISO
// text a driver hands back, and condition values are encoded at the door.
// Ordering such text correctly needs the column's declared kind, which the
// `columns` hook supplies (as record-side serving and FakeAdapter do).
const row = {
  name: "Ada",
  age: 36,
  email: "ada@lovelace.dev",
  deleted_at: null,
  born_on: "1815-12-10T00:00:00Z",
};

describe("matcher defaults (Postgres-flavored)", () => {
  test("eq/neq/in on a json-kind operand parse both sides and compare by value", () => {
    const row = { data: '{"b": 2, "a": 1}', label: '"x"' };
    const json = { column: Column.ofKind("json") };
    expect(Matcher.defaults.eq!(row.data, '{"a":1,"b":2}', json)).toBe(true);
    expect(Matcher.defaults.neq!(row.data, '{"a":1,"b":2}', json)).toBe(false);
    expect(Matcher.defaults.eq!(row.data, '{"a":1,"b":3}', json)).toBe(false);
    expect(Matcher.defaults.eq!(row.label, '"x"', json)).toBe(true);
    // in: a match is true; no match with a null member is UNKNOWN
    expect(Matcher.defaults.in!(row.data, ['{"b":2,"a":1}'], json)).toBe(true);
    expect(Matcher.defaults.in!(row.data, ['{"a":9}', null], json)).toBeUndefined();
    // without the kind, text compares as text
    expect(Matcher.defaults.eq!(row.data, '{"a":1,"b":2}')).toBe(false);
  });

  const m = Matcher.create({
    columns: (table) => (table === "people" ? { born_on: Column.Instant } : undefined),
  });

  test("eq/neq use strict equality; NULL on either side is UNKNOWN", () => {
    expect(m.evaluate({ operand: { column: "age" }, op: "eq", value: 36 }, row)).toBe(true);
    expect(m.evaluate({ operand: { column: "age" }, op: "eq", value: "36" }, row)).toBe(
      false
    );
    expect(m.evaluate({ operand: { column: "age" }, op: "neq", value: 35 }, row)).toBe(true);
    // A null CONDITION value is SQL `= NULL` — UNKNOWN, never IS NULL. The
    // `isNull` op is the IR's only IS NULL form; builders normalize
    // .eq(null) to it before any IR reaches an executor.
    expect(
      m.evaluate({ operand: { column: "deleted_at" }, op: "eq", value: null }, row)
    ).toBe(false);
    expect(m.evaluate({ operand: { column: "name" }, op: "eq", value: null }, row)).toBe(
      false
    );
    expect(
      m.evaluate({ operand: { column: "deleted_at" }, op: "neq", value: null }, row)
    ).toBe(false);
    expect(m.evaluate({ operand: { column: "name" }, op: "neq", value: null }, row)).toBe(
      false
    );
    // comparisons touching a NULL column value are UNKNOWN → not selected
    expect(m.evaluate({ operand: { column: "deleted_at" }, op: "neq", value: 1 }, row)).toBe(
      false
    );
    expect(m.evaluate({ operand: { column: "deleted_at" }, op: "eq", value: 1 }, row)).toBe(
      false
    );
  });

  test("eq/neq on JSON values compare semantically, matching jsonb `=`", () => {
    const jsonRow = { ref: { type: "User", id: 1 }, tags: [1, 2], name: "x" };
    // key order never matters (jsonb canonicalizes)
    expect(
      m.evaluate(
        { operand: { column: "ref" }, op: "eq", value: { id: 1, type: "User" } },
        jsonRow
      )
    ).toBe(true);
    expect(
      m.evaluate(
        { operand: { column: "ref" }, op: "eq", value: { type: "User", id: 2 } },
        jsonRow
      )
    ).toBe(false);
    expect(
      m.evaluate(
        { operand: { column: "ref" }, op: "neq", value: { id: 2, type: "User" } },
        jsonRow
      )
    ).toBe(true);
    // arrays compare element-wise, in order
    expect(
      m.evaluate({ operand: { column: "tags" }, op: "eq", value: [1, 2] }, jsonRow)
    ).toBe(true);
    expect(
      m.evaluate({ operand: { column: "tags" }, op: "eq", value: [2, 1] }, jsonRow)
    ).toBe(false);
    // a json value never equals a non-json value
    expect(
      m.evaluate({ operand: { column: "name" }, op: "eq", value: { type: "x" } }, jsonRow)
    ).toBe(false);
    // extra/missing keys are inequality
    expect(
      m.evaluate({ operand: { column: "ref" }, op: "eq", value: { type: "User" } }, jsonRow)
    ).toBe(false);
  });

  test("only plain objects and arrays are json composites: two instances never compare equal by their entries", () => {
    // Rows are wire forms, but a hand-written `Schema.Date` column still
    // puts a Date in a row by identity. Entry-wise comparison would read
    // every instance as `{}` and equate distinct values silently.
    const at = { at: new Date(0) };
    expect(m.evaluate({ operand: { column: "at" }, op: "eq", value: new Date(86400000) }, at)).toBe(false);
    expect(m.evaluate({ operand: { column: "at" }, op: "eq", value: {} }, at)).toBe(false);
    expect(m.evaluate({ operand: { column: "at" }, op: "neq", value: new Date(86400000) }, at)).toBe(true);
    expect(m.evaluate({ operand: { column: "at" }, op: "eq", value: at.at }, at)).toBe(true);
  });

  test("three-valued logic: NOT over NULL comparisons matches SQL", () => {
    // SQL: NOT (deleted_at = 'x') is UNKNOWN for a NULL column → excluded.
    expect(
      m.evaluate({ not: { operand: { column: "deleted_at" }, op: "eq", value: "x" } }, row)
    ).toBe(false);
    expect(
      m.evaluate({ not: { operand: { column: "name" }, op: "eq", value: "x" } }, row)
    ).toBe(true);
    // UNKNOWN propagates through and/or the SQL way
    expect(
      m.evaluate(
        {
          or: [
            { operand: { column: "deleted_at" }, op: "gt", value: 1 },
            { operand: { column: "age" }, op: "eq", value: 36 },
          ],
        },
        row
      )
    ).toBe(true);
    expect(
      m.evaluate(
        {
          and: [
            { operand: { column: "deleted_at" }, op: "gt", value: 1 },
            { operand: { column: "age" }, op: "eq", value: 36 },
          ],
        },
        row
      )
    ).toBe(false);
    // IN with a NULL element: match wins; no-match is UNKNOWN, not false
    expect(
      m.evaluate({ operand: { column: "age" }, op: "in", value: [36, null] }, row)
    ).toBe(true);
    expect(m.evaluate({ operand: { column: "age" }, op: "in", value: [1, null] }, row)).toBe(
      false
    );
    expect(
      m.evaluate({ not: { operand: { column: "age" }, op: "in", value: [1, null] } }, row)
    ).toBe(false); // NOT UNKNOWN is still UNKNOWN
  });

  test("ordering operators, including Temporal instants", () => {
    expect(m.evaluate({ operand: { column: "age" }, op: "gt", value: 35 }, row)).toBe(true);
    expect(m.evaluate({ operand: { column: "age" }, op: "gte", value: 36 }, row)).toBe(true);
    expect(m.evaluate({ operand: { column: "age" }, op: "lt", value: 36 }, row)).toBe(false);
    expect(m.evaluate({ operand: { column: "age" }, op: "lte", value: 36 }, row)).toBe(true);
    expect(
      m.evaluate(
        { operand: { column: "born_on" }, op: "lt", value: "1900-01-01T00:00:00Z" },
        row,
        "people"
      )
    ).toBe(true);
    // Fractional seconds are where ISO text stops sorting as instants do
    // ("." sorts under "Z"): with the kind known the matcher parses and
    // compares through Temporal; without it the comparison is textual.
    const later = { ...row, born_on: "1815-12-10T00:00:01.5Z" };
    expect(
      m.evaluate(
        { operand: { column: "born_on" }, op: "gt", value: "1815-12-10T00:00:01Z" },
        later,
        "people"
      )
    ).toBe(true);
    expect(
      Matcher.create().evaluate(
        { operand: { column: "born_on" }, op: "gt", value: "1815-12-10T00:00:01Z" },
        later
      )
    ).toBe(false);
    expect(m.evaluate({ operand: { column: "deleted_at" }, op: "gt", value: 0 }, row)).toBe(
      false
    );
  });

  test("in, like (case-sensitive, % and _), isNull", () => {
    expect(m.evaluate({ operand: { column: "age" }, op: "in", value: [1, 36] }, row)).toBe(
      true
    );
    expect(m.evaluate({ operand: { column: "age" }, op: "in", value: [1, 2] }, row)).toBe(
      false
    );
    expect(
      m.evaluate({ operand: { column: "email" }, op: "like", value: "%@lovelace.%" }, row)
    ).toBe(true);
    expect(
      m.evaluate({ operand: { column: "email" }, op: "like", value: "%@LOVELACE.%" }, row)
    ).toBe(false);
    expect(m.evaluate({ operand: { column: "name" }, op: "like", value: "A_a" }, row)).toBe(
      true
    );
    expect(m.evaluate({ operand: { column: "name" }, op: "like", value: "A_" }, row)).toBe(
      false
    );
    expect(
      m.evaluate({ operand: { column: "email" }, op: "like", value: "%.dev" }, row)
    ).toBe(true);
    expect(
      m.evaluate({ operand: { column: "deleted_at" }, op: "isNull", value: null }, row)
    ).toBe(true);
    expect(m.evaluate({ operand: { column: "name" }, op: "isNull", value: null }, row)).toBe(
      false
    );
    // regex metacharacters in patterns are literal
    expect(
      m.evaluate(
        { operand: { column: "email" }, op: "like", value: "ada@lovelace.dev" },
        row
      )
    ).toBe(true);
    expect(
      m.evaluate(
        { operand: { column: "email" }, op: "like", value: "ada@lovelace?dev" },
        row
      )
    ).toBe(false);
  });

  test("or / and / not composition", () => {
    expect(
      m.evaluate(
        {
          or: [
            { operand: { column: "age" }, op: "eq", value: 1 },
            { not: { operand: { column: "name" }, op: "eq", value: "Bob" } },
          ],
        },
        row
      )
    ).toBe(true);
    expect(
      m.evaluate(
        {
          and: [
            { operand: { column: "age" }, op: "gt", value: 30 },
            { operand: { column: "age" }, op: "lt", value: 35 },
          ],
        },
        row
      )
    ).toBe(false);
  });
});

describe("matcher resolution layers", () => {
  test("adapter semantics override defaults; app config overrides adapters", () => {
    const insensitiveLike: Matcher.Extension = {
      ops: {
        like: (a, b) =>
          typeof a === "string" &&
          typeof b === "string" &&
          a.toLowerCase() === b.toLowerCase(),
      },
    };
    const adapterLayer = Matcher.create(insensitiveLike);
    expect(
      adapterLayer.evaluate(
        { operand: { column: "email" }, op: "like", value: "ADA@LOVELACE.DEV" },
        row
      )
    ).toBe(true);

    const appWins = Matcher.create(insensitiveLike, {
      ops: { like: () => false },
    });
    expect(
      appWins.evaluate(
        { operand: { column: "email" }, op: "like", value: "ADA@LOVELACE.DEV" },
        row
      )
    ).toBe(false);
  });

  test("custom operators can be registered", () => {
    const m = Matcher.create({
      ops: {
        regex: (a, b) => typeof a === "string" && new RegExp(String(b)).test(a),
      },
    });
    expect(
      m.evaluate(
        { operand: { column: "email" }, op: "regex" as unknown as Query.Op, value: "^ada@" },
        row
      )
    ).toBe(true);
  });

  test("an unregistered operator throws a descriptive error naming the hook", () => {
    const m = Matcher.create();
    expect(() =>
      m.evaluate(
        { operand: { column: "email" }, op: "regex" as unknown as Query.Op, value: ".*" },
        row
      )
    ).toThrow(
      /No in-memory evaluator registered for operator "regex".*Orm\.configure\(\{ matcher: \{ ops: \{ regex: \.\.\. \} \} \}\)/s
    );
  });

  test("an unknown condition shape throws a descriptive error", () => {
    const m = Matcher.create();
    expect(() =>
      m.evaluate({ raw: "id = 1" } as unknown as Query.Condition, row)
    ).toThrow(/condition shaped \["raw"\]/s);
  });
});

describe("a condition on an enclosing scope's row, against a literal", () => {
  const m = Matcher.create({}, {}, { tables: (table) => (table === "owners" ? [{ id: 1 }] : []) });
  const inside = (outer: Query.Condition): Query.Condition => ({
    exists: { model: "Owner", table: "owners", conditions: [outer] },
  });
  const type = (op: "eq" | "neq" | "isNull", value: unknown): Query.Condition => ({
    outer: { table: "notes", operand: { column: "type" } },
    op,
    value,
  });

  test("reads the row outside the subquery, with the usual NULL rules", () => {
    expect(m.evaluate(inside(type("eq", "Owner")), { type: "Owner" }, "notes")).toBe(true);
    expect(m.evaluate(inside(type("eq", "Owner")), { type: "Widget" }, "notes")).toBe(false);
    expect(m.evaluate(inside(type("neq", "Owner")), { type: null }, "notes")).toBe(false);
    expect(m.evaluate(inside(type("isNull", null)), { type: null }, "notes")).toBe(true);
    expect(m.supports([inside(type("eq", "Owner"))])).toBe(true);
  });

  test("a table no enclosing scope reads is refused", () => {
    expect(() => m.evaluate(inside(type("eq", "Owner")), { type: "Owner" }, "other")).toThrow(
      /Outer reference to "notes.type" has no enclosing scope/,
    );
  });
});

describe("numeric kinds read a driver's text rendering", () => {
  test("int64 text equals and orders as the number it denotes; without the kind, text is text", () => {
    const int64 = { column: Column.ofKind("int64") };
    expect(Matcher.defaults.eq!("150", 150, int64)).toBe(true);
    expect(Matcher.defaults.gte!("150", 150, int64)).toBe(true);
    expect(Matcher.defaults.lt!("99", 150, int64)).toBe(true);
    expect(Matcher.defaults.in!("7", [7, 8], int64)).toBe(true);
    expect(Matcher.defaults.eq!("abc", 150, int64)).toBe(false);
    expect(Matcher.defaults.gt!("abc", 150, int64)).toBeUndefined();
    expect(Matcher.defaults.eq!("150", 150)).toBe(false);
  });

  test("numeric text is equal by value, as its order is, whatever the scale", () => {
    const numeric = { column: Column.ofKind("numeric") };
    expect(Matcher.defaults.eq!("1.00", "1", numeric)).toBe(true);
    expect(Matcher.defaults.neq!("1.00", "1", numeric)).toBe(false);
    expect(Matcher.defaults.in!("2.50", ["1", "2.5"], numeric)).toBe(true);
    expect(Matcher.defaults.eq!("0.1000000000000000001", "0.1", numeric)).toBe(false);
    expect(Matcher.defaults.eq!("abc", "1", numeric)).toBe(false);
  });

  test("int64 compares exactly beyond 2^53, through BigInt", () => {
    const int64 = { column: Column.ofKind("int64") };
    expect(Matcher.defaults.eq!("9007199254740993", 9007199254740992n, int64)).toBe(false);
    expect(Matcher.defaults.eq!("9007199254740993", 9007199254740993n, int64)).toBe(true);
    expect(Matcher.defaults.gt!(9007199254740993n, "9007199254740992", int64)).toBe(true);
    expect(Column.compare("int64", 9007199254740993n, "9007199254740992")).toBe(1);
    expect(Matcher.defaults.eq!("150", 150n, int64)).toBe(true);
  });
});

describe("operator overrides receive the column", () => {
  test("an override reads the kind through Column.info, never a kind string", () => {
    const seen: (Column.Kind | undefined)[] = [];
    const m = Matcher.create({
      columns: (table) => (table === "charges" ? { amount: Column.Int32 } : undefined),
      ops: {
        eq: (a, b, context) => {
          seen.push(context?.column === undefined ? undefined : Column.info(context.column).kind);
          expectTypeOf(context).toEqualTypeOf<{ readonly column?: Column.Any } | undefined>();
          return a === b;
        },
      },
    });
    m.evaluate({ operand: { column: "amount" }, op: "eq", value: 1 }, { amount: 1 }, "charges");
    m.evaluate({ operand: { column: "other" }, op: "eq", value: 1 }, { other: 1 }, "charges");
    expect(seen).toEqual(["int32", undefined]);
  });
});
