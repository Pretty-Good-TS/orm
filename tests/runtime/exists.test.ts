import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import {
  Note,
  Organization,
  PaymentMethod,
  User,
  seed,
} from "../helpers/models.js";

// Association existence filters: `refs.<association>.some/none` compile to
// uncorrelated semi-join subqueries (Query.Subquery). Capable adapters run
// them inline; for the rest, the lowering plugin splits each subquery into its own round
// trip and splices a literal in-list — same rows, different plan.

describe("existence filters", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("hasMany .some(): bare, scope-expression, and builder filters", async () => {
    // bare: any payment method at all — both seeded users have some
    expect(
      (
        await User.on(adapter)
          .where((u) => u.paymentMethods.some())
          .all()
      ).map((u) => u.id)
    ).toEqual([1, 2]);
    // scope expression: reuses the target's scope definitions
    expect(
      (
        await User.on(adapter)
          .where((u) => u.paymentMethods.some(PaymentMethod.scopes.busy))
          .all()
      ).map((u) => u.id)
    ).toEqual([1, 2]);
    // builder: a nested expression over the target
    expect(
      (
        await User.on(adapter)
          .where((u) => u.paymentMethods.some((pm) => pm.chargesCount.gt(9)))
          .all()
      ).map((u) => u.id)
    ).toEqual([1]);
    // the IR: one semi-join condition, fk projected on the target table
    expect(adapter.lastSelect().conditions).toEqual([
      {
        operand: { column: "id" },
        op: "in",
        subquery: {
          model: "PaymentMethod",
          table: "payment_methods",
          select: "user_id",
          conditions: [{ operand: { column: "charges_count" }, op: "gt", value: 9 }],
        },
      },
    ]);
  });

  test("hasMany .none() and scope-expression combinators", async () => {
    // nobody without payment methods in seed
    expect(
      await User.on(adapter)
        .where((u) => u.paymentMethods.none())
        .all()
    ).toEqual([]);
    // or-combined target scopes travel as one subquery condition
    const both = await User.on(adapter)
      .where((u) =>
        u.paymentMethods.some(
          Model.or(
            PaymentMethod.scopes.cards,
            PaymentMethod.scopes.byKind("bank")
          )
        )
      )
      .all();
    expect(both.map((u) => u.id)).toEqual([1, 2]);
    // none(filter): user 2 has no card at all
    expect(
      (
        await User.on(adapter)
          .where((u) => u.paymentMethods.none(PaymentMethod.scopes.cards))
          .all()
      ).map((u) => u.id)
    ).toEqual([2]);
  });

  test("belongsTo .some/.none — and a NULL foreign key counts as none", async () => {
    class Owner extends Model.define("Owner", "owners", {
      id: Column.Int32,
      vip: Column.Boolean,
    })
      .associations(
        (Base) =>
          class extends Base {
            docs = Association.hasMany(Doc, { inverse: (d) => d.owner });
          },
      )
      .base() {}
    class Doc extends Model.define("Doc", "docs", {
      id: Column.Int32,
      ownerId: Column.Nullable(Column.Int32),
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(Owner);
          },
      )
      .base() {}
    const fake = new FakeAdapter({
      owners: [
        { id: 1, vip: true },
        { id: 2, vip: false },
      ],
      docs: [
        { id: 1, owner_id: 1 },
        { id: 2, owner_id: 2 },
        { id: 3, owner_id: null }, // orphan
        { id: 4, owner_id: 9 }, // dangling reference
      ],
    });
    expect(
      (
        await Doc.on(fake)
          .where((d) => d.owner.some((o) => o.vip.eq(true)))
          .all()
      ).map((d) => d.id)
    ).toEqual([1]);
    // none(): no matching owner row — includes the NULL fk AND the dangling fk
    expect(
      (
        await Doc.on(fake)
          .where((d) => d.owner.none())
          .all()
      ).map((d) => d.id)
    ).toEqual([3, 4]);
    expect(
      (
        await Doc.on(fake)
          .where((d) => d.owner.none((o) => o.vip.eq(true)))
          .all()
      ).map((d) => d.id)
    ).toEqual([2, 3, 4]);
  });

  test("through .some nests one subquery per hop", async () => {
    const proUsers = await User.on(adapter)
      .where((u) => u.organizations.some(Organization.scopes.pro))
      .all();
    expect(proUsers.map((u) => u.id)).toEqual([1, 2]);
    expect(json(adapter.lastSelect().conditions)).toEqual([
      {
        operand: { column: "id" },
        op: "in",
        subquery: {
          model: "Membership",
          table: "memberships",
          select: "user_id",
          conditions: [
            {
              operand: { column: "organization_id" },
              op: "in",
              subquery: {
                model: "Organization",
                table: "organizations",
                select: "id",
                conditions: [
                  { and: [{ operand: { column: "plan" }, op: "eq", value: "pro" }] },
                ],
              },
            },
          ],
        },
      },
    ]);
    // and the reverse direction, with a builder
    expect(
      (
        await Organization.on(adapter)
          .where((o) => o.members.some((u) => u.role.eq("admin")))
          .all()
      ).map((o) => o.id)
    ).toEqual([1, 2]);
  });

  test("`as`-declared associations filter with the type condition inline", async () => {
    // user 1's notes "self note" and "second" match short (body like 's%');
    // user 2's "b note" does not — and the PaymentMethod-subject short note
    // must not leak in through the shared table
    const noted = await User.on(adapter)
      .where((u) => u.notes.some(Note.scopes.short))
      .all();
    expect(noted.map((u) => u.id)).toEqual([1]);
    const anyNote = await User.on(adapter)
      .where((u) => u.notes.some())
      .all();
    expect(anyNote.map((u) => u.id)).toEqual([1, 2]);
    expect(adapter.lastSelect().conditions).toEqual([
      {
        operand: { column: "id" },
        op: "in",
        subquery: {
          model: "Note",
          table: "notes",
          select: "subject_id",
          conditions: [{ operand: { column: "subject_type" }, op: "eq", value: "User" }],
        },
      },
    ]);
  });

  test("single-column polymorphic layouts refuse (computed refs, no raw column)", async () => {
    class Photo extends Model.define("Photo", "photos", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            stamps = Association.hasMany(Stamp, { inverse: (s) => s.subject });
          },
      )
      .base() {}
    class Stamp extends Model.define("Stamp", "stamps", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Photo])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Photo]);
          },
      )
      .base() {}
    void Stamp;
    const fake = new FakeAdapter({ photos: [{ id: 1 }], stamps: [] });
    // conditions are plain data, so the refusal is synchronous — at .where
    expect(() => Photo.on(fake).where((p) => p.stamps.some())).toThrow(
      /single-column polymorphic layout.*delimited/s
    );
  });

  test("polymorphic members have no existence filter", () => {
    expect(() =>
      Note.on(adapter).where((n) => (n as any).subject.some())
    ).toThrow(/polymorphic member spans several tables/);
  });

  test("count / exists / updateAll / deleteAll carry subquery conditions", async () => {
    const carded = User.on(adapter).where((u) =>
      u.paymentMethods.some(PaymentMethod.scopes.cards)
    );
    expect(await carded.count()).toBe(1);
    expect(await carded.exists()).toBe(true);
    expect(await carded.updateAll({ role: "member" })).toBe(1);
    expect(adapter.tables["users"]![0]!["role"]).toBe("member");
    expect(await carded.deleteAll()).toBe(1);
    expect(adapter.tables["users"]!.map((u) => u["id"])).toEqual([2]);
  });

  test("the lower-uncorrelated-subqueries plugin: literal in-lists reach the adapter, same rows", async () => {
    const lowered = new FakeAdapter(seed(), {
      plugins: [lowerUncorrelatedSubqueries()],
    });
    const viaSubquery = await User.on(adapter)
      .where((u) => u.organizations.some(Organization.scopes.pro))
      .all();
    lowered.calls = [];
    const viaLowering = await User.on(lowered)
      .where((u) => u.organizations.some(Organization.scopes.pro))
      .all();
    expect(viaLowering.map((u) => u.id)).toEqual(viaSubquery.map((u) => u.id));
    // innermost-first: organizations, then memberships, then users — and the
    // adapter only ever saw literal values
    expect(lowered.selects().map((q) => q.table)).toEqual([
      "organizations",
      "memberships",
      "users",
    ]);
    expect(lowered.lastSelect().conditions).toEqual([
      { operand: { column: "id" }, op: "in", value: [1, 2] },
    ]);
    for (const call of lowered.selects())
      expect(JSON.stringify(call.conditions)).not.toContain("subquery");
  });

  test("scopes may use existence filters; serving degrades without an evaluator", async () => {
    class Mall extends Model.define("Mall", "malls", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            shops = Association.hasMany(Shop, { inverse: (s) => s.mall });
          },
      )
      .base() {}
    class Shop extends Model.define("Shop", "shops", {
      id: Column.Int32,
      mallId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            mall = Association.belongsTo(Mall);
            items = Association.hasMany(Item, { inverse: (i) => i.shop });
          },
      )
      .scope({
        // scope bodies are typed over COLUMNS only (the definition chain
        // runs before the class body exists — the same constraint that puts
        // associations in the body), so an existence filter inside a scope
        // names its refs explicitly; query-site builders are fully typed.
        stocked: (q) => q.where((s: any) => s.items.some()),
      })
      .base() {}
    class Item extends Model.define("Item", "items", {
      id: Column.Int32,
      shopId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            shop = Association.belongsTo(Shop);
          },
      )
      .base() {}
    void Item;
    const tables = () => ({
      malls: [{ id: 1 }],
      shops: [
        { id: 1, mall_id: 1 },
        { id: 2, mall_id: 1 },
      ],
      items: [{ id: 1, shop_id: 1 }],
    });

    // FakeAdapter's matcher evaluates subqueries in memory: the derived
    // subset (`stocked` off the full loaded set) serves with zero calls
    const served = new FakeAdapter(tables());
    const mall = (await Mall.on(served).includes({ shops: {} }).find(1))!;
    served.calls = [];
    expect(mall.shops.stocked().map((s) => s.id)).toEqual([1]);
    expect(served.calls).toHaveLength(0);

    // strip the table hook (and mount the lower-uncorrelated-subqueries plugin, so execution
    // still runs without it — the record-side matcher can't evaluate
    // subqueries, like KyselyAdapter's): the same access silently falls
    // back to a lazy query (degrade, not a crash mid-property-access) and
    // still answers right
    const blind = new FakeAdapter(tables(), {
      matcher: { tables: undefined },
      plugins: [lowerUncorrelatedSubqueries()],
    });
    const blindMall = (await Mall.on(blind).includes({ shops: {} }).find(1))!;
    blind.calls = [];
    expect((await blindMall.shops.stocked()).map((s) => s.id)).toEqual([1]);
    expect(blind.calls.length).toBeGreaterThan(0);
  });
});
