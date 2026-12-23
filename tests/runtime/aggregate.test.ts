import { Schema } from "effect";
import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { decodeAggregate } from "../../src/model/Relation.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { Note, PaymentMethod, Profile, User, seed } from "../helpers/models.js";

// aggregation.md, grains 1 and 3. Whole-relation verbs are zero-key
// groupings (one `group` statement, one adapter method); groupBy alone is a
// client-side reshape of the ordinary select (zero new IR, full records);
// `aggregate` is the world switch to the collapse.

const lastGroup = (adapter: FakeAdapter) => {
  const groups = adapter.calls.filter((call) => call.method === "group");
  expect(groups.length).toBeGreaterThan(0);
  return groups[groups.length - 1]!.query;
};

describe("whole-relation aggregates", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("sum/avg/min/max emit a zero-key group statement and decode", async () => {
    expect(await PaymentMethod.on(adapter).sum((pm) => pm.chargesCount)).toBe(19);
    const query = lastGroup(adapter);
    expect(query).toEqual({
      type: "group",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [],
      keys: [],
      aggregates: {
        value: { agg: "sum", operand: { column: "charges_count" }, kind: "int64" },
      },
      having: [],
    });
    expect(await PaymentMethod.on(adapter).avg((pm) => pm.chargesCount)).toBe(4.75);
    expect(await PaymentMethod.on(adapter).min((pm) => pm.chargesCount)).toBe(0);
    expect(await PaymentMethod.on(adapter).max((pm) => pm.status)).toBe("ok");
  });

  test("scopes compose before aggregating", async () => {
    expect(await PaymentMethod.on(adapter).cards().sum((pm) => pm.chargesCount)).toBe(
      10,
    );
    expect(json(lastGroup(adapter).conditions)).toEqual([
      { and: [{ operand: { column: "kind" }, op: "eq", value: "card" }] },
    ]);
  });

  test("the empty relation is null (SQL semantics), count stays 0", async () => {
    const none = PaymentMethod.on(adapter).where((pm) => pm.chargesCount.gt(100));
    expect(await none.sum((pm) => pm.chargesCount)).toBeNull();
    expect(await none.avg((pm) => pm.chargesCount)).toBeNull();
    expect(await none.max((pm) => pm.chargesCount)).toBeNull();
    expect(await none.count()).toBe(0);
  });

  test("NULL data never contributes", async () => {
    const withNulls = new FakeAdapter({
      profiles: [
        { id: 1, user_id: 1, bio: null },
        { id: 2, user_id: 2, bio: "a" },
        { id: 3, user_id: 2, bio: null },
      ],
    });
    expect(await Profile.on(withNulls).min((p) => p.bio)).toBe("a");
    expect(
      await Profile.on(withNulls).where({ bio: null }).max((p) => p.bio),
    ).toBeNull();
  });
});

