import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

class User extends Model.define("User", "users", { id: Column.Int32 }).base() {}
class Team extends Model.define("Team", "teams", { id: Column.Int32 }).base() {}

class Note extends Model.define("Note", "notes", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.delimited()),
  ownerRef: Column.PolymorphicRef.json(),
  ...Column.PolymorphicRef.columns("target", () => [User, Team]),
  ...Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)("parent", () => [Model.self, User]),
}).base() {
  children = Association.hasMany(Note, { foreignKey: (n) => n.parentId });
}

describe("Column.PolymorphicRef types", () => {
  test("the presets brand the value; the spread's discriminator is the targets' name union with Model.self rewritten", async () => {
    const note = (await Note.first())!;
    expectTypeOf(note.subjectRef).toEqualTypeOf<
      (string & Brand.Brand<"orm/text"> & Brand.Brand<"orm/polymorphicRef">) | null
    >();
    expectTypeOf<Column.KindOf<typeof note.ownerRef>>().toEqualTypeOf<"json">();
    expectTypeOf<Column.TagOf<typeof note.ownerRef>>().toEqualTypeOf<never>();
    expectTypeOf<Column.Untagged<typeof note.targetType>>().toEqualTypeOf<"User" | "Team">();
    expectTypeOf<Column.KindOf<typeof note.targetType>>().toEqualTypeOf<"text">();
    // the discriminator phantom (immutable-records.md): a second orm/ brand
    // the kind, tag, and serializer readers all ignore
    expectTypeOf(note.targetType).toEqualTypeOf<
      ("User" | "Team") & Brand.Brand<"orm/text"> & Brand.Brand<"orm/discriminator">
    >();
    expectTypeOf<Column.IsDiscriminator<typeof note.targetType>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsDiscriminator<typeof note.parentType>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsDiscriminator<typeof note.targetId>>().toEqualTypeOf<false>();
    expectTypeOf<Column.TagOf<typeof note.targetType>>().toEqualTypeOf<never>();
    expectTypeOf<keyof Model.Serialized<Note>>().toEqualTypeOf<
      "id" | "subjectRef" | "ownerRef" | "targetType" | "targetId" | "parentType" | "parentId"
    >();
    class Plain extends Model.define("Plain", "plains", {
      id: Column.Int32,
      kind: Column.Literal("User", "Team"),
    }).base() {}
    expectTypeOf<Column.IsDiscriminator<Model.RecordType<Plain>["kind"]>>().toEqualTypeOf<false>();
    expectTypeOf<Column.Untagged<typeof note.targetId>>().toEqualTypeOf<number>();
    expectTypeOf<Column.KindOf<typeof note.targetId>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.Untagged<typeof note.parentType>>().toEqualTypeOf<"Note" | "User" | null>();
    expectTypeOf<Column.Untagged<typeof note.parentId>>().toEqualTypeOf<number | null>();
    expectTypeOf<Column.KindOf<typeof note.parentId>>().toEqualTypeOf<"int64">();
    // the spread's keys follow the name argument
    expectTypeOf<keyof ReturnType<typeof Column.PolymorphicRef.columns<"subject", readonly [typeof User]>>>().toEqualTypeOf<
      "subjectType" | "subjectId"
    >();
  });

  test("a polymorphic ref offers isNull/isNotNull and nothing else, in every position", () => {
    void Note.where((n) => n.subjectRef.isNull());
    void Note.where((n) => n.subjectRef.isNotNull());
    // @ts-expect-error no equality
    void Note.where((n) => n.subjectRef.eq("User:1"));
    // @ts-expect-error no json predicates on the json preset
    void Note.where((n) => n.ownerRef.contains({}));
    // @ts-expect-error no at
    void Note.where((n) => n.ownerRef.at((f) => f.id));
    // @ts-expect-error no order
    void Note.order((n) => n.subjectRef);
    // @ts-expect-error no grouping
    void Note.groupBy((n) => n.subjectRef);
    // @ts-expect-error no projection
    void Note.select((n) => ({ r: n.subjectRef }));
    // @ts-expect-error no criteria
    void Note.where({ subjectRef: "User:1" });
    // @ts-expect-error no updateAll
    void Note.updateAll({ subjectRef: "User:1" });
    // @ts-expect-error not a comparison value
    void Note.where((n) => n.id.eq(n.subjectRef));
    // the discriminator and id columns are ordinary columns
    void Note.where({ targetType: "User", targetId: 1 });
    void Note.order((n) => n.targetType);
  });

  test("the id picker reads an id-kinded column: integer or text, never boolean, float, json, or temporal", () => {
    class Flagged extends Model.define("Flagged", "flagged", {
      id: Column.Int32,
      kind: Column.Literal("User", "Team"),
      on: Column.Boolean,
      weight: Column.Float64,
      uuid: Column.String,
      big: Column.Int64.bigint,
    }).base() {
      byText = Association.belongsTo.polymorphic([User, Team], { type: () => this.kind, id: () => this.uuid });
      byBig = Association.belongsTo.polymorphic([User, Team], { type: () => this.kind, id: () => this.big });
      // @ts-expect-error a boolean is not an id
      byFlag = Association.belongsTo.polymorphic([User, Team], { type: () => this.kind, id: () => this.on });
      // @ts-expect-error a float is not an id
      byWeight = Association.belongsTo.polymorphic([User, Team], { type: () => this.kind, id: () => this.weight });
    }
    void Flagged;
  });

  test("the spread takes classes and Model.self only", () => {
    // @ts-expect-error a string is not a target
    void Column.PolymorphicRef.columns("x", () => ["User"]);
    // @ts-expect-error the targets are a thunk
    void Column.PolymorphicRef.columns("x", [User]);
  });
});
