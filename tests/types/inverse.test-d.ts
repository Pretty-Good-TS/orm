import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import type Payload from "../../src/model/Payload.js";

// Inverse selectors live on the HAS side and name the belongsTo or
// polymorphic member on the child that points back; a belongsTo takes no
// inverse. The selector lands on a selector-free member, so resolution
// terminates in one hop in every topology. See
// docs/implemented/inverse-associations.md (amended 2026-10-22).
describe("inverse declarations", () => {
  test("every topology compiles: the mutual pair, two has sides to one model, hasOne with a picked key, a self reference, a polymorphic member", async () => {
    class Writer extends Model.define("Writer", "writers", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      name: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            docs = Association.hasMany(Doc, { inverse: (d) => d.author });
            reviewed = Association.hasMany(Doc, { inverse: (d) => d.reviewer });
            card = Association.hasOne(Card, { inverse: (c) => c.writer });
            badge = Association.hasOne.required(Card, { inverse: (c) => c.writer });
            notes = Association.hasMany(Note, { inverse: (n) => n.subject });
          },
      )
      .base() {}
    class Doc extends Model.define("Doc", "docs", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      authorId: Column.Int32.pipe(Column.foreignKey(() => Writer)),
      reviewedBy: Column.Int32.pipe(Column.foreignKey(() => Writer)),
      title: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            author = Association.belongsTo(Writer);
            reviewer = Association.belongsTo(Writer, { foreignKey: () => this.reviewedBy });
          },
      )
      .base() {}
    class Card extends Model.define("Card", "cards", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      writerRef: Column.Int32.pipe(Column.foreignKey(() => Writer)),
      code: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            writer = Association.belongsTo(Writer, { foreignKey: () => this.writerRef });
          },
      )
      .base() {}
    class Note extends Model.define("Note", "notes", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Writer]),
      body: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Writer]);
          },
      )
      .base() {}
    class Book extends Model.define("Book", "books", {
      id: Column.Int32.pipe(Column.primaryKey, Column.generated),
      sequelOfId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))),
      title: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            sequels = Association.hasMany(Book, { inverse: (b) => b.sequelOf });
            sequelOf = Association.belongsTo(Book, { foreignKey: () => this.sequelOfId });
          },
      )
      .base() {}
    // the descriptor carries the named member
    expectTypeOf<Writer["docs"]["inverse"]>().toEqualTypeOf<"author">();
    expectTypeOf<Writer["reviewed"]["inverse"]>().toEqualTypeOf<"reviewer">();
    expectTypeOf<Writer["card"]["inverse"]>().toEqualTypeOf<"writer">();
    expectTypeOf<Writer["badge"]["inverse"]>().toEqualTypeOf<"writer">();
    expectTypeOf<Writer["notes"]["inverse"]>().toEqualTypeOf<"subject">();
    expectTypeOf<Book["sequels"]["inverse"]>().toEqualTypeOf<"sequelOf">();
    // the injected keys of a has side are the named member's key column(s):
    // the convention key, the picked key by its stamped name, the pair
    expectTypeOf<Payload.InjectedKeys<Doc, Writer["docs"]>>().toEqualTypeOf<"authorId">();
    expectTypeOf<Payload.InjectedKeys<Doc, Writer["reviewed"]>>().toEqualTypeOf<"reviewedBy">();
    expectTypeOf<Payload.InjectedKeys<Card, Writer["card"]>>().toEqualTypeOf<"writerRef">();
    expectTypeOf<Payload.InjectedKeys<Note, Writer["notes"]>>().toEqualTypeOf<"subjectType" | "subjectId">();
    expectTypeOf<Payload.InjectedKeys<Book, Book["sequels"]>>().toEqualTypeOf<"sequelOfId">();
    // a has-side child's inline insert and bulk row (the target, the
    // narrowing, the has side) leave the injected key optional
    expectTypeOf<{} extends Pick<Payload.ChildValues<typeof Doc, {}, Writer["docs"]>, "authorId"> ? true : false>().toEqualTypeOf<true>();
    expectTypeOf<{} extends Pick<Payload.ChildRows<typeof Doc, {}, Writer["docs"]>, "authorId"> ? true : false>().toEqualTypeOf<true>();
    // so a handle create leaves the injected key out
    const writer = (await Writer.first())!;
    void writer.docs.create({ title: "t", reviewedBy: 1 });
    void writer.reviewed.create({ title: "t", authorId: 1 });
    void writer.notes.create({ body: "b" });
    const book = (await Book.first())!;
    void book.sequels.create({ title: "t" });
    void [Writer, Doc, Card, Note, Book];
  });

  test("a has side with no inverse, a wrong-kind pick, the retired options, and an inverse on a belongsTo are refused at the definition", () => {
    class A extends Model.define("A", "as", {
      id: Column.Int32,
      email: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            ok = Association.hasMany(B, { inverse: (b) => b.a });
            // @ts-expect-error a has side names its inverse; there is no default
            bare = Association.hasMany(B);
            // @ts-expect-error hasOne too
            bareOne = Association.hasOne(B);
            // @ts-expect-error hasOne.required too
            bareRequired = Association.hasOne.required(B);
            // @ts-expect-error a hasMany on the child is not an inverse
            wrongKind = Association.hasMany(B, { inverse: (b) => b.children });
            // @ts-expect-error a column is not an inverse
            column = Association.hasMany(B, { inverse: (b) => b.label });
            // @ts-expect-error a method is not an inverse
            method = Association.hasMany(B, { inverse: (b) => b.toString });
            // @ts-expect-error `as` is gone: a polymorphic member is named through `inverse`
            retiredAs = Association.hasMany(B, { as: (b) => b.a });
            // @ts-expect-error the has side has no picker: the key lives on the belongsTo
            retiredPicker = Association.hasMany(B, { inverse: (b) => b.a, foreignKey: (b) => b.aId });
          },
      )
      .base() {}
    class B extends Model.define("B", "bs", {
      id: Column.Int32,
      aId: Column.Int32.pipe(Column.foreignKey(() => A)),
      parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))),
      label: Column.String,
    })
      .associations(
        (Base) =>
          class extends Base {
            a = Association.belongsTo(A);
            // @ts-expect-error a belongsTo takes no inverse
            aNamed = Association.belongsTo(A, { inverse: (a) => a.ok });
            children = Association.hasMany(B, { inverse: (b) => b.parent });
            parent = Association.belongsTo(B, { foreignKey: () => this.parentId });
          },
      )
      .base() {}
    // the wrong-kind pick errors at the definition by name
    expectTypeOf<Association.InverseNames<B, "belongsTo" | "polymorphicBelongsTo">["children"]>().toEqualTypeOf<{
      invalidInverse: "children";
      expectedKind: "belongsTo" | "polymorphicBelongsTo";
    }>();
    void [A, B];
  });

  test("targets are the class itself; thunks are the runtime-only form", () => {
    class A extends Model.define("A", "as", { id: Column.Int32 }).base() {}
    class B extends Model.define("B", "bs", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            // @ts-expect-error pass the class, not a thunk (the babel transform
            // emits thunks; authored code doesn't write them)
            bad1 = Association.hasMany(() => A, { inverse: (a: never) => a });
            // @ts-expect-error same for belongsTo
            bad2 = Association.belongsTo(() => A);
            // @ts-expect-error and for polymorphic target arrays
            bad3 = Association.belongsTo.polymorphic([() => A]);
          },
      )
      .base() {}
    void [A, B];
  });
});
