import { afterEach, beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import Reflect_ from "../../src/model/Reflect.js";
import Polymorphic from "../../src/query/Polymorphic.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

class Owner extends Model.define("Owner", "owners", {
  id: Column.Int32,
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
  badges = Association.hasMany(Badge, { as: (b) => b.subject });
}

class Sticker extends Model.define("Sticker", "stickers", {
  id: Column.Int32,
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
  id: Column.Int32,
  label: Column.String,
}).base() {
  subject = Association.belongsTo([Owner, Widget], { layout: "json" });
}

class Ledger extends Model.define("Ledger", "ledgers", {
  id: Column.Int64.bigint,
  name: Column.String,
}).base() {
  badges = Association.hasMany(BigBadge, { as: (b) => b.subject });
}

class BigBadge extends Model.define("BigBadge", "big_badges", {
  id: Column.Int32,
  label: Column.String,
}).base() {
  subject = Association.belongsTo([Ledger, Owner], { layout: "json" });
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
    { id: 1, subject_ref: '{"id":1,"type":"Owner"}', label: "gold" },
    // stored with another key order: json compares by value, like jsonb
    { id: 2, subject_ref: '{"type": "Widget", "id": "w-1"}', label: "silver" },
    { id: 3, subject_ref: null, label: "unassigned" },
  ],
});

