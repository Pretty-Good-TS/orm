import { afterEach, beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

class Owner extends Model.define("Owner", "owners", {
  id: Column.Number,
  name: Column.String,
}).base() {
  stickers = Association.hasMany(Sticker, { as: (s) => s.subject });
  badges = Association.hasMany(Badge, { as: (b) => b.subject });
}

class Widget extends Model.define("Widget", "widgets", {
  id: Column.String, // string ids: the delimited layout must NOT numify these
  label: Column.String,
}).base() {
  stickers = Association.hasMany(Sticker, { as: (s) => s.subject });
}

class Sticker extends Model.define("Sticker", "stickers", {
  id: Column.Number,
  subjectRef: Column.Nullable(Column.String),
  label: Column.String,
})
  .scope({ starred: (q) => q.where((s) => s.label.like("%*%")) })
  .base() {
  subject = Association.belongsTo([Owner, Widget], {
    layout: "delimited",
  });
}

class Badge extends Model.define("Badge", "badges", {
  id: Column.Number,
  label: Column.String,
}).base() {
  subject = Association.belongsTo([Owner, Widget], { layout: "json" });
}

const seed = () => ({
  owners: [
    { id: 1, name: "a" },
    { id: 2, name: "b" },
  ],
  widgets: [{ id: "w-1", label: "widget one" }],
  stickers: [
    { id: 1, subject_ref: "Owner:1", label: "plain" },
    { id: 2, subject_ref: "Owner:1", label: "starred *" },
    { id: 3, subject_ref: "Widget:w-1", label: "on widget" },
    { id: 4, subject_ref: null, label: "orphan" },
  ],
  badges: [
    { id: 1, subject_ref: { type: "Owner", id: 1 }, label: "gold" },
    // key order must not matter (jsonb semantics)
    { id: 2, subject_ref: { id: "w-1", type: "Widget" }, label: "silver" },
    { id: 3, subject_ref: null, label: "unassigned" },
  ],
});

describe("polymorphic storage layouts", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    adapter = new FakeAdapter(seed());
  });
  afterEach(() => {
    Orm.configure({ polymorphic: undefined });
  });

  describe("delimited", () => {
    test("lazy loads restore the target's native id type", async () => {
      const onOwner = (await Sticker.on(adapter).find(1))!;
      adapter.calls = [];
      const owner = await onOwner.subject;
      expect(owner).toBeInstanceOf(Owner);
      // the id parsed out of "Owner:1" was converted to a NUMBER
      expect(adapter.lastSelect().conditions).toEqual([
        { column: "id", op: "eq", value: 1 },
      ]);
      const onWidget = (await Sticker.on(adapter).find(3))!;
      adapter.calls = [];
      const widget = await onWidget.subject;
      expect(widget).toBeInstanceOf(Widget);
      // string ids stay strings
      expect(adapter.lastSelect().conditions).toEqual([
        { column: "id", op: "eq", value: "w-1" },
      ]);
    });

    test("preloads fan out per target and a null ref stays absent", async () => {
      const stickers = await Sticker.on(adapter)
        .includes({ subject: {} })
        .find(1, 3, 4);
      expect(stickers[0]!.subject).toBeInstanceOf(Owner);
      expect(stickers[1]!.subject).toBeInstanceOf(Widget);
      expect(stickers[2]!.subject).toBeUndefined();
      const node = adapter.lastSelect().includes[0]!;
      if (node.kind !== "polymorphicBelongsTo") throw new Error("wrong kind");
      expect(node.ref).toEqual({
        layout: "delimited",
        column: "subject_ref",
        delimiter: ":",
      });
      expect(node.targets.map((t) => t.idKind)).toEqual(["number", "string"]);
    });

    test("has sides match whole refs, lazily and preloaded", async () => {
      const owner = (await Owner.on(adapter).find(1))!;
      adapter.calls = [];
      const stickers = await owner.stickers;
      expect(stickers.map((s) => s.id)).toEqual([1, 2]);
      expect(adapter.lastSelect().conditions).toEqual([
        { column: "subject_ref", op: "eq", value: "Owner:1" },
      ]);
      const preloaded = (await Owner.on(adapter)
        .includes({ stickers: {} })
        .find(1))!;
      adapter.calls = [];
      expect(preloaded.stickers.map((s) => s.id)).toEqual([1, 2]);
      expect(adapter.calls).toHaveLength(0);
      // scoped preloads through `as` still follow the serving rules
      const scoped = (await Owner.on(adapter)
        .includes({ stickers: Sticker.scopes.starred })
        .find(1))!;
      adapter.calls = [];
      expect(scoped.stickers.starred().map((s) => s.id)).toEqual([2]);
      expect(adapter.calls).toHaveLength(0);
    });

    test("a ref without the delimiter rejects as malformed", async () => {
      const local = new FakeAdapter({
        ...seed(),
        stickers: [{ id: 9, subject_ref: "garbage", label: "x" }],
      });
      const sticker = (await Sticker.on(local).find(9))!;
      await expect(sticker.subject).rejects.toThrow(
        /Malformed polymorphic reference "garbage"/
      );
    });
  });

  describe("json", () => {
    test("lazy loads read the object ref, ids keep their JSON type", async () => {
      const gold = (await Badge.on(adapter).find(1))!;
      adapter.calls = [];
      expect(await gold.subject).toBeInstanceOf(Owner);
      expect(adapter.lastSelect().conditions).toEqual([
        { column: "id", op: "eq", value: 1 },
      ]);
      const silver = (await Badge.on(adapter).find(2))!;
      expect(await silver.subject).toBeInstanceOf(Widget);
      expect(await (await Badge.on(adapter).find(3))!.subject).toBeUndefined();
    });

    test("preloads resolve each row's class from the object", async () => {
      const badges = await Badge.on(adapter).includes({ subject: {} }).all();
      expect(badges[0]!.subject).toBeInstanceOf(Owner);
      expect(badges[1]!.subject).toBeInstanceOf(Widget);
      expect(badges[2]!.subject).toBeUndefined();
    });

    test("has sides compare refs semantically (key order never matters)", async () => {
      const owner = (await Owner.on(adapter).find(1))!;
      adapter.calls = [];
      const badges = await owner.badges;
      expect(badges.map((b) => b.label)).toEqual(["gold"]);
      // the lazy condition is a whole-object eq, served by the matcher's
      // JSON semantic equality
      expect(adapter.lastSelect().conditions).toEqual([
        {
          column: "subject_ref",
          op: "eq",
          value: { type: "Owner", id: 1 },
        },
      ]);
      const preloaded = (await Owner.on(adapter)
        .includes({ badges: {} })
        .find(1))!;
      adapter.calls = [];
      expect(preloaded.badges.map((b) => b.label)).toEqual(["gold"]);
      expect(adapter.calls).toHaveLength(0);
    });
  });

  describe("global configuration", () => {
    class Tag extends Model.define("Tag", "tags", {
      id: Column.Number,
      label: Column.String,
    }).base() {
      // no layout named — inherits the global default at query time
      subject = Association.belongsTo([Owner, Widget]);
    }

    test("a member without a layout inherits Orm.configure's default", async () => {
      Orm.configure({ polymorphic: { layout: "delimited", delimiter: "/" } });
      const local = new FakeAdapter({
        ...seed(),
        tags: [{ id: 1, subject_ref: "Owner/2", label: "t" }],
      });
      const tag = (await Tag.on(local).find(1))!;
      const subject = await tag.subject;
      if (!Model.is(subject, Owner)) throw new Error("expected an Owner");
      expect(subject.id).toBe(2);
    });

    test("falls back to the two-column convention with no configuration", async () => {
      const local = new FakeAdapter({
        ...seed(),
        tags: [{ id: 1, subject_type: "Owner", subject_id: 2, label: "t" }],
      });
      const tag = (await Tag.on(local).find(1))!;
      expect(await tag.subject).toBeInstanceOf(Owner);
    });

    test("a member's explicit layout beats the global default", async () => {
      Orm.configure({ polymorphic: { layout: "json" } });
      // Sticker names layout: "delimited" — the global json default loses
      const sticker = (await Sticker.on(adapter).find(1))!;
      expect(await sticker.subject).toBeInstanceOf(Owner);
    });
  });
});
