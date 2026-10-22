import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Reflect_ from "../../src/model/Reflect.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// The polymorphic reference presets (renamable-references.md
// "Column.PolymorphicRef"): single-column refs are text or json columns
// under a reserved brand whose ref surface is isNull/isNotNull only; the
// columns spread emits `${name}Type` (a text-kinded discriminator whose
// targets resolve lazily) and `${name}Id`.

class User extends Model.define("User", "users", { id: Column.Int32 }).base() {}
class Team extends Model.define("Team", "teams", { id: Column.Int32 }).base() {}
// the pair's id column holds its targets' ids, so an Int64 pair targets Int64 ids
class Big extends Model.define("Big", "bigs", { id: Column.Int64.number }).base() {}
class Huge extends Model.define("Huge", "huges", { id: Column.Int64.bigint }).base() {}

describe("Column.PolymorphicRef presets", () => {
  test("delimited is a text column under the brand; the delimiter is a modifier", () => {
    const plain = Column.PolymorphicRef.delimited(() => [User, Team]);
    expect(Column.info(plain)).toMatchObject({ kind: "text", polymorphicRef: "delimited" });
    expect(Column.info(plain).delimiter).toBeUndefined();
    expect(Column.info(plain).tags).toBeUndefined();
    expect(Column.info(plain).polymorphicTargets?.()).toEqual([User, Team]);
    const piped = Column.PolymorphicRef.delimited.delimiter("|")(() => [User]);
    expect(Column.info(piped).polymorphicTargets?.()).toEqual([User]);
    expect(Column.info(piped)).toMatchObject({ kind: "text", polymorphicRef: "delimited", delimiter: "|" });
    expect(Column.info(Column.Nullable(piped))).toMatchObject({ polymorphicRef: "delimited", delimiter: "|" });
    expect(Column.decode(plain, "User:7")).toBe("User:7");
  });

  test("json is a json column under the brand", () => {
    const ref = Column.PolymorphicRef.json(() => [Model.self, Team]);
    expect(Column.info(ref)).toMatchObject({ kind: "json", polymorphicRef: "json" });
    expect(Column.info(ref).polymorphicTargets?.()).toEqual([Model.self, Team]);
    expect(Column.decode(ref, '{"id":7,"type":"User"}')).toEqual({ id: 7, type: "User" });
    expect(Column.encode(ref, { type: "User", id: "a" })).toBe('{"id":"a","type":"User"}');
  });

  test("a preset without its targets thunk is refused by name", () => {
    expect(() => (Column.PolymorphicRef.delimited as unknown as () => unknown)()).toThrow(
      /Column\.PolymorphicRef\.delimited takes a thunk of the target classes \(\(\) => \[User, Team\]\)/,
    );
    expect(() => (Column.PolymorphicRef.json as unknown as () => unknown)()).toThrow(
      /Column\.PolymorphicRef\.json takes a thunk of the target classes/,
    );
  });

  test("the columns spread emits a discriminator and an id column", () => {
    const spread = Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [User, Team]);
    expect(Object.keys(spread)).toEqual(["subjectType", "subjectId"]);
    expect(Column.info(spread.subjectType)).toMatchObject({ kind: "text" });
    expect(Column.info(spread.subjectType).polymorphicTargets?.()).toEqual([User, Team]);
    expect(Column.info(spread.subjectId).kind).toBe("int32");
    // the discriminator is not validated at decode: targets resolve lazily
    expect(Column.decode(spread.subjectType, "Ghost")).toBe("Ghost");
    const nullable = Column.PolymorphicRef.columns.nullable({ ownerType: "type", ownerId: "id" }, () => [User]);
    expect(Column.decode(nullable.ownerType, null)).toBeNull();
    expect(Column.decode(nullable.ownerId, null)).toBeNull();
    expect(Column.info(nullable.ownerType).polymorphicTargets?.()).toEqual([User]);
    const big = Column.PolymorphicRef.columns.id(Column.Int64.number)({ ownerType: "type", ownerId: "id" }, () => [Big]);
    expect(Column.info(big.ownerId).kind).toBe("int64");
    const both = Column.PolymorphicRef.columns.nullable.id(Column.Int64.bigint)({ ownerType: "type", ownerId: "id" }, () => [Huge]);
    expect(Column.info(both.ownerId).kind).toBe("int64");
    expect(Column.decode(both.ownerId, null)).toBeNull();
    expect(Column.decode(both.ownerId, "9007199254740993")).toBe(9007199254740993n);
  });

  test("the spread names its columns by property key, one type and one id, refused by name otherwise", () => {
    class Pair extends Model.define("Pair", "pairs", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns({ kindCol: "type", refCol: "id" }, () => [User, Team]),
    }).base() {}
    expect(Model.columns(Pair).map((c) => [c.name, c.column, c.kind])).toEqual([
      ["id", "id", "int32"],
      ["kindCol", "kind_col", "text"],
      ["refCol", "ref_col", "int32"],
    ]);
    const refused = /Column\.PolymorphicRef\.columns names its columns by property key with the roles "type" and "id", exactly one of each \(\{ subjectType: "type", subjectId: "id" \}\)/;
    expect(() => Column.PolymorphicRef.columns({ a: "type", b: "type" } as never, () => [User])).toThrow(refused);
    expect(() => Column.PolymorphicRef.columns({ a: "type" } as never, () => [User])).toThrow(refused);
    expect(() => Column.PolymorphicRef.columns({ a: "type", b: "id", c: "id" } as never, () => [User])).toThrow(refused);
    expect(() => Column.PolymorphicRef.columns({ a: "kind", b: "id" } as never, () => [User])).toThrow(refused);
    expect(() => Column.PolymorphicRef.columns("subject" as never, () => [User])).toThrow(refused);
    expect(() => Column.PolymorphicRef.columns.nullable({ a: "id", b: "id" } as never, () => [User])).toThrow(refused);
  });

  test("the spread's self token is carried as is", () => {
    const spread = Column.PolymorphicRef.columns({ parentType: "type", parentId: "id" }, () => [Model.self, User]);
    expect(Column.info(spread.parentType).polymorphicTargets?.()).toEqual([Model.self, User]);
  });

  test("the spread's id column is the list form: one column, every target's tag", () => {
    const spread = Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [User, Team]);
    expect(spread.subjectId.ast._tag).not.toBe("Union");
    expect(Column.info(spread.subjectId)).toMatchObject({ kind: "int32", tags: ["User.id", "Team.id"] });
    expect(Column.decode(spread.subjectId, 7)).toBe(7);
    const big = Column.PolymorphicRef.columns.nullable.id(Column.Int64.bigint)({ ownerType: "type", ownerId: "id" }, () => [Huge]);
    expect(Column.info(big.ownerId)).toMatchObject({ kind: "int64", int64Mode: "bigint", tags: ["Huge.id"] });
    expect(Column.decode(big.ownerId, null)).toBeNull();
    expect(Column.decode(big.ownerId, "9007199254740993")).toBe(9007199254740993n);
  });

  test("Model.self in the spread becomes the model's own tag at define, nullable or not", () => {
    class Thread extends Model.define("Thread", "threads", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns({ parentType: "type", parentId: "id" }, () => [Model.self, User]),
      ...Column.PolymorphicRef.columns.nullable({ topicType: "type", topicId: "id" }, () => [Model.self]),
    }).base() {}
    const columns = Model.columns(Thread);
    expect(columns.find((c) => c.name === "parentId")).toMatchObject({
      column: "parent_id",
      kind: "int32",
      tags: ["Thread.id", "User.id"],
    });
    expect(columns.find((c) => c.name === "topicId")).toMatchObject({ kind: "int32", tags: ["Thread.id"] });
    const owned = Reflect_.of(Thread).columns;
    expect(Column.isNullable(owned["parentId"]!)).toBe(false);
    expect(Column.isNullable(owned["topicId"]!)).toBe(true);
  });

  test("a target declared below the model is read lazily, never at define time", () => {
    class Early extends Model.define("Early", "earlies", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Late]),
    }).base() {}
    class Late extends Model.define("Late", "lates", { id: Column.Int32 }).base() {}
    expect(Model.columns(Early).find((c) => c.name === "subjectId")?.tags).toEqual(["Late.id"]);
    expect(Column.info(Reflect_.of(Early).columns["subjectType"]!).polymorphicTargets?.()).toEqual([Late]);
  });
});

