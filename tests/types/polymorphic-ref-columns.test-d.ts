import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

class User extends Model.define("User", "users", { id: Column.Int32 }).base() {}
class Team extends Model.define("Team", "teams", { id: Column.Int32 }).base() {}
// the pair's id column holds its targets' ids, so an Int64 pair targets Int64 ids
class Big extends Model.define("Big", "bigs", { id: Column.Int64.number }).base() {}
class Huge extends Model.define("Huge", "huges", { id: Column.Int64.bigint }).base() {}
class Vast extends Model.define("Vast", "vasts", { id: Column.Int64.bigint }).base() {}

class Note extends Model.define("Note", "notes", {
  id: Column.Int64.number,
  subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [User, Team])),
  ownerRef: Column.PolymorphicRef.json(() => [User, Team]),
  ...Column.PolymorphicRef.columns({ targetType: "type", targetId: "id" }, () => [User, Team]),
  ...Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)({ parentType: "type", parentId: "id" }, () => [Model.self, Big]),
})
  .associations(
    (Base) =>
      class extends Base {
        parent = Association.belongsTo.polymorphic([Note, Big]);
        children = Association.hasMany(Note, { inverse: (n) => n.parent });
      },
  )
  .base() {}

describe("Column.PolymorphicRef types", () => {
  test("the presets brand the value; the spread's discriminator is the targets' name union with Model.self rewritten", async () => {
    const note = (await Note.first())!;
    // the presets are stamped with their property name like a tagged column
    expectTypeOf(note.subjectRef).toEqualTypeOf<
      | (string & Brand.Brand<"orm/text"> & Brand.Brand<"orm/polymorphicRef"> & Brand.Brand<"orm/prop:subjectRef">)
      | null
    >();
    expectTypeOf<Column.NameOf<typeof note.subjectRef>>().toEqualTypeOf<"subjectRef">();
    expectTypeOf<Column.NameOf<typeof note.ownerRef>>().toEqualTypeOf<"ownerRef">();
    expectTypeOf<Column.NameOf<typeof note.targetType>>().toEqualTypeOf<"targetType">();
    expectTypeOf<Column.NameOf<typeof note.parentType>>().toEqualTypeOf<"parentType">();
    expectTypeOf<Column.KindOf<typeof note.ownerRef>>().toEqualTypeOf<"json">();
    expectTypeOf<Column.TagOf<typeof note.ownerRef>>().toEqualTypeOf<never>();
    expectTypeOf<Column.Untagged<typeof note.targetType>>().toEqualTypeOf<"User" | "Team">();
    expectTypeOf<Column.KindOf<typeof note.targetType>>().toEqualTypeOf<"text">();
    // the discriminator phantom (immutable-records.md): a second orm/ brand
    // the kind, tag, and serializer readers all ignore
    expectTypeOf(note.targetType).toEqualTypeOf<
      ("User" | "Team") & Brand.Brand<"orm/text"> & Brand.Brand<"orm/discriminator"> & Brand.Brand<"orm/prop:targetType">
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
    expectTypeOf<Column.Untagged<typeof note.parentType>>().toEqualTypeOf<"Note" | "Big" | null>();
    expectTypeOf<Column.Untagged<typeof note.parentId>>().toEqualTypeOf<number | null>();
    expectTypeOf<Column.KindOf<typeof note.parentId>>().toEqualTypeOf<"int64">();
    // the spread's id column is the union of one foreign key per target,
    // Model.self rewritten to the model's own tag, stamped with its name
    expectTypeOf<Column.TagOf<typeof note.targetId>>().toEqualTypeOf<"User.id" | "Team.id">();
    expectTypeOf<Column.NameOf<typeof note.targetId>>().toEqualTypeOf<"targetId">();
    expectTypeOf<Column.IsGenerated<typeof note.targetId>>().toEqualTypeOf<false>();
    expectTypeOf<Column.TagOf<typeof note.parentId>>().toEqualTypeOf<"Note.id" | "Big.id">();
    expectTypeOf<Column.NameOf<typeof note.parentId>>().toEqualTypeOf<"parentId">();
    expectTypeOf<Column.Unkinded<typeof note.parentId>>().toEqualTypeOf<
      (number & Brand.Brand<"Note.id" | "Big.id">) | null
    >();
    expectTypeOf(note.targetId).toEqualTypeOf<
      Column.Branded<number, "int32"> & Brand.Brand<"User.id" | "Team.id"> & Brand.Brand<"orm/prop:targetId">
    >();
  });

  test("the keyed spread names its columns by property key: one type key, one id key", () => {
    const spread = Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [User]);
    expectTypeOf<keyof typeof spread>().toEqualTypeOf<"subjectType" | "subjectId">();
    expectTypeOf<Column.IsDiscriminator<(typeof spread)["subjectType"]["Type"]>>().toEqualTypeOf<true>();
    expectTypeOf<Column.Untagged<(typeof spread)["subjectType"]["Type"]>>().toEqualTypeOf<"User">();
    expectTypeOf<Column.TagOf<(typeof spread)["subjectId"]["Type"]>>().toEqualTypeOf<"User.id">();
    expectTypeOf<Column.KindOf<(typeof spread)["subjectId"]["Type"]>>().toEqualTypeOf<"int32">();
    // the modifiers compose over the keyed form
    const modified = Column.PolymorphicRef.columns.nullable.id(Column.Int64.bigint)({ kind: "type", ref: "id" }, () => [Huge, Vast]);
    expectTypeOf<keyof typeof modified>().toEqualTypeOf<"kind" | "ref">();
    expectTypeOf<Column.Untagged<(typeof modified)["ref"]["Type"]>>().toEqualTypeOf<bigint | null>();
    expectTypeOf<Column.TagOf<(typeof modified)["ref"]["Type"]>>().toEqualTypeOf<"Huge.id" | "Vast.id">();
    expectTypeOf<Column.Untagged<(typeof modified)["kind"]["Type"]>>().toEqualTypeOf<"Huge" | "Vast" | null>();
    // exactly one of each role, refused by name otherwise
    // @ts-expect-error two type keys
    void Column.PolymorphicRef.columns({ a: "type", b: "type" }, () => [User]);
    // @ts-expect-error no id key
    void Column.PolymorphicRef.columns({ a: "type" }, () => [User]);
    // @ts-expect-error no type key
    void Column.PolymorphicRef.columns({ b: "id" }, () => [User]);
    // @ts-expect-error a third key
    void Column.PolymorphicRef.columns({ a: "type", b: "id", c: "id" }, () => [User]);
    // @ts-expect-error a role is "type" or "id"
    void Column.PolymorphicRef.columns({ a: "kind", b: "id" }, () => [User]);
    // @ts-expect-error the name-string form is gone: the keys are property names
    void Column.PolymorphicRef.columns("subject", () => [User]);
    // @ts-expect-error through the modifiers too
    void Column.PolymorphicRef.columns.nullable({ a: "type", b: "type" }, () => [User]);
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
    // each column agrees with its target's id (the value-type rule), so
    // the picker's own id-kind check is what refuses
    class Switch extends Model.define("Switch", "switches", { id: Column.Boolean }).base() {}
    class Scale extends Model.define("Scale", "scales", { id: Column.Float64 }).base() {}
    class Doc extends Model.define("Doc", "docs", { id: Column.String }).base() {}
    class Flagged extends Model.define("Flagged", "flagged", {
      id: Column.Int32,
      switchKind: Column.PolymorphicRef.discriminator(() => [Switch]),
      on: Column.Boolean.pipe(Column.foreignKey(() => [Switch])),
      scaleKind: Column.PolymorphicRef.discriminator(() => [Scale]),
      weight: Column.Float64.pipe(Column.foreignKey(() => [Scale])),
      docKind: Column.PolymorphicRef.discriminator(() => [Doc]),
      uuid: Column.String.pipe(Column.foreignKey(() => [Doc])),
      hugeKind: Column.PolymorphicRef.discriminator(() => [Huge, Vast]),
      big: Column.Int64.bigint.pipe(Column.foreignKey(() => [Huge, Vast])),
    })
      .associations(
        (Base) =>
          class extends Base {
            byText = Association.belongsTo.polymorphic([Doc], { type: () => this.docKind, id: () => this.uuid });
            byBig = Association.belongsTo.polymorphic([Huge, Vast], { type: () => this.hugeKind, id: () => this.big });
            // @ts-expect-error a boolean is not an id
            byFlag = Association.belongsTo.polymorphic([Switch], { type: () => this.switchKind, id: () => this.on });
            // @ts-expect-error a float is not an id
            byWeight = Association.belongsTo.polymorphic([Scale], { type: () => this.scaleKind, id: () => this.weight });
          },
      )
      .base() {}
    void Flagged;
  });

  test("a hand-written list-form id column reads like the spread's", async () => {
    class Pin extends Model.define("Pin", "pins", {
      id: Column.Int32,
      subjectId: Column.Int32.pipe(Column.foreignKey(() => [User, Team])),
      parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => [Model.self, User]))),
      seededId: Column.Int32.pipe(Column.foreignKey(() => [User, Team]), Column.generated),
    }).base() {}
    const pin = (await Pin.first())!;
    expectTypeOf<Column.TagOf<typeof pin.subjectId>>().toEqualTypeOf<"User.id" | "Team.id">();
    expectTypeOf<Column.KindOf<typeof pin.subjectId>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.Untagged<typeof pin.subjectId>>().toEqualTypeOf<number>();
    expectTypeOf<Column.NameOf<typeof pin.subjectId>>().toEqualTypeOf<"subjectId">();
    expectTypeOf<Column.TagOf<typeof pin.parentId>>().toEqualTypeOf<"Pin.id" | "User.id">();
    expectTypeOf<Column.Untagged<typeof pin.parentId>>().toEqualTypeOf<number | null>();
    expectTypeOf<Column.NameOf<typeof pin.parentId>>().toEqualTypeOf<"parentId">();
    expectTypeOf<Column.IsGenerated<typeof pin.seededId>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsGenerated<typeof pin.subjectId>>().toEqualTypeOf<false>();
    expectTypeOf<Association.IdColumn<typeof pin.subjectId>>().toEqualTypeOf<unknown>();
    void Pin.where({ subjectId: 1 });
    expectTypeOf<Model.Values<Pin>["seededId"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<Model.Values<Pin>["subjectId"]>().toEqualTypeOf<number>();
  });

  test("the spread and the presets take a thunk of classes and Model.self only", () => {
    // @ts-expect-error a string is not a target
    void Column.PolymorphicRef.columns({ xType: "type", xId: "id" }, () => ["User"]);
    // @ts-expect-error the targets are a thunk
    void Column.PolymorphicRef.columns({ xType: "type", xId: "id" }, [User]);
    void Column.PolymorphicRef.delimited(() => [User, Model.self]);
    void Column.PolymorphicRef.delimited.delimiter("|")(() => [User]);
    void Column.PolymorphicRef.json(() => [Team]);
    // @ts-expect-error the presets declare their targets
    void Column.PolymorphicRef.delimited();
    // @ts-expect-error through the modifier too
    void Column.PolymorphicRef.delimited.delimiter("|")();
    // @ts-expect-error the json preset too
    void Column.PolymorphicRef.json();
    // @ts-expect-error a string is not a target
    void Column.PolymorphicRef.json(() => ["User"]);
  });
});
