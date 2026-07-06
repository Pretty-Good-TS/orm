import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import { PaymentMethod, User } from "../helpers/models.js";

// The recommended pattern: each function exports its preload spec; callers
// compose specs by reference — never by knowing their contents — and derive
// their demand type from the composed spec alone.
const cardSpec = Model.Preload.spec(User, { profile: {} });
const card = (user: Model.Preload.Resolved<typeof cardSpec>) => user.profile?.bio;

const pageSpec = Model.Preload.spec(
  User,
  { paymentMethods: { charges: {} } },
  cardSpec,
);
const page = (user: Model.Preload.Resolved<typeof pageSpec>) => ({
  bio: card(user), // pageSpec ⊇ cardSpec, so this typechecks
  amounts: user.paymentMethods.flatMap((m) => m.charges.map((c) => c.amount)),
});

describe("composable preload specs", () => {
  test("a loaded record satisfies the composed demand and every component", async () => {
    const user = (await User.includes(pageSpec).first())!;
    void page(user);
    void card(user);
    expectTypeOf(user.profile?.bio).toEqualTypeOf<string | null | undefined>();
  });

  test("component loads do not satisfy the composed demand", async () => {
    const cardOnly = (await User.includes(cardSpec).first())!;
    void card(cardOnly);
    // @ts-expect-error — cardSpec loads no paymentMethods
    void page(cardOnly);
    const bare = (await User.first())!;
    // @ts-expect-error — nothing loaded
    void card(bare);
  });

  test("merging is deep: same association, different children", async () => {
    const a = Model.Preload.spec(User, { paymentMethods: { charges: {} } });
    const b = Model.Preload.spec(User, { paymentMethods: { user: {} } });
    const both = Model.Preload.spec(User, a, b);
    const user = (await User.includes(both).first())!;
    // both children came along on the one branch
    void user.paymentMethods[0]!.charges[0];
    void user.paymentMethods[0]!.user.email;
  });

  test("specs validate against the model, keys and scopes", () => {
    // @ts-expect-error — unknown association
    void Model.Preload.spec(User, { nope: {} });
    const methodSpec = Model.Preload.spec(PaymentMethod, { charges: {} });
    // @ts-expect-error — a PaymentMethod spec cannot fold into a User spec
    void Model.Preload.spec(User, { profile: {} }, methodSpec);
    // @ts-expect-error — scope expressions are model-checked
    void Model.Preload.spec(User, { paymentMethods: User.scopes.admins });
  });

  test("two scoped entries for one association OR together", async () => {
    const cards = Model.Preload.spec(User, {
      paymentMethods: PaymentMethod.scopes.cards,
    });
    const ok = Model.Preload.spec(User, {
      paymentMethods: PaymentMethod.scopes.ok,
    });
    const both = Model.Preload.spec(User, cards, ok);
    const user = (await User.includes(both).first())!;
    // the union loads once and serves BOTH components synchronously
    void user.paymentMethods.cards()[0];
    void user.paymentMethods.ok()[0];
    // …and satisfies both component demands
    const wantsCards = (u: Model.Preload.Resolved<typeof cards>) => u;
    const wantsOk = (u: Model.Preload.Resolved<typeof ok>) => u;
    wantsCards(user);
    wantsOk(user);
    // the bare member is still a LARGER set than the union — stays lazy
    // @ts-expect-error — full set never loaded
    void user.paymentMethods[0];
    // widening with the full set is fine (plain wins, children fold)
    void Model.Preload.spec(User, cards, { paymentMethods: {} });
  });

  test("diamond composition dedupes: the same spec folded in twice", async () => {
    const cards = Model.Preload.spec(User, {
      paymentMethods: PaymentMethod.scopes.cards,
    });
    const viaA = Model.Preload.spec(User, { profile: {} }, cards);
    const viaB = Model.Preload.spec(User, cards);
    const merged = Model.Preload.spec(User, viaA, viaB);
    const user = (await User.includes(merged).first())!;
    void user.paymentMethods.cards()[0];
    const wantsCards = (u: Model.Preload.Resolved<typeof cards>) => u;
    wantsCards(user);
  });

  test("spec is properly variadic — five specs, one merge", async () => {
    const merged = Model.Preload.spec(
      User,
      { profile: {} },
      { paymentMethods: { charges: {} } },
      { paymentMethods: { user: {} } },
      { notes: {} },
      { pinnedNote: {} },
    );
    const user = (await User.includes(merged).first())!;
    void user.profile?.bio;
    void user.paymentMethods[0]!.charges[0];
    void user.paymentMethods[0]!.user.email;
    void user.notes[0];
    void user.pinnedNote?.body;
  });

  test("scoped specs stay demandable and composable", async () => {
    const spec = Model.Preload.spec(User, {
      paymentMethods: Model.scoped(PaymentMethod.scopes.cards, { charges: {} }),
    });
    const wants = (user: Model.Preload.Resolved<typeof spec>) =>
      user.paymentMethods.cards()[0]?.charges[0];
    const user = (await User.includes(spec).first())!;
    void wants(user);
  });

  test("dynamic scope args still poison the demand", () => {
    const kind: "card" | "bank" = Math.random() > 0.5 ? "card" : "bank";
    const spec = Model.Preload.spec(User, {
      paymentMethods: PaymentMethod.scopes.byKind(kind),
    });
    const bogus = null! as Model.Preload.Resolved<typeof spec>;
    // @ts-expect-error — the demand resolves to an explanatory error type
    void bogus.paymentMethods;
  });

  test("Preloaded misuse gets explanatory error types", () => {
    // a class with no spec
    const missing = null! as Model.Preload.Resolved<typeof User>;
    // @ts-expect-error — error object, not a record
    void missing.profile;
    // an unbranded literal in the one-arg form
    const unbranded = null! as Model.Preload.Resolved<{ profile: {} }>;
    // @ts-expect-error — error object, not a record
    void unbranded.profile;
    // the two-arg form still works with hand-written trees
    const manual = null! as Model.Preload.Resolved<typeof User, { profile: {} }>;
    void manual.profile;
  });
});
