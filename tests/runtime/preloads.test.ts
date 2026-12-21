import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { codeSplit } from "../helpers/codeSplit.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import {
  Charge,
  PaymentMethod,
  Profile,
  User,
  seed,
} from "../helpers/models.js";

describe("preloads", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  test("belongsTo chains preload upward", async () => {
    const charge = await Charge.on(adapter)
      .includes({ paymentMethod: { user: {} } })
      .find(1);
    adapter.calls = [];
    expect(charge!.paymentMethod.kind).toBe("card");
    expect(charge!.paymentMethod.user.email).toBe("a@x.com");
    expect(adapter.calls).toHaveLength(0);
  });

  test("include nodes carry kind, fk, and serialized scope expressions", async () => {
    await User.on(adapter)
      .includes({
        paymentMethods: Model.scoped(
          Model.or(
            PaymentMethod.scopes.cards,
            PaymentMethod.scopes.byKind("bank")
          ),
          { charges: {} }
        ),
      })
      .all();
    const node = adapter.lastSelect().includes[0]!;
    expect(node.key).toBe("paymentMethods");
    if (node.kind === "polymorphicBelongsTo" || node.kind === "aggregate")
      throw new Error("wrong node kind");
    expect(node.kind).toBe("hasMany");
    expect(node.table).toBe("payment_methods");
    expect(node.foreignKey).toBe("user_id");
    expect(node.scope).toEqual({
      or: [
        { name: "cards", args: [] },
        { name: "byKind", args: ["bank"] },
      ],
    });
    // the union fetch: or of the two scope calls' annexed groups
    expect(json(node.conditions)).toEqual([
      {
        or: [
          { and: [{ operand: { column: "kind" }, op: "eq", value: "card" }] },
          { and: [{ operand: { column: "kind" }, op: "eq", value: "bank" }] },
        ],
      },
    ]);
    expect(node.children).toHaveLength(1);
    const child = node.children[0]!;
    if (child.kind === "polymorphicBelongsTo" || child.kind === "aggregate") throw new Error("wrong kind");
    expect(child.key).toBe("charges");
    expect(child.foreignKey).toBe("payment_method_id");
  });

  test("and-composed scoped preloads serve either call order (set semantics)", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Model.and(
          PaymentMethod.scopes.cards,
          PaymentMethod.scopes.ok
        ),
      })
      .find(1);
    adapter.calls = [];
    expect(
      user!.paymentMethods
        .cards()
        .ok()
        .map((m) => m.id)
    ).toEqual([1]);
    expect(
      user!.paymentMethods
        .ok()
        .cards()
        .map((m) => m.id)
    ).toEqual([1]);
    expect(adapter.calls).toHaveLength(0);
    // a bare prefix of the and-set is a LARGER set than was loaded — re-query
    const allCards = await user!.paymentMethods.cards();
    expect(allCards.map((m) => m.id).sort()).toEqual([1, 2]);
    expect(adapter.calls).toHaveLength(1);
  });

  test("derived paths are matcher-filtered from the stored union", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Model.or(
          PaymentMethod.scopes.cards,
          PaymentMethod.scopes.byKind("bank")
        ),
      })
      .find(1);
    adapter.calls = [];
    // deeper AND-chain than any or-branch: subset-match + in-memory filter
    const okCards = user!.paymentMethods.cards().ok();
    expect(okCards.map((m) => m.id)).toEqual([1]);
    // expression-builder scope conditions evaluate in memory too
    const busy = user!.paymentMethods.cards().busy();
    expect(busy.map((m) => m.id)).toEqual([1]);
    expect(adapter.calls).toHaveLength(0);
  });

  test("scoped singulars serve the record, or undefined when filtered out", async () => {
    const withBio = await User.on(adapter)
      .includes({ profile: Profile.scopes.withBio })
      .find(1);
    adapter.calls = [];
    expect(withBio!.profile.withBio()!.bio).toBe("hi");
    expect(adapter.calls).toHaveLength(0);

    const bioless = await User.on(adapter)
      .includes({ profile: Profile.scopes.bioless })
      .find(1);
    adapter.calls = [];
    expect(bioless!.profile.bioless()).toBeUndefined();
    // a different scope on the same branch is not served — it re-queries
    const lazy = await bioless!.profile.withBio();
    expect(lazy!.bio).toBe("hi");
    expect(adapter.calls).toHaveLength(1);
  });

  test("awaiting a loaded singular resolves the underlying record", async () => {
    const user = await User.on(adapter).includes({ profile: {} }).find(1);
    adapter.calls = [];
    const profile = await user!.profile;
    expect(profile!.bio).toBe("hi");
    expect(adapter.calls).toHaveLength(0);
    // property access is direct on the handle too
    expect(user!.profile!.bio).toBe("hi");
  });

  test("record.include preloads after the fact in one round trip", async () => {
    const user = await User.on(adapter).find(1);
    adapter.calls = [];
    const loaded = await user!.include({ paymentMethods: { charges: {} } });
    expect(adapter.selects()).toHaveLength(1);
    expect(loaded.paymentMethods).toHaveLength(3);
    expect(loaded.paymentMethods[0]!.charges.map((c) => c.amount)).toEqual([
      100, 50,
    ]);
    // a new record; the receiver keeps exactly what its type says
    expect(loaded).not.toBe(user);
    adapter.calls = [];
    await user!.paymentMethods;
    expect(adapter.selects()).toHaveLength(1);
  });

  test("promise-thunk association targets (the babel transform's output) behave identically", async () => {
    class Author extends Model.define("Author", "authors", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            books = Association.hasMany(codeSplit(Book), { inverse: (b) => b.author });
          },
      )
      .base() {}
    class Book extends Model.define("Book", "books", {
      id: Column.Int32,
      authorId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            author = Association.belongsTo(codeSplit(Author));
          },
      )
      .base() {}
    const local = new FakeAdapter({
      authors: [{ id: 1 }],
      books: [
        { id: 1, author_id: 1 },
        { id: 2, author_id: 1 },
      ],
    });
    const viaInclude = await Author.on(local).includes({ books: {} }).find(1);
    expect(viaInclude!.books).toHaveLength(2);
    const lazyAuthor = await viaInclude!.books[0]!.author;
    expect(lazyAuthor.id).toBe(1);
    const bare = await Author.on(local).find(1);
    expect((await bare!.books).map((b) => b.id)).toEqual([1, 2]);
  });

  test("Preload.spec composes specs by deep merge, loading in one round trip", async () => {
    const a = Preload.spec(User, { paymentMethods: { charges: {} } });
    const b = Preload.spec(User, {
      paymentMethods: { user: {} },
      profile: {},
    });
    const both = Preload.spec(User, a, b);
    const user = await User.on(adapter).includes(both).find(1);
    expect(adapter.selects()).toHaveLength(1);
    adapter.calls = [];
    // one branch, both children loaded
    expect(user!.paymentMethods[0]!.charges.map((c) => c.amount)).toEqual([
      100, 50,
    ]);
    expect(user!.paymentMethods[0]!.user.email).toBe("a@x.com");
    expect(user!.profile!.bio).toBe("hi");
    expect(adapter.calls).toHaveLength(0);
  });

  test("Preload.spec folds scoped and plain entries", () => {
    const scoped = Preload.spec(User, {
      paymentMethods: Model.scoped(PaymentMethod.scopes.cards, { charges: {} }),
    });
    // plain wins (it is the broader set); the scoped entry's children fold in
    const widened = Preload.spec(User, scoped, { paymentMethods: {} });
    expect(widened).toEqual({ paymentMethods: { charges: {} } });
  });

  test("scoped entries for one association OR together and serve both components", async () => {
    const cards = Preload.spec(User, {
      paymentMethods: Model.scoped(PaymentMethod.scopes.cards, { charges: {} }),
    });
    const ok = Preload.spec(User, {
      paymentMethods: PaymentMethod.scopes.ok,
    });
    const both = Preload.spec(User, cards, ok);
    const user = await User.on(adapter).includes(both).find(1);
    expect(adapter.selects()).toHaveLength(1);
    // the include node fetched the UNION with a serialized or-expression
    const node = adapter.lastSelect().includes[0]!;
    if (node.kind === "polymorphicBelongsTo" || node.kind === "aggregate") throw new Error("wrong kind");
    expect(node.scope).toEqual({
      or: [
        { name: "cards", args: [] },
        { name: "ok", args: [] },
      ],
    });
    adapter.calls = [];
    // both components served synchronously; children rode along
    expect(
      user!.paymentMethods
        .cards()
        .map((m) => m.id)
        .sort()
    ).toEqual([1, 2]);
    expect(
      user!.paymentMethods
        .ok()
        .map((m) => m.id)
        .sort()
    ).toEqual([1, 3]);
    expect(user!.paymentMethods.cards()[0]!.charges).toHaveLength(2);
    expect(adapter.calls).toHaveLength(0);
    // the bare member is the LARGER set — lazy
    const all = await user!.paymentMethods;
    expect(adapter.calls).toHaveLength(1);
    expect(all).toHaveLength(3);
  });

  test("diamond composition dedupes identical branches", () => {
    const cards = Preload.spec(User, {
      paymentMethods: PaymentMethod.scopes.cards,
    });
    const merged = Preload.spec(
      User,
      Preload.spec(User, { profile: {} }, cards),
      cards
    );
    // still a single "cards" branch, not or(cards, cards)
    expect(merged.paymentMethods).toBe(cards.paymentMethods);
  });

  test("record.include merges monotonically — loadedness never downgrades", async () => {
    const user = await User.on(adapter)
      .includes({ paymentMethods: {} })
      .find(1);
    expect(user!.paymentMethods).toHaveLength(3);
    // a later scoped include must not replace the full-set branch
    const enriched = await user!.include({
      paymentMethods: Model.scoped(PaymentMethod.scopes.cards, { charges: {} }),
    });
    adapter.calls = [];
    const all = await enriched.paymentMethods;
    expect(all).toHaveLength(3); // still the full set, served
    expect(
      enriched.paymentMethods
        .cards()
        .map((m) => m.id)
        .sort()
    ).toEqual([1, 2]);
    // and the scoped entry's children were folded in
    expect(enriched.paymentMethods.cards()[0]!.charges).toHaveLength(2);
    expect(adapter.calls).toHaveLength(0);
    // scoped-over-scoped widens to the union, mirroring the relation rule
    const scoped = await User.on(adapter)
      .includes({ paymentMethods: PaymentMethod.scopes.cards })
      .find(1);
    const widened = await scoped!.include({
      paymentMethods: PaymentMethod.scopes.ok,
    });
    adapter.calls = [];
    expect(
      widened.paymentMethods
        .cards()
        .map((m) => m.id)
        .sort()
    ).toEqual([1, 2]);
    expect(
      widened.paymentMethods
        .ok()
        .map((m) => m.id)
        .sort()
    ).toEqual([1, 3]);
    expect(adapter.calls).toHaveLength(0);
  });

  test("scope args distinguish null from undefined (no false exact-serving)", async () => {
    class Box extends Model.define("Box", "boxes", {
      id: Column.Int32,
      crateId: Column.Int32,
      kind: Column.Literal("card", "bank"),
    })
      .associations(
        (Base) =>
          class extends Base {
            crate = Association.belongsTo(Crate);
          },
      )
      .scope({
        flag: (q) => (v: boolean | null) =>
          v === null ? q.where({ kind: "card" }) : q.where({ kind: "bank" }),
      })
      .base() {}
    class Crate extends Model.define("Crate", "crates", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            boxes = Association.hasMany(Box, { inverse: (b) => b.crate });
          },
      )
      .base() {}
    const local = new FakeAdapter({
      crates: [{ id: 1 }],
      boxes: [
        { id: 1, crate_id: 1, kind: "card" },
        { id: 2, crate_id: 1, kind: "bank" },
      ],
    });
    const crate = await Crate.on(local)
      .includes({ boxes: Box.scopes.flag(null) })
      .find(1);
    local.calls = [];
    // different args (undefined ≠ null): not exact-served — re-queries. The
    // cast smuggles undefined past the `boolean | null` param on purpose:
    // JSON.stringify-based equality would have conflated the two.
    const other = await crate!.boxes.flag(undefined as unknown as null);
    expect(other.map((b) => b.id)).toEqual([2]);
    expect(local.calls).toHaveLength(1);
    // exact args serve from the store
    expect(crate!.boxes.flag(null).map((b) => b.id)).toEqual([1]);
    expect(local.calls).toHaveLength(1);
  });

  test("scope calls shadow same-named Array members consistently in every preload state", async () => {
    class Item extends Model.define("Item", "shadow_items", {
      id: Column.Int32,
      bagId: Column.Int32,
      kind: Column.Literal("a", "b"),
    })
      .associations(
        (Base) =>
          class extends Base {
            bag = Association.belongsTo(Bag);
          },
      )
      .scope({
        // deliberately collides with Array.prototype.slice (`filter` would
        // have been the classic example, but it is reserved now — it names
        // the composed-predicate surface on relations)
        slice: (q) => (kind: "a" | "b") => q.where({ kind }),
      })
      .base() {}
    class Bag extends Model.define("Bag", "shadow_bags", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            items = Association.hasMany(Item, { inverse: (i) => i.bag });
          },
      )
      .base() {}
    const local = new FakeAdapter({
      shadow_bags: [{ id: 1 }],
      shadow_items: [
        { id: 1, bag_id: 1, kind: "a" },
        { id: 2, bag_id: 1, kind: "b" },
      ],
    });
    const loaded = await Bag.on(local).includes({ items: {} }).find(1);
    // the scope wins while loaded, same as it does while lazy
    expect(loaded!.items.slice("a").map((i) => i.id)).toEqual([1]);
    const lazy = await Bag.on(local).find(1);
    expect((await lazy!.items.slice("a")).map((i) => i.id)).toEqual([1]);
    // the array itself stays fully usable for everything un-shadowed
    expect(loaded!.items.map((i) => i.id).sort()).toEqual([1, 2]);
  });

  test("handles behave under object-protocol probes", async () => {
    const user = await User.on(adapter).find(1);
    const handle = user!.paymentMethods; // unloaded lazy handle
    // coercion and inspection go through the dual value's own prototype
    // (an Effect renders as one), never through bogus scope chains
    expect(String(handle)).toContain("Effect");
    expect(handle.hasOwnProperty("nope")).toBe(false);
    expect(handle.valueOf()).toBe(handle);
    // and unknown props are not silently chainable scope calls (untyped
    // access — the type surface never offered this property)
    expect(
      (handle as unknown as Record<string, unknown>).notAScope
    ).toBeUndefined();
  });

  test("rejects unknown include keys; same-key scoped re-includes OR together", async () => {
    await expect(
      User.on(adapter)
        // an unknown key smuggled past the Includes constraint on purpose
        .includes({ nope: {} } as unknown as Model.Includes<User>)
        .all()
    ).rejects.toThrow(/Unknown association "nope"/);
    const user = await User.on(adapter)
      .includes({ paymentMethods: PaymentMethod.scopes.cards })
      .includes({ paymentMethods: PaymentMethod.scopes.ok })
      .find(1);
    adapter.calls = [];
    expect(
      user!.paymentMethods
        .cards()
        .map((m) => m.id)
        .sort()
    ).toEqual([1, 2]);
    expect(
      user!.paymentMethods
        .ok()
        .map((m) => m.id)
        .sort()
    ).toEqual([1, 3]);
    expect(adapter.calls).toHaveLength(0);
  });

  test("merging a full-set include over a scoped one upgrades to the full set", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Model.scoped(PaymentMethod.scopes.cards, {
          charges: {},
        }),
      })
      .includes({ paymentMethods: {} })
      .find(1);
    adapter.calls = [];
    // full set loaded — bare access serves, and the scoped children survived
    const all = await user!.paymentMethods;
    expect(all).toHaveLength(3);
    expect(user!.paymentMethods.cards()[0]!.charges).toHaveLength(2);
    expect(adapter.calls).toHaveLength(0);
  });

  test("scope-chain args match structurally", async () => {
    const user = await User.on(adapter)
      .includes({ paymentMethods: PaymentMethod.scopes.byKind("card") })
      .find(1);
    adapter.calls = [];
    expect(
      user!.paymentMethods
        .byKind("card")
        .map((m) => m.id)
        .sort()
    ).toEqual([1, 2]);
    expect(adapter.calls).toHaveLength(0);
    // different args: not served
    const banks = await user!.paymentMethods.byKind("bank");
    expect(banks.map((m) => m.id)).toEqual([3]);
    expect(adapter.calls).toHaveLength(1);
  });

  test("empty include values still produce loaded (empty) collections", async () => {
    const user = await User.on(adapter)
      .includes({ paymentMethods: {} })
      .find(2);
    expect(user!.paymentMethods.map((m) => m.id)).toEqual([4]);
    const profile = user!.profile;
    // user 2 has no profile: loaded-but-absent hasOne is undefined
    expect(await profile).toBeUndefined();
  });

  test("Preload.fn attaches the spec by reference", () => {
    const spec = Preload.spec(User, { profile: {} });
    const card = Preload.fn(spec, (user) => user.profile?.bio);
    expect(card.preloadSpec).toBe(spec);
  });

  test("Preload.fn: loading the attached spec serves the call synchronously", async () => {
    const card = Preload.fn(
      Preload.spec(User, { profile: {} }),
      (user, prefix: string) => `${prefix}:${user.profile?.bio ?? "none"}`,
    );
    const user = await User.on(adapter).includes(card.preloadSpec).find(1);
    adapter.calls = [];
    expect(card(user!, "bio")).toBe("bio:hi");
    expect(adapter.calls).toHaveLength(0);
  });
});
