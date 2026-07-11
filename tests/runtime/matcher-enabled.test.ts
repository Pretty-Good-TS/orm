import { afterEach, beforeEach, describe, expect, test } from "vitest";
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

  test("explicit matcher uses are ungoverned: query evaluation still filters", async () => {
    const cards = await PaymentMethod.on(adapter).where({ kind: "card" }).all();
    expect(cards.length).toBeGreaterThan(0);
    expect(cards.every((pm) => pm.kind === "card")).toBe(true);
  });
});
