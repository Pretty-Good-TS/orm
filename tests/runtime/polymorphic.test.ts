import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { Note, PaymentMethod, User, seed } from "../helpers/models.js";

describe("polymorphic associations", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });

  describe("polymorphic belongsTo (lazy)", () => {
    test("resolves each row to the class its type column names", async () => {
      const [userNote, methodNote] = await Note.on(adapter).find(1, 2);
      const subject1 = await userNote!.subject;
      if (!(subject1 instanceof User)) throw new Error("expected a User");
      expect(subject1.email).toBe("a@x.com");
      const subject2 = await methodNote!.subject;
      if (!(subject2 instanceof PaymentMethod))
        throw new Error("expected a PaymentMethod");
      expect(subject2.kind).toBe("card");
    });

    test("queries the named target table by the id column", async () => {
      const note = await Note.on(adapter).find(2);
      adapter.calls = [];
      await note!.subject;
      const query = adapter.lastSelect();
      expect(query.table).toBe("payment_methods");
      expect(query.conditions).toEqual([{ operand: { column: "id" }, op: "eq", value: 1 }]);
      expect(query.limit).toBe(1);
    });

    test("a null type/id pair resolves to undefined without querying", async () => {
      const orphan = await Note.on(adapter).find(5);
      adapter.calls = [];
      expect(await orphan!.subject).toBeUndefined();
      expect(adapter.calls).toHaveLength(0);
    });

    test("a type value no declared target claims rejects", async () => {
      class Untyped extends Model.define("Untyped", "untyped_notes", {
        id: Column.Int32,
        thingType: Column.String,
        thingId: Column.Int32,
      }).base() {
        thing = Association.belongsTo.polymorphic([User, PaymentMethod]);
      }
      const local = new FakeAdapter({
        untyped_notes: [{ id: 1, thing_type: "Ghost", thing_id: 9 }],
      });
      const record = await Untyped.on(local).find(1);
      // A stored type the program no longer declares is database drift
      // under a correct program: the typed decode failure, not a defect.
      await expect(record!.thing).rejects.toThrow(
        /Unknown polymorphic type "Ghost" for "thing" on Untyped/
      );
      await expect(record!.thing).rejects.toMatchObject({
        _tag: "DecodeFailed",
        model: "Untyped",
        cause: { _tag: "UnknownPolymorphicType", key: "thing", type: "Ghost", declared: ["User", "PaymentMethod"] },
      });
    });
  });

  describe("polymorphic belongsTo (preload)", () => {
    test("includes({subject: {}}) serves each row's own class synchronously", async () => {
      const notes = await Note.on(adapter).includes({ subject: {} }).find(1, 2);
      adapter.calls = [];
      const user = notes[0]!.subject;
      expect(user).toBeInstanceOf(User);
      expect(user.id).toBe(1);
      const method = notes[1]!.subject;
      expect(method).toBeInstanceOf(PaymentMethod);
      expect(method.id).toBe(1);
      expect(adapter.calls).toHaveLength(0);
    });

    test("the include node carries the fan-out targets", async () => {
      await Note.on(adapter).includes({ subject: {} }).all();
      const node = adapter.lastSelect().includes[0]!;
      if (node.kind !== "polymorphicBelongsTo") throw new Error("wrong kind");
      expect(node.key).toBe("subject");
      expect(node.ref).toEqual({
        layout: "columns",
        typeColumn: "subject_type",
        idColumn: "subject_id",
      });
      // no idKind: the columns layout keeps the native id column, nothing
      // is restored (single-column layouts carry it)
      expect(node.targets).toEqual([
        { type: "User", model: "User", table: "users" },
        { type: "PaymentMethod", model: "PaymentMethod", table: "payment_methods" },
      ]);
    });

    test("a null pair preloads as absent", async () => {
      const orphan = await Note.on(adapter).includes({ subject: {} }).find(5);
      expect(orphan!.subject).toBeUndefined();
    });

    test("record.include({subject: {}}) loads after the fact", async () => {
      const note = await Note.on(adapter).find(1);
      const loaded = await note!.include({ subject: {} });
      adapter.calls = [];
      expect(loaded.subject).toBeInstanceOf(User);
      expect(adapter.calls).toHaveLength(0);
    });

    test("scope expressions and children on a polymorphic branch reject", async () => {
      await expect(
        Note.on(adapter)
          .includes({ subject: Note.scopes.short as never })
          .all()
      ).rejects.toThrow(/can only be included whole/);
      await expect(
        Note.on(adapter)
          .includes({ subject: { profile: {} } as never })
          .all()
      ).rejects.toThrow(/can only be included whole/);
    });
  });

  describe("hasMany/hasOne through `as`", () => {
    test("lazy loads filter by both the id and the type column", async () => {
      const user = (await User.on(adapter).first())!;
      adapter.calls = [];
      const notes = await user.notes;
      expect(notes.map((n) => n.id)).toEqual([1, 3]);
      const query = adapter.lastSelect();
      expect(query.table).toBe("notes");
      expect(query.conditions).toEqual([
        { operand: { column: "subject_id" }, op: "eq", value: 1 },
        { operand: { column: "subject_type" }, op: "eq", value: "User" },
      ]);
    });

    test("two owners with the same id stay separate", async () => {
      // PaymentMethod 1 and User 1 share subject_id = 1; the type column
      // routes each note to exactly one owner.
      const method = (await PaymentMethod.on(adapter).find(1))!;
      const notes = await method.notes;
      expect(notes.map((n) => n.id)).toEqual([2]);
    });

    test("preloads carry the type filter in the include node", async () => {
      const user = (await User.on(adapter).includes({ notes: {} }).find(1))!;
      const node = adapter.lastSelect().includes[0]!;
      if (node.kind === "polymorphicBelongsTo" || node.kind === "aggregate") throw new Error("wrong kind");
      expect(node.foreignKey).toBe("subject_id");
      expect(node.conditions).toEqual([
        { operand: { column: "subject_type" }, op: "eq", value: "User" },
      ]);
      adapter.calls = [];
      expect(user.notes.map((n) => n.id)).toEqual([1, 3]);
      expect(adapter.calls).toHaveLength(0);
    });

    test("scoped preloads through `as` follow the normal serving rules", async () => {
      const method = (await PaymentMethod.on(adapter)
        .includes({ notes: Note.scopes.short })
        .find(1))!;
      adapter.calls = [];
      expect(method.notes.short().map((n) => n.id)).toEqual([2]);
      expect(adapter.calls).toHaveLength(0);
      // the bare member is a LARGER set — stays lazy
      const all = await method.notes;
      expect(adapter.calls).toHaveLength(1);
      expect(all.map((n) => n.id)).toEqual([2]);
    });

    test("hasOne through `as` picks from the owner's branch only", async () => {
      const b = (await User.on(adapter).find(2))!;
      const pinned = await b.pinnedNote;
      expect(pinned!.id).toBe(4);
      const withPinned = (await User.on(adapter)
        .includes({ pinnedNote: {} })
        .find(1))!;
      adapter.calls = [];
      expect(withPinned.pinnedNote!.id).toBe(1);
      expect(adapter.calls).toHaveLength(0);
    });
  });
});
