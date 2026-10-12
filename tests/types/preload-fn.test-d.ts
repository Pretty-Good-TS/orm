import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import { User } from "../helpers/models.js";

// Preload.fn staples a function to the spec it demands: the record argument
// is typed by the spec, and the spec rides along as `.preloadSpec` so
// callers compose the demand by reference.
const cardSpec = Preload.spec(User, { profile: {} });
const card = Preload.fn(cardSpec, (user) => user.profile?.bio);

describe("Preload.fn", () => {
  test("the record argument is typed by the spec", async () => {
    const user = (await User.includes(cardSpec).first())!;
    expectTypeOf(card(user)).toEqualTypeOf<Column.Branded<string, "text"> | null | undefined>();
    const bare = (await User.first())!;
    // @ts-expect-error — nothing loaded
    void card(bare);
  });

  test("the spec is forwarded on the function", () => {
    expectTypeOf(card.preloadSpec).toEqualTypeOf<typeof cardSpec>();
  });

  test("callers compose the demand by reference and load it back", async () => {
    const pageSpec = Preload.spec(
      User,
      { paymentMethods: {} },
      card.preloadSpec,
    );
    const page = Preload.fn(pageSpec, (user) => ({
      bio: card(user), // pageSpec ⊇ card's demand
      count: user.paymentMethods.length,
    }));
    const full = (await User.includes(page.preloadSpec).first())!;
    void page(full);
    const partial = (await User.includes(card.preloadSpec).first())!;
    void card(partial);
    // @ts-expect-error — card's demand alone does not serve page's
    void page(partial);
  });

  test("extra parameters flow through", async () => {
    const label = Preload.fn(
      cardSpec,
      (user, prefix: string) => `${prefix}: ${user.profile?.bio}`,
    );
    const user = (await User.includes(cardSpec).first())!;
    expectTypeOf(label(user, "bio")).toEqualTypeOf<string>();
    // @ts-expect-error — extra args keep their types
    void label(user, 42);
  });

  test("an unbranded tree is rejected at the argument", () => {
    // @ts-expect-error — fn takes a spec built by Preload.spec, not a raw tree
    void Preload.fn({ profile: {} }, (user) => void user);
  });
});
