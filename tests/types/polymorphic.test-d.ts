import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { Note, PaymentMethod, User } from "../helpers/models.js";

type UserRecord = Model.RecordType<User>;
type MethodRecord = Model.RecordType<PaymentMethod>;

describe("polymorphic associations", () => {
  test("a bare polymorphic member is a lazy union", async () => {
    const note = (await Note.first())!;
    // awaiting the maybe-loaded union yields the record either way (the
    // loaded arm keeps its phantom, so this is a match, not an identity)
    const subject = await note.subject;
    expectTypeOf(subject).toMatchTypeOf<UserRecord | MethodRecord>();
    // @ts-expect-error — not loaded: no synchronous member access
    void note.subject.id;
  });

  test("a loaded polymorphic member is the union, narrowed by Model.is", async () => {
    const note = (await Note.includes({ subject: {} }).first())!;
    // common columns are directly accessible on the union
    expectTypeOf(note.subject.id).toEqualTypeOf<
      (Column.Branded<number, "int32"> & Brand.Brand<"User.id">) | (Column.Branded<number, "int32"> & Brand.Brand<"PaymentMethod.id">)
    >();
    // @ts-expect-error — email exists on only one branch: narrow first
    void note.subject.email;
    if (Model.is(note.subject, User)) {
      expectTypeOf(note.subject.email).toEqualTypeOf<Column.Branded<string, "text">>();
      // the record type survives whole — associations still there
      void note.subject.paymentMethods.cards();
    } else {
      expectTypeOf(note.subject.kind).toEqualTypeOf<Column.Branded<"card" | "bank", "text">>();
    }
    // still awaitable when loaded (await returns the loaded value itself)
    const awaited = await note.subject;
    expectTypeOf(awaited).toMatchTypeOf<UserRecord | MethodRecord>();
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

  test("polymorphic include branches load whole or not at all", () => {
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

  test("`as` must select a polymorphic belongsTo member", () => {
    class Plain extends Model.define("Plain", "plains", {
      id: Column.Int32,
      ownerId: Column.Int32,
    }).base() {
      owner = Association.belongsTo(User);
    }
    class Owner extends Model.define("Owner", "owners", {
      id: Column.Int32,
    }).base() {
      // @ts-expect-error — `owner` is a regular belongsTo, not polymorphic
      plains = Association.hasMany(Plain, { as: (p) => p.owner });
      // @ts-expect-error — a column is not an association at all
      plains2 = Association.hasMany(Plain, { as: (p) => p.ownerId });
    }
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

  test("polymorphic members are not criteria columns", () => {
    // @ts-expect-error — associations are not criteria
    void Note.where({ subject: {} });
  });

  test("belongsTo.polymorphic takes classes; the plain door refuses a list; pickers are typed", () => {
    class Owner extends Model.define("Owner", "owners", { id: Column.Int32 }).base() {}
    class Widget extends Model.define("Widget", "widgets", { id: Column.String }).base() {}
    class Tag extends Model.define("Tag", "tags", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns("subject", () => [Owner, Widget]),
      kind: Column.Literal("Owner", "Widget"),
      wrongKind: Column.Literal("Owner"),
      ref: Column.Nullable(Column.PolymorphicRef.delimited()),
      plain: Column.String,
      label: Column.String,
    }).base() {
      subject = Association.belongsTo.polymorphic([Owner, Widget]);
      byPair = Association.belongsTo.polymorphic([Owner, Widget], {
        type: () => this.subjectType,
        id: () => this.subjectId,
      });
      byLiteral = Association.belongsTo.polymorphic([Owner, Widget], {
        type: () => this.kind,
        id: () => this.subjectId,
      });
      byRef = Association.belongsTo.polymorphic([Owner, Widget], { ref: () => this.ref });
      // @ts-expect-error the literal union must equal the targets' names
      bad1 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.wrongKind, id: () => this.subjectId });
      // @ts-expect-error a plain string column is not a discriminator
      bad2 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.plain, id: () => this.subjectId });
      // @ts-expect-error the ref must carry the preset brand
      bad3 = Association.belongsTo.polymorphic([Owner, Widget], { ref: () => this.plain });
      // @ts-expect-error the id must be an id-kinded column
      bad4 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.kind, id: () => this.label as unknown as boolean });
      // @ts-expect-error the layout options are gone
      bad5 = Association.belongsTo.polymorphic([Owner, Widget], { layout: "json" });
      // @ts-expect-error a class list in the plain door points at .polymorphic
      bad6 = Association.belongsTo([Owner, Widget]);
    }
    void Tag;
  });
});
