import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import Orm from "../../src/Orm.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import {
  Charge,
  Note,
  Organization,
  PaymentMethod,
  User,
  seed,
} from "../helpers/models.js";

// Records are immutable with respect to loadedness (immutable-records.md):
// both include surfaces return a new record and leave the receiver as its
// type says. The plain surface refetches the receiver's columns; the
// keepColumns surface keeps the receiver's property values except the
// association-routing columns, which always follow the fetched row so the
// visible key, the served branch, and a lazy load agree on the target.

// A discriminator written as a plain literal column: the type level cannot
// tell it from any other narrowed column, so keepColumns is refused.
class Bookmark extends Model.define("Bookmark", "bookmarks", {
  id: Column.Int32,
  subjectType: Column.Literal("User", "PaymentMethod"),
  subjectId: Column.Int32,
  label: Column.String,
}).base() {
  subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
}

// A picked foreign key is a routing column like a conventional one.
class Reply extends Model.define("Reply", "replies", {
  id: Column.Int32,
  parentCharge: Column.Int32.pipe(Column.tag(() => Charge)),
  text: Column.String,
}).base() {
  charge = Association.belongsTo(Charge, { foreignKey: () => this.parentCharge });
}

const fixture = () => ({
  ...seed(),
  bookmarks: [{ id: 1, subject_type: "User", subject_id: 1, label: "home" }],
  replies: [{ id: 1, parent_charge: 1, text: "thanks" }],
});

let adapter: FakeAdapter;
beforeEach(() => {
  adapter = new FakeAdapter(fixture());
});

describe("the receiver is untouched", () => {
  test("after either surface the receiver is still lazy, has no branch in toJSON, and no annotation member", async () => {
    const user = (await User.on(adapter).find(1))!;
    const spec = Preload.annotate(User, (u) => ({ n: u.paymentMethods.count() }));
    const plain = await user.include([{ paymentMethods: {} }, spec]);
    const kept = await user.include.keepColumns([{ paymentMethods: {} }, spec]);
    expect(plain).not.toBe(user);
    expect(kept).not.toBe(user);
    expect(plain.paymentMethods).toHaveLength(3);
    expect(kept.paymentMethods).toHaveLength(3);
    expect(plain.n).toBe(3);
    expect(kept.n).toBe(3);
    expect("paymentMethods" in user.toJSON()).toBe(false);
    expect("n" in user).toBe(false);
    adapter.calls = [];
    await user.paymentMethods;
    expect(adapter.selects()).toHaveLength(1);
  });
});

describe("columns", () => {
  test("the plain surface refetches: the new record has the database value, the receiver its write", async () => {
    const user = (await User.on(adapter).find(1))!;
    user.email = "changed" as typeof user.email;
    adapter.tables["users"]![0]!["email"] = "third";
    const next = await user.include({ profile: {} });
    expect(next.email).toBe("third");
    expect(user.email).toBe("changed");
  });

  test("keepColumns keeps the receiver's property values, runtime writes included", async () => {
    const user = (await User.on(adapter).find(1))!;
    user.email = "changed" as typeof user.email;
    adapter.tables["users"]![0]!["email"] = "third";
    const next = await user.include.keepColumns({ profile: {} });
    expect(next.email).toBe("changed");
    expect(next.profile!.bio).toBe("hi");
  });

  test("the new record runs on the receiver's adapter", async () => {
    const user = (await User.on(adapter).find(1))!;
    const next = await user.include({ paymentMethods: {} });
    adapter.calls = [];
    await next.profile;
    expect(adapter.selects().map((q) => q.table)).toEqual(["profiles"]);
  });
});

