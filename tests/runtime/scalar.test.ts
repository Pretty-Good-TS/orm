import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Matcher from "../../src/query/Matcher.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import {
  Charge,
  Organization,
  PaymentMethod,
  User,
  seed,
} from "../helpers/models.js";

// Association scalars (scalar.md): per-outer-row scalar subqueries — an
// aggregate over a plural member or a singular path's column — in condition
// and order positions, plus `every` (sugar over shipped IR). SQL semantics
// in every executor: empty set → count 0 / others NULL, NULL comparisons
// UNKNOWN, >1 rows under a singular select a loud error.

describe("aggregate filters", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("count() vs a value emits the scalar IR and selects", async () => {
    const methods = await PaymentMethod.on(adapter)
      .where((pm) => pm.charges.count().gte(2))
      .all();
    expect(methods.map((m) => m.id)).toEqual([1]);
    expect(adapter.lastSelect().conditions).toEqual([
      {
        operand: {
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
        },
        op: "gte",
        value: 2,
      },
    ]);
  });

  test("empty set: count is 0; sum is NULL and fails every comparison", async () => {
    // pm2 and pm4 have no charges at all
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.count().eq(0))
          .all()
      ).map((m) => m.id),
    ).toEqual([2, 4]);
    // a NULL sum is UNKNOWN through >= 0 — excluded, never coerced to 0
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.sum((c) => c.amount).gte(0))
          .all()
      ).map((m) => m.id),
    ).toEqual([1, 3]);
    // ...and isNull() is the explicit probe for it
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.sum((c) => c.amount).isNull())
          .all()
      ).map((m) => m.id),
    ).toEqual([2, 4]);
  });

  test("scalar vs the builder's OWN column (the inverted same-token rule)", async () => {
    // sum(charges.amount) > charges_count: pm1 (150 > 10), pm3 (25 > 2);
    // pm2/pm4 have NULL sums — UNKNOWN, excluded. This also pins the
    // matcher's branch order: the arm carries outerColumn but no column.
    const methods = await PaymentMethod.on(adapter)
      .where((pm) => pm.charges.sum((c) => c.amount).gt(pm.chargesCount))
      .all();
    expect(methods.map((m) => m.id)).toEqual([1, 3]);
    expect(adapter.lastSelect().conditions).toEqual([
      {
        operand: {
          scalar: {
            model: "Charge",
            table: "charges",
            select: { agg: "sum", operand: { column: "amount" }, kind: "int64" },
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
        op: "gt",
        outerColumn: "charges_count",
        outerTable: "payment_methods",
      },
    ]);
  });

  test("min/max/avg fold with SQL semantics", async () => {
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.max((c) => c.amount).eq(100))
          .all()
      ).map((m) => m.id),
    ).toEqual([1]);
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.min((c) => c.amount).lt(30))
          .all()
      ).map((m) => m.id),
    ).toEqual([3]);
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.avg((c) => c.amount).gte(75))
          .all()
      ).map((m) => m.id),
    ).toEqual([1]);
  });

  test("the aggregate filter argument: builders, correlated refs included", async () => {
    // plain nested builder
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) => pm.charges.count((c) => c.amount.gte(100)).gte(1))
          .all()
      ).map((m) => m.id),
    ).toEqual([1]);
    // a ref to the enclosing builder inside the filter (some's machinery)
    expect(
      (
        await PaymentMethod.on(adapter)
          .where((pm) =>
            pm.charges.count((c) => c.amount.gt(pm.chargesCount)).gte(1),
          )
          .all()
      ).map((m) => m.id),
    ).toEqual([1, 3]);
  });

  test("through counts are DISTINCT by target, with scope-expression filters", async () => {
    // user 1 holds TWO memberships to org 1 (plus org 2): distinct orgs = 2,
    // never 3 — the aggregate runs over target rows reached through exists.
    expect(
      (
        await User.on(adapter)
          .where((u) => u.organizations.count().gte(2))
          .all()
      ).map((u) => u.id),
    ).toEqual([1]);
    // the duplicate memberships both point at PRO org 1: still one target
    expect(
      (
        await User.on(adapter)
          .where((u) => u.organizations.count(Organization.scopes.pro).eq(1))
          .all()
      ).map((u) => u.id),
    ).toEqual([1, 2]);
    // the emitted chain: scalar over TARGETS, one exists per hop, the
    // owner ref reaching across levels (synthesized routing)
    expect(json(adapter.lastSelect().conditions)).toEqual([
      {
        operand: {
          scalar: {
            model: "Organization",
            table: "organizations",
            select: { agg: "count", kind: "int64" },
            conditions: [
              { and: [{ operand: { column: "plan" }, op: "eq", value: "pro" }] },
              {
                exists: {
                  model: "Membership",
                  table: "memberships",
                  conditions: [
                    {
                      operand: { column: "organization_id" },
                      op: "eq",
                      outerColumn: "id",
                      outerTable: "organizations",
                    },
                    {
                      operand: { column: "user_id" },
                      op: "eq",
                      outerColumn: "id",
                      outerTable: "users",
                    },
                  ],
                },
              },
            ],
          },
        },
        op: "eq",
        value: 1,
      },
    ]);
  });
});

