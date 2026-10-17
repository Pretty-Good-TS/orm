import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import Orm from "../../src/Orm.js";
import {
  Charge,
  Organization,
  PaymentMethod,
  Profile,
  User,
} from "../helpers/models.js";

describe("typed aggregate preloads", () => {
  test("count(): the bare value when preloaded, lazy when not", async () => {
    const served = await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
    }).first();
    expectTypeOf(served!.paymentMethods.count()).toEqualTypeOf<number>();
    // Awaiting is the same expression as the lazy path.
    expectTypeOf(await served!.paymentMethods.count()).toEqualTypeOf<number>();

    const bare = await User.relation().first();
    expectTypeOf(bare!.paymentMethods.count()).toEqualTypeOf<
      number | Orm.EffectPromise<number, Orm.ReadError, never>
    >();
    // @ts-expect-error — not preloaded: a lazy count is the dual, not a number
    const n: number = bare!.paymentMethods.count();
    void n;
  });

  test("picked verbs serve by column identity (the refName phantom)", async () => {
    const user = await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
        p.sum((pm) => pm.chargesCount),
      ),
    }).first();
    expectTypeOf(
      user!.paymentMethods.sum((pm) => pm.chargesCount),
    ).toEqualTypeOf<number | null>();
    // A DIFFERENT numeric column falls through to the lazy signature.
    expectTypeOf(user!.paymentMethods.sum((pm) => pm.id)).toEqualTypeOf<
      number | null | Orm.EffectPromise<number | null, Orm.ReadError, never>
    >();
    // Other verbs over the same column are their own demands — lazy.
    expectTypeOf(user!.paymentMethods.avg((pm) => pm.chargesCount)).toEqualTypeOf<
      number | null | Orm.EffectPromise<number | null, Orm.ReadError, never>
    >();
  });

  test("min/max serve values from the column's own domain", async () => {
    const user = await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
        p.min((pm) => pm.kind),
      ),
    }).first();
    expectTypeOf(user!.paymentMethods.min((pm) => pm.kind)).toEqualTypeOf<
      "card" | "bank" | null
    >();
    expectTypeOf(user!.paymentMethods.max((pm) => pm.kind)).toEqualTypeOf<
      "card" | "bank" | null | Orm.EffectPromise<"card" | "bank" | null, Orm.ReadError, never>
    >();
  });

  test("the builder chain is the serving identity", async () => {
    const user = await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
        p.byKind("bank").count(),
      ),
    }).first();
    expectTypeOf(user!.paymentMethods.byKind("bank").count()).toEqualTypeOf<
      number
    >();
    // The unscoped demand, different args, and dynamic args all stay lazy.
    expectTypeOf(user!.paymentMethods.count()).toEqualTypeOf<number | Orm.EffectPromise<number, Orm.ReadError, never>>();
    expectTypeOf(user!.paymentMethods.byKind("card").count()).toEqualTypeOf<
      number | Orm.EffectPromise<number, Orm.ReadError, never>
    >();
    const kind = Math.random() > 0.5 ? ("card" as const) : ("bank" as const);
    expectTypeOf(user!.paymentMethods.byKind(kind).count()).toEqualTypeOf<
      number | Orm.EffectPromise<number, Orm.ReadError, never>
    >();
  });

  test("one builder can return several demands", async () => {
    const user = await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => [
        p.count(),
        p.cards().sum((pm) => pm.chargesCount),
      ]),
    }).first();
    expectTypeOf(user!.paymentMethods.count()).toEqualTypeOf<
      number
    >();
    expectTypeOf(
      user!.paymentMethods.cards().sum((pm) => pm.chargesCount),
    ).toEqualTypeOf<number | null>();
    // The two demands stay distinct: the scoped sum's chain does not serve
    // the unscoped sum, nor the scoped count.
    expectTypeOf(user!.paymentMethods.sum((pm) => pm.chargesCount)).toEqualTypeOf<
      number | null | Orm.EffectPromise<number | null, Orm.ReadError, never>
    >();
    expectTypeOf(user!.paymentMethods.cards().count()).toEqualTypeOf<
      number | Orm.EffectPromise<number, Orm.ReadError, never>
    >();
  });

  test("a loaded record branch serves every aggregate on its chain", async () => {
    const user = await User.includes({ paymentMethods: {} }).first();
    expectTypeOf(user!.paymentMethods.count()).toEqualTypeOf<
      number
    >();
    expectTypeOf(user!.paymentMethods.sum((pm) => pm.id)).toEqualTypeOf<
      number | null
    >();
    expectTypeOf(user!.paymentMethods.max((pm) => pm.kind)).toEqualTypeOf<
      "card" | "bank" | null
    >();
    // Chained subsets too: the full set matcher-filters, then folds.
    expectTypeOf(user!.paymentMethods.cards().count()).toEqualTypeOf<
      number
    >();
  });

  test("an ARRAY value types as the merge of its demands", async () => {
    const user = await User.includes({
      paymentMethods: [
        Model.scoped(PaymentMethod.scopes.cards, {}),
        Preload.aggregate(PaymentMethod, (p) => p.byKind("bank").count()),
      ],
    }).first();
    // The scoped record branch: rows on its own chain, lazy elsewhere.
    expectTypeOf(user!.paymentMethods.cards()[0]!.kind).toEqualTypeOf<
      Column.Branded<"card" | "bank", "text">
    >();
    // The differently-scoped aggregate demand.
    expectTypeOf(user!.paymentMethods.byKind("bank").count()).toEqualTypeOf<
      number
    >();
    // The record branch folds aggregates on ITS chain.
    expectTypeOf(user!.paymentMethods.cards().count()).toEqualTypeOf<
      number
    >();
    // Nothing widened: the whole set stays lazy.
    expectTypeOf(user!.paymentMethods.count()).toEqualTypeOf<number | Orm.EffectPromise<number, Orm.ReadError, never>>();
  });

  test("through associations take demands like any plural member", async () => {
    const user = await User.includes({
      organizations: Preload.aggregate(Organization, (o) => o.count()),
    }).first();
    expectTypeOf(user!.organizations.count()).toEqualTypeOf<
      number
    >();
  });

  test("demands are refused on singular members and foreign models", () => {
    void User.includes({
      // @ts-expect-error — profile is singular: nothing to aggregate
      profile: Preload.aggregate(Profile, (p) => p.count()),
    });
    void User.includes({
      // @ts-expect-error — the demand is anchored to Charge, not PaymentMethod
      paymentMethods: Preload.aggregate(Charge, (c) => c.sum((x) => x.amount)),
    });
  });

  test("the builder refuses non-demands and bad picks", () => {
    // @ts-expect-error — a chain without a verb demands nothing
    void Preload.aggregate(PaymentMethod, (p) => p.cards());
    // @ts-expect-error — kind is a string column; sum is numeric
    void Preload.aggregate(PaymentMethod, (p) => p.sum((pm) => pm.kind));
    // @ts-expect-error — no such scope on PaymentMethod
    void Preload.aggregate(PaymentMethod, (p) => p.recent().count());
  });

  test("specs carry aggregate demands; loadedness satisfies them", async () => {
    const spec = Preload.spec(User, {
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
    });
    const readCount = Preload.fn(
      spec,
      (user) => user.paymentMethods.count(),
    );
    const exact = await User.includes(spec).first();
    void readCount(exact!);
    // A full record load serves the count demand through the fold.
    const full = await User.includes({ paymentMethods: {} }).first();
    void readCount(full!);
    const bare = await User.relation().first();
    // @ts-expect-error — nothing loaded serves the demand
    void readCount(bare!);
  });

  // A SCOPED demand's verbs sit behind the scope-CALL signature, so the verb
  // signatures alone cannot decide record-level subsumption (relating two
  // handles leaves the chain abstract). These pin the aggregate serves-
  // phantom that decides it instead — every arm of ChainServed, both ways.
  test("a SCOPED demand is enforced at the record level", async () => {
    const spec = Preload.spec(User, {
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.cards().count()),
    });
    const readCards = Preload.fn(
      spec,
      (user) => user.paymentMethods.cards().count(),
    );

    const exact = (await User.includes(spec).first())!;
    // A full record load folds it; so does the exact scoped branch.
    const full = (await User.includes({ paymentMethods: {} }).first())!;
    const cardsBranch = (await User.includes({
      paymentMethods: Model.scoped(PaymentMethod.scopes.cards, {}),
    }).first())!;
    void readCards(exact);
    void readCards(full);
    void readCards(cardsBranch);

    const bare = (await User.relation().first())!;
    const unscoped = (await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
    }).first())!;
    const otherScope = (await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.ok().count()),
    }).first())!;
    const okBranch = (await User.includes({
      paymentMethods: Model.scoped(PaymentMethod.scopes.ok, {}),
    }).first())!;
    // @ts-expect-error — nothing loaded
    void readCards(bare);
    // @ts-expect-error — the UNSCOPED demand is a different row set
    void readCards(unscoped);
    // @ts-expect-error — a differently-scoped demand
    void readCards(otherScope);
    // @ts-expect-error — a narrower record branch does not serve a cards chain
    void readCards(okBranch);
  });

  test("scoped demands keep their args, verb and column identity", async () => {
    const readBank = Preload.fn(
      Preload.spec(User, {
        paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
          p.byKind("bank").count(),
        ),
      }),
      (user) => user.paymentMethods.byKind("bank").count(),
    );
    const otherArg = (await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
        p.byKind("card").count(),
      ),
    }).first())!;
    // @ts-expect-error — the demand loaded the other arg
    void readBank(otherArg);

    const readSum = Preload.fn(
      Preload.spec(User, {
        paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
          p.cards().sum((pm) => pm.chargesCount),
        ),
      }),
      (user) => user.paymentMethods.cards().sum((pm) => pm.chargesCount),
    );
    const otherVerb = (await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
        p.cards().avg((pm) => pm.chargesCount),
      ),
    }).first())!;
    const otherColumn = (await User.includes({
      paymentMethods: Preload.aggregate(PaymentMethod, (p) =>
        p.cards().sum((pm) => pm.id),
      ),
    }).first())!;
    // @ts-expect-error — same chain and column, different verb
    void readSum(otherVerb);
    // @ts-expect-error — same chain and verb, different column
    void readSum(otherColumn);
  });

  test("a NESTED demand is enforced through its parent branch", async () => {
    const memberSpec = Preload.spec(User, {
      paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.cards().count()),
    });
    const readMember = Preload.fn(
      memberSpec,
      (user) => user.paymentMethods.cards().count(),
    );

    // The caller folds the callee's demand in by reference.
    const org = (await Organization.includes({ members: memberSpec }).first())!;
    void org.members.map(readMember);

    const shallow = (await Organization.includes({ members: {} }).first())!;
    // @ts-expect-error — the parent branch loaded records, not the demand
    void shallow.members.map(readMember);
    // @ts-expect-error — same, at the element
    void readMember(shallow.members[0]!);
  });

  test("merged specs stay valid includes() arguments", async () => {
    const spec = Preload.spec(
      User,
      { paymentMethods: {} },
      {
        paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()),
      },
    );
    const user = await User.includes(spec).first();
    expectTypeOf(user!.paymentMethods[0]!.id).toEqualTypeOf<
      Column.Branded<number, "int32"> & Brand.Brand<"PaymentMethod.id">
    >();
    expectTypeOf(user!.paymentMethods.count()).toEqualTypeOf<
      number
    >();
  });
});
