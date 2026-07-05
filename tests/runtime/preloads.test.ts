import { beforeEach, describe, expect, it } from "vitest";
import Model from "../../src/Model.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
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

  it("belongsTo chains preload upward", async () => {
    const charge = await Charge.on(adapter)
      .includes({ paymentMethod: { user: {} } })
      .find(1);
    adapter.calls = [];
    expect(charge!.paymentMethod.kind).toBe("card");
    expect(charge!.paymentMethod.user.email).toBe("a@x.com");
    expect(adapter.calls).toHaveLength(0);
  });

  it("include nodes carry kind, fk, and serialized scope expressions", async () => {
    await User.on(adapter)
      .includes({
        paymentMethods: Model.scoped(
          Model.or(PaymentMethod.scopes.cards, PaymentMethod.scopes.byKind("bank")),
          { charges: {} },
        ),
      })
      .all();
    const node = adapter.lastSelect().includes[0]!;
    expect(node.key).toBe("paymentMethods");
    expect(node.kind).toBe("hasMany");
    expect(node.table).toBe("payment_methods");
    expect(node.foreignKey).toBe("user_id");
    expect(node.scope).toEqual({
      or: [
        { name: "cards", args: [] },
        { name: "byKind", args: ["bank"] },
      ],
    });
    // the union fetch: or of the two scopes' conditions
    expect(node.conditions).toEqual([
      {
        or: [
          { column: "kind", op: "eq", value: "card" },
          { column: "kind", op: "eq", value: "bank" },
        ],
      },
    ]);
    expect(node.children).toHaveLength(1);
    expect(node.children[0]!.key).toBe("charges");
    expect(node.children[0]!.foreignKey).toBe("payment_method_id");
  });

  it("and-composed scoped preloads serve either call order (set semantics)", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Model.and(
          PaymentMethod.scopes.cards,
          PaymentMethod.scopes.ok,
        ),
      })
      .find(1);
    adapter.calls = [];
    expect(user!.paymentMethods.cards().ok().map((m: any) => m.id)).toEqual([1]);
    expect(user!.paymentMethods.ok().cards().map((m: any) => m.id)).toEqual([1]);
    expect(adapter.calls).toHaveLength(0);
    // a bare prefix of the and-set is a LARGER set than was loaded — re-query
    const allCards = await user!.paymentMethods.cards();
    expect(allCards.map((m: any) => m.id).sort()).toEqual([1, 2]);
    expect(adapter.calls).toHaveLength(1);
  });

  it("derived paths are matcher-filtered from the stored union", async () => {
    const user = await User.on(adapter)
      .includes({
        paymentMethods: Model.or(
          PaymentMethod.scopes.cards,
          PaymentMethod.scopes.byKind("bank"),
        ),
      })
      .find(1);
    adapter.calls = [];
    // deeper AND-chain than any or-branch: subset-match + in-memory filter
    const okCards = user!.paymentMethods.cards().ok();
    expect(okCards.map((m: any) => m.id)).toEqual([1]);
    // expression-builder scope conditions evaluate in memory too
    const busy = user!.paymentMethods.cards().busy();
    expect(busy.map((m: any) => m.id)).toEqual([1]);
    expect(adapter.calls).toHaveLength(0);
  });

  it("scoped singulars serve the record, or undefined when filtered out", async () => {
    const withBio = await User.on(adapter)
      .includes({ profile: Profile.scopes.withBio })
      .find(1);
    adapter.calls = [];
    expect(withBio!.profile!.withBio()!.bio).toBe("hi");
    expect(adapter.calls).toHaveLength(0);

    const bioless = await User.on(adapter)
      .includes({ profile: Profile.scopes.bioless })
      .find(1);
    adapter.calls = [];
    expect(bioless!.profile!.bioless()).toBeUndefined();
    // a different scope on the same branch is not served — it re-queries
    const lazy = await bioless!.profile!.withBio();
    expect(lazy!.bio).toBe("hi");
    expect(adapter.calls).toHaveLength(1);
  });

  it("awaiting a loaded singular resolves the underlying record", async () => {
    const user = await User.on(adapter).includes({ profile: {} }).find(1);
    adapter.calls = [];
    const profile = await user!.profile;
    expect(profile!.bio).toBe("hi");
    expect(adapter.calls).toHaveLength(0);
    // property access is direct on the handle too
    expect(user!.profile!.bio).toBe("hi");
  });

  it("record.include preloads after the fact in one round trip", async () => {
    const user = await User.on(adapter).find(1);
    adapter.calls = [];
    const loaded = await user!.include({ paymentMethods: { charges: {} } });
    expect(adapter.selects()).toHaveLength(1);
    expect(loaded.paymentMethods).toHaveLength(3);
    expect(loaded.paymentMethods[0]!.charges.map((c) => c.amount)).toEqual([
      100, 50,
    ]);
    // same record identity, store enriched
    expect(loaded).toBe(user);
  });

  it("promise-thunk association targets (the babel transform's output) behave identically", async () => {
    class Author extends Model.define("Author", "authors", {
      id: Model.Number,
    }).base() {
      // what the code-splitting transform emits — types never see this shape
      books = Model.hasMany(
        () => Promise.resolve({ default: Book }) as any,
      );
    }
    class Book extends Model.define("Book", "books", {
      id: Model.Number,
      authorId: Model.Number,
    }).base() {
      author = Model.belongsTo(() => Promise.resolve(Author) as any, {
        inverse: (a: any) => a.books,
      });
    }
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
    expect((await bare!.books).map((b: any) => b.id)).toEqual([1, 2]);
  });

  it("rejects unknown include keys and same-key scoped re-includes", async () => {
    await expect(
      User.on(adapter).includes({ nope: {} } as any).all(),
    ).rejects.toThrow(/Unknown association "nope"/);
    expect(() =>
      User.on(adapter)
        .includes({ paymentMethods: PaymentMethod.scopes.cards })
        .includes({ paymentMethods: PaymentMethod.scopes.ok } as any),
    ).toThrow(/compose the union in one entry with Model\.or/);
  });

  it("merging a full-set include over a scoped one upgrades to the full set", async () => {
    const user = await User.on(adapter)
      .includes({ paymentMethods: Model.scoped(PaymentMethod.scopes.cards, { charges: {} }) })
      .includes({ paymentMethods: {} } as any)
      .find(1);
    adapter.calls = [];
    // full set loaded — bare access serves, and the scoped children survived
    const all = await user!.paymentMethods;
    expect(all).toHaveLength(3);
    expect((user!.paymentMethods as any).cards()[0].charges).toHaveLength(2);
    expect(adapter.calls).toHaveLength(0);
  });

  it("scope-chain args match structurally", async () => {
    const user = await User.on(adapter)
      .includes({ paymentMethods: PaymentMethod.scopes.byKind("card") })
      .find(1);
    adapter.calls = [];
    expect(user!.paymentMethods.byKind("card").map((m: any) => m.id).sort()).toEqual([1, 2]);
    expect(adapter.calls).toHaveLength(0);
    // different args: not served
    const banks = await user!.paymentMethods.byKind("bank");
    expect(banks.map((m: any) => m.id)).toEqual([3]);
    expect(adapter.calls).toHaveLength(1);
  });

  it("empty include values still produce loaded (empty) collections", async () => {
    const user = await User.on(adapter).includes({ paymentMethods: {} }).find(2);
    expect(user!.paymentMethods.map((m) => m.id)).toEqual([4]);
    const profile = user!.profile;
    // user 2 has no profile: loaded-but-absent hasOne is undefined
    expect(await profile).toBeUndefined();
  });
});