describe("singular paths", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("a hasOne column: NULL for the missing row, one exists-free hop", async () => {
    // user 2 has no profile → NULL bio → isNotNull excludes it
    const withBio = await User.on(adapter)
      .where((u) => u.profile.bio.isNotNull())
      .all();
    expect(withBio.map((u) => u.id)).toEqual([1]);
    expect(adapter.lastSelect().conditions).toEqual([
      {
        not: {
          operand: {
            scalar: {
              model: "Profile",
              table: "profiles",
              select: { operand: { column: "bio" } },
              conditions: [
                {
                  operand: { column: "user_id" },
                  op: "eq",
                  outerColumn: "id",
                  outerTable: "users",
                },
              ],
            },
          },
          op: "isNull",
          value: null,
        },
      },
    ]);
  });

  test("a belongsTo chain flattens into ONE scalar with exists hops", async () => {
    const viaAdmin = await Charge.on(adapter)
      .where((c) => c.paymentMethod.user.email.eq("a@x.com"))
      .all();
    expect(viaAdmin.map((c) => c.id)).toEqual([1, 2, 3]);
    expect(adapter.lastSelect().conditions).toEqual([
      {
        operand: {
          scalar: {
            model: "User",
            table: "users",
            select: { operand: { column: "email" } },
            conditions: [
              {
                exists: {
                  model: "PaymentMethod",
                  table: "payment_methods",
                  conditions: [
                    {
                      operand: { column: "user_id" },
                      op: "eq",
                      outerColumn: "id",
                      outerTable: "users",
                    },
                    {
                      operand: { column: "id" },
                      op: "eq",
                      outerColumn: "payment_method_id",
                      outerTable: "charges",
                    },
                  ],
                },
              },
            ],
          },
        },
        op: "eq",
        value: "a@x.com",
      },
    ]);
  });

  test("a path may END in a plural aggregate — non-adjacent table reuse is fine", async () => {
    // charges → paymentMethod → user → paymentMethods.count(): the chain
    // binds payment_methods twice, NON-adjacently — every reference still
    // resolves to its nearest intended scope.
    const rows = await Charge.on(adapter)
      .where((c) => c.paymentMethod.user.paymentMethods.count().gte(3))
      .all();
    expect(rows.map((c) => c.id)).toEqual([1, 2, 3]); // all belong to user 1 (3 methods)
  });

  test(">1 rows under a singular path is a loud error, never a pick", async () => {
    // user 1 has TWO notes routed by the polymorphic `as` member — the
    // scalar evaluates per candidate row, so the whole query fails loudly
    // (SQL raises the same error mid-scan)
    await expect(
      User.on(adapter)
        .where((u) => u.pinnedNote.body.eq("self note"))
        .all(),
    ).rejects.toThrow(/returned 2 rows/);
    // with singular data everywhere, the as-routing type condition rides
    // the scalar and the path works
    adapter.tables["notes"] = adapter.tables["notes"]!.filter(
      (note) => note["id"] !== 3,
    );
    expect(
      (
        await User.on(adapter)
          .where((u) => u.pinnedNote.body.eq("b note"))
          .all()
      ).map((u) => u.id),
    ).toEqual([2]);
  });

  test("self-referential paths refuse toward the native anchor", async () => {
    // charges → paymentMethod → charges: the owner table reappears as the
    // scalar's own table — the root reference would be shadowed.
    expect(() =>
      Charge.on(adapter).where((c) =>
        c.paymentMethod.charges.count().gte(2),
      ),
    ).toThrow(/shadowed.*native anchor/s);
  });
});

