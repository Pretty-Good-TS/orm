import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import { Charge, PaymentMethod, User } from "../helpers/models.js";

// Annotation types (annotations.md): an intersection member on the record,
// typed by the pick through projection's entry types; last wins across
// specs; a key colliding with a record member is a refused ARGUMENT on
// `includes` (probed 2026-10-14).

describe("members", () => {
  test("the member mirrors the pick's entry types", async () => {
    const pm = await PaymentMethod.includes(
      Preload.annotate(PaymentMethod, (pm) => ({
        n: pm.charges.count(),
        total: pm.charges.sum((c) => c.amount),
        email: pm.user.email,
      })),
    ).first();
    expectTypeOf(pm!.n).toEqualTypeOf<number>();
    expectTypeOf(pm!.total).toEqualTypeOf<number | null>();
    expectTypeOf(pm!.email).toEqualTypeOf<string | null>();
    // columns keep their own (brand-carrying) types beside the members
    const bare = await PaymentMethod.relation().first();
    expectTypeOf(pm!.kind).toEqualTypeOf(bare!.kind);
  });

  test("a bare record has no annotation members", async () => {
    const pm = await PaymentMethod.relation().first();
    // @ts-expect-error not annotated
    void pm!.n;
  });

  test("nested specs annotate the included records", async () => {
    const user = await User.includes({
      paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
    }).first();
    expectTypeOf(user!.paymentMethods[0]!.n).toEqualTypeOf<number>();
  });

  test("a spec composed beside a child tree under one key", async () => {
    const user = await User.includes({
      paymentMethods: [
        { charges: {} },
        Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
      ],
    }).first();
    expectTypeOf(user!.paymentMethods[0]!.n).toEqualTypeOf<number>();
    // the child tree beside the spec is loaded: a sync array of records
    const plain = await User.includes({ paymentMethods: { charges: {} } }).first();
    type Amount = (typeof plain extends infer P ? NonNullable<P> : never)["paymentMethods"][number]["charges"][number]["amount"];
    expectTypeOf(user!.paymentMethods[0]!.charges[0]!.amount).toEqualTypeOf<Amount>();
    expectTypeOf(user!.paymentMethods[0]!.charges.length).toEqualTypeOf<number>();
  });
});

describe("conflicts", () => {
  test("a column, association, or record-surface key is refused at the argument", () => {
    // @ts-expect-error column
    PaymentMethod.includes(Preload.annotate(PaymentMethod, (pm) => ({ kind: pm.charges.count() })));
    // @ts-expect-error association
    PaymentMethod.includes(Preload.annotate(PaymentMethod, (pm) => ({ charges: pm.charges.count() })));
    // @ts-expect-error record surface
    PaymentMethod.includes(Preload.annotate(PaymentMethod, (pm) => ({ toJSON: pm.charges.count() })));
  });

  test("nested collisions are refused with the path", () => {
    // @ts-expect-error column of the TARGET model
    User.includes({ paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ status: pm.charges.count() })) });
    // @ts-expect-error two levels down
    User.includes({ paymentMethods: { charges: Preload.annotate(Charge, (c) => ({ amount: c.paymentMethod.kind })) } });
    // @ts-expect-error inside an array branch value
    User.includes({ paymentMethods: [{ charges: {} }, Preload.annotate(PaymentMethod, (pm) => ({ status: pm.charges.count() }))] });
    // a ROOT member name is fine on the target
    User.includes({ paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ email: pm.user.email })) });
  });

  test("last wins across chained calls: the type of the last definition", async () => {
    const pm = await PaymentMethod.includes(
      Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count(), m: pm.user.email })),
    )
      .includes(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.sum((c) => c.amount) })))
      .first();
    expectTypeOf(pm!.n).toEqualTypeOf<number | null>();
    expectTypeOf(pm!.m).toEqualTypeOf<string | null>();
  });

  test("an any pick degrades without refusal", () => {
    PaymentMethod.includes(Preload.annotate(PaymentMethod, (pm: any) => ({ kind: pm.charges.count() })));
  });
});

describe("the include door", () => {
  test("the array overload folds left to right", async () => {
    const a = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count(), k: pm.kind }));
    const b = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.user.email }));
    const pm = await PaymentMethod.includes([{ charges: {} }, a, b]).first();
    expectTypeOf(pm!.n).toEqualTypeOf<string | null>();
    // a column entry types as projection types it (the column's own type)
    expectTypeOf(pm!.k).toMatchTypeOf<"card" | "bank">();
    expectTypeOf(pm!.charges.length).toEqualTypeOf<number>();
  });

  test("a collision is refused in any array element", () => {
    // @ts-expect-error column (second element)
    PaymentMethod.includes([{ charges: {} }, Preload.annotate(PaymentMethod, (pm) => ({ kind: pm.charges.count() }))]);
  });

  test("no variadic form", () => {
    // @ts-expect-error one tree or one array, never two arguments
    PaymentMethod.includes({ charges: {} }, { user: {} });
  });

  test("the static and record doors take the array form", async () => {
    const pm = await PaymentMethod.includes([{ charges: {} }, { user: {} }]).first();
    expectTypeOf(pm!.user).not.toBeNever();
    const more = await pm!.include([Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }))]);
    expectTypeOf(more.n).toEqualTypeOf<number>();
  });
});