describe("polymorphic storage layouts", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    // `models` gives the matcher the column kinds: the json-layout ref
    // column is a json column, so whole-ref equality parses both sides.
    adapter = new FakeAdapter(seed(), { models: [Owner, Widget, Sticker, Badge] });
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
        { operand: { column: "id" }, op: "eq", value: 1 },
      ]);
      const onWidget = (await Sticker.on(adapter).find(3))!;
      adapter.calls = [];
      const widget = await onWidget.subject;
      expect(widget).toBeInstanceOf(Widget);
      // string ids stay strings
      expect(adapter.lastSelect().conditions).toEqual([
        { operand: { column: "id" }, op: "eq", value: "w-1" },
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
        { operand: { column: "subject_ref" }, op: "eq", value: "Owner:1" },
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
    test("lazy loads read the json ref text, ids keep their JSON type", async () => {
      const gold = (await Badge.on(adapter).find(1))!;
      adapter.calls = [];
      expect(await gold.subject).toBeInstanceOf(Owner);
      expect(adapter.lastSelect().conditions).toEqual([
        { operand: { column: "id" }, op: "eq", value: 1 },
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

    test("has sides compare refs by value (key order never matters)", async () => {
      const owner = (await Owner.on(adapter).find(1))!;
      adapter.calls = [];
      const badges = await owner.badges;
      expect(badges.map((b) => b.label)).toEqual(["gold"]);
      // the lazy condition is a whole-ref eq carrying canonical text,
      // served by the matcher's json-kind equality
      expect(adapter.lastSelect().conditions).toEqual([
        {
          operand: { column: "subject_ref" },
          op: "eq",
          value: '{"id":1,"type":"Owner"}',
        },
      ]);
      const preloaded = (await Owner.on(adapter)
        .includes({ badges: {} })
        .find(1))!;
      adapter.calls = [];
      expect(preloaded.badges.map((b) => b.label)).toEqual(["gold"]);
      expect(adapter.calls).toHaveLength(0);
    });

    test("the implicit ref column is a json column, computed once per layout", () => {
      const meta = Reflect_.of(Badge);
      const columns = meta.columnsByName;
      expect(Column.info(columns["subject_ref"]!).kind).toBe("json");
      // Read again: the same map, not a rebuild per read (the matcher reads
      // it per row).
      expect(meta.columnsByName).toBe(columns);
    });

    test("reading the column map resolves the global layout once per read", () => {
      class Twice extends Model.define("TwiceRef", "twice", { id: Column.Int32 }).base() {
        first = Association.belongsTo([Owner, Widget], { layout: "json" });
        second = Association.belongsTo([Owner, Widget], { layout: "json" });
      }
      const meta = Reflect_.of(Twice);
      const saved = Object.getOwnPropertyDescriptor(Orm.config, "polymorphic");
      let reads = 0;
      Object.defineProperty(Orm.config, "polymorphic", {
        configurable: true,
        enumerable: true,
        get: () => {
          reads += 1;
          return undefined;
        },
      });
      try {
        void meta.columnsByName;
        reads = 0;
        for (let i = 0; i < 5; i += 1) void meta.columnsByName;
        // one read decides whether the memo still holds; the per-association
        // resolution runs only on a rebuild
        expect(reads).toBe(5);
      } finally {
        delete (Orm.config as { polymorphic?: unknown }).polymorphic;
        if (saved !== undefined) Object.defineProperty(Orm.config, "polymorphic", saved);
      }
    });

    test("a malformed stored ref is refused by name on the has side too", async () => {
      const local = new FakeAdapter(
        { ...seed(), badges: [{ id: 9, subject_ref: "not json", label: "x" }] },
        { models: [Owner, Widget, Sticker, Badge] },
      );
      await expect(Owner.on(local).includes({ badges: {} }).find(1)).rejects.toThrow(
        /Malformed polymorphic reference "not json" in column "subject_ref"/,
      );
    });

    test("the has side matches a ref stored in another key order", async () => {
      const widget = (await Widget.on(adapter).find("w-1"))!;
      expect((await widget.badges).map((b) => b.label)).toEqual(["silver"]);
      const preloaded = (await Widget.on(adapter).includes({ badges: {} }).find("w-1"))!;
      adapter.calls = [];
      expect(preloaded.badges.map((b) => b.label)).toEqual(["silver"]);
      expect(adapter.calls).toHaveLength(0);
    });
  });

  describe("global configuration", () => {
    class Tag extends Model.define("Tag", "tags", {
      id: Column.Int32,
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

describe("bigint ids under the json layout", () => {
  const big = "9007199254740993"; // 2^53 + 1: a JSON number would round it
  const adapter = () =>
    new FakeAdapter(
      {
        ledgers: [{ id: BigInt(big), name: "L" }],
        owners: [{ id: 1, name: "a" }],
        big_badges: [
          { id: 1, subject_ref: `{"id":"${big}","type":"Ledger"}`, label: "gold" },
          { id: 2, subject_ref: '{"id":1,"type":"Owner"}', label: "silver" },
        ],
      },
      { models: [Ledger, Owner, BigBadge] },
    );

  test("the ref stores the id as a JSON string and restores it as a bigint", async () => {
    const a = adapter();
    const ledger = (await Ledger.on(a).find(BigInt(big)))!;
    const routed = await ledger.badges;
    expect(routed.map((b) => b.label)).toEqual(["gold"]);
    expect(a.lastSelect().conditions[0]).toMatchObject({
      operand: { column: "subject_ref" },
      op: "eq",
      value: `{"id":"${big}","type":"Ledger"}`,
    });
    const badge = (await BigBadge.on(a).find(1))!;
    const subject = await badge.subject;
    expect(Model.is(subject, Ledger) && subject.id === BigInt(big)).toBe(true);
    expect(a.lastSelect().conditions[0]).toMatchObject({
      operand: { column: "id" },
      op: "eq",
      value: BigInt(big),
    });
  });

  test("convertId reads a bigint id from its string or a safe integer and refuses the rest by name", () => {
    expect(Polymorphic.convertId("bigint", "12")).toBe(12n);
    expect(Polymorphic.convertId("bigint", 12)).toBe(12n);
    expect(Polymorphic.convertId("bigint", 12n)).toBe(12n);
    // a JSON number beyond 2^53 has already lost precision in JSON.parse
    expect(() => Polymorphic.convertId("bigint", 9007199254740993)).toThrow(/cannot be read as a bigint/);
    expect(() => Polymorphic.convertId("bigint", "abc")).toThrow(/cannot be read as a bigint/);
    expect(() => Polymorphic.convertId("bigint", 1.5)).toThrow(/cannot be read as a bigint/);
  });

  test("preloading resolves the bigint target on the has side and the belongs side", async () => {
    const a = adapter();
    const [gold] = await BigBadge.on(a).includes({ subject: {} }).where({ id: 1 }).all();
    expect(Model.is(gold!.subject, Ledger) && gold!.subject.name).toBe("L");
    const withBadges = (await Ledger.on(a).includes({ badges: {} }).find(BigInt(big)))!;
    expect(withBadges.badges.map((b) => b.id)).toEqual([1]);
  });
});
