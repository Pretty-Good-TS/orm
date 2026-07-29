import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { PaymentMethod, User } from "../helpers/models.js";

describe("query narrowing", () => {
  test("criteria equality narrows literal-union columns", async () => {
    const record = await PaymentMethod.where({ kind: "card" }).first();
    expectTypeOf(record!.kind).toEqualTypeOf<"card">();
    // downstream code needs no re-check; other columns unaffected
    expectTypeOf(record!.status).toEqualTypeOf<"ok" | "expired">();
  });

  test("criteria `in` with literals narrows to the union of elements", async () => {
    const record = await PaymentMethod.where({
      kind: ["card"],
      status: ["ok", "expired"],
    }).first();
    expectTypeOf(record!.kind).toEqualTypeOf<"card">();
    expectTypeOf(record!.status).toEqualTypeOf<"ok" | "expired">();
  });

  test("plain string/number columns never narrow (the soundness line)", async () => {
    const record = await User.where({ email: "a@b.c" }).first();
    expectTypeOf(record!.email).toEqualTypeOf<string>();
    const byId = await PaymentMethod.where({ id: 1 }).first();
    expectTypeOf(byId!.id).toEqualTypeOf<
      number & Brand.Brand<"PaymentMethod.id">
    >();
  });

  test("narrowings compose by intersection across chained wheres", async () => {
    const record = await PaymentMethod.where({ kind: "card" })
      .where({ status: "ok" })
      .first();
    expectTypeOf(record!.kind).toEqualTypeOf<"card">();
    expectTypeOf(record!.status).toEqualTypeOf<"ok">();
  });

  test("the expression builder never narrows; or-branches contribute nothing", async () => {
    const viaBuilder = await PaymentMethod.where((pm) => pm.kind.eq("card")).first();
    expectTypeOf(viaBuilder!.kind).toEqualTypeOf<"card" | "bank">();
    const viaOr = await PaymentMethod.where((pm) =>
      Model.or(pm.kind.eq("card"), pm.status.eq("ok")),
    ).first();
    expectTypeOf(viaOr!.kind).toEqualTypeOf<"card" | "bank">();
  });

  test("narrow() is the explicit, subtype-checked escape hatch", async () => {
    const record = await PaymentMethod.relation()
      .where((pm) => pm.kind.eq("bank"))
      .narrow<{ kind: "bank" }>()
      .first();
    expectTypeOf(record!.kind).toEqualTypeOf<"bank">();
    // @ts-expect-error — not a subtype of the column
    void PaymentMethod.relation().narrow<{ kind: "cash" }>();
    // @ts-expect-error — unknown column
    void PaymentMethod.relation().narrow<{ nope: 1 }>();
  });

  test("scopes are opaque by default; narrows opts in", async () => {
    // plain scope: internal wheres never leak
    const plain = await PaymentMethod.cards().first();
    expectTypeOf(plain!.kind).toEqualTypeOf<"card" | "bank">();
    // narrows: true — pass-through of the body's inference
    const passThrough = await User.admins().first();
    expectTypeOf(passThrough!.role).toEqualTypeOf<"admin">();
    // declared narrows — the explicit contract
    const declared = await PaymentMethod.ok().first();
    expectTypeOf(declared!.status).toEqualTypeOf<"ok">();
    // and they compose with criteria narrowing on the relation
    const both = await PaymentMethod.ok().where({ kind: "card" }).first();
    expectTypeOf(both!.status).toEqualTypeOf<"ok">();
    expectTypeOf(both!.kind).toEqualTypeOf<"card">();
  });

  test("a declared narrows the body does not imply errors at the definition", () => {
    void Model.define("Bad", "bads", {
      kind: Column.Literal("a", "b"),
    }).scope({
      // @ts-expect-error — body implies { kind: "a" }, not { kind: "b" }
      broken: Model.scope((q) => q.where({ kind: "a" }), {
        narrows: { kind: "b" },
      }),
    });
    // narrowing MORE than declared is fine
    void Model.define("Ok", "oks", {
      kind: Column.Literal("a", "b"),
      status: Column.Literal("x", "y"),
    }).scope({
      fine: Model.scope((q) => q.where({ kind: "a", status: "x" }), {
        narrows: { kind: "a" },
      }),
    });
  });

  test("functions can demand pre-filtered records", async () => {
    const wantsCards = (
      record: Model.RecordType<PaymentMethod> & { kind: "card" },
    ) => record;
    wantsCards((await PaymentMethod.where({ kind: "card" }).first())!);
    // @ts-expect-error — unfiltered records rejected
    wantsCards((await PaymentMethod.relation().first())!);
  });

  test("write paths ignore N", async () => {
    // the filter constrains reads, not writes
    await PaymentMethod.where({ kind: "card" }).updateAll({ kind: "bank" });
  });

  test("narrowing survives findBy", async () => {
    const record = await PaymentMethod.findBy({ kind: "bank" });
    expectTypeOf(record!.kind).toEqualTypeOf<"bank">();
  });
});
