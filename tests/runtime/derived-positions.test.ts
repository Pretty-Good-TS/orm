import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import Preload from "../../src/model/Preload.js";
import Matcher from "../../src/query/Matcher.js";
import type Query from "../../src/query/Query.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { Charge, PaymentMethod, seed } from "../helpers/models.js";

// The generic composition suite (derived-values.md "Sequencing & testing
// obligations"): one test derivation, applied in every position, on the
// in-memory executor. The PGlite twin lives in tests/integration.

export const twice = Derivation.define("test.twice", [Column.Int32, Column.Int64.number])<{
  readonly by: number;
}>((value, { by }) => value * by).output(Column.Int64.number);

const twiceNode = (of: Query.StatementOperand, by: number): Query.StatementOperand =>
  json({ derived: { of, name: "test.twice", args: { by }, kind: "int64" as const } });

describe("applying a definition: where and order", () => {
  test("over an own column, with chaining", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge] });
    const rows = await Charge.on(fake)
      .where((c) => twice(c.amount, { by: 2 }).gte(100))
      .order((c) => twice(twice(c.amount, { by: 2 }), { by: -1 }))
      .all();
    expect(rows.map((c) => c.id)).toEqual([1, 2]); // 100 first (-400), then 50 (-200)
    const query = (fake.calls.at(-1) as { query: Query.Select }).query;
    expect(json(query.conditions)).toEqual([
      { operand: twiceNode({ column: "amount" }, 2), op: "gte", value: 100 },
    ]);
    expect(json(query.order)).toEqual([
      { operand: twiceNode(twiceNode({ column: "amount" }, 2), -1), direction: "asc" },
    ]);
  });

  test("the value side encodes through the output column, and null is UNKNOWN", async () => {
    class Measure extends Model.define("Measure", "measures", {
      id: Column.Int32,
      value: Column.Nullable(Column.Int32),
    }).base() {}
    const fake = new FakeAdapter(
      {
        measures: [
          { id: 1, value: 100 },
          { id: 2, value: 50 },
          { id: 3, value: 25 },
          { id: 9, value: null },
        ],
      },
      { models: [Measure] },
    );
    const some = await Measure.on(fake).where((m) => twice(m.value, { by: 2 }).lt(150)).all();
    expect(some.map((m) => m.id).sort()).toEqual([2, 3]);
    const none = await Measure.on(fake).where((m) => twice(m.value, { by: 2 }).isNull()).all();
    expect(none.map((m) => m.id)).toEqual([9]);
  });

  test("a derived ref is never a comparison value, and refuses by name", () => {
    expect(() => Charge.where((c) => c.amount.gt(twice(c.amount, { by: 2 }) as never))).toThrow(
      /A derived ref .* cannot be a comparison value/,
    );
  });

  test("the wrong input kind is refused at the application, naming both", () => {
    expect(() => PaymentMethod.where((pm) => twice(pm.kind as any, { by: 2 }).gt(1))).toThrow(
      /"test\.twice" takes int32\/int64 input, and the operand yields text/,
    );
  });

  test("a float ref the types cannot see is refused by name at construction", () => {
    class Reading extends Model.define("Reading", "readings", {
      id: Column.Int32,
      value: Column.Float64,
    }).base() {}
    expect(() => Reading.where((r) => twice(r.value as any, { by: 2 }).gt(1))).toThrow(
      /"test\.twice" takes int32\/int64 input, and the operand yields float64/,
    );
  });

  test("an argument-less definition applies with one argument", async () => {
    const negate = Derivation.define("test.negate", [Column.Int32, Column.Int64.number])<
      Record<string, never>
    >((value) => -value).output(Column.Int64.number);
    const fake = new FakeAdapter(seed(), { models: [Charge] });
    const rows = await Charge.on(fake).order((c) => negate(c.amount)).all();
    expect(rows.map((c) => c.id)).toEqual([1, 2, 3]);
  });

  test("an output applied at the use: among as a pending definition", async () => {
    const position = Derivation.define("test.position", Column.String)<{
      readonly list: readonly string[];
    }>((value, { list }, output) => {
      expect(Column.info(output).kind).toBe("int32");
      const index = list.indexOf(value);
      return index === -1 ? undefined : index;
    });
    const fake = new FakeAdapter(seed(), { models: [PaymentMethod] });
    const rows = await PaymentMethod.on(fake)
      .order((pm) => position.output(Column.Int32)(pm.kind, { list: ["card", "bank"] }))
      .order((pm) => pm.id)
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1, 2, 3, 4]);
  });

  test("an opaque definition is unsupported in memory and refused by name", async () => {
    const upper = Derivation.define("test.upper", Column.String)<Record<string, never>>().output(
      Column.String,
    );
    const fake = new FakeAdapter(seed(), { models: [PaymentMethod] });
    await expect(
      PaymentMethod.on(fake).where((pm) => upper(pm.kind).eq("CARD")).all(),
    ).rejects.toThrow(/"test\.upper" has no in-memory semantics/);
    const condition = (fake.calls.at(-1) as { query: Query.Select }).query.conditions[0]!;
    expect(Matcher.create(fake.matcher).supports([condition])).toBe(false);
  });
});