describe("ordering by scalars", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("order by an aggregate", async () => {
    const byCharges = await PaymentMethod.on(adapter)
      .order((pm) => pm.charges.count(), "desc")
      .all();
    expect(byCharges.map((m) => m.id)).toEqual([1, 3, 2, 4]);
    const entry = adapter.lastSelect().order[0]!;
    if (!("scalar" in entry.operand)) throw new Error("expected a scalar order entry");
    expect(entry.direction).toBe("desc");
    expect(entry.operand.scalar.select).toEqual({ agg: "count", kind: "int64" });
  });

  test("order by a singular path column: dialect NULL placement", async () => {
    // user 2 has no profile → NULL bio: last ascending, first descending
    expect(
      (await User.on(adapter).order((u) => u.profile.bio).all()).map(
        (u) => u.id,
      ),
    ).toEqual([1, 2]);
    expect(
      (
        await User.on(adapter)
          .order((u) => u.profile.bio, "desc")
          .all()
      ).map((u) => u.id),
    ).toEqual([2, 1]);
  });

  test("order picks refuse non-refs loudly", () => {
    expect(() =>
      PaymentMethod.on(adapter).order(((pm: any) => pm.charges) as any),
    ).toThrow(/picks a column ref or an association scalar/);
  });
});

describe("every", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("no associated row fails the filter; vacuous truth included", async () => {
    // pm1: 100, 50 (all ≥ 50) ✓; pm2: none ✓ vacuous; pm3: 25 ✗; pm4 ✓
    const methods = await PaymentMethod.on(adapter)
      .where((pm) => pm.charges.every((c) => c.amount.gte(50)))
      .all();
    expect(methods.map((m) => m.id)).toEqual([1, 2, 4]);
    // sugar over shipped IR: none-with-negated-inner, no new condition kind
    expect(adapter.lastSelect().conditions).toEqual([
      {
        not: {
          operand: { column: "id" },
          op: "in",
          subquery: {
            model: "Charge",
            table: "charges",
            select: "payment_method_id",
            conditions: [{ not: { operand: { column: "amount" }, op: "gte", value: 50 } }],
          },
        },
      },
    ]);
  });

  test("through + scope expression, and the client-side lowering plan agrees", async () => {
    // user 1 has a free org among its two → fails; user 2 (pro only) passes
    expect(
      (
        await User.on(adapter)
          .where((u) => u.organizations.every(Organization.scopes.pro))
          .all()
      ).map((u) => u.id),
    ).toEqual([2]);
    const lowered = new FakeAdapter(seed(), {
      plugins: [lowerUncorrelatedSubqueries()],
    });
    expect(
      (
        await User.on(lowered)
          .where((u) => u.organizations.every(Organization.scopes.pro))
          .all()
      ).map((u) => u.id),
    ).toEqual([2]);
  });

  test("NULL data cannot witness against every (3VL)", async () => {
    class Bin extends Model.define("Bin", "scalar_bins", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            items = Association.hasMany(Item, { inverse: (i) => i.bin });
          },
      )
      .base() {}
    class Item extends Model.define("Item", "scalar_items", {
      id: Column.Int32,
      binId: Column.Int32,
      weight: Column.Nullable(Column.Int32),
    })
      .associations(
        (Base) =>
          class extends Base {
            bin = Association.belongsTo(Bin);
          },
      )
      .base() {}
    void Item;
    const fake = new FakeAdapter({
      scalar_bins: [{ id: 1 }, { id: 2 }],
      scalar_items: [
        { id: 1, bin_id: 1, weight: 5 },
        { id: 2, bin_id: 1, weight: null }, // UNKNOWN either way: passes
        { id: 3, bin_id: 2, weight: 50 },
      ],
    });
    expect(
      (
        await Bin.on(fake)
          .where((b) => b.items.every((i) => i.weight.lte(10)))
          .all()
      ).map((b) => b.id),
    ).toEqual([1]);
  });

  test("belongsTo every: a NULL fk passes (vacuous truth), and the filter is required", async () => {
    class Shelf extends Model.define("Shelf", "scalar_shelves", {
      id: Column.Int32,
      grade: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            books = Association.hasMany(Book, { inverse: (b) => b.shelf });
          },
      )
      .base() {}
    class Book extends Model.define("Book", "scalar_books", {
      id: Column.Int32,
      shelfId: Column.Nullable(Column.Int32),
    })
      .associations(
        (Base) =>
          class extends Base {
            shelf = Association.belongsTo(Shelf);
          },
      )
      .base() {}
    const fake = new FakeAdapter({
      scalar_shelves: [
        { id: 1, grade: 1 },
        { id: 2, grade: 9 },
      ],
      scalar_books: [
        { id: 1, shelf_id: 1 }, // shelf fails the filter
        { id: 2, shelf_id: 2 }, // shelf passes
        { id: 3, shelf_id: null }, // orphan: vacuously passes
      ],
    });
    expect(
      (
        await Book.on(fake)
          .where((b) => b.shelf.every((s) => s.grade.gte(5)))
          .all()
      ).map((b) => b.id),
    ).toEqual([2, 3]);
    expect(() =>
      Book.on(fake).where((b) => (b.shelf.every as any)()),
    ).toThrow(/every takes a target-side filter/);
  });
});

