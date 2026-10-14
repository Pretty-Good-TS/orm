import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { lowerCompositeComparisons } from "../../src/plugins/lower-composite-comparisons.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { nullTable, pointRows } from "../helpers/composite.js";
import { json } from "../helpers/ir.js";
import { Charge, PaymentMethod, User, seed } from "../helpers/models.js";

// Row-value comparison (docs/designing/custom-columns.md "Composite
// comparison"): a tuple of refs against a tuple of values, one closed IR
// arm, evaluated natively by the matcher with SQL's null rule (components
// compare left to right and stop at the first pair that is unequal or
// null; a null in that pair is UNKNOWN, otherwise that pair decides).
// Components are any orderable ref: own columns, derived refs, association
// scalars, declaration-ordered columns; every walker over nested
// conditions reaches a scalar component through Query.Condition.operands.

class Point extends Model.define("Point", "points", {
  id: Column.Int32,
  a: Column.Nullable(Column.Int32),
  b: Column.Nullable(Column.Int32),
}).base() {}

const points = (options?: ConstructorParameters<typeof FakeAdapter>[1]) =>
  new FakeAdapter({ points: pointRows.map((row) => ({ ...row })) }, { models: [Point], ...options });

describe("Condition.composite on the matcher", () => {
  test("every operator follows the null table, row by row", async () => {
    for (const [op, row, expected] of nullTable) {
      const ids = (await Point.on(points()).where((p) => Condition.composite(p.a, p.b)[op](row)).all()).map((p) => p.id);
      expect([op, row, ids]).toEqual([op, row, expected]);
    }
  });

  test("not over an UNKNOWN row comparison selects nothing either", async () => {
    // (1, NULL) > (1, 5) is UNKNOWN for row 1, so neither it nor its negation selects row 1
    const ids = (await Point.on(points()).where((p) => Model.not(Condition.composite(p.a, p.b).gt([1, 5]))).all()).map((p) => p.id);
    expect(ids).toEqual([2, 4]);
    // equality is the AND of the pairs: (NULL, 1) = (1, 2) is false (the
    // second pair decides), so its negation selects row 5; (1, NULL) = (1, 2)
    // is UNKNOWN, so row 1 stays out either way
    const notEqual = (await Point.on(points()).where((p) => Model.not(Condition.composite(p.a, p.b).eq([1, 2]))).all()).map((p) => p.id);
    expect(notEqual).toEqual([3, 4, 5]);
  });

  test("in takes a list of rows; an empty list is known empty", async () => {
    const a = points();
    expect((await Point.on(a).where((p) => Condition.composite(p.a, p.b).in([[2, 0], [1, 2]])).all()).map((p) => p.id)).toEqual([2, 3]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { composite: [{ column: "a" }, { column: "b" }], op: "in", value: [[2, 0], [1, 2]] },
    ]);
    expect((await Point.on(a).where((p) => Condition.composite(p.a, p.b).in([])).all()).map((p) => p.id)).toEqual([]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: { column: "a" }, op: "in", value: [] }]);
  });

  test("the IR carries the components and the row; values encode through each component's column", async () => {
    const a = new FakeAdapter(seed(), { models: [PaymentMethod] });
    // keyset pagination on plain columns, the case that earns the feature
    const page = await PaymentMethod.on(a)
      .where((pm) => Condition.composite(pm.chargesCount, pm.id).lt([5, 3]))
      .order((pm) => pm.chargesCount, "desc")
      .order((pm) => pm.id, "desc")
      .all();
    expect(json(a.lastSelect().conditions)).toEqual([
      { composite: [{ column: "charges_count" }, { column: "id" }], op: "lt", value: [5, 3] },
    ]);
    for (const pm of page) expect(pm.chargesCount < 5 || (pm.chargesCount === 5 && pm.id < 3)).toBe(true);
    // a derived component over an own column, and a Temporal value, encode through their columns
    class Doc extends Model.define("Doc", "docs", {
      id: Column.Int32,
      at: Column.Instant,
      data: Column.Json(Schema.Struct({ weight: Schema.Number })),
    }).base() {}
    const docs = new FakeAdapter(
      {
        docs: [
          { id: 1, at: "2026-01-01T00:00:00Z", data: '{"weight":1}' },
          { id: 2, at: "2026-02-01T00:00:00Z", data: '{"weight":2}' },
        ],
      },
      { models: [Doc] },
    );
    expect(
      (await Doc.on(docs).where((d) => Condition.composite(d.at, d.id).gt([Temporal.Instant.from("2026-01-01T00:00:00Z"), 1])).all()).map((d) => d.id),
    ).toEqual([2]);
    expect(json(docs.lastSelect().conditions)).toEqual([
      { composite: [{ column: "at" }, { column: "id" }], op: "gt", value: ["2026-01-01T00:00:00Z", 1] },
    ]);
    expect((await Doc.on(docs).where((d) => Condition.composite(d.data.at((f) => f.weight), d.id).gte([2, 1])).all()).map((d) => d.id)).toEqual([2]);
    expect(json(docs.lastSelect().conditions)).toEqual([
      {
        composite: [
          { derived: { of: { column: "data" }, name: "orm.json.at", args: { path: ["weight"] }, kind: "float64" } },
          { column: "id" },
        ],
        op: "gte",
        value: [2, 1],
      },
    ]);
  });

  test("an association scalar is a component: the matcher evaluates the subquery per row", async () => {
    const a = new FakeAdapter(seed(), { models: [PaymentMethod, Charge] });
    // (count of charges, id) > (1, 1): a payment method with more than one
    // charge, or exactly one charge and an id above 1
    const expected = (await PaymentMethod.on(a).all())
      .filter((pm) => {
        const n = seed().charges!.filter((c) => c.payment_method_id === pm.id).length;
        return n > 1 || (n === 1 && pm.id > 1);
      })
      .map((pm) => pm.id);
    const rows = await PaymentMethod.on(a)
      .where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1]))
      .all();
    expect(rows.map((pm) => pm.id)).toEqual(expected);
    const [first] = json(a.lastSelect().conditions) as unknown as { composite: unknown[] }[];
    expect(first!.composite[0]).toMatchObject({ scalar: { table: "charges" } });
    // a column through a singular path, too
    const users = new FakeAdapter(seed(), { models: [User, PaymentMethod] });
    const viaPath = await PaymentMethod.on(users)
      .where((pm) => Condition.composite(pm.user.email, pm.id).gte(["b", 1]))
      .all();
    expect(viaPath.length).toBeGreaterThan(0);
  });

  test("a declaration-ordered column is a component: its value lowers to the position", async () => {
    class Ordered extends Model.define("Ordered", "payment_methods", {
      id: Column.Int32,
      kind: Column.Literal("card", "bank").pipe(Column.declarationOrder),
      chargesCount: Column.Int32,
    }).base() {}
    const a = new FakeAdapter(seed(), { models: [Ordered] });
    const rows = await Ordered.on(a).where((o) => Condition.composite(o.kind, o.id).gt(["card", 2])).all();
    for (const o of rows) expect(o.kind === "bank" || (o.kind === "card" && o.id > 2)).toBe(true);
    expect(json(a.lastSelect().conditions)).toEqual([
      {
        composite: [
          { derived: { of: { column: "kind" }, name: "orm.list.among", args: { list: ["card", "bank"] }, kind: "int32" } },
          { column: "id" },
        ],
        op: "gt",
        value: [0, 2],
      },
    ]);
    expect(() => Ordered.on(a).where((o) => Condition.composite(o.kind, o.id).gt(["bogus" as never, 2]))).toThrow(
      /"bogus" is not one of the declared literals of "kind"/,
    );
  });

  test("the ordering operators decide a pair by the order's own equality, not by form", async () => {
    // Postgres compares intervals by magnitude, so (PT1H, 6) > (PT60M, 5)
    // moves past the equal first pair and decides on the id; the matcher's
    // by-form `eq` (PT1H is not PT60M) must not decide a row comparison
    class Run extends Model.define("Run", "runs", { id: Column.Int32, took: Column.Duration }).base() {}
    const a = new FakeAdapter({ runs: [{ id: 5, took: "PT1H" }, { id: 6, took: "PT1H" }] }, { models: [Run] });
    const ids = (await Run.on(a).where((r) => Condition.composite(r.took, r.id).gt([Temporal.Duration.from("PT60M"), 5])).all()).map((r) => r.id);
    expect(ids).toEqual([6]);
    // equality keeps the by-form rule the matcher documents
    expect((await Run.on(a).where((r) => Condition.composite(r.took, r.id).eq([Temporal.Duration.from("PT60M"), 5])).all())).toEqual([]);
  });

  test("refusals by name: no components, a ref on the right, a plain json column, a short row", () => {
    class Doc extends Model.define("Doc", "docs", { id: Column.Int32, data: Column.Json(Schema.Json) }).base() {}
    expect(() => (Condition.composite as (...refs: unknown[]) => unknown)()).toThrow(/Condition\.composite needs at least one component/);
    expect(() => Point.on(points()).where((p) => Condition.composite(p.a, p.b).gt([p.a, 1] as never))).toThrow(
      /a ref on the right of a composite is not supported; compare against values/,
    );
    expect(() => Point.on(points()).where((p) => Condition.composite(p.a, p.b).gt([1] as never))).toThrow(
      /2 components, got a row of 1/,
    );
    expect(() => Doc.on(new FakeAdapter({ docs: [] })).where((d) => Condition.composite(d.data as never, d.id).gt([{}, 1] as never))).toThrow(
      /a json column has no order/,
    );
  });

  test("the compositeComparisons capability gates before any round trip", async () => {
    const incapable = points({ capabilities: { compositeComparisons: false } });
    await expect(Point.on(incapable).where((p) => Condition.composite(p.a, p.b).gt([0, 0])).all()).rejects.toThrow(
      /compositeComparisons/,
    );
    expect(incapable.calls).toHaveLength(0);
  });
});

