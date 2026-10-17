import { describe, expect, test } from "vitest";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import Derived from "../../src/query/Derived.js";
import Evaluate from "../../src/query/Evaluate.js";
import Statements from "../helpers/statements.js";
import Matcher from "../../src/query/Matcher.js";
import type Query from "../../src/query/Query.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { seed } from "../helpers/models.js";

// The derivation contract (derived-values.md): declared input kinds checked
// when a node is built, strict null owned by the framework, wire in and
// wire out, and resolution by override, then in-process reference, then
// core's built-in table for nodes that crossed a JSON boundary.

const twice = Derivation.define("test.twice", [Column.Int32, Column.Int64.number])<{
  readonly by: number;
}>((value, { by }) => (typeof value === "number" ? value * by : undefined)).output(
  Column.Int64.number,
);

const opaque = Derivation.define("test.opaque", Column.String)<Record<string, never>>().output(
  Column.String,
);

const node = (
  definition: Derived.Carrier<any> & { readonly output?: Column.Any },
  args: unknown,
  of: Query.StatementOperand,
  ofKind: Column.Kind | undefined,
  output: Column.Any = definition.output!,
) => Derived.node(definition[Derived.ref], args, of, ofKind, output, "test");

describe("Derivation.define", () => {
  test("refuses an empty wire name and an empty input list", () => {
    expect(() => Derivation.define("", Column.Int32)).toThrow(/wire name/);
    expect(() => Derivation.define("test.none", [])).toThrow(/declares no input/);
  });

  test("builds a node carrying the output kind on the wire and the column in process", () => {
    const built = node(twice, { by: 2 }, { column: "amount" }, "int32");
    expect(json(built)).toEqual({
      derived: { of: { column: "amount" }, name: "test.twice", args: { by: 2 }, kind: "int64" },
    });
    expect(Derived.of((built as any).derived)).toBe(twice[Derived.ref]);
    expect(Derived.outputOf((built as any).derived)).toBe(Column.Int64.number);
    expect(Object.keys((built as any).derived)).toEqual(["of", "name", "args", "kind"]);
  });

  test("refuses an input kind outside the declared list, naming both", () => {
    expect(() => node(twice, { by: 2 }, { column: "name" }, "text")).toThrow(
      /"test\.twice" takes int32\/int64 input, and the operand yields text/,
    );
    expect(() => node(twice, { by: 2 }, { column: "name" }, undefined)).toThrow(
      /yields an undeclared kind/,
    );
  });

  test("the input list is the columns, and their kinds read through Nullable", () => {
    expect(twice.input).toEqual([Column.Int32, Column.Int64.number]);
    const nullable = Derivation.define("test.nullable", Column.Nullable(Column.Int32))<
      Record<string, never>
    >((value) => value).output(Column.Int32);
    expect(nullable.input.map((c) => Column.info(c).kind)).toEqual(["int32"]);
  });

  test("a pending definition is not applicable until output is applied", () => {
    const pending = Derivation.define("test.pending", Column.String)<{ readonly n: number }>(
      (value) => value,
    );
    expect(typeof pending).toBe("object");
    expect(typeof pending.output(Column.String)).toBe("function");
    expect(pending.output(Column.String)[Derived.ref]).toBe(pending[Derived.ref]);
  });
});

