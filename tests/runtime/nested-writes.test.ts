import { describe, expect, test } from "vitest";
import { Effect } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import { codeSplit } from "../helpers/codeSplit.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { Charge, Note, PaymentMethod, Profile, User, seed } from "../helpers/models.js";

// Nested writes at runtime (writes.md §3): the order of a nested create,
// the keys injected, record slots by reference or re-parented through the
// child's update pipeline, `changes` on singular members, the two
// StaleRecord cases, the whole write in one transaction, handle create
// routing, and issue paths on a nested validation failure.

const seeded = () => new FakeAdapter(seed(), { models: [User, Profile, PaymentMethod, Charge, Note] });
const log = (adapter: FakeAdapter) =>
  adapter.calls.map((call) => (call.query === null ? call.method : `${call.method}:${call.query.table}`));
const inserts = (adapter: FakeAdapter) =>
  adapter.calls.flatMap((call) => (call.method === "insert" ? [call.query] : []));
const updates = (adapter: FakeAdapter) =>
  adapter.calls.flatMap((call) => (call.method === "update" ? [call.query] : []));

describe("the order of a nested create", () => {
  test("belongsTo inserts first, then the node, then has-side inserts with the key injected, in one transaction", async () => {
    const adapter = seeded();
    const charge = await Charge.on(adapter).create({
      amount: 7,
      paymentMethod: { userId: 1, kind: "bank", status: "ok", chargesCount: 0 },
    });
    expect(log(adapter)).toEqual(["begin", "insert:payment_methods", "insert:charges", "commit"]);
    expect(inserts(adapter)[1]!.rows[0]).toMatchObject({ amount: 7, payment_method_id: 5 });
    expect(charge.paymentMethod.id).toBe(5);
    expect(charge.paymentMethod.kind).toBe("bank");
    adapter.calls = [];
    const user = await User.on(adapter).create({
      email: "n@x.com",
      role: "member",
      profile: { bio: "hello" },
      paymentMethods: [
        { kind: "card", status: "ok", chargesCount: 0 },
        { kind: "bank", status: "ok", chargesCount: 1 },
      ],
      notes: [{ body: "as side" }],
    });
    expect(log(adapter)).toEqual([
      "begin",
      "insert:users",
      "insert:profiles",
      "insert:payment_methods",
      "insert:payment_methods",
      "insert:notes",
      "commit",
    ]);
    expect(inserts(adapter)[1]!.rows[0]).toMatchObject({ user_id: 3, bio: "hello" });
    expect(inserts(adapter)[2]!.rows[0]).toMatchObject({ user_id: 3, kind: "card" });
    expect(inserts(adapter)[4]!.rows[0]).toMatchObject({ subject_type: "User", subject_id: 3, body: "as side" });
    expect(user.profile.bio).toBe("hello");
    expect(user.paymentMethods.map((pm) => pm.kind)).toEqual(["card", "bank"]);
    expect(user.notes.map((n) => n.body)).toEqual(["as side"]);
    // the returned tree is over the caller's adapter: a lazy load after the commit works
    adapter.calls = [];
    expect((await user.paymentMethods[0]!.charges).length).toBe(0);
    expect(log(adapter)).toEqual(["select:charges"]);
  });

  test("a belongsTo record slot returns the same reference and writes no extra statement; a polymorphic one writes the pair", async () => {
    const adapter = seeded();
    const pm = (await PaymentMethod.on(adapter).includes({ user: {} }).find(1))!;
    adapter.calls = [];
    const charge = await Charge.on(adapter).create({ amount: 1, paymentMethod: pm });
    expect(log(adapter)).toEqual(["insert:charges"]);
    expect(charge.paymentMethod).toBe(pm);
    expect(charge.paymentMethod.user.id).toBe(1);
    const note = await Note.on(adapter).create({ body: "b", subject: pm });
    expect(inserts(adapter).at(-1)!.rows[0]).toMatchObject({ subject_type: "PaymentMethod", subject_id: 1 });
    // a view over the passed record, since the member adds `is(Target)`
    expect(note.subject.id).toBe(pm.id);
    expect(note.subject.user.id).toBe(1);
    expect(note.subject.is(PaymentMethod)!.id).toBe(pm.id);
    const nulled = await Note.on(adapter).create({ body: "n", subject: null });
    expect(inserts(adapter).at(-1)!.rows[0]).toMatchObject({ subject_type: null, subject_id: null });
    expect(nulled.subject).toBeUndefined();
  });

  test("a has-side record is re-parented through the child's update pipeline and comes back as a new record; one already pointing is not written", async () => {
    const adapter = seeded();
    const profile = (await Profile.on(adapter).includes({ user: {} }).find(1))!;
    adapter.calls = [];
    const user = await User.on(adapter).create({ email: "n@x.com", role: "member", profile });
    expect(log(adapter)).toEqual(["begin", "insert:users", "update:profiles", "commit"]);
    expect(updates(adapter)[0]).toMatchObject({
      conditions: [{ operand: { column: "id" }, op: "eq", value: 1 }],
      changes: { user_id: 3 },
    });
    expect(user.profile).not.toBe(profile);
    expect(user.profile.userId).toBe(3);
    expect(profile.userId).toBe(1);
    // the inverse branch was routed through the changed key, and the key
    // names the parent of this very write: served from the parent's row,
    // a bare record of its own (not the parent record itself), no statement
    adapter.calls = [];
    expect(user.profile.user.id).toBe(3);
    expect(user.profile.user).not.toBe(user);
    expect(log(adapter)).toEqual([]);
    // already pointing: no statement; a new record over the same row with
    // the inverse served from the receiver
    const owner = (await User.on(adapter).find(3))!;
    adapter.calls = [];
    const same = await owner.update({ email: "o@x.com", profile: user.profile });
    expect(log(adapter)).toEqual(["update:users"]);
    expect(same.profile).not.toBe(user.profile);
    expect([same.profile.id, same.profile.userId, same.profile.bio]).toEqual([user.profile.id, 3, user.profile.bio]);
    expect(same.profile.user.email).toBe("o@x.com");
    expect(log(adapter)).toEqual(["update:users"]);
  });

  test("every has-side child the write built carries the parent as its inverse: inline inserts, plural elements, the as side, handle create", async () => {
    const adapter = seeded();
    const user = await User.on(adapter).create({
      email: "n@x.com",
      role: "member",
      profile: { bio: "b" },
      paymentMethods: [{ kind: "card", status: "ok", chargesCount: 0 }],
      notes: [{ body: "mine" }],
    });
    adapter.calls = [];
    expect(user.profile.user.email).toBe("n@x.com");
    expect(user.paymentMethods[0]!.user.id).toBe(user.id);
    expect(Model.is(user.notes[0]!.subject, User) && user.notes[0]!.subject.id === user.id).toBe(true);
    const found = (await User.on(adapter).find(user.id))!;
    const created = await found.paymentMethods.create({ kind: "bank", status: "ok", chargesCount: 0 });
    adapter.calls = [];
    expect(created.user.id).toBe(user.id);
    expect(log(adapter)).toEqual([]);
    // the served inverse is bare: its own members are lazy
    expect(typeof (user.profile.user.profile as unknown as { then?: unknown }).then).toBe("function");
  });

  test("the children of one has-side branch share one served parent record", async () => {
    const adapter = seeded();
    const user = await User.on(adapter).create({
      email: "n@x.com",
      role: "member",
      paymentMethods: [
        { kind: "card", status: "ok", chargesCount: 0 },
        { kind: "bank", status: "ok", chargesCount: 0 },
      ],
    });
    expect(user.paymentMethods[0]!.user).toBe(user.paymentMethods[1]!.user);
    expect(user.paymentMethods[0]!.user.id).toBe(user.id);
  });

  test("a mixed plural slot: records re-parented, inserts inserted, the result in payload order", async () => {
    const adapter = seeded();
    const existing = (await PaymentMethod.on(adapter).find(4))!;
    adapter.calls = [];
    const user = await User.on(adapter).create({
      email: "n@x.com",
      role: "member",
      paymentMethods: [existing, { kind: "card", status: "ok", chargesCount: 0 }],
    });
    expect(log(adapter)).toEqual(["begin", "insert:users", "update:payment_methods", "insert:payment_methods", "commit"]);
    expect(user.paymentMethods.map((pm) => [pm.id, pm.userId])).toEqual([
      [4, 3],
      [5, 3],
    ]);
    expect(user.paymentMethods[0]).not.toBe(existing);
  });
});