describe("walkers reach a scalar component's own conditions", () => {
  // A scalar leaf carries the filter inside its subquery. Every plugin that
  // rewrites something nested in conditions must find it inside a composite
  // exactly as inside the operand arm; Query.Condition.operands is what
  // makes that one case.
  test("flatten-scopes flattens a scope group inside the scalar's filter", async () => {
    const scalarConditions = (adapter: FakeAdapter) =>
      (json(adapter.lastSelect().conditions) as unknown as { composite: { scalar: { conditions: unknown[] } }[] }[])[0]!
        .composite[0]!.scalar.conditions;
    const query = (adapter: FakeAdapter) =>
      User.on(adapter)
        .where((u) => Condition.composite(u.paymentMethods.count(PaymentMethod.scopes.cards), u.id).gt([0, 0]))
        .all();
    const grouped = new FakeAdapter(seed(), { models: [User, PaymentMethod] });
    await query(grouped);
    expect(scalarConditions(grouped)).toContainEqual({ and: [{ operand: { column: "kind" }, op: "eq", value: "card" }] });
    const flat = new FakeAdapter(seed(), { models: [User, PaymentMethod], plugins: [flattenScopes()] });
    await query(flat);
    expect(scalarConditions(flat)).toContainEqual({ operand: { column: "kind" }, op: "eq", value: "card" });
    expect(scalarConditions(flat).some((c) => typeof c === "object" && c !== null && "and" in c)).toBe(false);
  });

  test("lower-uncorrelated-subqueries lowers a subquery inside the scalar's filter", async () => {
    const query = (adapter: FakeAdapter) =>
      User.on(adapter)
        .where((u) => Condition.composite(u.paymentMethods.count((pm) => pm.charges.some()), u.id).gt([0, 0]))
        .all();
    const inline = new FakeAdapter(seed(), { models: [User, PaymentMethod] });
    const expected = (await query(inline)).map((u) => u.id);
    expect(expected.length).toBeGreaterThan(0);
    expect(JSON.stringify(inline.lastSelect().conditions)).toContain("subquery");
    const cured = new FakeAdapter(seed(), { models: [User, PaymentMethod], plugins: [lowerUncorrelatedSubqueries()] });
    expect((await query(cured)).map((u) => u.id)).toEqual(expected);
    expect(JSON.stringify(cured.lastSelect().conditions)).not.toContain("subquery");
    expect(JSON.stringify(cured.lastSelect().conditions)).toContain('"composite"');
  });

  test("lower-scalar-aggregates refuses a scalar inside a composite by name, before any round trip", async () => {
    const stripped = new FakeAdapter(seed(), {
      models: [PaymentMethod, Charge],
      capabilities: { scalarSubqueries: false },
      plugins: [lowerScalarAggregates()],
    });
    await expect(
      PaymentMethod.on(stripped)
        .where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1]))
        .all(),
    ).rejects.toThrow(/lower-scalar-aggregates: a scalar inside a row-value comparison/);
    expect(stripped.calls).toHaveLength(0);
  });

  test("the scalarSubqueries gate sees a scalar component", async () => {
    const incapable = new FakeAdapter(seed(), { models: [PaymentMethod, Charge], capabilities: { scalarSubqueries: false } });
    await expect(
      PaymentMethod.on(incapable)
        .where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1]))
        .all(),
    ).rejects.toThrow(/scalarSubqueries/);
    expect(incapable.calls).toHaveLength(0);
  });
});

