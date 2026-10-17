import { Effect } from "effect";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Condition from "../../src/model/Condition.js";
import Orm from "../../src/Orm.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { PaymentMethod, User, seed } from "../helpers/models.js";

// The global switch over the matcher's one IMPLICIT use — derived preload
// serving ("never serve a subset the database didn't literally return").
// Disabled, only exact-identity and full-set-bare accesses serve; every
// derived chain goes back to the database. Explicit matcher uses (an
// in-memory adapter evaluating queries, registered ops) are not governed.
describe("matcher: { enabled } (derived serving switch)", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
    // The config field is TYPED as the Registry-declared literal (`true`
    // here — this program registers no settings), so the runtime flip
    // deliberately bypasses the configure-site coherence check. The typed
    // path — loadedness flipped program-wide — is pinned in
    // tests/registry/settings.
    Orm.configure({ matcher: { enabled: false } as never });
  });
  afterEach(() => {
    Orm.configure({ matcher: undefined });
  });

  test("derived chains go back to the database (and still answer right)", async () => {
    const user = (await User.on(adapter)
      .includes({ paymentMethods: {} })
      .find(1))!;
    adapter.calls = [];
    const cards = user.paymentMethods.cards();
    // runtime-lazy — the type still says served here, exactly the lie the
    // coherence check exists to prevent (see the bypass note above)
    expect(Array.isArray(cards)).toBe(false);
    const rows = await cards;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((pm) => pm.kind === "card")).toBe(true);
    expect(adapter.calls.length).toBeGreaterThan(0);
  });

  test("full-set bare access never used the matcher and stays served", async () => {
    const user = (await User.on(adapter)
      .includes({ paymentMethods: {} })
      .find(1))!;
    adapter.calls = [];
    expect(user.paymentMethods.length).toBeGreaterThan(0);
    expect(adapter.calls).toHaveLength(0);
  });

  test("exact-identity serving stays on — it carries zero divergence risk", async () => {
    const user = (await User.on(adapter)
      .includes({ paymentMethods: PaymentMethod.scopes.cards })
      .find(1))!;
    adapter.calls = [];
    const cards = user.paymentMethods.cards();
    expect(Array.isArray(cards)).toBe(true);
    expect(adapter.calls).toHaveLength(0);
    // ...but a DEEPER chain off the exact branch is derived: lazy again
    const okCards = user.paymentMethods.cards().ok();
    expect(Array.isArray(okCards)).toBe(false);
    expect((await okCards).every((pm) => pm.status === "ok")).toBe(true);
  });

  test("exact identity is scope name + LITERAL args", async () => {
    const user = (await User.on(adapter)
      .includes({ paymentMethods: PaymentMethod.scopes.byKind("card") })
      .find(1))!;
    adapter.calls = [];
    const cards = user.paymentMethods.byKind("card");
    expect(Array.isArray(cards)).toBe(true);
    expect(cards.map((pm) => pm.id)).toEqual([1, 2]);
    expect(adapter.calls).toHaveLength(0);
    // different args are a different set: derived is off → back to the db
    const banks = user.paymentMethods.byKind("bank");
    expect(Array.isArray(banks)).toBe(false);
    expect((await banks).map((pm) => pm.id)).toEqual([3]);
    expect(adapter.calls.length).toBeGreaterThan(0);
  });

  test("an and-loaded branch serves its set-equal chain in either order", async () => {
    const user = (await User.on(adapter)
      .includes({
        paymentMethods: Model.and(
          PaymentMethod.scopes.cards,
          PaymentMethod.scopes.ok,
        ),
      })
      .find(1))!;
    adapter.calls = [];
    expect(user.paymentMethods.cards().ok().map((pm) => pm.id)).toEqual([1]);
    expect(user.paymentMethods.ok().cards().map((pm) => pm.id)).toEqual([1]);
    expect(adapter.calls).toHaveLength(0);
    // a bare prefix of the and-set is a LARGER set: derived, off → re-query
    const cards = user.paymentMethods.cards();
    expect(Array.isArray(cards)).toBe(false);
    expect((await cards).map((pm) => pm.id).sort()).toEqual([1, 2]);
  });

  test("aggregate folds ride the same gate", async () => {
    const user = (await User.on(adapter)
      .includes({ paymentMethods: {} })
      .find(1))!;
    adapter.calls = [];
    // a derived fold would matcher-filter the stored rows first: lazy now
    const derived = user.paymentMethods.cards().count();
    expect(Effect.isEffect(derived)).toBe(true);
    expect(await derived).toBe(2);
    expect(adapter.calls.length).toBeGreaterThan(0);

    // the exact-identity fold never used the matcher: still in memory
    const exact = (await User.on(adapter)
      .includes({ paymentMethods: PaymentMethod.scopes.cards })
      .find(1))!;
    adapter.calls = [];
    expect(exact.paymentMethods.cards().count()).toBe(2);
    expect(adapter.calls).toHaveLength(0);
  });

  test("singular derived chains go lazy the same way", async () => {
    const user = (await User.on(adapter).includes({ profile: {} }).find(1))!;
    adapter.calls = [];
    void user.profile?.id; // full load: synchronous
    expect(adapter.calls).toHaveLength(0);
    const withBio = user.profile?.withBio();
    expect(typeof (withBio as any)?.then).toBe("function");
    expect((await withBio)?.bio).toBe("hi");
    expect(adapter.calls.length).toBeGreaterThan(0);
  });

  test("explicit matcher uses are ungoverned: query evaluation still filters", async () => {
    const cards = await PaymentMethod.on(adapter).where({ kind: "card" }).all();
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((pm) => pm.kind === "card")).toBe(true);
  });

  test("the flag rides beside matcher extensions without disabling them", async () => {
    // `enabled` gates core's implicit serving use only: an in-memory
    // adapter's own explicit evaluation still resolves extensions — its own
    // channel here, and the definition's `matches` alike.
    const vip = Condition.custom("flag.vip")<Record<string, never>>();
    const extended = new FakeAdapter(seed(), {
      matcher: {
        conditions: {
          custom: { "flag.vip": (row) => Number(row.charges_count) > 5 },
        },
      },
    });
    const rows = await PaymentMethod.on(extended).where(vip({})).all();
    expect(rows.map((pm) => pm.id).sort()).toEqual([1, 4]);
  });
});
