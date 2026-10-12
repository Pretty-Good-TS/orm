import { Schema } from "effect";
import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import type Adapter from "../../src/query/Adapter.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { PaymentMethod, User, seed } from "../helpers/models.js";

// Projection (projection.md): `select`/`pluck`/`ids` — plain typed rows, the
// world switch OUT of records. The IR carries an ordered entries array whose
// index IS the alias (`$p:<index>`); decode maps index → caller key
// client-side through the entry codecs. `distinct` is SQL DISTINCT over the
// projected tuples, applied BEFORE limit/offset.

describe("select", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("emits the projection IR: ordered entries, includes: []", async () => {
    const rows = await PaymentMethod.on(adapter)
      .where({ kind: "card" })
      .select((pm) => ({ k: pm.kind, s: pm.status }))
      .all();
    expect(rows).toEqual([
      { k: "card", s: "ok" },
      { k: "card", s: "expired" },
    ]);
    expect(adapter.lastSelect()).toEqual({
      type: "select",
      model: "PaymentMethod",
      table: "payment_methods",
      conditions: [{ operand: { column: "kind" }, op: "eq", value: "card" }],
      order: [],
      includes: [],
      projection: {
        entries: [
          { key: "k", value: { column: "kind" } },
          { key: "s", value: { column: "status" } },
        ],
      },
    });
  });

  test("scalar entries: aggregates and their empty-set values decode per entry", async () => {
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
  });

  test("accumulated includes do not travel — projected queries have none", async () => {
    await User.on(adapter)
      .includes({ paymentMethods: {} })
      .select((u) => ({ e: u.email }))
      .all();
    expect(adapter.lastSelect().includes).toEqual([]);
  });

  test("the projected builder chains where/order/limit/offset", async () => {
    const rows = await PaymentMethod.on(adapter)
      .select((pm) => ({ id: pm.id, s: pm.status }))
      .where({ status: "ok" })
      .order((pm) => pm.chargesCount, "desc")
      .limit(1)
      .all();
    expect(rows).toEqual([{ id: 1, s: "ok" }]);
  });

  test("ordering by an association scalar on the projected builder", async () => {
    const rows = await PaymentMethod.on(adapter)
      .select((pm) => ({ id: pm.id }))
      .order((pm) => pm.charges.count(), "desc")
      .all();
    expect(rows.map((row) => row.id)).toEqual([1, 3, 2, 4]);
  });

  test("pick refusals: empty pick, bare ref, association member", () => {
    const relation = PaymentMethod.on(adapter);
    expect(() => relation.select(() => ({}) as any)).toThrow(/selects nothing/);
    expect(() => relation.select(((pm: any) => pm.kind) as any)).toThrow(
      /object pick/,
    );
    expect(() => relation.select(((pm: any) => ({ u: pm.user })) as any)).toThrow(
      /association members cannot be selected whole/,
    );
  });
});

describe("pluck and ids", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("pluck: one column, unwrapped, single no-key entry", async () => {
    const kinds = await PaymentMethod.on(adapter)
      .where({ userId: 1 })
      .pluck((pm) => pm.kind);
    expect(kinds).toEqual(["card", "card", "bank"]);
    expect(adapter.lastSelect().projection).toEqual({
      entries: [{ key: "", value: { column: "kind" } }],
    });
  });

  test("pluck: an aggregate scalar", async () => {
    expect(
      await PaymentMethod.on(adapter).pluck((pm) => pm.charges.count()),
    ).toEqual([2, 0, 1, 0]);
  });

  test("pluck: a singular path's column (NULL for a gap)", async () => {
    expect(await PaymentMethod.on(adapter).pluck((pm) => pm.user.email)).toEqual([
      "a@x.com",
      "a@x.com",
      "a@x.com",
      "b@x.com",
    ]);
  });

  test("ids is pluck of the primary key", async () => {
    expect(await User.on(adapter).ids()).toEqual([1, 2]);
    expect(await User.on(adapter).admins().ids()).toEqual([1]);
  });
});

describe("alias discipline", () => {
  test("caller keys never become SQL identifiers: 63-byte-unsafe keys round-trip", async () => {
    const adapter = new FakeAdapter(seed());
    const long = "k".repeat(80);
    const prefixedA = `${"p".repeat(70)}a`;
    const prefixedB = `${"p".repeat(70)}b`;
    const rows = await PaymentMethod.on(adapter)
      .where({ id: 1 })
      .select((pm) => ({
        [long]: pm.kind,
        [prefixedA]: pm.status,
        [prefixedB]: pm.chargesCount,
      }))
      .all();
    expect(rows).toEqual([
      { [long]: "card", [prefixedA]: "ok", [prefixedB]: 10 },
    ]);
  });

  test("positional mapping survives a JSON wire hop of the statement", async () => {
    // An HTTP-shaped adapter: the request serializes before executing, so
    // any structure JSON cannot carry faithfully (like integer-like record
    // keys, which reorder ahead of insertion order) would desynchronize
    // here — the ordered entries ARRAY is what makes this safe.
    const wire: Adapter.Plugin = {
      name: "wire",
      execute: ((request: Adapter.Request, next: (r: Adapter.Request) => any) =>
        next(JSON.parse(JSON.stringify(request)))) as Adapter.Plugin["execute"],
    };
    const adapter = new FakeAdapter(seed(), { plugins: [wire] });
    const rows = await PaymentMethod.on(adapter)
      .where({ id: 3 })
      .select((pm) => ({ "1": pm.kind, "0": pm.status }))
      .all();
    expect(rows).toEqual([{ "1": "bank", "0": "ok" }]);
  });
});

