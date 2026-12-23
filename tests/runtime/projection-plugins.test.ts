import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import Preload from "../../src/model/Preload.js";
import Statements from "../helpers/statements.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { PaymentMethod, User, seed } from "../helpers/models.js";

// The two projection plugins (projection.md "Capabilities and the two
// plugins"): lower-projection is the column-only client-side cure (strip the
// field, SELECT *, map by index — scalar entries backstop-throw);
// lower-scalar-aggregates is the decorrelation cure — it contributes
// `scalarSubqueries` (the first capability-CONTRIBUTING plugin), rewrites
// eq-routed scalar conditions into literal in-lists via one `group` round
// trip, composes the projection-position plan through `context.run`, and
// owns `distinct` itself. The fixture is FakeAdapter with the capability
// STRIPPED — no negative space exists among the real adapters.

/** The capability-stripped fixture: gates would refuse every scalar without
 * the cure's contribution. */
const stripped = (options?: {
  plugins?: readonly any[];
  group?: boolean;
}): FakeAdapter =>
  new FakeAdapter(seed(), {
    capabilities: {
      scalarSubqueries: false,
      ...(options?.group === false ? { group: false } : {}),
    },
    plugins: options?.plugins,
  });

describe("lower-projection (the column-only cure)", () => {
  test("the statement arrives stripped; results match native projection", async () => {
    const native = new FakeAdapter(seed());
    const lowered = new FakeAdapter(seed(), { plugins: [lowerProjection()] });
    const pick = (pm: any) => ({ k: pm.kind, s: pm.status });
    const expected = await PaymentMethod.on(native).select(pick).all();
    const rows = await PaymentMethod.on(lowered).select(pick).all();
    expect(rows).toEqual(expected);
    expect(lowered.lastSelect().projection).toBeUndefined();
  });

  test("distinct dedupes the mapped raw tuples", async () => {
    const lowered = new FakeAdapter(seed(), { plugins: [lowerProjection()] });
    const rows = await PaymentMethod.on(lowered)
      .select((pm) => ({ k: pm.kind }))
      .distinct()
      .all();
    expect(rows).toEqual([{ k: "card" }, { k: "bank" }]);
  });

  test("scalar entries backstop-throw — never silently-undefined values", async () => {
    // The adapter DECLARES scalarSubqueries (the gate passes); the mounted
    // plugin then sees a scalar it cannot recompute from fetched rows.
    const lowered = new FakeAdapter(seed(), { plugins: [lowerProjection()] });
    await expect(
      PaymentMethod.on(lowered)
        .select((pm) => ({ n: pm.charges.count() }))
        .all(),
    ).rejects.toThrow(/lower-projection:.*scalar/s);
  });
});