describe("applying a definition: group keys and aggregates", () => {
  test("a derived key buckets by the derived value and decodes through the output column", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge] });
    const groups = await Charge.on(fake)
      .groupBy((c) => twice(c.amount, { by: 2 }))
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect([...groups.keys()].sort((a, b) => a! - b!)).toEqual([50, 100, 200]);
    expect(groups.get(200)).toEqual({ n: 1 });
    const query = (fake.calls.at(-1) as { query: Query.Group }).query;
    expect(json(query.keys)).toEqual([twiceNode({ column: "amount" }, 2)]);
  });

  test("every key comes back under its positional alias; the pick shape reshapes", async () => {
    const fake = new FakeAdapter(seed(), { models: [PaymentMethod] });
    const byTuple = await PaymentMethod.on(fake)
      .groupBy((pm) => [pm.kind, twice(pm.chargesCount, { by: 1 })])
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(byTuple.get(["card", 10])).toEqual({ n: 1 });
    const byObject = await PaymentMethod.on(fake)
      .groupBy((pm) => ({ k: pm.kind, c: twice(pm.chargesCount, { by: 1 }) }))
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(byObject.get({ k: "bank", c: 7 })).toEqual({ n: 1 });
    // the adapter's rows carry $g:<i>, never a column name
    const rows = await fake.group((fake.calls.at(-1) as { query: Query.Group }).query);
    expect(Object.keys(rows[0]!).sort()).toEqual(["$g:0", "$g:1", "n"]);
  });

  test("a NULL derived key groups the null rows together", async () => {
    const fake = new FakeAdapter(
      { ...seed(), charges: [...seed().charges!, { id: 9, payment_method_id: 1, amount: null }] },
      { models: [Charge] },
    );
    const groups = await Charge.on(fake)
      .groupBy((c) => twice(c.amount, { by: 2 }))
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(groups.get(null)).toEqual({ n: 1 });
  });

  test("aggregates over a derivation carry the declared kind and fold the derived value", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge] });
    const groups = await Charge.on(fake)
      .groupBy((c) => c.paymentMethodId)
      .aggregate((g) => ({
        total: g.sum((c) => twice(c.amount, { by: 2 })),
        top: g.max((c) => twice(c.amount, { by: 2 })),
      }))
      .having((g) => g.sum((c) => twice(c.amount, { by: 2 })).gt(100))
      .all();
    expect(groups.get(1)).toEqual({ total: 300, top: 200 });
    expect(groups.get(3)).toBeUndefined();
    const query = (fake.calls.at(-1) as { query: Query.Group }).query;
    expect(json(query.aggregates)).toEqual({
      total: { agg: "sum", operand: twiceNode({ column: "amount" }, 2), kind: "int64" },
      top: { agg: "max", operand: twiceNode({ column: "amount" }, 2), kind: "int64" },
    });
    expect(await Charge.on(fake).sum((c) => twice(c.amount, { by: 2 }))).toBe(350);
  });

  test("a scalar-rooted derived ref is refused as a group key and an aggregate pick", () => {
    expect(() =>
      PaymentMethod.groupBy((pm) => twice(pm.charges.count(), { by: 2 }) as never),
    ).toThrow(/group keys are own column references or derivations over them/);
    expect(() =>
      PaymentMethod.groupBy((pm) => pm.kind).aggregate((g) => ({
        x: g.sum((pm) => twice(pm.charges.count(), { by: 2 }) as never),
      })),
    ).toThrow(/sum on model PaymentMethod must pick a column reference or a derivation over one/);
  });

  test("the buckets form keys by the derived value through the annotation arm", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge] });
    const buckets = await Charge.on(fake).groupBy((c) => twice(c.amount, { by: 2 })).all();
    expect([...buckets.keys()].sort((a, b) => a! - b!)).toEqual([50, 100, 200]);
    expect(buckets.get(200)!.map((c) => c.id)).toEqual([1]);
    // The key rides the annotation arm (annotations.md): the database
    // computes it beside each row, never the matcher over loaded records.
    const query = (fake.calls.at(-1) as { query: Query.Select }).query;
    expect(json(query.annotations)).toEqual({ entries: [twiceNode({ column: "amount" }, 2)] });
    const opaqueKey = Derivation.define("test.opaqueKey", Column.Int32)<
      Record<string, never>
    >().output(Column.Int32);
    // An opaque key is no longer refused by core: it reaches the adapter,
    // which on FakeAdapter is the matcher.
    await expect(Charge.on(fake).groupBy((c) => opaqueKey(c.amount)).all()).rejects.toThrow(
      /"test\.opaqueKey" has no in-memory semantics/,
    );
  });

  test("the buckets form refuses an adapter that drops the annotation arm", async () => {
    // The adapter contract (annotations.md): an adapter that does not
    // understand `annotations` must throw, never return rows without the
    // aliases. The decode side backstops it: a missing alias is refused
    // by name rather than bucketed as null.
    class Dropping extends FakeAdapter {
      override select(query: Query.Select) {
        const { annotations: _dropped, ...rest } = query;
        return super.select(rest);
      }
    }
    const fake = new Dropping(seed(), { models: [Charge] });
    await expect(Charge.on(fake).groupBy((c) => twice(c.amount, { by: 2 })).all()).rejects.toThrow(
      /groupBy on model Charge: the adapter returned rows without the annotation alias "\$a:0"/,
    );
  });

  test("a record handle with a derived pick is never served and runs the lazy query", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const pm = (await PaymentMethod.on(fake).find(1))!;
    const calls = fake.calls.length;
    expect(await (pm.charges as any).sum((c: any) => twice(c.amount, { by: 2 }))).toBe(300);
    expect(fake.calls.length).toBe(calls + 1);
  });

  test("an aggregate preload refuses a derived pick by name", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    await expect(
      PaymentMethod.on(fake).includes({
        charges: Preload.aggregate(Charge, (p) =>
          p.sum(((c: any) => twice(c.amount, { by: 2 })) as never),
        ),
      } as never).first(),
    ).rejects.toThrow(/preloaded sum on "charges" of PaymentMethod: a derived pick cannot be served/);
  });
});