describe("lower-composite-comparisons", () => {
  test("mounting the plugin cures an adapter without the capability, with the same rows as the native arm", async () => {
    for (const [op, row, expected] of nullTable) {
      const cured = points({
        capabilities: { compositeComparisons: false },
        plugins: [lowerCompositeComparisons()],
      });
      const ids = (await Point.on(cured).where((p) => Condition.composite(p.a, p.b)[op](row)).all()).map((p) => p.id);
      expect([op, row, ids]).toEqual([op, row, expected]);
      // the adapter never saw the arm
      expect(JSON.stringify(cured.lastSelect().conditions)).not.toContain("composite");
    }
  });

  test("in lowers to an or of equalities; an empty list stays the known-empty in", async () => {
    const cured = points({ capabilities: { compositeComparisons: false }, plugins: [lowerCompositeComparisons()] });
    expect((await Point.on(cured).where((p) => Condition.composite(p.a, p.b).in([[2, 0], [1, 2]])).all()).map((p) => p.id)).toEqual([2, 3]);
    expect(json(cured.lastSelect().conditions)).toEqual([
      {
        or: [
          { and: [{ operand: { column: "a" }, op: "eq", value: 2 }, { operand: { column: "b" }, op: "eq", value: 0 }] },
          { and: [{ operand: { column: "a" }, op: "eq", value: 1 }, { operand: { column: "b" }, op: "eq", value: 2 }] },
        ],
      },
    ]);
    expect((await Point.on(cured).where((p) => Condition.composite(p.a, p.b).in([])).all()).map((p) => p.id)).toEqual([]);
  });

  test("the strict and inclusive trees", async () => {
    const cured = points({ capabilities: { compositeComparisons: false }, plugins: [lowerCompositeComparisons()] });
    await Point.on(cured).where((p) => Condition.composite(p.a, p.b).gt([1, 2])).all();
    expect(json(cured.lastSelect().conditions)).toEqual([
      {
        or: [
          { and: [{ operand: { column: "a" }, op: "gt", value: 1 }] },
          { and: [{ operand: { column: "a" }, op: "eq", value: 1 }, { operand: { column: "b" }, op: "gt", value: 2 }] },
        ],
      },
    ]);
    await Point.on(cured).where((p) => Condition.composite(p.a, p.b).lte([1, 2])).all();
    expect(json(cured.lastSelect().conditions)).toEqual([
      {
        or: [
          { and: [{ operand: { column: "a" }, op: "lt", value: 1 }] },
          { and: [{ operand: { column: "a" }, op: "eq", value: 1 }, { operand: { column: "b" }, op: "lt", value: 2 }] },
          { and: [{ operand: { column: "a" }, op: "eq", value: 1 }, { operand: { column: "b" }, op: "eq", value: 2 }] },
        ],
      },
    ]);
    await Point.on(cured).where((p) => Condition.composite(p.a, p.b).neq([1, 2])).all();
    expect(json(cured.lastSelect().conditions)).toEqual([
      { not: { and: [{ operand: { column: "a" }, op: "eq", value: 1 }, { operand: { column: "b" }, op: "eq", value: 2 }] } },
    ]);
  });

  test("the plugin contributes the capability", () => {
    expect(lowerCompositeComparisons().capabilities).toEqual({ compositeComparisons: true });
  });
});