describe("distinct", () => {
  test("duplicate tuples collapse; applied BEFORE limit/offset", async () => {
    const adapter = new FakeAdapter(seed());
    const kinds = await PaymentMethod.on(adapter)
      .select((pm) => ({ k: pm.kind }))
      .distinct()
      .all();
    expect(kinds).toEqual([{ k: "card" }, { k: "bank" }]);
    // naive limit-first would see two "card" rows and collapse to one
    const limited = await PaymentMethod.on(adapter)
      .select((pm) => ({ k: pm.kind }))
      .distinct()
      .limit(2)
      .all();
    expect(limited).toEqual([{ k: "card" }, { k: "bank" }]);
    expect(adapter.lastSelect().projection?.distinct).toBe(true);
  });

  test("NULLs are equal (SQL DISTINCT semantics)", async () => {
    class Doc extends Model.define("Doc", "docs", {
      id: Column.Int32,
      tag: Column.Nullable(Column.String),
    }).base() {}
    const adapter = new FakeAdapter({
      docs: [
        { id: 1, tag: null },
        { id: 2, tag: null },
        { id: 3, tag: "x" },
      ],
    });
    const rows = await Doc.on(adapter)
      .select((d) => ({ t: d.tag }))
      .distinct()
      .all();
    expect(rows).toEqual([{ t: null }, { t: "x" }]);
  });

  test("jsonb values compare structurally — key order is irrelevant", async () => {
    class Payload extends Model.define("Payload", "payloads", {
      id: Column.Int32,
      data: Schema.Unknown,
    }).base() {}
    const adapter = new FakeAdapter({
      payloads: [
        { id: 1, data: { a: 1, b: 2 } },
        { id: 2, data: { b: 2, a: 1 } },
        { id: 3, data: { a: 1 } },
      ],
    });
    const rows = await Payload.on(adapter)
      .select((p) => ({ d: p.data }))
      .distinct()
      .all();
    expect(rows).toEqual([{ d: { a: 1, b: 2 } }, { d: { a: 1 } }]);
  });

  test("Temporal columns dedupe at the raw layer", async () => {
    class Event extends Model.define("Event", "events", {
      id: Column.Int32,
      at: Column.Instant,
    }).base() {}
    const adapter = new FakeAdapter({
      events: [
        { id: 1, at: Temporal.Instant.from("2026-01-01T00:00:00Z") },
        { id: 2, at: Temporal.Instant.from("2026-01-01T00:00:00Z") },
        { id: 3, at: Temporal.Instant.from("2026-02-01T00:00:00Z") },
      ],
    });
    const rows = await Event.on(adapter)
      .select((e) => ({ at: e.at }))
      .distinct()
      .all();
    expect(rows.map((row) => row.at.toString())).toEqual([
      "2026-01-01T00:00:00Z",
      "2026-02-01T00:00:00Z",
    ]);
  });

  test("raw JS Dates are refused at the distinct boundary", async () => {
    // A Date is a client parser default, never wire data — the raw-layer
    // contract is the wire's ISO text (or Temporal objects, for in-memory
    // adapters). deep refuses the foreign object loudly rather than
    // inheriting the parser's midnight choice for date columns; the cure
    // is configuring the driver's parsers to pass temporal text through.
    class Event extends Model.define("Event", "events", {
      id: Column.Int32,
      at: Column.Instant,
    }).base() {}
    const adapter = new FakeAdapter({
      events: [
        { id: 1, at: new Date("2026-01-01T00:00:00.000Z") },
        { id: 2, at: new Date("2026-01-01T00:00:00.000Z") },
      ],
    });
    await expect(
      Event.on(adapter).select((e) => ({ at: e.at })).distinct().all(),
    ).rejects.toThrow(/instance of Date/);
  });
});

describe("the scalarSubqueries gate", () => {
  test("refuses scalar entries up front — condition, projection, and pluck positions", async () => {
    const stripped = () =>
      new FakeAdapter(seed(), { capabilities: { scalarSubqueries: false } });
    const inCondition = stripped();
    await expect(
      PaymentMethod.on(inCondition)
        .where((pm) => pm.charges.count().gte(2))
        .all(),
    ).rejects.toThrow(/scalarSubqueries/);
    expect(inCondition.calls).toHaveLength(0);

    const inProjection = stripped();
    await expect(
      PaymentMethod.on(inProjection)
        .select((pm) => ({ n: pm.charges.count() }))
        .all(),
    ).rejects.toThrow(/scalarSubqueries/);
    expect(inProjection.calls).toHaveLength(0);

    const inPluck = stripped();
    await expect(
      PaymentMethod.on(inPluck).pluck((pm) => pm.charges.count()),
    ).rejects.toThrow(/scalarSubqueries/);
    expect(inPluck.calls).toHaveLength(0);
  });

  test("column-only projection never gates", async () => {
    const stripped = new FakeAdapter(seed(), {
      capabilities: { scalarSubqueries: false },
    });
    expect(
      await PaymentMethod.on(stripped)
        .where({ id: 1 })
        .pluck((pm) => pm.kind),
    ).toEqual(["card"]);
  });
});
