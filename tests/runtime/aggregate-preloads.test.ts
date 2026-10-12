import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import { aggKey } from "../../src/model/Record.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import {
  Charge,
  Feature,
  Note,
  Organization,
  PaymentMethod,
  Profile,
  User,
  seed,
} from "../helpers/models.js";


const aggregateNodes = (query: Query.Select) =>
  query.includes.filter((node) => node.kind === "aggregate") as Extract<
    Query.IncludeNode,
    { kind: "aggregate" }
  >[];

describe("aggregate preloads", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("count preloads in the parent select and serves synchronously", async () => {
    const users = await User.on(adapter)
      .includes({
        paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
      })
      .all();
    // One round trip; the value rides the parent rows.
    expect(adapter.calls).toHaveLength(1);
    const [node] = aggregateNodes(adapter.lastSelect());
    expect(node).toMatchObject({
      key: "paymentMethods",
      kind: "aggregate",
      parentTable: "users",
      scalar: {
        model: "PaymentMethod",
        table: "payment_methods",
        select: { agg: "count" },
        conditions: [
          { operand: { column: "user_id" }, op: "eq", outerColumn: "id", outerTable: "users" },
        ],
      },
    });
    adapter.calls = [];
    const counts = users.map((user) => user.paymentMethods.count().value);
    expect(counts).toEqual([3, 1]);
    // Awaiting yields the same value — the lazy path's expression.
    expect(await users[0]!.paymentMethods.count()).toBe(3);
    expect(adapter.calls).toHaveLength(0);
  });

  test("an aggregate-only branch leaves the records unloaded", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
      })
      .find(1);
    adapter.calls = [];
    const records = await user!.paymentMethods;
    expect(records).toHaveLength(3);
    expect(adapter.calls).toHaveLength(1); // a lazy load ran
  });

  test("several demands from one builder; SQL null semantics", async () => {
    adapter.tables["users"]!.push({ id: 3, email: "c@x.com", role: "member" });
    const users = await User.on(adapter)
      .includes({
        paymentMethods: Preload.aggregate(PaymentMethod, (p) => [
          p.sum((pm) => pm.chargesCount),
          p.min((pm) => pm.chargesCount),
        ]),
      })
      .all();
    expect(aggregateNodes(adapter.lastSelect())).toHaveLength(2);
    adapter.calls = [];
    const sums = users.map(
      (user) => user.paymentMethods.sum((pm) => pm.chargesCount).value,
    );
    expect(sums).toEqual([12, 7, null]); // empty set → null, never 0
    const mins = users.map(
      (user) => user.paymentMethods.min((pm) => pm.chargesCount).value,
    );
    expect(mins).toEqual([0, 7, null]);
    expect(adapter.calls).toHaveLength(0);
  });

  test("a different pick than the preloaded one stays lazy", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
          p.sum((pm) => pm.chargesCount),
        ),
      })
      .find(1);
    adapter.calls = [];
    // `id` was not the preloaded column — a lazy group statement runs.
    const total = await user!.paymentMethods.sum((pm) => pm.id);
    expect(total).toBe(1 + 2 + 3);
    expect(adapter.calls).toHaveLength(1);
    expect(adapter.calls[0]!.method).toBe("group");
  });

  test("a scoped chain in the builder is the serving identity", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
          p.byKind("bank").count(),
        ),
      })
      .find(1);
    // The chain's conditions ride inside the scalar.
    const [node] = aggregateNodes(adapter.selects()[0]!);
    expect(json(node!.scalar.conditions)).toEqual([
      { operand: { column: "user_id" }, op: "eq", outerColumn: "id", outerTable: "users" },
      { and: [{ operand: { column: "kind" }, op: "eq", value: "bank" }] },
    ]);
    adapter.calls = [];
    expect(user!.paymentMethods.byKind("bank").count().value).toBe(1);
    expect(adapter.calls).toHaveLength(0);
    // Different args, and the unscoped demand: both lazy (exact identity).
    expect(await user!.paymentMethods.byKind("card").count()).toBe(2);
    expect(await user!.paymentMethods.count()).toBe(3);
    expect(adapter.calls).toHaveLength(2);
  });

  test("distinct scoped demands accumulate as separate entries, never OR", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Preload.aggregate(PaymentMethod, (p) => [
          p.cards().count(),
          p.byKind("bank").count(),
        ]),
      })
      .find(1);
    expect(aggregateNodes(adapter.lastSelect())).toHaveLength(2);
    adapter.calls = [];
    expect(user!.paymentMethods.cards().count().value).toBe(2);
    expect(user!.paymentMethods.byKind("bank").count().value).toBe(1);
    expect(adapter.calls).toHaveLength(0);
  });

  test("identical demands dedupe (diamond composition)", async () => {
    const demand = Preload.aggregate(PaymentMethod, (p) => p.cards().count());
    await User.on(adapter)
      .includes({ paymentMethods: demand })
      .includes({
        // A separately-authored identical demand dedupes too: counts carry
        // no pick, so identity is (verb, scope expression) alone.
        paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
          p.cards().count(),
        ),
      })
      .all();
    expect(aggregateNodes(adapter.lastSelect())).toHaveLength(1);
  });

  test("records + aggregate merge into one branch serving both", async () => {
    const user = await User.on(adapter)
      .includes({ paymentMethods: {} })
      .includes({
        paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
          p.cards().count(),
        ),
      })
      .find(1);
    expect(adapter.calls).toHaveLength(1);
    const query = adapter.lastSelect();
    expect(query.includes.map((node) => node.kind).sort()).toEqual([
      "aggregate",
      "hasMany",
    ]);
    adapter.calls = [];
    expect(user!.paymentMethods).toHaveLength(3); // records, synchronously
    expect(user!.paymentMethods.cards().count().value).toBe(2); // exact hit
    expect(adapter.calls).toHaveLength(0);
  });

  test("an ARRAY value is the single-literal spelling of the merge", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: [
          Model.scoped(PaymentMethod.scopes.cards, {}),
          Preload.aggregate(PaymentMethod, (p) => p.byKind("bank").count()),
        ],
      })
      .find(1);
    expect(adapter.calls).toHaveLength(1);
    expect(
      adapter.lastSelect().includes.map((node) => node.kind).sort(),
    ).toEqual(["aggregate", "hasMany"]);
    adapter.calls = [];
    // The scoped RECORD branch: rows, synchronously.
    expect(user!.paymentMethods.cards().map((pm) => pm.id)).toEqual([1, 2]);
    // The differently-scoped aggregate: exact store hit.
    expect(user!.paymentMethods.byKind("bank").count().value).toBe(1);
    // The record branch also folds aggregates on ITS OWN chain.
    expect(user!.paymentMethods.cards().count().value).toBe(2);
    expect(adapter.calls).toHaveLength(0);
    // The aggregate's subset was never loaded as rows: it stays lazy.
    const banks = await user!.paymentMethods.byKind("bank");
    expect(banks.map((pm) => pm.id)).toEqual([3]);
    expect(adapter.calls).toHaveLength(1);
  });

  test("a loaded record branch serves aggregates through the fold", async () => {
    adapter.tables["users"]!.push({ id: 3, email: "c@x.com", role: "member" });
    const users = await User.on(adapter)
      .includes({ paymentMethods: {} })
      .all();
    adapter.calls = [];
    const [a, , c] = users;
    expect(a!.paymentMethods.count().value).toBe(3);
    expect(a!.paymentMethods.sum((pm) => pm.chargesCount).value).toBe(12);
    expect(a!.paymentMethods.avg((pm) => pm.chargesCount).value).toBe(4);
    expect(a!.paymentMethods.max((pm) => pm.chargesCount).value).toBe(10);
    // Derived subsets matcher-filter first, then fold.
    expect(a!.paymentMethods.cards().count().value).toBe(2);
    expect(a!.paymentMethods.busy().count().value).toBe(1);
    // Empty set: count 0, everything else null.
    expect(c!.paymentMethods.count().value).toBe(0);
    expect(c!.paymentMethods.sum((pm) => pm.chargesCount).value).toBe(null);
    expect(adapter.calls).toHaveLength(0);
  });

  test("through counts are distinct by target, preloaded and folded alike", async () => {
    // User 1 holds TWO memberships to organization 1 (seed pins this).
    const preloaded = await User.on(adapter)
      .includes({
        organizations: Preload.aggregate(Organization, (o) => o.count()),
      })
      .find(1);
    expect(preloaded!.organizations.count().value).toBe(2);
    const folded = await User.on(adapter)
      .includes({ organizations: {} })
      .find(1);
    expect(folded!.organizations.count().value).toBe(2);
    // Multi-hop: org 1 → features {1, 2}, org 2 → feature 1; distinct = 2.
    const features = await User.on(adapter)
      .includes({ features: Preload.aggregate(Feature, (f) => f.count()) })
      .find(1);
    expect(features!.features.count().value).toBe(2);
  });

  test("aggregates nest under record branches (per-level batching)", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: {
          charges: Preload.aggregate(Charge, (c) => c.count()),
        },
      })
      .find(1);
    adapter.calls = [];
    const counts = user!.paymentMethods.map(
      (pm) => [pm.id, pm.charges.count().value] as const,
    );
    expect(counts).toEqual([
      [1, 2],
      [2, 0],
      [3, 1],
    ]);
    expect(adapter.calls).toHaveLength(0);
  });

  test("lazy handle verbs run the aggregate statement", async () => {
    const user = await User.on(adapter).find(1);
    adapter.calls = [];
    expect(await user!.paymentMethods.count()).toBe(3);
    expect(adapter.calls[0]!.method).toBe("count");
    expect(await user!.paymentMethods.cards().count()).toBe(2);
    expect(await user!.paymentMethods.sum((pm) => pm.chargesCount)).toBe(12);
    const group = adapter.calls[2]!;
    expect(group.method).toBe("group");
    expect((group.query as Query.Group).keys).toEqual([]);
    expect((group.query as Query.Group).aggregates).toEqual({
      value: { agg: "sum", operand: { column: "charges_count" }, kind: "int64" },
    });
    // Through: the semi-join keeps the count distinct-by-target.
    expect(await user!.organizations.count()).toBe(2);
  });

  test(".value on an unserved aggregate throws the backstop", async () => {
    const user = await User.on(adapter).find(1);
    expect(() => (user!.paymentMethods.count() as any).value).toThrow(
      /preloaded/,
    );
  });

  test("record.include(...) adds aggregates and preserves them across merges", async () => {
    const user = await User.on(adapter).find(1);
    const withCount = await user!.include({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
    });
    expect(withCount.paymentMethods.count().value).toBe(3);
    // A later include of a sibling branch keeps the aggregate served.
    const withProfile = await withCount.include({ profile: {} });
    adapter.calls = [];
    expect(withProfile.paymentMethods.count().value).toBe(3);
    expect(adapter.calls).toHaveLength(0);
  });

  test("Model.scoped refuses aggregate demands — rows only", () => {
    expect(() =>
      Model.scoped(
        PaymentMethod.scopes.cards,
        Preload.aggregate(PaymentMethod, (p) => p.count()) as any,
      ),
    ).toThrow(/RECORD branches/);
  });

  test("a builder chain without a verb demands nothing — refused", () => {
    expect(() =>
      Preload.aggregate(PaymentMethod, ((p: any) => p.cards()) as any),
    ).toThrow(/verb/);
  });

  test("an empty demand array is refused at spec time", () => {
    expect(() =>
      User.on(adapter).includes({ paymentMethods: [] as any }),
    ).toThrow(/empty/);
  });

  test("an OR scope expression (hand-built IR) is refused at resolve", async () => {
    // The builder cannot spell OR; the resolve-time refusal backstops
    // hand-built (untyped) demand values.
    await expect(
      User.on(adapter)
        .includes({
          paymentMethods: {
            [aggKey]: [
              {
                agg: "count",
                expr: Model.or(
                  PaymentMethod.scopes.cards,
                  PaymentMethod.scopes.byKind("bank"),
                ),
              },
            ],
          } as any,
        })
        .all(),
    ).rejects.toThrow(/OR scope expression/);
  });

  test("demands on singular and polymorphic members are refused", async () => {
    await expect(
      User.on(adapter)
        .includes({
          profile: Preload.aggregate(Profile, (p) => p.count()) as any,
        })
        .all(),
    ).rejects.toThrow(/singular/);
    await expect(
      Note.on(adapter)
        .includes({
          subject: Preload.aggregate(User, (u) => u.count()) as any,
        })
        .all(),
    ).rejects.toThrow(/single target/);
  });

  test("aggregate include nodes gate on scalarSubqueries", async () => {
    const limited = new FakeAdapter(seed(), {
      capabilities: { scalarSubqueries: false },
    });
    await expect(
      User.on(limited)
        .includes({
          paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
        })
        .all(),
    ).rejects.toThrow(/scalarSubqueries/);
  });
});
