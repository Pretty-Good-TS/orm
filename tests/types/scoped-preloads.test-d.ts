import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import { PaymentMethod, Profile, User } from "../helpers/models.js";

// One spec constant, shared by the query and the serializer demand.
const withMethods = {
  paymentMethods: Model.scoped(
    Model.or(PaymentMethod.scopes.cards, PaymentMethod.scopes.byKind("bank")),
    { charges: {} },
  ),
};

describe("scoped preloads (subset semantics)", () => {
  test("a scoped preload marks the subset loaded, never the bare association", async () => {
    const user = (await User.includes(withMethods).first())!;
    // component access paths of the or-expression are served, synchronously
    const cards = user.paymentMethods.cards();
    expectTypeOf(cards[0]!.kind).toEqualTypeOf<"card" | "bank">();
    const banks = user.paymentMethods.byKind("bank");
    void banks[0];
    // children came along on served paths
    expectTypeOf(cards[0]!.charges[0]!.amount).toEqualTypeOf<number>();
    // the bare member stays lazy
    expectTypeOf(await user.paymentMethods).toEqualTypeOf<
      Model.RecordType<PaymentMethod>[]
    >();
    // @ts-expect-error — full set never loaded: no synchronous access
    void user.paymentMethods[0];
    // a chain the branch doesn't serve stays lazy
    const busy = user.paymentMethods.busy();
    // @ts-expect-error — not served: no synchronous indexing
    void busy[0];
    expectTypeOf(await busy).toMatchTypeOf<{ id: number }[]>();
  });

  test("deeper AND-chains than a matching or-branch are served", async () => {
    const user = (await User.includes(withMethods).first())!;
    const okCards = user.paymentMethods.cards().ok();
    void okCards[0];
  });

  test("and-composed branches serve only the full and-set", async () => {
    const user = (await User.includes({
      paymentMethods: Model.and(
        PaymentMethod.scopes.cards,
        PaymentMethod.scopes.ok,
      ),
    }).first())!;
    void user.paymentMethods.cards().ok()[0];
    void user.paymentMethods.ok().cards()[0];
    const prefix = user.paymentMethods.cards();
    // @ts-expect-error — a bare prefix is a LARGER set than was loaded
    void prefix[0];
  });

  test("scope args participate via literal types; non-literal args type as lazy", async () => {
    const user = (await User.includes({
      paymentMethods: PaymentMethod.scopes.byKind("card"),
    }).first())!;
    void user.paymentMethods.byKind("card")[0];
    const other = user.paymentMethods.byKind("bank");
    // @ts-expect-error — different literal args: not served
    void other[0];
    const dynamic: "card" | "bank" = Math.random() > 0.5 ? "card" : "bank";
    const nonLiteral = user.paymentMethods.byKind(dynamic);
    // @ts-expect-error — non-literal access arg types as lazy (it re-queries)
    void nonLiteral[0];
  });

  test("scoped singulars are | undefined", async () => {
    const user = (await User.includes({
      profile: Profile.scopes.withBio,
    }).first())!;
    const served = user.profile!.withBio();
    expectTypeOf(served).toMatchTypeOf<
      { bio: string | null } | undefined
    >();
    // @ts-expect-error — possibly undefined: narrow before access
    void served.bio;
    if (served) expectTypeOf(served.bio).toEqualTypeOf<string | null>();
  });

  test("demands: subset vs full set, both directions", async () => {
    const subset = (await User.includes(withMethods).first())!;
    const full = (await User.includes({ paymentMethods: {} }).first())!;
    const fullDeep = (await User.includes({
      paymentMethods: { charges: {} },
    }).first())!;
    const bare = (await User.relation().first())!;

    const wantsSubset = (user: Model.Preloaded<typeof User, typeof withMethods>) =>
      user;
    const wantsFull = (
      user: Model.Preloaded<typeof User, { paymentMethods: {} }>,
    ) => user;

    wantsSubset(subset); // exact
    // broader-loaded serves the subset (matcher-filtered) — WITH the
    // demanded branch's children loaded
    wantsSubset(fullDeep);
    // @ts-expect-error — the full set without the branch's children (the
    // spec nests { charges: {} }) cannot serve the demand
    wantsSubset(full);
    // @ts-expect-error — un-preloaded record rejected
    wantsSubset(bare);

    wantsFull(full);
    wantsFull(fullDeep); // over-loaded children are fine
    // @ts-expect-error — a subset can't satisfy a full-set demand
    wantsFull(subset);
    // @ts-expect-error — un-preloaded record rejected
    wantsFull(bare);
  });

  test("record-level demands follow the subset-match rule", async () => {
    const orLoaded = (await User.includes({
      paymentMethods: Model.or(
        PaymentMethod.scopes.cards,
        PaymentMethod.scopes.byKind("bank"),
      ),
    }).first())!;
    const componentLoaded = (await User.includes({
      paymentMethods: PaymentMethod.scopes.cards,
    }).first())!;
    const bankLoaded = (await User.includes({
      paymentMethods: PaymentMethod.scopes.byKind("bank"),
    }).first())!;
    const andLoaded = (await User.includes({
      paymentMethods: Model.and(
        PaymentMethod.scopes.cards,
        PaymentMethod.scopes.ok,
      ),
    }).first())!;

    type ComponentDemand = Model.Preloaded<
      typeof User,
      { paymentMethods: typeof PaymentMethod.scopes.cards }
    >;
    type OrDemand = Model.Preloaded<
      typeof User,
      {
        paymentMethods: Model.Or<
          [typeof PaymentMethod.scopes.cards, typeof PaymentMethod.scopes.ok]
        >;
      }
    >;
    type AndDemand = Model.Preloaded<
      typeof User,
      {
        paymentMethods: Model.And<
          [typeof PaymentMethod.scopes.cards, typeof PaymentMethod.scopes.ok]
        >;
      }
    >;

    // an or-load serves every component demand
    const c1: ComponentDemand = orLoaded;
    void c1;
    // a deeper AND-demand contains the {cards} branch — served
    const c2: AndDemand = orLoaded;
    void c2;
    const c3: AndDemand = componentLoaded;
    void c3;
    // @ts-expect-error — a component load cannot serve the or-demand (both
    // access paths must be servable)
    const r1: OrDemand = componentLoaded;
    void r1;
    // @ts-expect-error — the and-load is a SMALLER set than the bare
    // component demand
    const r2: ComponentDemand = andLoaded;
    void r2;
    // @ts-expect-error — literal args must match
    const r3: ComponentDemand = bankLoaded;
    void r3;
    // and the or-demand is served by a broader or-load
    const orPlusLoaded = (await User.includes({
      paymentMethods: Model.or(
        PaymentMethod.scopes.cards,
        PaymentMethod.scopes.ok,
        PaymentMethod.scopes.byKind("bank"),
      ),
    }).first())!;
    const c4: OrDemand = orPlusLoaded;
    void c4;
  });

  test("hand-written demands use the type twins", async () => {
    type Demand = Model.Preloaded<
      typeof User,
      {
        paymentMethods: Model.Scoped<
          Model.Or<
            [
              typeof PaymentMethod.scopes.cards,
              typeof PaymentMethod.scopes.ok,
            ]
          >,
          { charges: {} }
        >;
      }
    >;
    const user = (await User.includes({
      paymentMethods: Model.scoped(
        Model.or(PaymentMethod.scopes.cards, PaymentMethod.scopes.ok),
        { charges: {} },
      ),
    }).first())!;
    const demand: Demand = user;
    void demand.paymentMethods.cards()[0];
    // and a full-set load satisfies the hand-written demand too
    const full = (await User.includes({ paymentMethods: { charges: {} } }).first())!;
    const demand2: Demand = full;
    void demand2;
    // while a differently-scoped load does not
    const other = (await User.includes({
      paymentMethods: PaymentMethod.scopes.cards,
    }).first())!;
    // @ts-expect-error — different branch expression
    const demand3: Demand = other;
    void demand3;
  });

  test("one scoped entry per association per chain", () => {
    void User.includes({ paymentMethods: PaymentMethod.scopes.cards }).includes(
      // @ts-expect-error — second scoped include of the same key
      { paymentMethods: PaymentMethod.scopes.ok },
    );
    // a different association is fine
    void User.includes({ paymentMethods: PaymentMethod.scopes.cards }).includes(
      { profile: {} },
    );
  });

  test("scope expressions are model-checked", () => {
    // @ts-expect-error — a User scope cannot scope a PaymentMethod branch
    void User.includes({ paymentMethods: User.scopes.admins });
    // @ts-expect-error — arg type mismatch
    void User.includes({ paymentMethods: PaymentMethod.scopes.byKind("nope") });
  });
});