describe("changes on singular members", () => {
  test("belongsTo: the reached row is updated through its pipeline; the receiver's row needs no statement of its own", async () => {
    const adapter = seeded();
    const charge = (await Charge.on(adapter).find(1))!;
    adapter.calls = [];
    const next = await charge.update({ paymentMethod: PaymentMethod.changes({ status: "expired" }) });
    expect(log(adapter)).toEqual(["begin", "select:payment_methods", "update:payment_methods", "commit"]);
    expect(next).not.toBe(charge);
    expect(next.paymentMethod.status).toBe("expired");
    expect(adapter.tables["payment_methods"]![0]!["status"]).toBe("expired");
  });

  test("hasOne and polymorphic changes reach the current child; a wrong polymorphic class is StaleRecord", async () => {
    const adapter = seeded();
    const user = (await User.on(adapter).find(1))!;
    const next = await user.update({ email: "u@x.com", profile: Profile.changes({ bio: "edited" }) });
    expect(next.profile!.bio).toBe("edited");
    expect(adapter.tables["profiles"]![0]!["bio"]).toBe("edited");
    const note = (await Note.on(adapter).find(1))!;
    const retagged = await note.update({ subject: User.changes({ role: "member" }) });
    expect(retagged.subject!.id).toBe(1);
    expect(adapter.tables["users"]![0]!["role"]).toBe("member");
    await expect(note.update({ subject: PaymentMethod.changes({ status: "expired" }) })).rejects.toMatchObject({
      _tag: "StaleRecord",
      model: "Note",
      id: 1,
      member: "subject",
    });
  });

  test("no referent is StaleRecord naming the member", async () => {
    const adapter = seeded();
    const orphan = (await Note.on(adapter).find(5))!;
    await expect(orphan.update({ subject: User.changes({ role: "member" }) })).rejects.toMatchObject({
      _tag: "StaleRecord",
      model: "Note",
      id: 5,
      member: "subject",
    });
    const user = (await User.on(adapter).find(2))!;
    await expect(user.update({ profile: Profile.changes({ bio: "x" }) })).rejects.toMatchObject({
      _tag: "StaleRecord",
      model: "User",
      id: 2,
      member: "profile",
    });
    // a nullable key set to null clears the reference
    const note = (await Note.on(adapter).find(1))!;
    const cleared = await note.update({ subject: null });
    expect(cleared.subjectId).toBeNull();
    expect(cleared.subject).toBeUndefined();
  });
});

