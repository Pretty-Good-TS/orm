import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { Note, PaymentMethod, User } from "../helpers/models.js";

// the exact query-result types (what awaiting a lazy member yields)
type UserRecord = Model.RecordType.Strict<User>;
type MethodRecord = Model.RecordType.Strict<PaymentMethod>;

describe("polymorphic associations", () => {
  test("a bare polymorphic member is a lazy union", async () => {
    const note = (await Note.first())!;
    // awaiting the unloaded member yields exactly the record union
    // the fixture's pair is nullable, so the member may be missing (writes.md §7)
    const subject = await note.subject;
    expectTypeOf(subject).toEqualTypeOf<UserRecord | MethodRecord | undefined>();
    // @ts-expect-error — not loaded: no synchronous member access
    void note.subject.id;
  });

  test("a loaded polymorphic member is the union, narrowed by Model.is", async () => {
    const note = (await Note.includes({ subject: {} }).first())!;
    // common columns are directly accessible on the union, past the
    // nullable pair's missing arm
    expectTypeOf(note.subject!.id).toEqualTypeOf<
      | (Column.Branded<number, "int32"> & Brand.Brand<"orm/generated"> & Brand.Brand<"User.id"> & Brand.Brand<"orm/prop:id">)
      | (Column.Branded<number, "int32"> & Brand.Brand<"orm/generated"> & Brand.Brand<"PaymentMethod.id"> & Brand.Brand<"orm/prop:id">)
    >();
    // @ts-expect-error — email exists on only one branch: narrow first
    void note.subject!.email;
    if (Model.is(note.subject, User)) {
      expectTypeOf(note.subject.email).toEqualTypeOf<Column.Branded<string, "text">>();
      // the record type survives whole — associations still there
      void note.subject.paymentMethods.cards();
    } else {
      expectTypeOf(note.subject!.kind).toEqualTypeOf<Column.Branded<"card" | "bank", "text">>();
    }
    // still awaitable when loaded (await returns the loaded value itself)
    const awaited = await note.subject;
    expectTypeOf(awaited).toMatchTypeOf<UserRecord | MethodRecord | undefined>();
  });

  test("plain instanceof offers the model's columns on the true branch", async () => {
    // instanceof narrows by class derivation, which structural record types
    // fail — so it intersects: columns are usable, but the else branch does
    // not shrink. Model.is is the exact form.
    const note = (await Note.includes({ subject: {} }).first())!;
    if (note.subject instanceof User) {
      expectTypeOf(note.subject.email).toEqualTypeOf<Column.Branded<string, "text">>();
    }
  });

  test("no scope-call surface on a polymorphic handle", async () => {
    const bare = (await Note.first())!;
    // @ts-expect-error — a scope belongs to exactly one model
    void bare.subject.admins;
    const loaded = (await Note.includes({ subject: {} }).first())!;
    // @ts-expect-error — same on the loaded handle
    void loaded.subject.admins();
  });

  test("the member itself loads whole: a scope or a child belongs to one target (Preload.is)", () => {
    void Note.includes({ subject: {} });
    // @ts-expect-error — scope expressions are per-model
    void Note.includes({ subject: User.scopes.admins });
    // @ts-expect-error — a child key would have to exist on every target
    void Note.includes({ subject: { profile: {} } });
    // @ts-expect-error — Model.scoped branches are per-model too
    void Note.includes({ subject: Model.scoped(User.scopes.admins, {}) });
  });

  test("Preloaded demands work on polymorphic branches", async () => {
    const wantsSubject = (note: Preload.Resolved<typeof Note, { subject: {} }>) =>
      note;
    const loaded = (await Note.includes({ subject: {} }).first())!;
    const bare = (await Note.first())!;
    wantsSubject(loaded);
    // @ts-expect-error — un-preloaded record rejected
    wantsSubject(bare);
  });

  test("the has side's inverse selects a belongsTo or a polymorphic belongsTo member, nothing else", () => {
    class Plain extends Model.define("Plain", "plains", {
      id: Column.Int32,
      ownerId: Column.Int32,
      parentRef: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))),
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(Owner);
            pinned = Association.hasOne(Plain, { inverse: (p) => p.parent });
            parent = Association.belongsTo(Plain, { foreignKey: () => this.parentRef });
          },
      )
      .base() {}
    class Owner extends Model.define("Owner", "owners", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            // a plain belongsTo and a polymorphic member are both inverses
            plains = Association.hasMany(Plain, { inverse: (p) => p.owner });
            notes = Association.hasMany(Note, { inverse: (n) => n.subject });
            // @ts-expect-error — a column is not an association at all
            plains2 = Association.hasMany(Plain, { inverse: (p) => p.ownerId });
            // @ts-expect-error a has-side member on the child is not an inverse
            plains3 = Association.hasMany(Plain, { inverse: (p) => p.pinned });
          },
      )
      .base() {}
    void Owner;
  });

  test("has-side associations through `as` keep the full typed surface", async () => {
    const user = (await User.includes({ notes: Note.scopes.short }).first())!;
    void user.notes.short()[0];
    const bare = user.notes;
    // @ts-expect-error — the bare member is a larger set than was loaded
    void bare[0];
    expectTypeOf((await user.notes)[0]!.body).toEqualTypeOf<Column.Branded<string, "text">>();
  });

  test("the stored reference is a reader on the unloaded handle, typed per target: each arm's id is that target's id", async () => {
    const note = (await Note.first())!;
    const ref = note.subject.ref;
    // a foreign key's value type equals its target's id type (the rule
    // of 2026-10-24), so the id the pair layout decodes through the
    // owner's column is the matched target's id, in every layout
    expectTypeOf(ref).toEqualTypeOf<
      | { readonly type: "User"; readonly id: User["id"] }
      | { readonly type: "PaymentMethod"; readonly id: PaymentMethod["id"] }
      | undefined
    >();
    if (ref?.type === "User") {
      expectTypeOf(ref.type).toEqualTypeOf<"User">();
      expectTypeOf(ref.id).toEqualTypeOf<User["id"]>();
      void User.find(ref.id);
      // @ts-expect-error a User's id is not a PaymentMethod's
      void PaymentMethod.find(ref.id);
    } else if (ref !== undefined) {
      expectTypeOf(ref.type).toEqualTypeOf<"PaymentMethod">();
      expectTypeOf(ref.id).toEqualTypeOf<PaymentMethod["id"]>();
      void PaymentMethod.find(ref.id);
    }
    const loaded = (await Note.includes({ subject: {} }).first())!;
    // @ts-expect-error a loaded member is the record union itself, which has no ref
    void loaded.subject.ref;
    // the accepting form: the lazy arm carries ref, the loaded arm is the
    // record union, so a value that may be either must be narrowed first
    const read = (accepting: Model.RecordType<Note>["subject"]) => {
      // @ts-expect-error narrow first
      void accepting.ref;
      if (!Model.is(accepting, User) && !Model.is(accepting, PaymentMethod) && accepting !== undefined)
        expectTypeOf(accepting.ref).toEqualTypeOf<typeof ref>();
    };
    void read;
  });

  test("the accepting form takes a loaded, absent optional member", async () => {
    const accept = (note: Model.RecordType<Note>) => note;
    // the fixture's pair is nullable: a loaded record may hold undefined there
    accept((await Note.includes({ subject: {} }).first())!);
    accept((await Note.first())!);
  });

  test("polymorphic members are not criteria columns", () => {
    // @ts-expect-error — associations are not criteria
    void Note.where({ subject: {} });
  });

  test("belongsTo.polymorphic takes classes; the plain door refuses a list; pickers are typed", () => {
    class Owner extends Model.define("Owner", "owners", { id: Column.Int32 }).base() {}
    // the pair's id column holds every target's id, so Widget's id shares
    // its constructor; a string-keyed target is a refusal (below)
    class Widget extends Model.define("Widget", "widgets", { id: Column.Int32 }).base() {}
    class Gadget extends Model.define("Gadget", "gadgets", { id: Column.String }).base() {}
    // @ts-expect-error Gadget's id is a string, the spread's default id column an Int32
    void Model.define("Mixed", "mixeds", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Owner, Gadget]),
    });
    class Tag extends Model.define("Tag", "tags", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Owner, Widget]),
      kind: Column.PolymorphicRef.discriminator(() => [Owner, Widget]),
      wrongKind: Column.PolymorphicRef.discriminator(() => [Owner]),
      literal: Column.Literal("Owner", "Widget"),
      ref: Column.Nullable(Column.PolymorphicRef.delimited(() => [Owner, Widget])),
      plain: Column.String,
      plainId: Column.Int32,
      halfId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Owner, Widget]);
            byPair = Association.belongsTo.polymorphic([Owner, Widget], {
              type: () => this.subjectType,
              id: () => this.subjectId,
            });
            byPreset = Association.belongsTo.polymorphic([Owner, Widget], {
              type: () => this.kind,
              id: () => this.subjectId,
            });
            byRef = Association.belongsTo.polymorphic([Owner, Widget], { ref: () => this.ref });
            // @ts-expect-error the discriminator's targets must equal the member's
            bad1 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.wrongKind, id: () => this.subjectId });
            // @ts-expect-error a plain string column is not a discriminator
            bad2 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.plain, id: () => this.subjectId });
            // @ts-expect-error a plain literal column is not a discriminator either: the preset is the one form
            bad7 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.literal, id: () => this.subjectId });
            // @ts-expect-error the id column must carry every target's tag (the list form)
            bad8 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.kind, id: () => this.plainId });
            // @ts-expect-error one target's tag is not every target's
            bad9 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.kind, id: () => this.halfId });
            // @ts-expect-error the ref must carry the preset brand
            bad3 = Association.belongsTo.polymorphic([Owner, Widget], { ref: () => this.plain });
            // @ts-expect-error the id must be an id-kinded column
            bad4 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.kind, id: () => this.label as unknown as boolean });
            // @ts-expect-error the layout options are gone
            bad5 = Association.belongsTo.polymorphic([Owner, Widget], { layout: "json" });
            // @ts-expect-error a class list in the plain door points at .polymorphic
            bad6 = Association.belongsTo([Owner, Widget]);
          },
      )
      .base() {}
    // ref carries the matched target's id in every layout: under a picked
    // pair the picked id column provably holds it, under a single-column
    // layout the id is restored through the matched target's id kind
    const refs = (tag: Model.RecordType.Strict<Tag>) => {
      expectTypeOf(tag.byPair.ref).toEqualTypeOf<
        | { readonly type: "Owner"; readonly id: Model.RecordType.Strict<Owner>["id"] }
        | { readonly type: "Widget"; readonly id: Model.RecordType.Strict<Widget>["id"] }
        | undefined
      >();
      expectTypeOf(tag.byRef.ref).toEqualTypeOf<
        | { readonly type: "Owner"; readonly id: Model.RecordType.Strict<Owner>["id"] }
        | { readonly type: "Widget"; readonly id: Model.RecordType.Strict<Widget>["id"] }
        | undefined
      >();
    };
    void refs;
  });
});