describe("the association exception", () => {
  test("a belongsTo foreign key follows the database under keepColumns; the served branch and a lazy load agree", async () => {
    const charge = (await Charge.on(adapter).find(1))!;
    charge.amount = 999 as typeof charge.amount;
    adapter.tables["charges"]![0]!["payment_method_id"] = 3;
    const served = await charge.include.keepColumns({ paymentMethod: {} });
    expect(served.paymentMethodId).toBe(3);
    expect(served.paymentMethod.id).toBe(3);
    expect(served.amount).toBe(999);
    expect(charge.paymentMethodId).toBe(1);
    // an annotation-only spec leaves the branch lazy: the stored row the
    // lazy load reads is the fetched one
    const lazy = await charge.include.keepColumns(
      Preload.annotate(Charge, (c) => ({ doubled: c.amount })),
    );
    expect(lazy.paymentMethodId).toBe(3);
    expect((await lazy.paymentMethod).id).toBe(3);
  });

  test("a picked foreign key is a routing column too", async () => {
    const reply = (await Reply.on(adapter).find(1))!;
    reply.text = "edited" as typeof reply.text;
    adapter.tables["replies"]![0]!["parent_charge"] = 3;
    const next = await reply.include.keepColumns({ charge: {} });
    expect(next.parentCharge).toBe(3);
    expect(next.charge.id).toBe(3);
    expect(next.text).toBe("edited");
  });

  test("a polymorphic pair follows the database under keepColumns, and the served class with it", async () => {
    const note = (await Note.on(adapter).find(2))!;
    note.body = "edited" as typeof note.body;
    const row = adapter.tables["notes"]!.find((n) => n["id"] === 2)!;
    row["subject_type"] = "User";
    row["subject_id"] = 2;
    const next = await note.include.keepColumns({ subject: {} });
    expect(next.subjectType).toBe("User");
    expect(next.subjectId).toBe(2);
    expect(next.subject).toBeInstanceOf(User);
    expect(next.subject.id).toBe(2);
    expect(next.body).toBe("edited");
    expect(note.subjectType).toBe("PaymentMethod");
  });

  test("a null polymorphic pair stays null and the branch stays absent", async () => {
    const orphan = (await Note.on(adapter).find(5))!;
    const next = await orphan.include.keepColumns({ subject: {} });
    expect(next.subjectType).toBeNull();
    expect(next.subjectId).toBeNull();
    expect(next.subject).toBeUndefined();
  });
});

describe("the hand-written discriminator refusal", () => {
  test("keepColumns is refused by name before any statement; the plain surface works", async () => {
    const bookmark = (await Bookmark.on(adapter).find(1))!;
    adapter.calls = [];
    await expect(bookmark.include.keepColumns({ subject: {} })).rejects.toThrow(
      /Cannot include\.keepColumns\(\.\.\.\) on Bookmark: the discriminator column "subjectType" of "subject" is a hand-written column.*Column\.PolymorphicRef\.discriminator/,
    );
    expect(adapter.calls).toHaveLength(0);
    const loaded = await bookmark.include({ subject: {} });
    expect(loaded.subject).toBeInstanceOf(User);
  });

  test("the refusal is model-level: a spec that never names the member is refused too", async () => {
    const bookmark = (await Bookmark.on(adapter).find(1))!;
    adapter.calls = [];
    await expect(
      bookmark.include.keepColumns(Preload.annotate(Bookmark, (b) => ({ l: b.label }))),
    ).rejects.toThrow(/hand-written column/);
    expect(adapter.calls).toHaveLength(0);
  });
});

describe("annotations and aggregates refresh on both surfaces", () => {
  test("an annotation is recomputed on the new record", async () => {
    const spec = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }));
    const pm = (await PaymentMethod.on(adapter).includes(spec).find(1))!;
    expect(pm.n).toBe(2);
    adapter.tables["charges"]!.push({ id: 9, payment_method_id: 1, amount: 1 });
    expect((await pm.include({ user: {} })).n).toBe(3);
    expect((await pm.include.keepColumns({ user: {} })).n).toBe(3);
    expect(pm.n).toBe(2);
  });

  test("an aggregate preload is recomputed on the new record", async () => {
    const demand = { paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()) };
    const user = (await User.on(adapter).includes(demand).find(1))!;
    expect(user.paymentMethods.count()).toBe(3);
    adapter.tables["payment_methods"]!.push({
      id: 9,
      user_id: 1,
      kind: "card",
      status: "ok",
      charges_count: 0,
    });
    expect((await user.include({ profile: {} })).paymentMethods.count()).toBe(4);
    expect((await user.include.keepColumns({ profile: {} })).paymentMethods.count()).toBe(4);
    expect(user.paymentMethods.count()).toBe(3);
  });
});