describe("lower-scalar-aggregates: condition position", () => {
  test("rewrites the scalar to a literal in-list via one group round trip", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    const methods = await PaymentMethod.on(adapter)
      .where((pm) => pm.charges.count().gte(2))
      .all();
    expect(methods.map((m) => m.id)).toEqual([1]);
    const group = adapter.calls.find((call) => call.method === "group");
    expect(group?.query).toEqual({
      type: "group",
      model: "Charge",
      table: "charges",
      conditions: [],
      keys: [{ column: "payment_method_id" }],
      aggregates: { value: { agg: "count", kind: "int64" } },
      having: [],
    });
    // the outer statement executed NATIVELY, scalar-free
    expect(adapter.lastSelect().conditions).toEqual([
      { operand: { column: "id" }, op: "in", value: [1] },
    ]);
  });

  test("the splice compares through the aggregate's declared kind, whatever the raw form", async () => {
    // A plugin below the cure hands group values back as TEXT (a driver's
    // int8 rendering); both sides are wire forms of the declared int64, so
    // "150" equals 150 through Column.ofKind("int64") (strict equality on
    // the primitives would miss it).
    const textual = {
      name: "test.textual-aggregates",
      execute: async (request: any, next: (r: any) => Promise<unknown>) => {
        const result = await next(request);
        return request.kind === "group"
          ? (result as { value: unknown }[]).map((row) => ({ ...row, value: String(row.value) }))
          : result;
      },
    };
    const adapter = stripped({ plugins: [lowerScalarAggregates(), textual] });
    const methods = await PaymentMethod.on(adapter)
      .where((pm) => pm.charges.sum((c) => c.amount).eq(150))
      .all();
    expect(methods.map((m) => m.id)).toEqual([1]);
  });

  test("an aggregate with no declared kind still compares numeric text as a number", async () => {
    const textual = {
      name: "test.textual-aggregates",
      execute: async (request: any, next: (r: any) => Promise<unknown>) => {
        const result = await next(request);
        return request.kind === "group"
          ? (result as { value: unknown }[]).map((row) => ({ ...row, value: String(row.value) }))
          : result;
      },
    };
    const adapter = stripped({ plugins: [lowerScalarAggregates(), textual] });
    // hand-built: a sum node without `kind`, as a numeric column or older IR yields
    const rows = await Statements.select(adapter, {
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [
        {
          operand: {
            scalar: {
              model: "Charge",
              table: "charges",
              select: { agg: "sum", operand: { column: "amount" } },
              conditions: [
                {
                  operand: { column: "payment_method_id" },
                  op: "eq",
                  outerColumn: "id",
                  outerTable: "payment_methods",
                },
              ],
            },
          },
          op: "eq",
          value: 150,
        },
      ],
      order: [],
      includes: [],
    });
    expect(rows.map((r) => r.id)).toEqual([1]);
  });

  test("absent groups get SQL's empty-set value (count 0) via the NOT-IN arm", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    const methods = await PaymentMethod.on(adapter)
      .where((pm) => pm.charges.count().eq(0))
      .all();
    expect(methods.map((m) => m.id)).toEqual([2, 4]);
    expect(adapter.lastSelect().conditions).toEqual([
      {
        or: [
          { operand: { column: "id" }, op: "in", value: [] },
          { not: { operand: { column: "id" }, op: "in", value: [1, 3] } },
        ],
      },
    ]);
  });

  test("a NULL aggregate compares UNKNOWN; isNull probes it", async () => {
    const cure = () => stripped({ plugins: [lowerScalarAggregates()] });
    // NULL sum (no charges) is UNKNOWN through >= 0 — excluded
    expect(
      (
        await PaymentMethod.on(cure())
          .where((pm) => pm.charges.sum((c) => c.amount).gte(0))
          .all()
      ).map((m) => m.id),
    ).toEqual([1, 3]);
    // ...and isNull selects exactly the empty sets
    expect(
      (
        await PaymentMethod.on(cure())
          .where((pm) => pm.charges.sum((c) => c.amount).isNull())
          .all()
      ).map((m) => m.id),
    ).toEqual([2, 4]);
  });

  test("isomorphism: the spliced plan selects what the native plan selects", async () => {
    const filters: ((pm: any) => any)[] = [
      (pm) => pm.charges.count().gte(2),
      (pm) => pm.charges.count().eq(0),
      (pm) => pm.charges.count().lt(2),
      (pm) => pm.charges.sum((c: any) => c.amount).gt(100),
      (pm) => pm.charges.max((c: any) => c.amount).eq(25),
      (pm) => pm.charges.count((c: any) => c.amount.gt(60)).gte(1),
    ];
    for (const filter of filters) {
      const native = await PaymentMethod.on(new FakeAdapter(seed()))
        .where(filter)
        .all();
      const cured = await PaymentMethod.on(
        stripped({ plugins: [lowerScalarAggregates()] }),
      )
        .where(filter)
        .all();
      expect(cured.map((m) => m.id)).toEqual(native.map((m) => m.id));
    }
  });

  test("count and writes ride the same splice — no fetch-and-count, no write race", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    expect(
      await PaymentMethod.on(adapter)
        .where((pm) => pm.charges.count().gte(1))
        .count(),
    ).toBe(2);
    expect(
      await PaymentMethod.on(adapter)
        .where((pm) => pm.charges.count().eq(0))
        .updateAll({ status: "expired" }),
    ).toBe(2);
    expect(adapter.tables["payment_methods"]!.map((row) => row["status"])).toEqual([
      "ok",
      "expired",
      "ok",
      "expired",
    ]);
  });
});