describe("groupBy buckets", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("partitions full records client-side — zero group IR", async () => {
    const groups = await PaymentMethod.on(adapter).groupBy((pm) => pm.kind).all();
    expect(adapter.calls.filter((call) => call.method === "group")).toHaveLength(0);
    expect(adapter.selects()).toHaveLength(1);
    expect(groups.size).toBe(2);
    expect(groups.get("card")!.map((pm) => pm.id)).toEqual([1, 2]);
    expect(groups.get("bank")!.map((pm) => pm.id)).toEqual([3, 4]);
    // buckets hold real records, not row data
    expect(Model.is(groups.get("card")![0], PaymentMethod)).toBe(true);
  });

  test("scopes and conditions compose before grouping", async () => {
    const groups = await PaymentMethod.on(adapter).ok().groupBy((pm) => pm.kind).all();
    expect(groups.get("card")!.map((pm) => pm.id)).toEqual([1]);
    expect(groups.get("bank")!.map((pm) => pm.id)).toEqual([3]);
  });

  test("includes compose — buckets of preloaded records", async () => {
    const groups = await PaymentMethod.on(adapter)
      .includes({ charges: {} })
      .groupBy((pm) => pm.kind)
      .all();
    expect(adapter.selects()).toHaveLength(1);
    const card = groups.get("card")!.find((pm) => pm.id === 1)!;
    expect(card.charges.map((c) => c.amount)).toEqual([100, 50]);
  });

  test("tuple picks key positionally; object picks by name, order-free", async () => {
    const byTuple = await PaymentMethod.on(adapter)
      .groupBy((pm) => [pm.kind, pm.status])
      .all();
    expect(byTuple.get(["card", "ok"])!.map((pm) => pm.id)).toEqual([1]);
    expect(byTuple.get(["bank", "expired"])!.map((pm) => pm.id)).toEqual([4]);
    const byObject = await PaymentMethod.on(adapter)
      .groupBy((pm) => ({ k: pm.kind, s: pm.status }))
      .all();
    // Record keys ignore property order, like jsonb equality
    expect(byObject.get({ s: "ok", k: "card" })!.map((pm) => pm.id)).toEqual([1]);
  });

  test("null is an honest key", async () => {
    const groups = await Note.on(adapter).groupBy((n) => n.subjectType).all();
    expect(groups.get(null)!.map((n) => n.id)).toEqual([5]);
    expect(groups.get("User")!.map((n) => n.id)).toEqual([1, 3, 4]);
  });

  test("Temporal group keys bucket by value", async () => {
    // record-tuple registers Temporal values as canonical kinds
    // (src/query/Temporal.ts), so instants key buckets structurally:
    // equal instants share one, distinct instants split.
    class Event extends Model.define("Event", "events", {
      id: Column.Int32,
      at: Column.Instant,
    }).base() {}
    const events = new FakeAdapter({
      events: [
        { id: 1, at: "2026-01-01 00:00:00+00" },
        { id: 2, at: "2026-02-01 00:00:00+00" },
        { id: 3, at: "2026-01-01 00:00:00+00" },
      ],
    });
    const groups = await Event.on(events).groupBy((e) => e.at).all();
    expect(groups.size).toBe(2);
    expect(
      groups.get(Temporal.Instant.from("2026-01-01T00:00:00Z"))!.map((e) => e.id),
    ).toEqual([1, 3]);
    // The collapse keys its container the same way.
    const counts = await Event.on(events)
      .groupBy((e) => e.at)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(counts.get(Temporal.Instant.from("2026-01-01T00:00:00Z"))).toEqual({
      n: 2,
    });
  });

  test("raw Date group keys are refused loudly", async () => {
    // A raw JS Date (only reachable through a hand-written schema now;
    // the column vocabulary is Temporal) has no codec to encode through,
    // so it reaches the wire-form group key as an instance and is refused
    // by name instead of interned as `{}`.
    class LegacyEvent extends Model.define("LegacyEvent", "events", {
      id: Column.Int32,
      at: Schema.Date,
    }).base() {}
    const events = new FakeAdapter({
      events: [{ id: 1, at: new Date("2026-01-01T00:00:00.000Z") }],
    });
    await expect(
      LegacyEvent.on(events).groupBy((e) => e.at).all(),
    ).rejects.toThrow(/groupBy key "at": a Date instance reached the wire unencoded/);
  });

  test("association members cannot key a group", () => {
    expect(() =>
      (User.on(adapter).groupBy as any)((u: any) => u.paymentMethods),
    ).toThrow(/own column references/);
  });
});