describe("failures", () => {
  test("a nested validation failure names its path and rolls the whole write back", async () => {
    const adapter = seeded();
    await expect(
      User.on(adapter).create({
        email: "n@x.com",
        role: "member",
        profile: { bio: 5 as never },
        paymentMethods: [{ kind: "card", status: "bogus" as never, chargesCount: 0 }],
      }),
    ).rejects.toMatchObject({
      _tag: "ValidationFailed",
      model: "Profile",
      issues: [{ path: ["profile", "bio"] }],
    });
    expect(log(adapter)).toEqual(["begin", "insert:users", "rollback"]);
    await expect(
      Charge.on(adapter).create({ amount: 1, paymentMethod: { userId: 1, kind: "card", status: "bogus" as never, chargesCount: 0 } }),
    ).rejects.toMatchObject({ issues: [{ path: ["paymentMethod", "status"] }] });
    const user = (await User.on(adapter).find(1))!;
    await expect(user.update({ paymentMethods: [{ kind: "card", status: "bogus" as never, chargesCount: 0 }] } as never)).rejects.toThrow(
      /plural/,
    );
  });

  test("a reference member and its key column that disagree are refused before any statement, at the root and in a nested node; an agreeing pair passes", async () => {
    const adapter = seeded();
    const pm = (await PaymentMethod.on(adapter).find(1))!;
    const user = (await User.on(adapter).find(1))!;
    const before = adapter.calls.length;
    await expect(
      Charge.on(adapter).create({ amount: 1, paymentMethodId: 2, paymentMethod: pm } as never),
    ).rejects.toMatchObject({
      _tag: "ValidationFailed",
      model: "Charge",
      issues: [{ path: ["paymentMethodId"], message: expect.stringMatching(/"paymentMethod".*"paymentMethodId"/) }],
    });
    expect(adapter.calls.length).toBe(before);
    // the same check on a nested node, the path prefixed with the slot key
    await expect(
      Charge.on(adapter).create({
        amount: 1,
        paymentMethod: { kind: "card", status: "ok", chargesCount: 0, userId: 2, user } as never,
      }),
    ).rejects.toMatchObject({ _tag: "ValidationFailed", model: "PaymentMethod", issues: [{ path: ["paymentMethod", "userId"] }] });
    expect(inserts(adapter)).toEqual([]);
    // a pair that agrees is one write
    const charge = await Charge.on(adapter).create({ amount: 1, paymentMethodId: 1, paymentMethod: pm } as never);
    expect(charge.paymentMethodId).toBe(1);
    expect(inserts(adapter)).toHaveLength(1);
  });

  test("a has-side child whose supplied key disagrees with the parent it is created under is refused: handle create, a nested slot, a polymorphic inverse; an agreeing key passes", async () => {
    const adapter = seeded();
    const user = (await User.on(adapter).find(1))!;
    const before = adapter.calls.length;
    await expect(
      user.paymentMethods.create({ kind: "card", status: "ok", chargesCount: 0, userId: 2 } as never),
    ).rejects.toMatchObject({
      _tag: "ValidationFailed",
      model: "PaymentMethod",
      issues: [{ path: ["userId"], message: expect.stringMatching(/"paymentMethods".*"userId"/) }],
    });
    await expect(
      user.notes.create({ body: "b", subjectType: "PaymentMethod", subjectId: 1 } as never),
    ).rejects.toMatchObject({ _tag: "ValidationFailed", model: "Note", issues: [{ path: ["subjectType"] }] });
    expect(adapter.calls.length).toBe(before);
    await expect(
      User.on(adapter).create({
        email: "n@x.com",
        role: "member",
        paymentMethods: [{ kind: "card", status: "ok", chargesCount: 0, userId: 2 } as never],
      }),
    ).rejects.toMatchObject({ _tag: "ValidationFailed", model: "PaymentMethod", issues: [{ path: ["paymentMethods", 0, "userId"] }] });
    expect(log(adapter).slice(before)).toEqual(["begin", "insert:users", "rollback"]);
    const agreed = await user.paymentMethods.create({ kind: "card", status: "ok", chargesCount: 0, userId: 1 } as never);
    expect(agreed.userId).toBe(1);
    expect((agreed as unknown as { user: { id: number } }).user.id).toBe(1);
  });

  test("a has-side child created under a parent with its inverse member pointing elsewhere is refused at the member, naming the injected column; the receiver itself passes and is served", async () => {
    const adapter = seeded();
    const pm = (await PaymentMethod.on(adapter).find(1))!;
    const other = (await PaymentMethod.on(adapter).find(2))!;
    const before = adapter.calls.length;
    // the refusal names what was supplied (the member) and the column the
    // parent injects, never a key column the payload did not carry
    await expect(pm.charges.create({ amount: 1, paymentMethod: other } as never)).rejects.toMatchObject({
      _tag: "ValidationFailed",
      model: "Charge",
      issues: [{ path: ["paymentMethod"], message: expect.stringMatching(/"paymentMethod".*"charges".*"paymentMethodId"/) }],
    });
    expect(inserts(adapter).slice(before)).toEqual([]);
    const otherUser = (await User.on(adapter).find(2))!;
    await expect(
      User.on(adapter).create({
        email: "n@x.com",
        role: "member",
        paymentMethods: [{ kind: "card", status: "ok", chargesCount: 0, user: otherUser } as never],
      }),
    ).rejects.toMatchObject({
      _tag: "ValidationFailed",
      model: "PaymentMethod",
      issues: [{ path: ["paymentMethods", 0, "user"], message: expect.stringMatching(/"user".*"paymentMethods".*"userId"/) }],
    });
    const charge = await pm.charges.create({ amount: 1, paymentMethod: pm } as never);
    expect(charge.paymentMethodId).toBe(1);
    expect((charge as unknown as { paymentMethod: { id: number } }).paymentMethod.id).toBe(1);
  });

  test("changes on a singular member beside a key column that disagrees with the current key is refused; an agreeing key passes", async () => {
    const adapter = seeded();
    const charge = (await Charge.on(adapter).find(1))!;
    const before = adapter.calls.length;
    // the type refuses the member beside its key on every door
    // (NoDoubleReference); the runtime check below is the typed-around case
    await expect(
      charge.update({ paymentMethod: PaymentMethod.changes({ status: "expired" }), paymentMethodId: 3 } as never),
    ).rejects.toMatchObject({ _tag: "ValidationFailed", model: "Charge", issues: [{ path: ["paymentMethodId"] }] });
    // the patch slot opened the transaction; the refusal ran no statement
    expect(log(adapter).slice(before)).toEqual(["begin", "rollback"]);
    const same = await charge.update({
      paymentMethod: PaymentMethod.changes({ status: "expired" }),
      paymentMethodId: 1,
    } as never);
    expect(same.paymentMethodId).toBe(1);
    expect(adapter.tables["payment_methods"]![0]!["status"]).toBe("expired");
  });

  test("a child insert failing on a unique set rolls the parent back (the call log; isolation is pinned on PGlite)", async () => {
    const adapter = new FakeAdapter(seed(), { models: [User, PaymentMethod, Note], unique: { notes: [["body"]] } });
    await expect(
      User.on(adapter).create({ email: "n@x.com", role: "member", notes: [{ body: "self note" }] }),
    ).rejects.toMatchObject({ _tag: "QueryFailed", cause: { _tag: "UniqueViolation" } });
    expect(log(adapter)).toEqual(["begin", "insert:users", "insert:notes", "rollback"]);
  });
});