describe("the annotate verb", () => {
  test("types like the spec and chains", async () => {
    const pm = await PaymentMethod.cards()
      .annotate((pm) => ({ n: pm.charges.count() }))
      .annotate((pm) => ({ n: pm.user.email }), { enumerable: false })
      .first();
    expectTypeOf(pm!.n).toEqualTypeOf<string | null>();
    // @ts-expect-error column
    PaymentMethod.annotate((pm) => ({ status: pm.charges.count() }));
    // @ts-expect-error association, on the relation form
    PaymentMethod.relation().annotate((pm) => ({ charges: pm.charges.count() }));
  });
});

describe("serialization", () => {
  test("toJSON carries annotation members through Value", async () => {
    const pm = await PaymentMethod.includes(
      Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count(), owner: pm.user.email })),
    ).first();
    expectTypeOf(pm!.toJSON().n).toEqualTypeOf<number>();
    expectTypeOf(pm!.toJSON().owner).toEqualTypeOf<string | null>();
    const user = await User.includes({
      paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
    }).first();
    expectTypeOf(user!.toJSON().paymentMethods[0]!.n).toEqualTypeOf<number>();
  });
});

describe("Preload.spec carries the same walk and refusals", () => {
  test("collisions inside a spec, root and nested, and the array form inside a spec", async () => {
    // @ts-expect-error column, at the spec's root
    Preload.spec(User, Preload.annotate(User, (u) => ({ email: u.email })));
    // @ts-expect-error column of the target, nested
    Preload.spec(User, { paymentMethods: Preload.annotate(PaymentMethod, (pm) => ({ status: pm.kind })) });
    const a = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }));
    const spec = Preload.spec(User, { paymentMethods: [{ charges: {} }, a] }, { profile: {} });
    const user = (await User.includes(spec).first())!;
    expectTypeOf(user.paymentMethods[0]!.n).toEqualTypeOf<number>();
    expectTypeOf(user.paymentMethods[0]!.charges.length).toEqualTypeOf<number>();
  });

  test("a spec built for another model is refused at every door, by its model phantom", () => {
    const methodSpec = Preload.spec(PaymentMethod, { charges: {} });
    // @ts-expect-error into a User spec
    Preload.spec(User, { profile: {} }, methodSpec);
    // @ts-expect-error into the single-tree door
    User.includes(methodSpec);
    // @ts-expect-error into the array door
    User.includes([{ profile: {} }, methodSpec]);
    const own = Preload.spec(User, { profile: {} });
    Preload.spec(User, { paymentMethods: {} }, own);
    User.includes(own);
    User.includes([own, { paymentMethods: {} }]);
  });
});

describe("Model.scoped carries the walk for its own children", () => {
  test("a collision inside scoped children is refused; the array form inside them is accepted", () => {
    // @ts-expect-error column of the nested target
    User.includes({ paymentMethods: Model.scoped(PaymentMethod.scopes.cards, { charges: Preload.annotate(Charge, (c) => ({ amount: c.id })) }) });
    User.includes({ paymentMethods: Model.scoped(PaymentMethod.scopes.cards, { charges: Preload.annotate(Charge, (c) => ({ doubled: c.id })) }) });
    User.includes({
      paymentMethods: Model.scoped(PaymentMethod.scopes.cards, {
        charges: [{ paymentMethod: {} }, Preload.annotate(Charge, (c) => ({ x: c.id }))],
      }),
    });
  });
});

describe("Preload.Resolved and Preload.fn with an annotation spec", () => {
  test("the resolved record and the fn argument carry the members", async () => {
    const spec = Preload.spec(
      PaymentMethod,
      Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
      { charges: {} },
    );
    type R = Preload.Resolved<typeof spec>;
    expectTypeOf<R["n"]>().toEqualTypeOf<number>();
    expectTypeOf<R["charges"]["length"]>().toEqualTypeOf<number>();
    const describe_ = Preload.fn(spec, (pm) => `${pm.n}/${pm.charges.length}`);
    const pm = (await PaymentMethod.includes(spec).first())!;
    expectTypeOf(describe_(pm)).toEqualTypeOf<string>();
    const bare = (await PaymentMethod.relation().first())!;
    // @ts-expect-error a bare record does not serve the spec
    describe_(bare);
  });
});