describe("matcher evaluation of derived operands", () => {
  const amountTwice = node(twice, { by: 2 }, { column: "amount" }, "int32");

  test("evaluates through the definition with no registration", () => {
    const m = Matcher.create();
    expect(m.evaluate({ operand: amountTwice, op: "gt", value: 10 }, { amount: 6 })).toBe(true);
    expect(m.evaluate({ operand: amountTwice, op: "gt", value: 12 }, { amount: 6 })).toBe(false);
    expect(m.operand(amountTwice, { amount: 6 })).toBe(12);
  });

  test("strict null: a null input never reaches the evaluator and compares UNKNOWN", () => {
    const seen: unknown[] = [];
    const spy = Derivation.define("test.spy", Column.Int32)<Record<string, never>>((value) => {
      seen.push(value);
      return value;
    }).output(Column.Int32);
    const m = Matcher.create();
    const spied = node(spy, {}, { column: "amount" }, "int32");
    expect(m.operand(spied, { amount: null })).toBeNull();
    expect(m.evaluate({ operand: spied, op: "eq", value: 1 }, { amount: null })).toBe(false);
    expect(m.evaluate({ not: { operand: spied, op: "eq", value: 1 } }, { amount: null })).toBe(false);
    expect(seen).toEqual([]);
  });

  test("an evaluator's undefined is UNKNOWN and becomes null for the next node", () => {
    const m = Matcher.create();
    const chained = node(twice, { by: 3 }, amountTwice, "int64");
    expect(m.operand(chained, { amount: 2 })).toBe(12);
    expect(m.operand(amountTwice, { amount: "six" })).toBeNull();
    expect(m.operand(chained, { amount: "six" })).toBeNull();
    expect(m.evaluate({ operand: amountTwice, op: "isNull", value: null }, { amount: "six" })).toBe(true);
  });

  test("a rehydrated core derivation resolves by name from the built-in table", () => {
    const m = Matcher.create();
    const built = node(Derivation.among, { list: ["card", "bank"] }, { column: "kind" }, "text");
    const rehydrated = json({ operand: built, op: "eq", value: 1 }) as Query.Condition;
    expect(m.supports([rehydrated])).toBe(true);
    expect(m.evaluate(rehydrated, { kind: "bank" })).toBe(true);
    expect(m.evaluate(rehydrated, { kind: "card" })).toBe(false);
    // a miss is UNKNOWN, like array_position returning NULL
    expect(m.evaluate({ not: rehydrated }, { kind: "other" })).toBe(false);
  });

  test("a rehydrated third-party derivation needs an override, and says so", () => {
    const rehydrated = json({ operand: amountTwice, op: "gt", value: 1 }) as Query.Condition;
    const bare = Matcher.create();
    expect(bare.supports([rehydrated])).toBe(false);
    expect(() => bare.evaluate(rehydrated, { amount: 6 })).toThrow(
      /The derivation "test\.twice" has no in-memory semantics here/,
    );
    const overridden = Matcher.create({
      derivations: { "test.twice": (value, { by }) => (value as number) * by * 10 },
    });
    expect(overridden.supports([rehydrated])).toBe(true);
    expect(
      overridden.operand((rehydrated as { operand: Query.StatementOperand }).operand, {
        amount: 1,
      }),
    ).toBe(20);
  });

  test("operandKind reads the declared kind through derivations, scalars, and the columns hook", () => {
    const m = Matcher.create({
      columns: (table) => (table === "charges" ? { amount: Column.Int32 } : undefined),
    });
    expect(m.operandKind({ column: "amount" }, "charges")).toBe("int32");
    expect(m.operandKind(amountTwice, "charges")).toBe("int64");
    const maxAmount: Query.StatementOperand = {
      scalar: {
        model: "Charge",
        table: "charges",
        select: { agg: "max", operand: { column: "amount" }, kind: "int32" },
        conditions: [],
      },
    };
    expect(m.operandKind(maxAmount, "payment_methods")).toBe("int32");
    expect(m.operandKind({ scalar: { ...maxAmount.scalar, select: { agg: "count" } } }, "x")).toBeUndefined();
  });

  test("an override wins over the definition's own evaluator", () => {
    const m = Matcher.create({ derivations: { "test.twice": () => 0 } });
    expect(m.operand(amountTwice, { amount: 6 })).toBe(0);
  });

  test("a derived scalar select is supported and evaluated through the matcher", () => {
    const m = Matcher.create({
      tables: (table) => (table === "charges" ? [{ amount: 3 }] : []),
    });
    const condition: Query.Condition = {
      operand: {
        scalar: {
          model: "Charge",
          table: "charges",
          select: {
            // a column-leaf tree, so the statement-level helper's result is a LocalOperand
            operand: node(twice, { by: 2 }, { column: "amount" }, "int32") as Query.LocalOperand,
          },
          conditions: [],
        },
      },
      op: "gt",
      value: 1,
    };
    expect(m.supports([condition])).toBe(true);
    expect(m.evaluate(condition, {}, "payment_methods")).toBe(true);
    expect(m.operand(condition.operand, {}, "payment_methods")).toBe(6);
  });

  test("a definition without evaluate is unsupported and refuses loudly", () => {
    const m = Matcher.create();
    const built = node(opaque, {}, { column: "name" }, "text");
    expect(m.supports([{ operand: built, op: "eq", value: "x" }])).toBe(false);
    expect(() => m.operand(built, { name: "x" })).toThrow(/"test\.opaque" has no in-memory semantics/);
  });
});

test("the client-side evaluation seam reuses one matcher per adapter", () => {
  const fake = new FakeAdapter(seed());
  expect(Evaluate.matcherOf(fake)).toBe(Evaluate.matcherOf(fake));
  expect(Evaluate.matcherOf(fake)).not.toBe(Evaluate.matcherOf(new FakeAdapter(seed())));
});

test("FakeAdapter evaluates an order operand once per row, not per comparison", async () => {
  let calls = 0;
  const counted = Derivation.define("test.counted", Column.Int32)<Record<string, never>>(
    (value) => {
      calls += 1;
      return value;
    },
  ).output(Column.Int32);
  const fake = new FakeAdapter(seed());
  const rows = await Statements.select(fake, {
    type: "select",
    model: "Charge",
    table: "charges",
    conditions: [],
    order: [{ operand: node(counted, {}, { column: "amount" }, "int32"), direction: "desc" }],
    includes: [],
  });
  expect(rows.map((r) => r.id)).toEqual([1, 2, 3]);
  expect(calls).toBe(3);
});

describe("plugin survival with a derived operand", () => {
  // The IR-rewriting plugins pass a derived operand through unchanged or
  // refuse it by name; none may silently read it as a column.
  const amountTwice = node(twice, { by: 2 }, { column: "amount" }, "int32");
  const select = (extra: Partial<Query.Select>): Query.Select => ({
    type: "select",
    model: "Charge",
    table: "charges",
    conditions: [{ operand: amountTwice, op: "gte", value: 100 }],
    order: [{ operand: amountTwice, direction: "desc" }],
    includes: [],
    ...extra,
  });

  test("lower-uncorrelated-subqueries and lower-scalar-aggregates pass it through", async () => {
    const fake = new FakeAdapter(seed(), {
      plugins: [lowerUncorrelatedSubqueries(), lowerScalarAggregates()],
    });
    const rows = await Statements.select(fake, select({}));
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
  });

  test("the scope plugins pass it through", async () => {
    const fake = new FakeAdapter(seed(), {
      plugins: [flattenScopes(), lowerScopes({ models: [] })],
    });
    const rows = await Statements.select(fake, select({}));
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
  });

  test("lower-projection evaluates a derived projection entry over the fetched rows", async () => {
    const fake = new FakeAdapter(seed(), { plugins: [lowerProjection()] });
    const rows = await Statements.select(
      fake,
      select({ projection: { entries: [{ key: "x", value: amountTwice }] } }),
    );
    expect(rows.map((r) => r["$p:0"])).toEqual([200, 100]);
  });
});