describe("handle writes", () => {
  test("updateAll, deleteAll and insertAll on a hasMany handle route like create; through handles update and delete through the join", async () => {
    const adapter = seeded();
    const user = (await User.on(adapter).find(1))!;
    adapter.calls = [];
    expect(await user.paymentMethods.updateAll({ status: "expired" })).toBe(3);
    expect(updates(adapter)[0]!.conditions).toContainEqual({ operand: { column: "user_id" }, op: "eq", value: 1 });
    expect(adapter.tables["payment_methods"]!.map((row) => row["status"])).toEqual(["expired", "expired", "expired", "expired"]);
    expect(await user.paymentMethods.cards().deleteAll()).toBe(2);
    expect(adapter.tables["payment_methods"]!.map((row) => row["id"])).toEqual([3, 4]);
    expect(await user.paymentMethods.insertAll([{ kind: "bank", status: "ok", chargesCount: 0 }])).toBe(1);
    expect(adapter.tables["payment_methods"]!.at(-1)).toMatchObject({ user_id: 1, kind: "bank" });
    expect(await user.notes.insertAll([{ body: "bulk" }])).toBe(1);
    expect(adapter.tables["notes"]!.at(-1)).toMatchObject({ subject_type: "User", subject_id: 1, body: "bulk" });
    // through: the join subquery routes the bulk verbs to the user's organizations only
    expect(await user.organizations.updateAll({ plan: "free" })).toBe(2);
    expect(adapter.tables["organizations"]!.map((row) => [row["id"], row["plan"]])).toEqual([
      [1, "free"],
      [2, "free"],
      [3, "pro"],
    ]);
    expect(await user.organizations.pro().deleteAll()).toBe(0);
    expect((user.organizations as unknown as { insertAll?: unknown }).insertAll).toBeUndefined();
    const loaded = (await User.on(adapter).includes({ paymentMethods: {} }).find(2))!;
    expect(await loaded.paymentMethods.deleteAll()).toBe(1);
    expect(loaded.paymentMethods).toHaveLength(1); // the array you hold does not shrink
  });

  test("hasMany handles route by the key, the as filter and the chain; the loaded array does not grow", async () => {
    const adapter = seeded();
    const user = (await User.on(adapter).includes({ paymentMethods: {} }).find(1))!;
    adapter.calls = [];
    const created = await user.paymentMethods.create({ kind: "card", status: "ok", chargesCount: 0 });
    expect(inserts(adapter)[0]!.rows[0]).toMatchObject({ user_id: 1, kind: "card" });
    expect(created.userId).toBe(1);
    expect(user.paymentMethods).toHaveLength(3);
    const scoped = await user.paymentMethods.ok().create({ kind: "card", chargesCount: 0 });
    expect(scoped.status).toBe("ok");
    const viaChain = await user.paymentMethods.cards().create({ kind: "card", status: "ok", chargesCount: 0 });
    expect(viaChain.kind).toBe("card");
    const note = await user.notes.create({ body: "mine" });
    expect(inserts(adapter).at(-1)!.rows[0]).toMatchObject({ subject_type: "User", subject_id: 1, body: "mine" });
    expect(note.subjectType).toBe("User");
    const lazyUser = (await User.on(adapter).find(2))!;
    const viaLazy = await lazyUser.paymentMethods.create({ kind: "bank", status: "ok", chargesCount: 0 });
    expect(viaLazy.userId).toBe(2);
  });

  test("an unloaded hasOne handle creates; through handles refuse", async () => {
    const adapter = seeded();
    const user = (await User.on(adapter).find(2))!;
    const profile = await user.profile.create({ bio: "new" });
    expect(profile.userId).toBe(2);
    expect(inserts(adapter)[0]!.rows[0]).toMatchObject({ user_id: 2, bio: "new" });
    expect((user.organizations as unknown as { create?: unknown }).create).toBeUndefined();
  });
});