describe("scope discipline and refusals", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("a scalar ref cannot be a comparison VALUE", () => {
    expect(() =>
      PaymentMethod.on(adapter).where((pm: any) =>
        pm.chargesCount.gt(pm.charges.count()),
      ),
    ).toThrow(/on the scalar itself/);
    // ...nor the value of ANOTHER scalar's comparison (scalar-vs-scalar is
    // deferred): refused, never silently serialized into the IR
    expect(() =>
      User.on(adapter).where((u: any) =>
        u.paymentMethods.count().gt(u.organizations.count()),
      ),
    ).toThrow(/Comparing two scalars/);
  });

  test("scalar refs cannot key a group", () => {
    expect(() =>
      PaymentMethod.on(adapter).groupBy(((pm: any) => pm.charges.count()) as any),
    ).toThrow(/own\s+column/);
  });

  test("a ref from an unrelated scope refuses; one level out is legal", async () => {
    // legal: a scalar built one builder down comparing against the parent
    // (pm1: 2 < 10 for user 1; pm4: 0 < 7 for user 2)
    const viaParent = await User.on(adapter)
      .where((u) =>
        u.paymentMethods.some((pm) =>
          pm.charges.count().lt(pm.chargesCount),
        ),
      )
      .all();
    expect(viaParent.map((u) => u.id)).toEqual([1, 2]);
    // refused: two levels out (the scalar's builder is the c-level; u is
    // beyond its immediate parent)
    expect(() =>
      User.on(adapter).where((u) =>
        u.paymentMethods.some((pm) =>
          pm.charges.some((c: any) =>
            c.paymentMethod.user.paymentMethods.count().gt(u.id),
          ),
        ),
      ),
    ).toThrow(/another builder scope/);
  });
});

