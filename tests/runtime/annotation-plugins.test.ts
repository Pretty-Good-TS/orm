import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import Derived from "../../src/query/Derived.js";
import type Adapter from "../../src/query/Adapter.js";
import Statements from "../helpers/statements.js";
import Query from "../../src/query/Query.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { forwardScopes } from "../../src/plugins/forward-scopes.js";
import { lowerCompositeComparisons } from "../../src/plugins/lower-composite-comparisons.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import {
  pglite as pglitePreset,
  translateDriverDates,
} from "../../src/plugins/translate-driver-dates.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { PaymentMethod, seed } from "../helpers/models.js";

// Every rewriting plugin owes the annotation arm the same per-position walk
// it owes projection entries (annotations.md "Adapters and plugins"): root
// entries and nested nodes' entries, scalar leaves rewritten in place.

/** A count of charges, spelled with extra conditions inside the scalar's
 * chain so each plugin has something to rewrite there. */
const scopedCount = (conditions: readonly Query.Condition[]): Query.StatementOperand => ({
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
      ...conditions,
    ],
  },
});

const base = (annotations: Query.Annotations): Query.Select => ({
  type: "select",
  model: "PaymentMethod",
  table: "payment_methods",
  conditions: [],
  order: [],
  includes: [],
  annotations,
});

const nested = (annotations: Query.Annotations): Query.Select => ({
  type: "select",
  model: "User",
  table: "users",
  conditions: [],
  order: [],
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
      annotations,
    },
  ],
});

const leafScalar = (operand: Query.StatementOperand): Query.Scalar =>
  (Query.Operand.leaf(operand) as { scalar: Query.Scalar }).scalar;

describe("flatten-scopes", () => {
  test("flattens a lowered and-group inside a root and a nested annotation scalar", async () => {
    const group: Query.Condition = {
      and: [{ operand: { column: "amount" }, op: "gt", value: 30 }],
    } as Query.Condition;
    const adapter = new FakeAdapter(seed(), { plugins: [flattenScopes()] });
    await Statements.select(adapter, base({ entries: [scopedCount([group])] }));
    const leaf = leafScalar(adapter.lastSelect().annotations!.entries[0]!);
    expect(json(leaf.conditions)).toEqual([
      {
        operand: { column: "payment_method_id" },
        op: "eq",
        outerColumn: "id",
        outerTable: "payment_methods",
      },
      { operand: { column: "amount" }, op: "gt", value: 30 },
    ]);
    await Statements.select(adapter, nested({ entries: [scopedCount([group])] }));
    const node = adapter.lastSelect().includes[0] as { annotations: Query.Annotations };
    expect(leafScalar(node.annotations.entries[0]!).conditions).toHaveLength(2);
    expect("and" in leafScalar(node.annotations.entries[0]!).conditions[1]!).toBe(false);
  });
});

describe("lower-uncorrelated-subqueries", () => {
  test("lowers an `in` subquery inside a root and a nested annotation scalar", async () => {
    const inSub: Query.Condition = {
      operand: { column: "id" },
      op: "in",
      subquery: {
        model: "Charge",
        table: "charges",
        select: "id",
        conditions: [{ operand: { column: "amount" }, op: "gte", value: 50 }],
      },
    };
    const adapter = new FakeAdapter(seed(), { plugins: [lowerUncorrelatedSubqueries()] });
    const rows = await Statements.select(adapter, base({ entries: [scopedCount([inSub])] }));
    expect(rows.map((row) => [row["id"], row["$a:0"]])).toEqual([
      [1, 2],
      [2, 0],
      [3, 0],
      [4, 0],
    ]);
    const leaf = leafScalar(adapter.lastSelect().annotations!.entries[0]!);
    expect(leaf.conditions[1]).toMatchObject({ op: "in", value: [1, 2] });
    await Statements.select(adapter, nested({ entries: [scopedCount([inSub])] }));
    const node = adapter.lastSelect().includes[0] as { annotations: Query.Annotations };
    expect(leafScalar(node.annotations.entries[0]!).conditions[1]).toMatchObject({
      op: "in",
      value: [1, 2],
    });
  });
});

