import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Reflect_ from "../../src/model/Reflect.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { Note, PaymentMethod, User, seed } from "../helpers/models.js";

describe("polymorphic columns must be the presets", () => {
  test("a plain literal type column is refused by name at reflection, with the cure", () => {
    class Bookmark extends Model.define("Bookmark", "bookmarks", {
      id: Column.Int32,
      subjectType: Column.Literal("User", "PaymentMethod"),
      subjectId: Column.Int32.pipe(Column.foreignKey(() => [User, PaymentMethod])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
          },
      )
      .base() {}
    expect(() => Reflect_.of(Bookmark)).toThrow(
      /"subject" on Bookmark: the type column "subjectType" is not a Column\.PolymorphicRef\.discriminator; declare it with Column\.PolymorphicRef\.discriminator\(\(\) => \[User, PaymentMethod\]\) or the columns spread\./,
    );
    class Picked extends Model.define("Picked", "pickeds", {
      id: Column.Int32,
      kind: Column.Literal("User", "PaymentMethod"),
      ref: Column.Int32.pipe(Column.foreignKey(() => [User, PaymentMethod])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([User, PaymentMethod], {
              type: () => this.kind as never,
              id: () => this.ref,
            });
          },
      )
      .base() {}
    expect(() => Reflect_.of(Picked)).toThrow(/"subject" on Picked: the type column "kind" is not a Column\.PolymorphicRef\.discriminator/);
  });

  test("an id column missing a target's tag is refused by name at resolution, with the cure", async () => {
    class Partial_ extends Model.define("Partial", "partials", {
      id: Column.Int32,
      subjectType: Column.PolymorphicRef.discriminator(() => [User, PaymentMethod]),
      subjectId: Column.Int32.pipe(Column.foreignKey(() => User)) as never,
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
          },
      )
      .base() {}
    const partial = Reflect_.of(Partial_).associations.get("subject")! as Association.PolymorphicBelongsTo<any>;
    await expect(Reflect_.polymorphicTargets(Partial_, "subject", partial)).rejects.toThrow(
      /"subject" on Partial: the id column "subjectId" is tagged \[User\.id\], which does not include every target's tag \[User\.id, PaymentMethod\.id\]; tag it with the list form, Column\.Int32\.pipe\(Column\.foreignKey\(\(\) => \[User, PaymentMethod\]\)\), or use the columns spread\./,
    );
    class Untagged extends Model.define("Untagged", "untaggeds", {
      id: Column.Int32,
      subjectType: Column.PolymorphicRef.discriminator(() => [User, PaymentMethod]),
      subjectId: Column.Int32 as never,
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
          },
      )
      .base() {}
    const untagged = Reflect_.of(Untagged).associations.get("subject")! as Association.PolymorphicBelongsTo<any>;
    await expect(Reflect_.polymorphicTargets(Untagged, "subject", untagged)).rejects.toThrow(
      /"subject" on Untagged: the id column "subjectId" is untagged, so it does not include every target's tag \[User\.id, PaymentMethod\.id\]/,
    );
  });

  test("a pair id column whose value type is not every target's id type is refused by name at resolution, with the cure", async () => {
    // the type refuses these declarations too; the casts reach the runtime check
    class Doc extends Model.define("Doc", "docs", { id: Column.String }).base() {}
    class Mixed extends Model.define("Mixed", "mixeds", {
      id: Column.Int32,
      subjectType: Column.PolymorphicRef.discriminator(() => [User, Doc]),
      subjectId: Column.Int32.pipe(Column.foreignKey(() => [User, Doc])) as never,
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([User, Doc]);
          },
      )
      .base() {}
    const mixed = Reflect_.of(Mixed).associations.get("subject")! as Association.PolymorphicBelongsTo<any>;
    const refusal =
      /"subject" on Mixed: the id column "subjectId" is a Column\.Int32 column but Doc's id is a Column\.String column; a foreign key holds its target's id, so declare the column with Doc's id constructor \(every target's id must share it\)\./;
    await expect(Reflect_.polymorphicTargets(Mixed, "subject", mixed)).rejects.toThrow(refusal);
    // the ref reader runs the same check
    const local = new FakeAdapter({ ...seed(), mixeds: [{ id: 1, subject_type: "User", subject_id: 1 }] });
    const record = (await Mixed.on(local).find(1))!;
    expect(() => record.subject.ref).toThrow(refusal);
    // the keyed spread's id column is checked the same way
    // @ts-expect-error Doc's id is a string, the spread's default id column an Int32
    class Spread extends Model.define("Spread", "spreads", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [User, Doc]),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([User, Doc]);
          },
      )
      .base() {}
    const spread = Reflect_.of(Spread).associations.get("subject")! as Association.PolymorphicBelongsTo<any>;
    await expect(Reflect_.polymorphicTargets(Spread, "subject", spread)).rejects.toThrow(
      /"subject" on Spread: the id column "subjectId" is a Column\.Int32 column but Doc's id is a Column\.String column/,
    );
    // the two Int64 modes are two value types of one kind
    class Big extends Model.define("Big", "bigs", { id: Column.Int64.number }).base() {}
    class Mode extends Model.define("Mode", "modes", {
      id: Column.Int32,
      subjectType: Column.PolymorphicRef.discriminator(() => [Big]),
      subjectId: Column.Int64.bigint.pipe(Column.foreignKey(() => [Big])) as never,
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Big]);
          },
      )
      .base() {}
    const mode = Reflect_.of(Mode).associations.get("subject")! as Association.PolymorphicBelongsTo<any>;
    await expect(Reflect_.polymorphicTargets(Mode, "subject", mode)).rejects.toThrow(
      /"subject" on Mode: the id column "subjectId" is a Column\.Int64\.bigint column but Big's id is a Column\.Int64\.number column/,
    );
  });

  test("a code-split target is checked against the id column once it settles", async () => {
    class Doc extends Model.define("SplitDoc", "split_docs", { id: Column.String }).base() {}
    let settle: (cls: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (settle = resolve));
    const targets = [User, () => pending] as unknown as [typeof User, typeof PaymentMethod];
    class Split extends Model.define("SplitMixed", "split_mixeds", {
      id: Column.Int32,
      subjectType: Column.PolymorphicRef.discriminator(
        (() => [User, pending]) as unknown as () => [typeof User, typeof PaymentMethod],
      ),
      subjectId: Column.Int32.pipe(
        Column.foreignKey((() => [User, pending]) as unknown as () => readonly [typeof User, typeof PaymentMethod]),
      ),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic(targets);
          },
      )
      .base() {}
    const split = Reflect_.of(Split).associations.get("subject")! as Association.PolymorphicBelongsTo<any>;
    const resolving = Reflect_.polymorphicTargets(Split, "subject", split);
    settle(Doc);
    await expect(resolving).rejects.toThrow(
      /"subject" on SplitMixed: the id column "subjectId" is a Column\.Int32 column but SplitDoc's id is a Column\.String column/,
    );
  });

  test("a split element of the id column's list settles before the check", async () => {
    let settle: (cls: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (settle = resolve));
    class Split extends Model.define("Split", "splits", {
      id: Column.Int32,
      subjectType: Column.PolymorphicRef.discriminator(() => [User, PaymentMethod]),
      subjectId: Column.Int32.pipe(
        Column.foreignKey((() => [User, pending]) as unknown as () => readonly [typeof User, typeof PaymentMethod]),
      ),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
          },
      )
      .base() {}
    const split = Reflect_.of(Split).associations.get("subject")! as Association.PolymorphicBelongsTo<any>;
    const resolving = Reflect_.polymorphicTargets(Split, "subject", split);
    settle(PaymentMethod);
    expect(await resolving).toEqual([User, PaymentMethod]);
    // a stacked extra tag on the id column is fine: the targets' tags are among it
    class Extra extends Model.define("Extra", "extras", {
      id: Column.Int32,
      subjectType: Column.PolymorphicRef.discriminator(() => [User]),
      subjectId: Column.Int32.pipe(Column.foreignKey(() => User), Column.foreignKey(() => PaymentMethod)),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([User]);
          },
      )
      .base() {}
    const extra = Reflect_.of(Extra).associations.get("subject")! as Association.PolymorphicBelongsTo<any>;
    expect(await Reflect_.polymorphicTargets(Extra, "subject", extra)).toEqual([User]);
  });
});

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
        thingType: Column.PolymorphicRef.discriminator(() => [User, PaymentMethod]),
        thingId: Column.Int32.pipe(Column.foreignKey(() => [User, PaymentMethod])),
      })
        .associations(
          (Base) =>
            class extends Base {
              thing = Association.belongsTo.polymorphic([User, PaymentMethod]);
            },
        )
        .base() {}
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

  describe("the ref reader", () => {
    test("reads the stored reference off the row with no statement", async () => {
      const [userNote, methodNote, orphan] = await Note.on(adapter).find(1, 2, 5);
      adapter.calls = [];
      expect(userNote!.subject.ref).toEqual({ type: "User", id: 1 });
      expect(methodNote!.subject.ref).toEqual({ type: "PaymentMethod", id: 1 });
      expect(orphan!.subject.ref).toBeUndefined();
      expect(adapter.calls).toHaveLength(0);
    });

    test("two reads on one record return the same reference object: parsed once per record and member", async () => {
      const [userNote, orphan] = await Note.on(adapter).find(1, 5);
      expect(userNote!.subject.ref).toBe(userNote!.subject.ref);
      expect(orphan!.subject.ref).toBeUndefined();
      expect(orphan!.subject.ref).toBeUndefined();
    });

    test("ref runs the declared-targets checks the load runs, before resolving the type", async () => {
      class Mismatch extends Model.define("Mismatch", "mismatches", {
        id: Column.Int32,
        subjectType: Column.PolymorphicRef.discriminator(() => [User]),
        subjectId: Column.Int32.pipe(Column.foreignKey(() => [User, PaymentMethod])),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
            },
        )
        .base() {}
      class Half extends Model.define("Half", "halves", {
        id: Column.Int32,
        subjectType: Column.PolymorphicRef.discriminator(() => [User, PaymentMethod]),
        subjectId: Column.Int32.pipe(Column.foreignKey(() => User)) as never,
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
            },
        )
        .base() {}
      const local = new FakeAdapter({
        ...seed(),
        mismatches: [{ id: 1, subject_type: "User", subject_id: 1 }],
        halves: [{ id: 1, subject_type: "User", subject_id: 1 }],
      });
      const mismatch = (await Mismatch.on(local).find(1))!;
      expect(() => mismatch.subject.ref).toThrow(
        /"subject" on Mismatch: the discriminator column "subjectType" names \[User\] but the association targets \[User, PaymentMethod\]/,
      );
      const half = (await Half.on(local).find(1))!;
      expect(() => half.subject.ref).toThrow(
        /"subject" on Half: the id column "subjectId" is tagged \[User\.id\], which does not include every target's tag/,
      );
    });

    test("on a code-split member, ref is refused by name until the member settles, then reads", async () => {
      let settleUser: (cls: unknown) => void = () => {};
      let settleMethod: (cls: unknown) => void = () => {};
      const pendingUser = new Promise<unknown>((resolve) => (settleUser = resolve));
      const pendingMethod = new Promise<unknown>((resolve) => (settleMethod = resolve));
      // the babel emission's shape: a thunk per target and fresh promises per thunk call
      const targets = [() => pendingUser, () => pendingMethod] as unknown as [typeof User, typeof PaymentMethod];
      class Split extends Model.define("SplitNote", "split_notes", {
        id: Column.Int32,
        thingType: Column.Nullable(
          Column.PolymorphicRef.discriminator((() => [pendingUser, pendingMethod]) as unknown as () => [typeof User, typeof PaymentMethod]),
        ),
        thingId: Column.Nullable(
          Column.Int32.pipe(Column.foreignKey((() => [pendingUser, pendingMethod]) as unknown as () => [typeof User, typeof PaymentMethod])),
        ),
      })
        .associations(
          (Base) =>
            class extends Base {
              thing = Association.belongsTo.polymorphic(targets);
            },
        )
        .base() {}
      const local = new FakeAdapter({
        ...seed(),
        split_notes: [
          { id: 1, thing_type: "User", thing_id: 1 },
          { id: 2, thing_type: null, thing_id: null },
        ],
      });
      const record = (await Split.on(local).find(1))!;
      expect(() => record.thing.ref).toThrow(/"thing" on SplitNote: ref was read before the member's split targets settled; await the member once and read ref after/);
      // a null reference needs no target to read: undefined before the targets settle
      const unassigned = (await Split.on(local).find(2))!;
      expect(unassigned.thing.ref).toBeUndefined();
      settleUser(User);
      settleMethod(PaymentMethod);
      // the load is the cure: it resolves and checks everything, and ref reads from then on
      expect((await record.thing)!.id).toBe(1);
      expect(record.thing.ref).toEqual({ type: "User", id: 1 });
      // a second record of the same model reads without a load of its own
      const other = (await Split.on(local).find(1))!;
      expect(other.thing.ref).toEqual({ type: "User", id: 1 });
    });

    test("a discriminator that lists a target twice is refused by name", async () => {
      class Twice extends Model.define("TwiceNote", "twice_notes", {
        id: Column.Int32,
        thingType: Column.PolymorphicRef.discriminator(() => [User, User]),
        thingId: Column.Int32.pipe(Column.foreignKey(() => [User, PaymentMethod])),
      })
        .associations(
          (Base) =>
            class extends Base {
              thing = Association.belongsTo.polymorphic([User, PaymentMethod]);
            },
        )
        .base() {}
      const twice = Reflect_.of(Twice).associations.get("thing")! as Association.PolymorphicBelongsTo<any>;
      await expect(Reflect_.polymorphicTargets(Twice, "thing", twice)).rejects.toThrow(
        /"thing" on TwiceNote: the discriminator column "thingType" names User twice; list each target once/,
      );
      const local = new FakeAdapter({ ...seed(), twice_notes: [{ id: 1, thing_type: "User", thing_id: 1 }] });
      const record = (await Twice.on(local).find(1))!;
      expect(() => record.thing.ref).toThrow(/names User twice/);
    });

    test("a stored type no declared target claims fails as the load does", async () => {
      class Untyped extends Model.define("Untyped", "untyped_notes", {
        id: Column.Int32,
        thingType: Column.PolymorphicRef.discriminator(() => [User, PaymentMethod]),
        thingId: Column.Int32.pipe(Column.foreignKey(() => [User, PaymentMethod])),
      })
        .associations(
          (Base) =>
            class extends Base {
              thing = Association.belongsTo.polymorphic([User, PaymentMethod]);
            },
        )
        .base() {}
      const local = new FakeAdapter({
        ...seed(),
        untyped_notes: [{ id: 1, thing_type: "Ghost", thing_id: 1 }],
      });
      const record = (await Untyped.on(local).find(1))!;
      expect(() => record.thing.ref).toThrow(
        expect.objectContaining({
          _tag: "DecodeFailed",
          model: "Untyped",
          cause: expect.objectContaining({ _tag: "UnknownPolymorphicType", key: "thing", type: "Ghost" }),
        }),
      );
    });
  });

  describe("polymorphic belongsTo (preload)", () => {
    test("includes({subject: {}}) serves each row's own class synchronously", async () => {
      const notes = await Note.on(adapter).includes({ subject: {} }).find(1, 2);
      adapter.calls = [];
      const user = notes[0]!.subject!;
      expect(user).toBeInstanceOf(User);
      expect(user.id).toBe(1);
      const method = notes[1]!.subject!;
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