class Note extends Model.define("Note", "notes", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [User, Team])),
  ownerRef: Column.PolymorphicRef.json(() => [User, Team]),
  body: Column.String,
}).base() {}

describe("the ref surface of a polymorphic reference column", () => {
  const notes = () =>
    new FakeAdapter(
      {
        notes: [
          { id: 1, subject_ref: "User:1", owner_ref: '{"id":1,"type":"User"}', body: "a" },
          { id: 2, subject_ref: null, owner_ref: '{"id":2,"type":"Team"}', body: "b" },
        ],
      },
      { models: [Note] },
    );

  test("isNull and isNotNull, nothing else", async () => {
    const a = notes();
    expect((await Note.on(a).where((n) => n.subjectRef.isNull()).all()).map((n) => n.id)).toEqual([2]);
    expect((await Note.on(a).where((n) => n.subjectRef.isNotNull()).all()).map((n) => n.id)).toEqual([1]);
    expect(() => Note.where((n) => (n.subjectRef as any).eq("User:1"))).toThrow(TypeError);
    expect(() => Note.where((n) => (n.ownerRef as any).at((f: any) => f.id))).toThrow(TypeError);
    expect(() => Note.where((n) => (n.ownerRef as any).contains({}))).toThrow(TypeError);
    expect(() => Note.on(a).order((n) => n.subjectRef as never)).toThrow(/order on model Note picks a column ref/);
    expect(() => Note.on(a).groupBy((n) => n.subjectRef as never)).toThrow(/group keys are own column references/);
    expect(() => Note.on(a).select((n) => ({ r: n.subjectRef as never }))).toThrow(/column ref/);
    expect(() => Note.where({ subjectRef: "User:1" } as never)).toThrow(
      /"subjectRef" on Note is a polymorphic reference column; read or filter it through its association member, or test it with isNull\(\)/,
    );
    expect(() => Note.where((n) => n.id.eq(n.subjectRef as never))).toThrow(
      /a polymorphic reference column is read through its association member/,
    );
  });

  test("the value is visible on the record and serializes as its wire form", async () => {
    const [first, second] = await Note.on(notes()).order((n) => n.id).all();
    expect(first!.subjectRef).toBe("User:1");
    expect(first!.ownerRef).toEqual({ id: 1, type: "User" });
    expect(second!.subjectRef).toBeNull();
    expect(first!.toJSON()).toEqual({ id: 1, subjectRef: "User:1", ownerRef: { id: 1, type: "User" }, body: "a" });
  });
});
