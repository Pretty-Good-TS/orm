import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { PaymentMethod, User, seed } from "../helpers/models.js";
import { configureAdapter } from "../helpers/registry.js";

describe("smoke", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("queries, decodes, and routes through the explicit adapter", async () => {
    const user = await User.on(adapter).where({ email: "a@x.com" }).first();
    expect(user).toBeDefined();
    expect(user!.id).toBe(1);
    expect(user!.role).toBe("admin");
    const select = adapter.lastSelect();
    expect(select.table).toBe("users");
    expect(select.conditions).toEqual([
      { operand: { column: "email" }, op: "eq", value: "a@x.com" },
    ]);
    expect(select.limit).toBe(1);
  });

  test("lazy-loads associations through the record's adapter", async () => {
    const user = await User.on(adapter).find(1);
    const methods = await user!.paymentMethods;
    expect(methods.map((m) => m.id).sort()).toEqual([1, 2, 3]);
    const profile = await user!.profile;
    expect(profile?.bio).toBe("hi");
    const owner = await methods[0]!.user;
    expect(owner.email).toBe("a@x.com");
  });

  test("preloads a nested tree in one select and serves it synchronously", async () => {
    adapter.calls = [];
    const user = await User.on(adapter)
      .includes({ paymentMethods: { charges: {} } })
      .find(1);
    expect(adapter.selects()).toHaveLength(1);
    const methods = user!.paymentMethods;
    expect(methods).toHaveLength(3);
    const card = methods.find((m) => m.id === 1)!;
    expect(card.charges.map((c) => c.amount)).toEqual([100, 50]);
    // no further selects were issued by any of that
    expect(adapter.selects()).toHaveLength(1);
    // and the loaded handle still awaits
    const awaited = await user!.paymentMethods;
    expect(awaited.map((m) => m.id).sort()).toEqual([1, 2, 3]);
  });

  test("serves scoped preloads by subset-match and keeps the bare set lazy", async () => {
    adapter.calls = [];
    const spec = {
      paymentMethods: Model.scoped(
        Model.or(
          PaymentMethod.scopes.cards,
          PaymentMethod.scopes.byKind("bank")
        ),
        { charges: {} }
      ),
    };
    const user = await User.on(adapter).includes(spec).find(1);
    expect(adapter.selects()).toHaveLength(1);
    // union was fetched: cards(1,2) + bank(3)
    const cards = user!.paymentMethods.cards();
    expect(cards.map((m) => m.id).sort()).toEqual([1, 2]);
    const banks = user!.paymentMethods.byKind("bank");
    expect(banks.map((m) => m.id)).toEqual([3]);
    // children came along
    expect(cards.find((m) => m.id === 1)!.charges).toHaveLength(2);
    // identity stability
    expect(user!.paymentMethods.cards()).toBe(user!.paymentMethods.cards());
    // served from memory — still one select
    expect(adapter.selects()).toHaveLength(1);
    // bare member stays lazy: awaiting queries the full set
    const full = await user!.paymentMethods;
    expect(full.map((m) => m.id).sort()).toEqual([1, 2, 3]);
    expect(adapter.selects()).toHaveLength(2);
  });

  test("scope chains on unloaded associations re-query with scope conditions", async () => {
    const user = await User.on(adapter).find(1);
    adapter.calls = [];
    const okCards = await user!.paymentMethods.cards().ok();
    expect(okCards.map((m) => m.id)).toEqual([1]);
    const select = adapter.lastSelect();
    expect(json(select.conditions)).toEqual([
      { operand: { column: "user_id" }, op: "eq", value: 1 },
      { and: [{ operand: { column: "kind" }, op: "eq", value: "card" }] },
      { and: [{ operand: { column: "status" }, op: "eq", value: "ok" }] },
    ]);
  });

  test("supports the default adapter, counts, updates, deletes", async () => {
    const { Orm } = await import("../../src/index.js");
    configureAdapter(adapter);
    try {
      expect(await PaymentMethod.count()).toBe(4);
      expect(await PaymentMethod.cards().count()).toBe(2);
      expect(await PaymentMethod.where({ status: "expired" }).exists()).toBe(
        true
      );
      expect(
        await PaymentMethod.where({ kind: "bank" }).updateAll({ status: "ok" })
      ).toBe(2);
      expect(await PaymentMethod.where({ status: "expired" }).count()).toBe(1);
      expect(await PaymentMethod.where({ status: "expired" }).deleteAll()).toBe(
        1
      );
      expect(await PaymentMethod.count()).toBe(3);
    } finally {
      Orm.configure({ adapter: undefined });
    }
  });

  test("snakeCase agrees with its type-level twin on the pinned cases", async () => {
    // The same inputs are asserted at the type level in
    // tests/types/kysely-compose.test-d.ts — change one, change both.
    const { default: Reflect_ } = await import("../../src/model/Reflect.js");
    expect(Reflect_.snakeCase("chargesCount")).toBe("charges_count");
    expect(Reflect_.snakeCase("userId")).toBe("user_id");
    expect(Reflect_.snakeCase("id")).toBe("id");
    expect(Reflect_.snakeCase("HTTPServer")).toBe("http_server");
    expect(Reflect_.snakeCase("ABC1")).toBe("abc1");
    expect(Reflect_.snakeCase("a1B")).toBe("a1_b");
  });
});