describe("execution plumbing", () => {
  test("the scalarSubqueries capability GATES, in condition AND order positions", async () => {
    const incapable = new FakeAdapter(seed(), {
      capabilities: { scalarSubqueries: false },
    });
    const filtered = () =>
      PaymentMethod.on(incapable).where((pm) => pm.charges.count().gte(2));
    await expect(filtered().all()).rejects.toThrow(/scalarSubqueries/);
    await expect(filtered().count()).rejects.toThrow(/scalarSubqueries/);
    await expect(filtered().updateAll({ status: "expired" })).rejects.toThrow(
      /scalarSubqueries/,
    );
    await expect(
      PaymentMethod.on(incapable)
        .order((pm) => pm.charges.count())
        .all(),
    ).rejects.toThrow(/scalarSubqueries/);
    // refused up front: the adapter never saw a statement
    expect(incapable.calls).toHaveLength(0);
    // scalar-free queries still run — the gate is per-query
    expect(await PaymentMethod.on(incapable).count()).toBe(4);
  });

  test("the gate covers scalar scopes riding include-node conditions", async () => {
    class Venue extends Model.define("Venue", "scalar_venues", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            stands = Association.hasMany(Stand, { inverse: (s) => s.venue });
          },
      )
      .base() {}
    class Stand extends Model.define("Stand", "scalar_stands", {
      id: Column.Int32,
      venueId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            venue = Association.belongsTo(Venue);
            sales = Association.hasMany(Sale, { inverse: (s) => s.stand });
          },
      )
      .scope({
        popular: (q) => q.where((s: any) => s.sales.count().gte(2)),
      })
      .base() {}
    class Sale extends Model.define("Sale", "scalar_sales", {
      id: Column.Int32,
      standId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            stand = Association.belongsTo(Stand);
          },
      )
      .base() {}
    void Sale;
    const tables = {
      scalar_venues: [{ id: 1 }],
      scalar_stands: [
        { id: 1, venue_id: 1 },
        { id: 2, venue_id: 1 },
      ],
      scalar_sales: [
        { id: 1, stand_id: 1 },
        { id: 2, stand_id: 1 },
        { id: 3, stand_id: 2 },
      ],
    };
    const served = new FakeAdapter(tables);
    const venue = (await Venue.on(served)
      .includes({ stands: Stand.scopes.popular })
      .find(1))!;
    expect(venue.stands.popular().map((s: any) => s.id)).toEqual([1]);
    const incapable = new FakeAdapter(tables, {
      capabilities: { scalarSubqueries: false },
    });
    await expect(
      Venue.on(incapable).includes({ stands: Stand.scopes.popular }).find(1),
    ).rejects.toThrow(/scalarSubqueries/);
    expect(incapable.calls).toHaveLength(0);
  });

  test("the lowering plugin descends a scalar's chain for nested subqueries", async () => {
    const lowered = new FakeAdapter(seed(), {
      plugins: [lowerUncorrelatedSubqueries()],
    });
    // the aggregate's filter carries an UNCORRELATED some() — the plugin
    // splits it into a round trip even though it sits inside the scalar
    const methods = await PaymentMethod.on(lowered)
      .where((pm) =>
        pm.charges
          .count((c) => c.paymentMethod.some((p) => p.kind.eq("card")))
          .gte(2),
      )
      .all();
    expect(methods.map((m) => m.id)).toEqual([1]);
    const condition = lowered.lastSelect().conditions[0]!;
    if (!("operand" in condition) || !("scalar" in condition.operand))
      throw new Error("expected a scalar arm");
    expect(condition.operand.scalar.conditions).toContainEqual({
      operand: { column: "payment_method_id" },
      op: "in",
      value: [1, 2], // the card methods, spliced as a literal list
    });
  });

  test("matcher support: scalars need the tables hook (the degrade probe)", () => {
    const condition: Query.Condition = {
      operand: {
        scalar: {
          model: "Charge",
          table: "charges",
          select: { agg: "count" },
          conditions: [],
        },
      },
      op: "gte",
      value: 1,
    };
    expect(Matcher.create().supports([condition])).toBe(false);
    expect(
      Matcher.create({ tables: () => [] }).supports([condition]),
    ).toBe(true);
  });
});