describe("applying a definition: scalars", () => {
  test("through a singular path the derivation pushes inside the select", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const rows = await Charge.on(fake)
      .where((c) => twice(c.paymentMethod.chargesCount, { by: 2 }).gte(20))
      .order((c) => c.id)
      .all();
    expect(rows.map((c) => c.id)).toEqual([1, 2]);
    const condition = json((fake.calls.at(-1) as { query: Query.Select }).query.conditions[0]);
    expect(condition).toMatchObject({
      operand: {
        scalar: {
          table: "payment_methods",
          select: { operand: twiceNode({ column: "charges_count" }, 2) },
        },
      },
      op: "gte",
      value: 20,
    });
  });

  test("a declaration-ordered column through a path orders and compares by position", async () => {
    class OrderedPaymentMethod extends Model.define("OrderedPaymentMethod", "payment_methods", {
      id: Column.Int32,
      kind: Column.Literal("card", "bank").pipe(Column.declarationOrder),
    }).base() {}
    class OrderedCharge extends Model.define("OrderedCharge", "charges", {
      id: Column.Int32,
      paymentMethodId: Column.Int32.pipe(Column.foreignKey(() => OrderedPaymentMethod)),
      amount: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            paymentMethod = Association.belongsTo(OrderedPaymentMethod);
          },
      )
      .base() {}
    const fake = new FakeAdapter(seed(), { models: [OrderedCharge, OrderedPaymentMethod] });
    const ordered = await OrderedCharge.on(fake)
      .order((c) => c.paymentMethod.kind, "desc")
      .order((c) => c.id)
      .all();
    expect(ordered.map((c) => c.id)).toEqual([3, 1, 2]); // bank (3) before card (1, 2)
    const after = await OrderedCharge.on(fake).where((c) => c.paymentMethod.kind.gt("card")).all();
    expect(after.map((c) => c.id)).toEqual([3]);
    const cards = await OrderedCharge.on(fake).where((c) => c.paymentMethod.kind.eq("card")).all();
    expect(cards.map((c) => c.id).sort()).toEqual([1, 2]);
  });

  test("an aggregate over a derivation inside a plural pick", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const rows = await PaymentMethod.on(fake)
      .where((pm) => pm.charges.sum((c) => twice(c.amount, { by: 2 })).gte(300))
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1]);
    const scalar = json((fake.calls.at(-1) as { query: Query.Select }).query.conditions[0]) as any;
    expect(scalar.operand.scalar.select).toEqual({
      agg: "sum",
      operand: twiceNode({ column: "amount" }, 2),
      kind: "int64",
    });
  });

  test("a derivation over an aggregate scalar wraps it, compares against own columns, and orders", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const rows = await PaymentMethod.on(fake)
      .where((pm) => twice(pm.charges.count(), { by: 10 }).gte(pm.chargesCount))
      .order((pm) => twice(pm.charges.count(), { by: -1 }))
      .order((pm) => pm.id)
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1, 3, 2]);
    const condition = json((fake.calls.at(-1) as { query: Query.Select }).query.conditions[0]) as any;
    expect(condition.operand.derived.of.scalar.select).toEqual({ agg: "count", kind: "int64" });
    expect(condition).toMatchObject({
      op: "gte",
      outerColumn: "charges_count",
      outerTable: "payment_methods",
    });
  });

  test("a column-rooted derived ref keeps the column refusal for a same-builder column", () => {
    expect(() => Charge.where((c) => twice(c.amount, { by: 2 }).gt(c.id as never))).toThrow(
      /Comparing two columns of the same builder isn't supported/,
    );
  });

  test("the scalar plugin folds a derivation over the group value and refuses an opaque one by name", async () => {
    const lowered = new FakeAdapter(seed(), {
      models: [Charge, PaymentMethod],
      capabilities: { scalarSubqueries: false },
      plugins: [lowerScalarAggregates()],
    });
    const rows = await PaymentMethod.on(lowered)
      .where((pm) => twice(pm.charges.count(), { by: 10 }).gte(20))
      .all();
    expect(rows.map((pm) => pm.id)).toEqual([1]);
    const tenfold = Derivation.define("test.tenfold", Column.Int64.number)<
      Record<string, never>
    >().output(Column.Int64.number);
    await expect(
      PaymentMethod.on(lowered).where((pm) => tenfold(pm.charges.count()).gte(2)).all(),
    ).rejects.toThrow(
      /lower-scalar-aggregates: the derivation "test\.tenfold" has no in-memory semantics/,
    );
    expect(lowered.calls.filter((c) => c.method === "group")).toHaveLength(1);
  });
});