describe("lower-uncorrelated-subqueries (order)", () => {
  test("lowers an `in` subquery inside an order entry's scalar", async () => {
    const large = scopedCount([
      {
        operand: { column: "id" },
        op: "in",
        subquery: {
          model: "Charge",
          table: "charges",
          select: "id",
          conditions: [{ operand: { column: "amount" }, op: "lt", value: 50 }],
        },
      },
    ]);
    const adapter = new FakeAdapter(seed(), { plugins: [lowerUncorrelatedSubqueries()] });
    const { annotations: _none, ...plain } = base({ entries: [] });
    const rows = await Statements.select(adapter, {
      ...plain,
      order: [
        { operand: large, direction: "desc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
    });
    // the one charge under 50 belongs to payment method 3
    expect(rows.map((row) => row["id"])).toEqual([3, 1, 2, 4]);
    const [first, second] = adapter.lastSelect().order;
    expect(leafScalar(first!.operand).conditions[1]).toMatchObject({ op: "in", value: [3] });
    expect(second).toEqual({ operand: { column: "id" }, direction: "asc" });
  });
});

describe("lower-composite-comparisons", () => {
  test("lowers a composite inside a root and a nested annotation scalar", async () => {
    const composite: Query.Condition = {
      composite: [{ column: "amount" }, { column: "id" }],
      op: "gt",
      value: [50, 0],
    };
    const adapter = new FakeAdapter(seed(), {
      capabilities: { compositeComparisons: false },
      plugins: [lowerCompositeComparisons()],
    });
    const rows = await Statements.select(adapter, base({ entries: [scopedCount([composite])] }));
    expect(rows.map((row) => [row["id"], row["$a:0"]])).toEqual([
      [1, 2],
      [2, 0],
      [3, 0],
      [4, 0],
    ]);
    const leaf = leafScalar(adapter.lastSelect().annotations!.entries[0]!);
    expect(leaf.conditions.some((c) => "composite" in c)).toBe(false);
    await Statements.select(adapter, nested({ entries: [scopedCount([composite])] }));
    const node = adapter.lastSelect().includes[0] as { annotations: Query.Annotations };
    expect(
      leafScalar(node.annotations.entries[0]!).conditions.some((c) => "composite" in c),
    ).toBe(false);
  });
});

/** A count of a user's busy payment methods (`chargesCount > 5`: payment
 * methods 1 and 4). User 1 owns 1, 2, 3 (one busy); user 2 owns 4 (one busy). */
const busyCount = (busy: Query.Condition): Query.StatementOperand => ({
  scalar: {
    model: "PaymentMethod",
    table: "payment_methods",
    select: { agg: "count", kind: "int64" },
    conditions: [
      { operand: { column: "user_id" }, op: "eq", outerColumn: "id", outerTable: "users" },
      busy,
    ],
  },
});

const users = (annotations: Query.Annotations): Query.Select => ({
  type: "select",
  model: "User",
  table: "users",
  conditions: [],
  order: [],
  includes: [],
  annotations,
});

const busyArm = { scope: { name: "busy", args: [] }, model: "PaymentMethod" } as Query.Condition;

describe("lower-scopes", () => {
  test("resolves a by-name scope arm inside a root annotation scalar", async () => {
    const adapter = new FakeAdapter(seed(), { plugins: [lowerScopes({ models: [PaymentMethod] })] });
    const rows = await Statements.select(adapter, users({ entries: [busyCount(busyArm)] }));
    expect(rows.map((row) => [row["id"], row["$a:0"]])).toEqual([
      [1, 1],
      [2, 1],
    ]);
    const leaf = leafScalar(adapter.lastSelect().annotations!.entries[0]!);
    expect(json(leaf.conditions[1])).toEqual({
      and: [{ operand: { column: "charges_count" }, op: "gt", value: 5 }],
    });
  });

  test("resolves a by-name scope arm inside a nested annotation scalar", async () => {
    const adapter = new FakeAdapter(seed(), { plugins: [lowerScopes({ models: [PaymentMethod] })] });
    const query: Query.Select = {
      type: "select",
      model: "Organization",
      table: "organizations",
      conditions: [{ operand: { column: "id" }, op: "eq", value: 1 }],
      order: [],
      includes: [
        {
          key: "memberships",
          kind: "hasMany",
          model: "Membership",
          table: "memberships",
          foreignKey: "organization_id",
          scope: null,
          conditions: [],
          children: [],
          annotations: {
            entries: [
              {
                scalar: {
                  model: "PaymentMethod",
                  table: "payment_methods",
                  select: { agg: "count", kind: "int64" },
                  conditions: [
                    {
                      operand: { column: "user_id" },
                      op: "eq",
                      outerColumn: "user_id",
                      outerTable: "memberships",
                    },
                    busyArm,
                  ],
                },
              },
            ],
          },
        },
      ],
    };
    const rows = await Statements.select(adapter, query);
    const memberships = rows[0]!["memberships"] as { [key: string]: unknown }[];
    expect(memberships.map((m) => [m["id"], m["$a:0"]])).toEqual([
      [1, 1],
      [3, 1],
      [4, 1],
    ]);
  });
});

describe("forward-scopes", () => {
  test("forwards an annexed scope group inside a root annotation scalar as the by-name arm", async () => {
    const annexed = {
      and: [{ operand: { column: "charges_count" }, op: "gt", value: 5 }],
      [Query.scope]: { name: "busy", args: [], model: "PaymentMethod" },
    } as unknown as Query.Condition;
    // The two-edge rig (forwarded-scopes.test.ts): the forwarder swaps the
    // group for its arm, a JSON hop carries it, and the backend's
    // lower-scopes resolves it. Mounting both on one adapter would cycle.
    const backend = new FakeAdapter(seed(), { plugins: [lowerScopes({ models: [PaymentMethod] })] });
    const hop = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
    const seen: Query.Select[] = [];
    const client: Adapter = {
      select: (q) => {
        seen.push(q);
        return Statements.select(backend, hop(q));
      },
      count: (q) => Statements.count(backend, hop(q)),
      group: (q) => Statements.group(backend, hop(q)),
      insert: (q) => Statements.insert(backend, hop(q)),
      update: (q) => Statements.update(backend, hop(q)),
      delete: (q) => Statements.delete_(backend, hop(q)),
      classifyError: (error) => backend.classifyError(error),
      capabilities: {
        correlatedSubqueries: true,
        scalarSubqueries: true,
        compositeComparisons: true,
        jsonEquality: true,
      },
      plugins: [forwardScopes()],
    };
    const rows = await Statements.select(client, users({ entries: [busyCount(annexed)] }));
    expect(rows.map((row) => [row["id"], row["$a:0"]])).toEqual([
      [1, 1],
      [2, 1],
    ]);
    const leaf = leafScalar(seen[0]!.annotations!.entries[0]!);
    expect(leaf.conditions[1]).toEqual({ scope: { name: "busy", args: [] }, model: "PaymentMethod" });
  });
});

describe("lower-projection (column-rooted annotation entries)", () => {
  test("strips the arm, runs the plain select, and maps column entries client-side at every level", async () => {
    const adapter = new FakeAdapter(seed(), { plugins: [lowerProjection()] });
    const rows = await Statements.select(adapter, {
      ...nested({ entries: [{ column: "charges_count" }] }),
      annotations: { entries: [{ column: "email" }] },
    });
    expect(adapter.lastSelect().annotations).toBeUndefined();
    expect((adapter.lastSelect().includes[0] as any).annotations).toBeUndefined();
    expect(rows[0]!["$a:0"]).toBe("a@x.com");
    const pms = rows[0]!["paymentMethods"] as { [key: string]: unknown }[];
    expect(pms.map((pm) => pm["$a:0"])).toEqual([10, 0, 2]);
  });

  test("refuses a scalar entry by name before the round trip", async () => {
    const adapter = new FakeAdapter(seed(), { plugins: [lowerProjection()] });
    await expect(Statements.select(adapter, base({ entries: [scopedCount([])] }))).rejects.toThrow(
      /lower-projection: this annotation carries an association scalar/,
    );
    await expect(Statements.select(adapter, nested({ entries: [scopedCount([])] }))).rejects.toThrow(
      /lower-projection: this annotation carries an association scalar/,
    );
    expect(adapter.calls).toEqual([]);
  });
});

describe("lower-scalar-aggregates (root annotation scalars)", () => {
  test("decorrelates a root scalar entry through one group round trip", async () => {
    const adapter = new FakeAdapter(seed(), {
      capabilities: { scalarSubqueries: false },
      plugins: [lowerScalarAggregates()],
    });
    const rows = await Statements.select(
      adapter,
      base({ entries: [{ column: "kind" }, scopedCount([])] }),
    );
    expect(rows.map((row) => [row["id"], row["$a:0"], row["$a:1"]])).toEqual([
      [1, "card", 2],
      [2, "card", 0],
      [3, "bank", 1],
      [4, "bank", 0],
    ]);
    expect(adapter.calls.map((call) => call.method)).toEqual(["select", "group"]);
    expect(adapter.lastSelect().annotations).toEqual({ entries: [{ column: "kind" }] });
  });

  test("a scalar entry BEFORE a column entry: the residue's aliases renumber onto the full list", async () => {
    const adapter = new FakeAdapter(seed(), {
      capabilities: { scalarSubqueries: false },
      plugins: [lowerScalarAggregates()],
    });
    const rows = await Statements.select(
      adapter,
      base({ entries: [scopedCount([]), { column: "kind" }] }),
    );
    expect(rows.map((row) => [row["id"], row["$a:0"], row["$a:1"]])).toEqual([
      [1, 2, "card"],
      [2, 0, "card"],
      [3, 1, "bank"],
      [4, 0, "bank"],
    ]);
    expect(Object.keys(rows[0]!).filter((key) => key.startsWith("$a:"))).toEqual(["$a:0", "$a:1"]);
  });

  test("a select whose only entry is a scalar reaches the adapter without the field", async () => {
    const adapter = new FakeAdapter(seed(), {
      capabilities: { scalarSubqueries: false },
      plugins: [lowerScalarAggregates()],
    });
    const rows = await Statements.select(adapter, base({ entries: [scopedCount([])] }));
    expect(rows.map((row) => row["$a:0"])).toEqual([2, 0, 1, 0]);
    expect("annotations" in adapter.lastSelect()).toBe(false);
  });

  test("refuses a nested annotation scalar (v1)", async () => {
    const adapter = new FakeAdapter(seed(), {
      capabilities: { scalarSubqueries: false },
      plugins: [lowerScalarAggregates()],
    });
    await expect(Statements.select(adapter, nested({ entries: [scopedCount([])] }))).rejects.toThrow(
      /include node carries an association scalar/,
    );
    expect(adapter.calls).toEqual([]);
  });
});

describe("translate-driver-dates", () => {
  class Event extends Model.define("Event", "events", {
    id: Column.Int32,
    at: Column.Instant,
    onDay: Column.PlainDate,
  }).base() {}

  test("converts a Date under $a:<index> by the entry's kind", async () => {
    const adapter = new FakeAdapter(
      {
        events: [
          {
            id: 1,
            at: new Date("2026-01-15T08:30:00.000Z"),
            on_day: new Date("2026-01-15T00:00:00.000Z"),
          },
        ],
      },
      { plugins: [translateDriverDates({ models: [Event], ...pglitePreset })] },
    );
    const rows = await Statements.select(adapter, {
      type: "select",
      model: "Event",
      table: "events",
      conditions: [],
      order: [],
      includes: [],
      annotations: { entries: [{ column: "at" }, { column: "on_day" }, { column: "id" }] },
    });
    expect(rows[0]!["$a:0"]).toBe("2026-01-15T08:30:00Z");
    expect(rows[0]!["$a:1"]).toBe("2026-01-15");
    expect(rows[0]!["$a:2"]).toBe(1);
  });

  test("a scalar whose select is a derivation converts by the derivation's declared kind", async () => {
    // An identity derivation with a temporal output: the driver's Date
    // passes through the evaluator and must still convert under `$a:0`.
    const sameInstant = Derivation.define("test.sameInstant", Column.Instant)<
      Record<string, never>
    >((value) => value).output(Column.Instant);
    const latest = Derived.node(
      sameInstant[Derived.ref],
      {},
      { column: "at" },
      "instant",
      Column.Instant,
      "test",
    );
    class Owner extends Model.define("Owner", "owners", { id: Column.Int32 }).base() {}
    const adapter = new FakeAdapter(
      {
        owners: [{ id: 1 }],
        events: [{ id: 1, owner_id: 1, at: new Date("2026-01-15T08:30:00.000Z"), on_day: null }],
      },
      { plugins: [translateDriverDates({ models: [Event, Owner], ...pglitePreset })] },
    );
    const rows = await Statements.select(adapter, {
      type: "select",
      model: "Owner",
      table: "owners",
      conditions: [],
      order: [],
      includes: [],
      annotations: {
        entries: [
          {
            scalar: {
              model: "Event",
              table: "events",
              select: { operand: latest },
              conditions: [
                { operand: { column: "owner_id" }, op: "eq", outerColumn: "id", outerTable: "owners" },
              ],
            },
          },
        ],
      },
    });
    expect(rows[0]!["$a:0"]).toBe("2026-01-15T08:30:00Z");
  });
});
