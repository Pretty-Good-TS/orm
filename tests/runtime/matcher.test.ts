import { describe, expect, test } from "vitest";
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
  const m = Matcher.create({
    columns: (table) => (table === "people" ? { born_on: Column.Instant } : undefined),
  });

  test("eq/neq use strict equality; NULL on either side is UNKNOWN", () => {
    expect(m.evaluate({ column: "age", op: "eq", value: 36 }, row)).toBe(true);
    expect(m.evaluate({ column: "age", op: "eq", value: "36" }, row)).toBe(
      false
    );
    expect(m.evaluate({ column: "age", op: "neq", value: 35 }, row)).toBe(true);
    // A null CONDITION value is SQL `= NULL` — UNKNOWN, never IS NULL. The
    // `isNull` op is the IR's only IS NULL form; builders normalize
    // .eq(null) to it before any IR reaches an executor.
    expect(
      m.evaluate({ column: "deleted_at", op: "eq", value: null }, row)
    ).toBe(false);
    expect(m.evaluate({ column: "name", op: "eq", value: null }, row)).toBe(
      false
    );
    expect(
      m.evaluate({ column: "deleted_at", op: "neq", value: null }, row)
    ).toBe(false);
    expect(m.evaluate({ column: "name", op: "neq", value: null }, row)).toBe(
      false
    );
    // comparisons touching a NULL column value are UNKNOWN → not selected
    expect(m.evaluate({ column: "deleted_at", op: "neq", value: 1 }, row)).toBe(
      false
    );
    expect(m.evaluate({ column: "deleted_at", op: "eq", value: 1 }, row)).toBe(
      false
    );
  });

  test("eq/neq on JSON values compare semantically, matching jsonb `=`", () => {
    const jsonRow = { ref: { type: "User", id: 1 }, tags: [1, 2], name: "x" };
    // key order never matters (jsonb canonicalizes)
    expect(
      m.evaluate(
        { column: "ref", op: "eq", value: { id: 1, type: "User" } },
        jsonRow
      )
    ).toBe(true);
    expect(
      m.evaluate(
        { column: "ref", op: "eq", value: { type: "User", id: 2 } },
        jsonRow
      )
    ).toBe(false);
    expect(
      m.evaluate(
        { column: "ref", op: "neq", value: { id: 2, type: "User" } },
        jsonRow
      )
    ).toBe(true);
    // arrays compare element-wise, in order
    expect(
      m.evaluate({ column: "tags", op: "eq", value: [1, 2] }, jsonRow)
    ).toBe(true);
    expect(
      m.evaluate({ column: "tags", op: "eq", value: [2, 1] }, jsonRow)
    ).toBe(false);
    // a json value never equals a non-json value
    expect(
      m.evaluate({ column: "name", op: "eq", value: { type: "x" } }, jsonRow)
    ).toBe(false);
    // extra/missing keys are inequality
    expect(
      m.evaluate({ column: "ref", op: "eq", value: { type: "User" } }, jsonRow)
    ).toBe(false);
  });

  test("three-valued logic: NOT over NULL comparisons matches SQL", () => {
    // SQL: NOT (deleted_at = 'x') is UNKNOWN for a NULL column → excluded.
    expect(
      m.evaluate({ not: { column: "deleted_at", op: "eq", value: "x" } }, row)
    ).toBe(false);
    expect(
      m.evaluate({ not: { column: "name", op: "eq", value: "x" } }, row)
    ).toBe(true);
    // UNKNOWN propagates through and/or the SQL way
    expect(
      m.evaluate(
        {
          or: [
            { column: "deleted_at", op: "gt", value: 1 },
            { column: "age", op: "eq", value: 36 },
          ],
        },
        row
      )
    ).toBe(true);
    expect(
      m.evaluate(
        {
          and: [
            { column: "deleted_at", op: "gt", value: 1 },
            { column: "age", op: "eq", value: 36 },
          ],
        },
        row
      )
    ).toBe(false);
    // IN with a NULL element: match wins; no-match is UNKNOWN, not false
    expect(
      m.evaluate({ column: "age", op: "in", value: [36, null] }, row)
    ).toBe(true);
    expect(m.evaluate({ column: "age", op: "in", value: [1, null] }, row)).toBe(
      false
    );
    expect(
      m.evaluate({ not: { column: "age", op: "in", value: [1, null] } }, row)
    ).toBe(false); // NOT UNKNOWN is still UNKNOWN
  });

  test("ordering operators, including Temporal instants", () => {
    expect(m.evaluate({ column: "age", op: "gt", value: 35 }, row)).toBe(true);
    expect(m.evaluate({ column: "age", op: "gte", value: 36 }, row)).toBe(true);
    expect(m.evaluate({ column: "age", op: "lt", value: 36 }, row)).toBe(false);
    expect(m.evaluate({ column: "age", op: "lte", value: 36 }, row)).toBe(true);
    expect(
      m.evaluate(
        { column: "born_on", op: "lt", value: "1900-01-01T00:00:00Z" },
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
        { column: "born_on", op: "gt", value: "1815-12-10T00:00:01Z" },
        later,
        "people"
      )
    ).toBe(true);
    expect(
      Matcher.create().evaluate(
        { column: "born_on", op: "gt", value: "1815-12-10T00:00:01Z" },
        later
      )
    ).toBe(false);
    expect(m.evaluate({ column: "deleted_at", op: "gt", value: 0 }, row)).toBe(
      false
    );
  });

  test("in, like (case-sensitive, % and _), isNull", () => {
    expect(m.evaluate({ column: "age", op: "in", value: [1, 36] }, row)).toBe(
      true
    );
    expect(m.evaluate({ column: "age", op: "in", value: [1, 2] }, row)).toBe(
      false
    );
    expect(
      m.evaluate({ column: "email", op: "like", value: "%@lovelace.%" }, row)
    ).toBe(true);
    expect(
      m.evaluate({ column: "email", op: "like", value: "%@LOVELACE.%" }, row)
    ).toBe(false);
    expect(m.evaluate({ column: "name", op: "like", value: "A_a" }, row)).toBe(
      true
    );
    expect(m.evaluate({ column: "name", op: "like", value: "A_" }, row)).toBe(
      false
    );
    expect(
      m.evaluate({ column: "email", op: "like", value: "%.dev" }, row)
    ).toBe(true);
    expect(
      m.evaluate({ column: "deleted_at", op: "isNull", value: null }, row)
    ).toBe(true);
    expect(m.evaluate({ column: "name", op: "isNull", value: null }, row)).toBe(
      false
    );
    // regex metacharacters in patterns are literal
    expect(
      m.evaluate(
        { column: "email", op: "like", value: "ada@lovelace.dev" },
        row
      )
    ).toBe(true);
    expect(
      m.evaluate(
        { column: "email", op: "like", value: "ada@lovelace?dev" },
        row
      )
    ).toBe(false);
  });

  test("or / and / not composition", () => {
    expect(
      m.evaluate(
        {
          or: [
            { column: "age", op: "eq", value: 1 },
            { not: { column: "name", op: "eq", value: "Bob" } },
          ],
        },
        row
      )
    ).toBe(true);
    expect(
      m.evaluate(
        {
          and: [
            { column: "age", op: "gt", value: 30 },
            { column: "age", op: "lt", value: 35 },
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
        { column: "email", op: "like", value: "ADA@LOVELACE.DEV" },
        row
      )
    ).toBe(true);

    const appWins = Matcher.create(insensitiveLike, {
      ops: { like: () => false },
    });
    expect(
      appWins.evaluate(
        { column: "email", op: "like", value: "ADA@LOVELACE.DEV" },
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
        { column: "email", op: "regex" as unknown as Query.Op, value: "^ada@" },
        row
      )
    ).toBe(true);
  });

  test("an unregistered operator throws a descriptive error naming the hook", () => {
    const m = Matcher.create();
    expect(() =>
      m.evaluate(
        { column: "email", op: "regex" as unknown as Query.Op, value: ".*" },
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