describe("aggregate — the collapse", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("emits the group statement and reshapes into the keyed container", async () => {
    const rows = await PaymentMethod.on(adapter)
      .groupBy((pm) => pm.kind)
      .aggregate((g) => ({
        n: g.count(),
        total: g.sum((pm) => pm.chargesCount),
        worst: g.min((pm) => pm.status),
      }))
      .all();
    expect(lastGroup(adapter)).toEqual({
      type: "group",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [],
      keys: [{ column: "kind" }],
      aggregates: {
        n: { agg: "count", kind: "int64" },
        total: { agg: "sum", operand: { column: "charges_count" }, kind: "int64" },
        worst: { agg: "min", operand: { column: "status" }, kind: "text" },
      },
      having: [],
    });
    expect(rows.size).toBe(2);
    expect(rows.get("card")).toEqual({ n: 2, total: 10, worst: "expired" });
    expect(rows.get("bank")).toEqual({ n: 2, total: 9, worst: "expired" });
  });

  test("composite keys reshape by the pick's shape", async () => {
    const byTuple = await PaymentMethod.on(adapter)
      .groupBy((pm) => [pm.kind, pm.status])
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(lastGroup(adapter).keys).toEqual([{ column: "kind" }, { column: "status" }]);
    expect(byTuple.get(["card", "expired"])).toEqual({ n: 1 });
    const byObject = await PaymentMethod.on(adapter)
      .groupBy((pm) => ({ k: pm.kind }))
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(byObject.get({ k: "bank" })).toEqual({ n: 2 });
  });

  test("having filters groups; entries AND together; nulls compare UNKNOWN", async () => {
    const rows = await PaymentMethod.on(adapter)
      .groupBy((pm) => pm.kind)
      .aggregate((g) => ({ n: g.count() }))
      .having((g) => g.sum((pm) => pm.chargesCount).gt(9))
      .all();
    expect(lastGroup(adapter).having).toEqual([
      { operand: { aggregate: { agg: "sum", operand: { column: "charges_count" }, kind: "int64" } }, op: "gt", value: 9 },
    ]);
    expect([...rows.keys()]).toEqual(["card"]);
    // an aggregate over no non-null data is null → UNKNOWN → filtered
    const withNulls = new FakeAdapter({
      profiles: [{ id: 1, user_id: 1, bio: null }],
    });
    const kept = await Profile.on(withNulls)
      .groupBy((p) => p.userId)
      .aggregate((g) => ({ b: g.max((p) => p.bio) }))
      .having((g) => g.max((p) => p.bio).gte("a"))
      .all();
    expect(kept.size).toBe(0);
  });

  test("scopes ride the collapse's WHERE", async () => {
    const rows = await PaymentMethod.on(adapter)
      .ok()
      .groupBy((pm) => pm.kind)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(json(lastGroup(adapter).conditions)).toEqual([
      { and: [{ operand: { column: "status" }, op: "eq", value: "ok" }] },
    ]);
    expect(rows.get("card")).toEqual({ n: 1 });
  });

  test("a matching-nothing relation collapses to an empty container", async () => {
    const rows = await PaymentMethod.on(adapter)
      .where((pm) => pm.chargesCount.gt(100))
      .groupBy((pm) => pm.kind)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(rows.size).toBe(0);
  });

  test("an alias in the key namespace is refused; a key's column name is free", async () => {
    expect(() =>
      PaymentMethod.on(adapter)
        .groupBy((pm) => pm.kind)
        .aggregate((g) => ({ "$g:0": g.count() })),
    ).toThrow(/"\$g:0" is reserved for group keys/);
    // keys ride their positional alias, so an aggregate may reuse the name
    const groups = await PaymentMethod.on(adapter)
      .groupBy((pm) => pm.kind)
      .aggregate((g) => ({ kind: g.count() }))
      .all();
    expect(groups.get("card")).toEqual({ kind: 2 });
  });

  test("an adapter without `group` refuses loudly, before any round trip", async () => {
    const incapable = new FakeAdapter(seed(), { capabilities: { group: false } });
    await expect(
      PaymentMethod.on(incapable).sum((pm) => pm.chargesCount),
    ).rejects.toThrow(/implements no `group` method/);
    await expect(
      PaymentMethod.on(incapable)
        .groupBy((pm) => pm.kind)
        .aggregate((g) => ({ n: g.count() }))
        .all(),
    ).rejects.toThrow(/implements no `group` method/);
    expect(incapable.calls).toHaveLength(0);
  });

  test("the lower-uncorrelated-subqueries plugin splits subquery conditions for group statements", async () => {
    const splitting = new FakeAdapter(seed(), {
      plugins: [lowerUncorrelatedSubqueries()],
    });
    const rows = await User.on(splitting)
      .where((u) => u.paymentMethods.some())
      .groupBy((u) => u.role)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    const query = lastGroup(splitting);
    // the semi-join arrived as a literal in-list, not subquery IR
    expect(query.conditions).toEqual([
      { operand: { column: "id" }, op: "in", value: [1, 2] },
    ]);
    expect(rows.get("admin")).toEqual({ n: 1 });
    expect(rows.get("member")).toEqual({ n: 1 });
  });
});

describe("decodeAggregate without a declared kind", () => {
  test("sum and avg still read a driver's numeric text as a number", () => {
    // A numeric column is not aggregable by the kind table, so the node
    // carries no kind and the adapter emits no cast; pg hands the sum back
    // as text, which must land as a number as it did before casts existed.
    const spec = { agg: "sum" as const, operand: { column: "amount" } };
    expect(decodeAggregate(PaymentMethod, spec, undefined, "15.50")).toBe(15.5);
    expect(decodeAggregate(PaymentMethod, { ...spec, agg: "avg" }, undefined, "4.75")).toBe(4.75);
    expect(decodeAggregate(PaymentMethod, spec, undefined, 7)).toBe(7);
  });
});