describe("Target.values and Target.changes", () => {
  test("the branded forms carry their class and read as plain objects", () => {
    const values = User.values({ email: "a@x.com", role: "admin" });
    expect({ ...values }).toEqual({ email: "a@x.com", role: "admin" });
    expect(Model.payloadOf(values)).toEqual({ kind: "values", target: User });
    const changes = User.changes({ role: "member" });
    expect(Model.payloadOf(changes)).toEqual({ kind: "changes", target: User });
    expect(Model.payloadOf({ role: "member" })).toBeUndefined();
    class Plain extends Model.define("Plain", "plains", { id: Column.Int32.pipe(Column.generated) })
      .associations(
        (Base) =>
          class extends Base {
            thing = Association.hasMany(Note, { inverse: (n) => n.subject });
          },
      )
      .base() {}
    void Plain;
  });
});

describe("gate 3 regressions", () => {
  class Boom extends Error {
    readonly _tag = "Boom";
  }

  test("a nested update runs the target's update pipeline: onUpdate generation, beforeUpdate (a veto rolls back), validate, afterUpdate", async () => {
    const steps: string[] = [];
    let tick = 0;
    class GateTicket extends Model.define("GateTicket", "gate_tickets", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      title: Column.String,
      touched: Column.Int32.pipe(Column.generate(() => ++tick, { onUpdate: true })),
    })
      .associations(
        (Base) =>
          class extends Base {
            comments = Association.hasMany(GateComment, { inverse: (g) => g.ticket });
          },
      )
      .hooks({
        beforeUpdate: (draft, { changes }) => {
          steps.push(`before:${changes.title}`);
          if (changes.title === "boom") return Effect.fail(new Boom());
          return;
        },
        validate: () => {
          steps.push("validate");
        },
        afterUpdate: (record) => {
          steps.push(`after:${record.title}:${record.touched}`);
        },
      })
      .base() {}
    class GateComment extends Model.define("GateComment", "gate_comments", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      ticketId: Column.Int32.pipe(Column.foreignKey(() => GateTicket)),
      body: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            ticket = Association.belongsTo(GateTicket);
          },
      )
      .base() {}
    const adapter = new FakeAdapter(
      {
        gate_tickets: [
          { id: 1, title: "t", touched: 0 },
          { id: 2, title: "other", touched: 0 },
        ],
        gate_comments: [{ id: 1, ticket_id: 1, body: "c" }],
      },
      { models: [GateTicket, GateComment] },
    );
    const comment = (await GateComment.on(adapter).find(1))!;
    // `Target.changes` on a belongsTo member
    const next = await comment.update({ body: "edited", ticket: GateTicket.changes({ title: "ok" }) });
    expect(steps).toEqual(["before:ok", "validate", "after:ok:1"]);
    expect(next.ticket.touched).toBe(1);
    expect(adapter.tables["gate_tickets"]![0]).toMatchObject({ title: "ok", touched: 1 });
    // a veto in the nested hook rolls the whole write back
    steps.length = 0;
    adapter.calls = [];
    await expect(comment.update({ body: "never", ticket: GateTicket.changes({ title: "boom" }) })).rejects.toMatchObject({ _tag: "Boom" });
    expect(log(adapter)).toEqual(["begin", "select:gate_tickets", "rollback"]);
    expect(adapter.tables["gate_comments"]![0]!["body"]).toBe("edited");
    // a re-parented has-side record goes through its pipeline too
    steps.length = 0;
    const other = (await GateTicket.on(adapter).find(2))!;
    const reparented = await other.update({ comments: [comment] } as never).catch(() => undefined);
    void reparented; // plural slots are create-only; the singular form is pinned on GateComment's side below
    const movedTicket = (await GateComment.on(adapter).find(1))!;
    const moved = await movedTicket.update({ ticket: other });
    expect(moved.ticketId).toBe(2);
    expect(steps).toEqual([]); // a belongsTo record slot writes the receiver's key only: no ticket pipeline
  });

  test("a re-parented has-side record runs the child's update pipeline", async () => {
    const steps: string[] = [];
    class GateOwner extends Model.define("GateOwner", "gate_owners", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            badge = Association.hasOne(GateBadge, { inverse: (g) => g.owner });
          },
      )
      .base() {}
    class GateBadge extends Model.define("GateBadge", "gate_badges", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      ownerId: Column.Int32.pipe(Column.foreignKey(() => GateOwner)),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(GateOwner);
          },
      )
      .hooks({
        beforeUpdate: (draft, { changes }) => {
          steps.push(`before:${JSON.stringify(changes)}`);
          return draft.patch({ label: "moved" });
        },
        afterUpdate: (record) => {
          steps.push(`after:${record.label}`);
        },
      })
      .base() {}
    const adapter = new FakeAdapter(
      { gate_owners: [{ id: 1, name: "a" }], gate_badges: [{ id: 1, owner_id: 1, label: "b" }] },
      { models: [GateOwner, GateBadge] },
    );
    const badge = (await GateBadge.on(adapter).find(1))!;
    const owner = await GateOwner.on(adapter).create({ name: "n", badge });
    expect(steps).toEqual(['before:{"ownerId":2}', "after:moved"]);
    expect(owner.badge.label).toBe("moved");
    expect(owner.badge.ownerId).toBe(2);
  });

  test("changes on an as member under the columns layout reaches the owner's child, not another model's child with the same id", async () => {
    const adapter = new FakeAdapter(
      {
        ...seed(),
        notes: [
          { id: 1, subject_type: "PaymentMethod", subject_id: 1, body: "pm" },
          { id: 2, subject_type: "User", subject_id: 1, body: "u" },
        ],
      },
      { models: [User, Note, PaymentMethod, Profile] },
    );
    const user = (await User.on(adapter).find(1))!;
    const next = await user.update({ pinnedNote: Note.changes({ body: "edited" }) });
    expect(next.pinnedNote!.id).toBe(2);
    expect(adapter.tables["notes"]![0]!["body"]).toBe("pm");
    expect(adapter.tables["notes"]![1]!["body"]).toBe("edited");
  });

  test("an inline insert into a code-split target resolves the target before the row", async () => {
    class SplitCharge extends Model.define("SplitCharge", "split_charges", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      methodId: Column.Int32.pipe(Column.foreignKey(() => SplitMethod)),
      amount: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            method = Association.belongsTo(codeSplit(SplitMethod));
          },
      )
      .base() {}
    class SplitMethod extends Model.define("SplitMethod", "split_methods", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      kind: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            charges = Association.hasMany(codeSplit(SplitCharge), { inverse: (c) => c.method });
          },
      )
      .base() {}
    const adapter = new FakeAdapter({ split_charges: [], split_methods: [] }, { models: [SplitCharge, SplitMethod] });
    const charge = await SplitCharge.on(adapter).create({ amount: 1, method: { kind: "card" } });
    expect(charge.method.kind).toBe("card");
    expect(charge.methodId).toBe(1);
    const method = await SplitMethod.on(adapter).create({ kind: "bank", charges: [{ amount: 2 }] });
    expect(method.charges[0]!.methodId).toBe(2);
  });

  test("a bigint parent id reaches the children decoded, and a json reference already pointing at the receiver is recognized", async () => {
    class BigParent extends Model.define("BigParent", "big_parents", {
      id: Column.Int64.bigint.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            children = Association.hasMany(BigChild, { inverse: (b) => b.parent });
            sticker = Association.hasOne(Sticker, { inverse: (s) => s.holder });
          },
      )
      .base() {}
    class BigChild extends Model.define("BigChild", "big_children", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      bigParentId: Column.Int64.bigint.pipe(Column.foreignKey(() => BigParent)),
      code: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            parent = Association.belongsTo(BigParent, { foreignKey: () => this.bigParentId });
          },
      )
      .base() {}
    class Sticker extends Model.define("Sticker", "stickers", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      holderRef: Column.Nullable(Column.PolymorphicRef.json(() => [BigParent])),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            holder = Association.belongsTo.polymorphic([BigParent]);
          },
      )
      .base() {}
    const adapter = new FakeAdapter(
      {
        big_parents: [{ id: 1, name: "p" }],
        big_children: [],
        stickers: [{ id: 1, holder_ref: JSON.stringify({ id: "1", type: "BigParent" }), label: "s" }],
      },
      { models: [BigParent, BigChild, Sticker] },
    );
    const created = await BigParent.on(adapter).create({ name: "q", children: [{ code: "a" }] });
    expect(typeof created.id).toBe("bigint");
    expect(created.children[0]!.bigParentId).toBe(created.id);
    const parent = (await BigParent.on(adapter).find(1n))!;
    const sticker = (await Sticker.on(adapter).find(1))!;
    adapter.calls = [];
    const same = await parent.update({ name: "r", sticker });
    expect(log(adapter)).toEqual(["update:big_parents"]);
    expect(same.sticker).not.toBe(sticker);
    expect(Model.is(same.sticker.holder, BigParent) && same.sticker.holder.name === "r").toBe(true);
  });

  test("inside a joined transaction the after-hook's record is the record returned", async () => {
    let seen: unknown;
    class GateAudit extends Model.define("GateAudit", "gate_audits", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      line: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            entries = Association.hasMany(GateEntry, { inverse: (e) => e.gateAudit });
          },
      )
      .hooks({
        afterCreate: (record) => {
          seen = record;
        },
      })
      .base() {}
    class GateEntry extends Model.define("GateEntry", "gate_entries", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      gateAuditId: Column.Int32.pipe(Column.foreignKey(() => GateAudit)),
      note: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            gateAudit = Association.belongsTo(GateAudit);
          },
      )
      .base() {}
    const adapter = new FakeAdapter({ gate_audits: [], gate_entries: [] }, { models: [GateAudit, GateEntry] });
    const plain = await Effect.runPromise(
      Orm.transactionOver(adapter, (tx) => GateAudit.on(tx).create({ line: "a" })),
    );
    expect(plain).toBe(seen);
    const nested = await Effect.runPromise(
      Orm.transactionOver(adapter, (tx) => GateAudit.on(tx).create({ line: "b", entries: [{ note: "n" }] })),
    );
    expect(nested).toBe(seen);
    expect(nested.entries).toHaveLength(1);
  });
});