describe("lower-scalar-aggregates: projection position", () => {
  test("rewrites to a column-only residue plus the outer id, then merges", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    const rows = await PaymentMethod.on(adapter)
      .select((pm) => ({
        kind: pm.kind,
        n: pm.charges.count(),
        total: pm.charges.sum((c) => c.amount),
      }))
      .all();
    expect(rows).toEqual([
      { kind: "card", n: 2, total: 150 },
      { kind: "card", n: 0, total: null },
      { kind: "bank", n: 1, total: 25 },
      { kind: "bank", n: 0, total: null },
    ]);
    // the inner residue the adapter saw: column entries + the outer id
    expect(adapter.lastSelect().projection?.entries).toEqual([
      { key: "", value: { column: "kind" } },
      { key: "", value: { column: "id" } },
    ]);
  });

  test("a derived column entry beside a scalar stays in the residue", async () => {
    const doubled = Derivation.define("test.doubled", Column.Int32)<Record<string, never>>(
      (value) => (value as number) * 2,
    ).output(Column.Int32);
    const expected = [
      { twice: 20, n: 2, kind: "card" },
      { twice: 0, n: 0, kind: "card" },
      { twice: 4, n: 1, kind: "bank" },
      { twice: 14, n: 0, kind: "bank" },
    ];
    for (const plugins of [[lowerScalarAggregates()], [lowerScalarAggregates(), lowerProjection()]])
      expect(
        await PaymentMethod.on(stripped({ plugins }))
          .select((pm) => ({ twice: doubled(pm.chargesCount), n: pm.charges.count(), kind: pm.kind }))
          .all(),
      ).toEqual(expected);
  });

  test("cure-outermost composition: the residue delegates to lower-projection", async () => {
    const adapter = stripped({
      plugins: [lowerScalarAggregates(), lowerProjection()],
    });
    const rows = await PaymentMethod.on(adapter)
      .select((pm) => ({ kind: pm.kind, n: pm.charges.count() }))
      .all();
    expect(rows).toEqual([
      { kind: "card", n: 2 },
      { kind: "card", n: 0 },
      { kind: "bank", n: 1 },
      { kind: "bank", n: 0 },
    ]);
    // lower-projection stripped the residue before the adapter
    expect(adapter.lastSelect().projection).toBeUndefined();
  });

  test("pluck of an aggregate rides the same plan", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    expect(await PaymentMethod.on(adapter).pluck((pm) => pm.charges.count())).toEqual(
      [2, 0, 1, 0],
    );
  });

  test("the distinct hoist: rows differing only in scalar values survive", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    const rows = await PaymentMethod.on(adapter)
      .select((pm) => ({ kind: pm.kind, n: pm.charges.count() }))
      .distinct()
      .all();
    // a distinct DELEGATE would collapse the two card rows (and the two
    // bank rows) before the scalar values distinguish them
    expect(rows).toEqual([
      { kind: "card", n: 2 },
      { kind: "card", n: 0 },
      { kind: "bank", n: 1 },
      { kind: "bank", n: 0 },
    ]);
    // and duplicates of the FULL tuple do collapse
    const collapsed = await PaymentMethod.on(
      stripped({ plugins: [lowerScalarAggregates()] }),
    )
      .select((pm) => ({ n: pm.charges.count() }))
      .distinct()
      .all();
    expect(collapsed).toEqual([{ n: 2 }, { n: 0 }, { n: 1 }]);
  });
});

describe("lower-scalar-aggregates: the v1 refusal matrix", () => {
  test("order-position scalars refuse before any round trip", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    await expect(
      PaymentMethod.on(adapter)
        .order((pm) => pm.charges.count())
        .all(),
    ).rejects.toThrow(/ORDER position/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("scalar-vs-outer-column has no per-group constant", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    await expect(
      PaymentMethod.on(adapter)
        .where((pm) => pm.charges.sum((c) => c.amount).gt(pm.chargesCount))
        .all(),
    ).rejects.toThrow(/outer COLUMN/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("singular-path columns have no group decorrelation", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    await expect(
      PaymentMethod.on(adapter).pluck((pm) => pm.user.email),
    ).rejects.toThrow(/singular-path/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("multi-hop chains are not the eq-routed shape", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    await expect(
      User.on(adapter)
        .where((u) => u.organizations.count().gte(1))
        .all(),
    ).rejects.toThrow(/eq-routed single-level/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("a scalar under NOT cannot splice (three-valued logic)", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    await expect(
      PaymentMethod.on(adapter)
        .where((pm) => Model.not(pm.charges.count().gte(2)))
        .all(),
    ).rejects.toThrow(/under NOT/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("include-node scalars (aggregate preloads) are out of v1 scope", async () => {
    const adapter = stripped({ plugins: [lowerScalarAggregates()] });
    await expect(
      User.on(adapter)
        .includes({
          paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
        })
        .all(),
    ).rejects.toThrow(/include node/);
    expect(adapter.calls).toHaveLength(0);
  });

  test("decorrelation requires the adapter's group method", async () => {
    const adapter = stripped({
      plugins: [lowerScalarAggregates()],
      group: false,
    });
    await expect(
      PaymentMethod.on(adapter)
        .where((pm) => pm.charges.count().gte(2))
        .all(),
    ).rejects.toThrow(/no `group` method/);
    expect(adapter.calls).toHaveLength(0);
  });
});
