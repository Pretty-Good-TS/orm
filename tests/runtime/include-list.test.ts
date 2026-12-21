import { beforeEach, describe, expect, test } from "vitest";
import { Effect } from "effect";
import type Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { Charge, Note, PaymentMethod, User, seed } from "../helpers/models.js";

// SomeModel.include(records, spec): record.include for a list
// (immutable-records.md "A list of records"). One statement per distinct
// adapter and loaded state, new records in input order, the inputs
// untouched.

let adapter: FakeAdapter;
beforeEach(() => {
  adapter = new FakeAdapter(seed());
});
const statements = (on: FakeAdapter = adapter) =>
  on.calls.filter((call) => call.method === "select").map((call) => (call as unknown as { query: Query.Select }).query);

describe("the result", () => {
  test("equals record.include on each input, in input order, as new records", async () => {
    const methods = await PaymentMethod.on(adapter).order((pm) => pm.id, "desc").all();
    adapter.calls = [];
    const loaded = await PaymentMethod.include(methods, { charges: {}, user: {} });
    expect(statements()).toHaveLength(1);
    expect(json(statements()[0]!.conditions)).toEqual([
      { operand: { column: "id" }, op: "in", value: [4, 3, 2, 1] },
    ]);
    expect(loaded.map((pm) => pm.id)).toEqual([4, 3, 2, 1]);
    for (const [index, input] of methods.entries()) {
      const one = await input.include({ charges: {}, user: {} });
      expect(loaded[index]).not.toBe(input);
      expect(loaded[index]!.toJSON()).toEqual(one.toJSON());
    }
    // the inputs are untouched
    expect("charges" in methods[0]!.toJSON()).toBe(false);
  });

  test("an empty list returns an empty list and runs no statement", async () => {
    expect(await User.include([], { paymentMethods: {} })).toEqual([]);
    expect(await User.include.keepColumns([], { paymentMethods: {} })).toEqual([]);
    expect(adapter.calls).toEqual([]);
  });

  test("it is lazy, and yields as an Effect", async () => {
    const users = await User.on(adapter).all();
    adapter.calls = [];
    const pending = User.include(users, [{ paymentMethods: {} }, { profile: {} }]);
    expect(adapter.calls).toEqual([]);
    const loaded = await Effect.runPromise(pending);
    expect(loaded.map((user) => user.paymentMethods.length)).toEqual([3, 1]);
    expect(loaded[0]!.profile?.bio).toBe("hi");
    expect(statements()).toHaveLength(1);
  });
});

describe("statements and loaded state", () => {
  test("each output serves its own I & I2; one statement per loaded state", async () => {
    const bare = await User.on(adapter).all();
    const withProfile = await User.on(adapter).includes({ profile: {} }).all();
    adapter.calls = [];
    // a list of mixed loaded states is typed by the accepting form
    const mixed: Model.RecordType<User>[] = [bare[0]!, withProfile[0]!, bare[1]!, withProfile[1]!];
    const loaded = await User.include(mixed, { paymentMethods: {} });
    expect(statements()).toHaveLength(2);
    expect(statements().map((query) => query.includes.map((node) => node.key).sort())).toEqual([
      ["paymentMethods"],
      ["paymentMethods", "profile"],
    ]);
    expect(loaded.map((user) => user.id)).toEqual([1, 1, 2, 2]);
    expect(loaded.every((user) => Array.isArray(user.paymentMethods))).toBe(true);
    // a record never gains a branch from another record's loaded state
    expect(loaded.map((user) => "profile" in user.toJSON())).toEqual([false, true, false, true]);
  });

  test("records loaded with the same plain includes in separate queries share one statement", async () => {
    const first = (await User.on(adapter).includes({ paymentMethods: { charges: {} } }).find(1))!;
    const second = (await User.on(adapter).includes({ paymentMethods: { charges: {} } }).find(2))!;
    adapter.calls = [];
    const loaded = await User.include([first, second], { profile: {} });
    expect(statements().filter((query) => query.table === "users")).toHaveLength(1);
    expect(loaded.map((user) => user.paymentMethods.length)).toEqual([3, 1]);
  });

  test("an empty list still checks its spec", async () => {
    await expect(User.include([], { nope: {} } as never)).rejects.toThrow(/nope/);
    expect(adapter.calls).toEqual([]);
  });

  test("bare records from different queries share one statement", async () => {
    const first = (await User.on(adapter).find(1))!;
    const second = (await User.on(adapter).find(2))!;
    adapter.calls = [];
    await User.include([first, second], { profile: {} });
    expect(statements()).toHaveLength(1);
  });

  test("records over different adapters load over their own", async () => {
    const other = new FakeAdapter(seed());
    other.tables["users"]![1]!["email"] = "other@x.com";
    const here = (await User.on(adapter).find(1))!;
    const there = (await User.on(other).find(2))!;
    adapter.calls = [];
    other.calls = [];
    const loaded = await User.include([there, here], { paymentMethods: {} });
    expect(loaded.map((user) => user.email)).toEqual(["other@x.com", "a@x.com"]);
    expect(statements(adapter)).toHaveLength(1);
    expect(statements(other)).toHaveLength(1);
  });

  test("annotations and aggregates refresh, and annotation specs ride", async () => {
    const spec = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }));
    const methods = await PaymentMethod.on(adapter).includes(spec).order((pm) => pm.id).all();
    adapter.tables["charges"]!.push({ id: 9, payment_method_id: 2, amount: 1 });
    adapter.calls = [];
    const loaded = await PaymentMethod.include(methods, { user: {} });
    expect(statements()).toHaveLength(1);
    expect(loaded.map((pm) => pm.n)).toEqual([2, 1, 1, 0]);
    expect(methods.map((pm) => pm.n)).toEqual([2, 0, 1, 0]);
  });
});

