import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import Column from "../../src/model/Column.js";
import Derivation from "../../src/model/Derivation.js";
import { Charge, PaymentMethod, User } from "../helpers/models.js";

// Projection types (projection.md): `select` returns plain typed rows — the
// return type IS the world switch. Entry types narrow by the chain's `N` at
// the result seam exactly as records do, are FINAL at the switch (bare
// `where` never narrows and the projected builder has no scope methods),
// and `(m: any) =>` pick bodies degrade benignly. The projected builder
// lacks every record verb; `distinct` exists only there.

describe("projected row types", () => {
  test("the row mirrors the pick: caller keys, entry value types", () => {
    const rows = PaymentMethod.select((pm) => ({
      k: pm.kind,
      n: pm.charges.count(),
    })).all();
    expectTypeOf(rows).toEqualTypeOf<
      Promise<{ readonly k: "card" | "bank"; readonly n: number }[]>
    >();
  });

  test("scalar entries carry SQL's empty-set nullability", () => {
    const rows = PaymentMethod.select((pm) => ({
      total: pm.charges.sum((c) => c.amount),
      top: pm.charges.max((c) => c.amount),
    })).all();
    expectTypeOf(rows).toEqualTypeOf<
      Promise<{ readonly total: number | null; readonly top: number | null }[]>
    >();
  });

  test("singular-path columns are always nullable (a gap on any hop)", () => {
    const rows = Charge.select((c) => ({
      email: c.paymentMethod.user.email,
    })).all();
    expectTypeOf(rows).toEqualTypeOf<
      Promise<{ readonly email: string | null }[]>
    >();
  });

  test("chaining where/order/limit/distinct keeps the row type", () => {
    const rows = PaymentMethod.select((pm) => ({ k: pm.kind }))
      .where({ status: "ok" })
      .order((pm) => pm.chargesCount, "desc")
      .limit(5)
      .distinct()
      .all();
    expectTypeOf(rows).toEqualTypeOf<
      Promise<{ readonly k: "card" | "bank" }[]>
    >();
  });
});

describe("entry narrowing", () => {
  test("tagged scopes narrow entries through N, like records", () => {
    const viaScope = PaymentMethod.ok().select((pm) => ({
      s: pm.status,
      k: pm.kind,
    })).all();
    expectTypeOf(viaScope).toEqualTypeOf<
      Promise<{ readonly s: "ok"; readonly k: "card" | "bank" }[]>
    >();
    const viaCriteria = User.where({ role: "admin" })
      .select((u) => ({ r: u.role }))
      .all();
    expectTypeOf(viaCriteria).toEqualTypeOf<
      Promise<{ readonly r: "admin" }[]>
    >();
  });

  test("untagged scopes keep the declared union — N's reach, as on records", () => {
    const rows = PaymentMethod.cards().select((pm) => ({ k: pm.kind })).all();
    expectTypeOf(rows).toEqualTypeOf<
      Promise<{ readonly k: "card" | "bank" }[]>
    >();
  });

  test("pluck narrows its single ref identically", () => {
    expectTypeOf(PaymentMethod.ok().pluck((pm) => pm.status)).toEqualTypeOf<
      Promise<"ok"[]>
    >();
    expectTypeOf(PaymentMethod.pluck((pm) => pm.kind)).toEqualTypeOf<
      Promise<("card" | "bank")[]>
    >();
    expectTypeOf(User.pluck((u) => u.paymentMethods.count())).toEqualTypeOf<
      Promise<number[]>
    >();
    expectTypeOf(User.pluck((u) => u.profile.bio)).toEqualTypeOf<
      Promise<(string | null)[]>
    >();
    expectTypeOf(User.ids()).toEqualTypeOf<
      Promise<(number & Brand.Brand<"User.id">)[]>
    >();
  });

  test("(m: any) => pick bodies degrade benignly — wide entries, no error", async () => {
    const rows = await User.select((m: any) => ({ x: m.anything })).all();
    const values = await User.pluck((m: any) => m.anything);
    void rows;
    void values;
  });
});

describe("the projected-world negative space", () => {
  test("record verbs and scope methods are absent from the projected builder", () => {
    const projected = PaymentMethod.select((pm) => ({ k: pm.kind }));
    expectTypeOf(projected).not.toHaveProperty("find");
    expectTypeOf(projected).not.toHaveProperty("findBy");
    expectTypeOf(projected).not.toHaveProperty("includes");
    expectTypeOf(projected).not.toHaveProperty("first");
    expectTypeOf(projected).not.toHaveProperty("last");
    expectTypeOf(projected).not.toHaveProperty("count");
    expectTypeOf(projected).not.toHaveProperty("updateAll");
    expectTypeOf(projected).not.toHaveProperty("deleteAll");
    expectTypeOf(projected).not.toHaveProperty("select");
    expectTypeOf(projected).not.toHaveProperty("pluck");
    // no scope methods: entry types are FINAL at the world switch
    expectTypeOf(projected).not.toHaveProperty("cards");
    expectTypeOf(projected).not.toHaveProperty("ok");
  });

  test("distinct is absent from the record world — nothing multiplies rows there", () => {
    expectTypeOf(PaymentMethod.relation()).not.toHaveProperty("distinct");
    expectTypeOf(PaymentMethod.cards()).not.toHaveProperty("distinct");
  });

  test("a plural association exposes aggregates only — no columns to pick", () => {
    void User.select((u) => ({
      // @ts-expect-error — which payment method's kind? aggregates only
      v: u.paymentMethods.kind,
    }));
  });

  test("entries must be refs — plain values are refused at the pick", () => {
    // @ts-expect-error — 42 is not a column ref or association scalar
    void User.select((u) => ({ v: 42 }));
    // @ts-expect-error — a whole association member is not a projection entry
    void User.select((u) => ({ v: u.profile }));
  });
});

describe("derived projection entries", () => {
  const twice = Derivation.define("test.twice", [Column.Int32, Column.Int64.number])<{
    by: number;
  }>((value, { by }) => value * by).output(Column.Int64.number);

  test("a derived entry's value is its output type, nullable, whatever its root", () => {
    const rows = Charge.select((c) => ({ twice: twice(c.amount, { by: 2 }) })).all();
    expectTypeOf(rows).toEqualTypeOf<Promise<{ readonly twice: number | null }[]>>();
    const over = PaymentMethod.select((pm) => ({
      over: twice(pm.charges.count(), { by: 10 }),
    })).all();
    expectTypeOf(over).toEqualTypeOf<Promise<{ readonly over: number | null }[]>>();
    expectTypeOf(Charge.pluck((c) => twice(c.amount, { by: 2 }))).toEqualTypeOf<
      Promise<(number | null)[]>
    >();
  });
});