describe("applying a definition: projection", () => {
  test("select and pluck decode a derived entry through its output column; distinct dedupes", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge, PaymentMethod] });
    const rows = await Charge.on(fake)
      .select((c) => ({
        id: c.id,
        twice: twice(c.amount, { by: 2 }),
        n: twice(c.paymentMethod.chargesCount, { by: 1 }),
      }))
      .order((c) => c.id)
      .all();
    expect(rows).toEqual([
      { id: 1, twice: 200, n: 10 },
      { id: 2, twice: 100, n: 10 },
      { id: 3, twice: 50, n: 2 },
    ]);
    expect(
      await Charge.on(fake)
        .order((c) => c.id)
        .pluck((c) => twice(c.paymentMethodId, { by: 1 })),
    ).toEqual([1, 1, 3]);
    const distinct = await Charge.on(fake)
      .select((c) => ({ pm: twice(c.paymentMethodId, { by: 1 }) }))
      .distinct()
      .all();
    expect(distinct.map((r) => r.pm).sort()).toEqual([1, 3]);
  });

  test("lower-projection evaluates a column-rooted derived entry in memory and refuses an opaque one first", async () => {
    const fake = new FakeAdapter(seed(), { models: [Charge], plugins: [lowerProjection()] });
    const rows = await Charge.on(fake)
      .select((c) => ({ twice: twice(c.amount, { by: 2 }) }))
      .order((c) => c.id)
      .all();
    expect(rows.map((r) => r.twice)).toEqual([200, 100, 50]);
    const opaque = Derivation.define("test.id", Column.Int32)<Record<string, never>>().output(
      Column.Int32,
    );
    const before = fake.calls.length;
    await expect(Charge.on(fake).select((c) => ({ x: opaque(c.amount) })).all()).rejects.toThrow(
      /lower-projection: the derivation "test\.id" has no in-memory semantics/,
    );
    expect(fake.calls.length).toBe(before);
  });
});
