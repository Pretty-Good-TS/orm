import { describe, expect, test } from "vitest";
import Statements from "../helpers/statements.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { seed } from "../helpers/models.js";

// The annotation arm (annotations.md "Decided", execution): an entries list
// on each level's fetch, each entry back under `$a:<index>`. Hand-built IR
// here; the face is tested in annotations.test.ts.

const chargesCount: Query.StatementOperand = {
  scalar: {
    model: "Charge",
    table: "charges",
    select: { agg: "count", kind: "int64" },
    conditions: [
      {
        operand: { column: "payment_method_id" },
        op: "eq",
        outerColumn: "id",
        outerTable: "payment_methods",
      },
    ],
  },
};

const base = (): Query.Select => ({
  type: "select",
  model: "PaymentMethod",
  table: "payment_methods",
  conditions: [],
  order: [],
  includes: [],
});

describe("gates", () => {
  test("a scalar annotation entry gates on scalarSubqueries before any round trip", async () => {
    const adapter = new FakeAdapter(seed(), { capabilities: { scalarSubqueries: false } });
    await expect(
      Statements.select(adapter, { ...base(), annotations: { entries: [chargesCount] } }),
    ).rejects.toThrow(/scalarSubqueries/);
    expect(adapter.calls).toEqual([]);
  });

  test("a scalar annotation on a nested include node gates the same way", async () => {
    const adapter = new FakeAdapter(seed(), { capabilities: { scalarSubqueries: false } });
    const query: Query.Select = {
      ...base(),
      model: "User",
      table: "users",
      includes: [
        {
          key: "paymentMethods",
          kind: "hasMany",
          model: "PaymentMethod",
          table: "payment_methods",
          foreignKey: "user_id",
          scope: null,
          conditions: [],
          children: [],
          annotations: { entries: [chargesCount] },
        },
      ],
    };
    await expect(Statements.select(adapter, query)).rejects.toThrow(/scalarSubqueries/);
    expect(adapter.calls).toEqual([]);
  });

  test("a column-rooted annotation entry gates nothing", async () => {
    const adapter = new FakeAdapter(seed(), { capabilities: { scalarSubqueries: false } });
    await expect(
      Statements.select(adapter, {
        ...base(),
        annotations: { entries: [{ column: "charges_count" }] },
      }),
    ).resolves.toBeDefined();
  });
});

describe("FakeAdapter emission", () => {
  test("root entries come back under $a:<index> beside the full row", async () => {
    const adapter = new FakeAdapter(seed());
    const rows = await adapter.select({
      ...base(),
      annotations: { entries: [{ column: "charges_count" }, chargesCount] },
    });
    expect(rows.map((row) => [row["id"], row["$a:0"], row["$a:1"]])).toEqual([
      [1, 10, 2],
      [2, 0, 0],
      [3, 2, 1],
      [4, 7, 0],
    ]);
    expect(Object.keys(rows[0]!)).toContain("kind");
  });

  test("nested entries ride the child rows of a plain include node", async () => {
    const adapter = new FakeAdapter(seed());
    const rows = await adapter.select({
      ...base(),
      model: "User",
      table: "users",
      includes: [
        {
          key: "paymentMethods",
          kind: "hasMany",
          model: "PaymentMethod",
          table: "payment_methods",
          foreignKey: "user_id",
          scope: null,
          conditions: [],
          children: [],
          annotations: { entries: [chargesCount] },
        },
      ],
    });
    const pms = rows[0]!["paymentMethods"] as { [key: string]: unknown }[];
    expect(pms.map((pm) => [pm["id"], pm["$a:0"]])).toEqual([
      [1, 2],
      [2, 0],
      [3, 1],
    ]);
  });
});