describe("record sharing per row object", () => {
  test("a belongsTo child row shared by two parents is one record", async () => {
    const charges = await Charge.on(adapter)
      .includes({ paymentMethod: {} })
      .order((c) => c.id)
      .all();
    expect(charges[0]!.paymentMethod).toBe(charges[1]!.paymentMethod);
    expect(charges[2]!.paymentMethod).not.toBe(charges[0]!.paymentMethod);
    expect(charges[2]!.paymentMethod.id).toBe(3);
    // one record: a column write through one parent is visible through the other
    charges[0]!.paymentMethod.chargesCount = 42 as typeof charges[0]["paymentMethod"]["chargesCount"];
    expect(charges[1]!.paymentMethod.chargesCount).toBe(42);
    // include on the shared child returns a record neither parent holds
    const more = await charges[0]!.paymentMethod.include({ user: {} });
    expect(more).not.toBe(charges[0]!.paymentMethod);
    expect(more).not.toBe(charges[1]!.paymentMethod);
    expect(more.user.id).toBe(1);
    // and toJSON walks the shared child under every parent
    const json = JSON.parse(JSON.stringify(charges)) as { paymentMethod: { id: number } }[];
    expect(json.map((c) => c.paymentMethod.id)).toEqual([1, 1, 3]);
  });

  test("sharing with nested children: the shared child's own child is one record", async () => {
    const charges = await Charge.on(adapter)
      .includes({ paymentMethod: { user: {} } })
      .order((c) => c.id)
      .all();
    expect(charges[0]!.paymentMethod).toBe(charges[1]!.paymentMethod);
    expect(charges[0]!.paymentMethod.user).toBe(charges[1]!.paymentMethod.user);
  });

  test("sharing across levels: one user under memberships of two organizations", async () => {
    const organizations = await Organization.on(adapter)
      .includes({ memberships: { user: {} } })
      .order((o) => o.id)
      .all();
    const userIn = (index: number) =>
      organizations[index]!.memberships.find((m) => m.userId === 1)!.user;
    expect(userIn(0)).toBe(userIn(1));
    expect(userIn(0).id).toBe(1);
  });

  test("polymorphic sharing: one user under two notes", async () => {
    const notes = await Note.on(adapter)
      .includes({ subject: {} })
      .order((n) => n.id)
      .all();
    expect(notes[0]!.subject).toBe(notes[2]!.subject);
    expect(notes[0]!.subject).toBeInstanceOf(User);
    expect(notes[1]!.subject).toBeInstanceOf(PaymentMethod);
  });

  test("sharing under join rows: one organization under a user's two memberships", async () => {
    const user = (await User.on(adapter).includes({ memberships: { organization: {} } }).find(1))!;
    const toAcme = user.memberships.filter((m) => m.organizationId === 1);
    expect(toAcme).toHaveLength(2);
    expect(toAcme[0]!.organization).toBe(toAcme[1]!.organization);
  });

  test("two nodes on one table stay two records, each with its own node's children", async () => {
    const pm = (await PaymentMethod.on(adapter)
      .includes({ user: { profile: {} }, charges: { paymentMethod: { user: {} } } })
      .find(1))!;
    const viaCharge = pm.charges[0]!.paymentMethod;
    expect(viaCharge).not.toBe(pm);
    expect(viaCharge.id).toBe(pm.id);
    expect(viaCharge.user).not.toBe(pm.user);
    expect(viaCharge.user.id).toBe(pm.user.id);
    expect("profile" in pm.user.toJSON()).toBe(true);
    expect("profile" in viaCharge.user.toJSON()).toBe(false);
  });

  test("a shared through target keeps each parent's own anchor", async () => {
    // Organization 1 is user 1's and user 2's first membership, so both
    // records share it through the synthesized belongsTo node; a chain
    // from either handle must still route by its own parent. Derived
    // serving is switched off so the chain reaches the statement.
    Orm.configure({ matcher: { enabled: false } as never });
    try {
      const users = await User.on(adapter)
        .includes({ primaryOrganization: {} })
        .order((u) => u.id)
        .all();
      expect(users[0]!.primaryOrganization!.id).toBe(1);
      expect(users[1]!.primaryOrganization!.id).toBe(1);
      expect((await users[0]!.primaryOrganization!.byPlan("free"))?.id).toBe(2);
      expect(await users[1]!.primaryOrganization!.byPlan("free")).toBeUndefined();
    } finally {
      Orm.configure({ matcher: undefined });
    }
  });

  test("not shared across statements", async () => {
    const first = (await Charge.on(adapter).includes({ paymentMethod: {} }).find(1))!;
    const second = (await Charge.on(adapter).includes({ paymentMethod: {} }).find(1))!;
    expect(first).not.toBe(second);
    expect(first.paymentMethod).not.toBe(second.paymentMethod);
  });
});