describe("columns and sharing", () => {
  test("the plain surface refetches columns; keepColumns keeps each input's own, routing columns excepted", async () => {
    const charges = await Charge.on(adapter).order((c) => c.id).all();
    adapter.tables["charges"]![0]!["amount"] = 999;
    adapter.tables["charges"]![0]!["payment_method_id"] = 3;
    const plain = await Charge.include(charges, { paymentMethod: {} });
    expect(plain[0]!.amount).toBe(999);
    const kept = await Charge.include.keepColumns(charges, { paymentMethod: {} });
    expect(kept[0]!.amount).toBe(100);
    // the routing column follows the fetched row, so the key and the branch agree
    expect(kept[0]!.paymentMethodId).toBe(3);
    expect(kept[0]!.paymentMethod.id).toBe(3);
    expect(charges[0]!.amount).toBe(100);
  });

  test("within one statement a row materializes once: shared children, and one output for a repeated id", async () => {
    const charges = await Charge.on(adapter).order((c) => c.id).all();
    const loaded = await Charge.include([...charges, charges[0]!], { paymentMethod: {} });
    expect(loaded[0]!.paymentMethod).toBe(loaded[1]!.paymentMethod);
    expect(loaded[0]!.paymentMethod).not.toBe(loaded[2]!.paymentMethod);
    expect(loaded[3]).toBe(loaded[0]);
  });

  test("under keepColumns two inputs with one id get separate outputs over shared children", async () => {
    const before = (await Charge.on(adapter).find(1))!;
    adapter.tables["charges"]![0]!["amount"] = 7;
    const after = (await Charge.on(adapter).find(1))!;
    adapter.calls = [];
    const kept = await Charge.include.keepColumns([before, after], { paymentMethod: {} });
    expect(statements()).toHaveLength(1);
    expect(kept[0]).not.toBe(kept[1]);
    expect(kept.map((charge) => charge.amount)).toEqual([100, 7]);
    expect(kept[0]!.paymentMethod).toBe(kept[1]!.paymentMethod);
  });

  test("a polymorphic branch loads per record", async () => {
    const notes = await Note.on(adapter).order((n) => n.id).all();
    const loaded = await Note.include(notes, { subject: {} });
    expect(loaded.map((note) => note.subject?.constructor.name)).toEqual(
      await Promise.all(notes.map(async (note) => (await note.include({ subject: {} })).subject?.constructor.name)),
    );
  });
});

describe("refusals", () => {
  test("a row that no longer exists is refused, naming every missing id", async () => {
    const methods = await PaymentMethod.on(adapter).order((pm) => pm.id).all();
    adapter.tables["payment_methods"] = adapter.tables["payment_methods"]!.filter((row) => row["id"] === 1 || row["id"] === 3);
    await expect(PaymentMethod.include(methods, { charges: {} })).rejects.toThrow(
      /the underlying PaymentMethod rows \(ids 2, 4\) no longer exist/,
    );
  });

  test("a record of another model is refused by name, before any statement", async () => {
    const user = (await User.on(adapter).find(1))!;
    const method = (await PaymentMethod.on(adapter).find(1))!;
    adapter.calls = [];
    await expect(User.include([user, method] as never, {})).rejects.toThrow(
      /User\.include\(records, \.\.\.\): element 1 is a PaymentMethod record\. Call PaymentMethod\.include/,
    );
    await expect(User.include.keepColumns([{ id: 1 }] as never, {})).rejects.toThrow(
      /User\.include\.keepColumns\(records, \.\.\.\): element 0 is not a record/,
    );
    await expect(User.include(user as never, {})).rejects.toThrow(/takes an array of User records/);
    expect(adapter.calls).toEqual([]);
  });

  test("a record with no id is refused by name", async () => {
    const user = (await User.on(adapter).find(1))!;
    const blank = Object.create(user, { id: { value: undefined } });
    await expect(User.include([blank] as never, {})).rejects.toThrow(/element 0 has no "id" column value/);
  });
});
