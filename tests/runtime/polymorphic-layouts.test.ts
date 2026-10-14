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
  subjectRef: Column.Nullable(Column.PolymorphicRef.delimited()),
  label: Column.String,
})
  .scope({ starred: (q) => q.where((s) => s.label.like("%*%")) })
  .base() {
  subject = Association.belongsTo.polymorphic([Owner, Widget]);
}

class Badge extends Model.define("Badge", "badges", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.json()),
  label: Column.String,
}).base() {
  subject = Association.belongsTo.polymorphic([Owner, Widget]);
}

class Ledger extends Model.define("Ledger", "ledgers", {
  id: Column.Int64.bigint,
  name: Column.String,
}).base() {
  badges = Association.hasMany(BigBadge, { as: (b) => b.subject });
}

class BigBadge extends Model.define("BigBadge", "big_badges", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.json()),
  label: Column.String,
}).base() {
  subject = Association.belongsTo.polymorphic([Ledger, Owner]);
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

    test("the declared json preset is the json column the matcher parses", () => {
      expect(Column.info(Reflect_.of(Badge).columnsByName["subject_ref"]!).kind).toBe("json");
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

  describe("declaring the layout by column", () => {
    test("{ type } without { id } (or the reverse) is refused at the door by name", () => {
      expect(() =>
        Association.belongsTo.polymorphic([Owner], { type: () => "x" } as never),
      ).toThrow(/belongsTo\.polymorphic: the columns layout takes both type and id pickers/);
      expect(() =>
        Association.belongsTo.polymorphic([Owner], { id: () => "x" } as never),
      ).toThrow(/belongsTo\.polymorphic: the columns layout takes both type and id pickers/);
    });

    test("a hand-written Literal discriminator must name exactly the targets", async () => {
      class Tagged extends Model.define("TaggedNote", "tagged_notes", {
        id: Column.Int32,
        subjectType: Column.Literal("Owner", "Bogus"),
        subjectId: Column.Int32,
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner, Widget]);
      }
      const subject = Reflect_.of(Tagged).associations.get("subject")! as Association.PolymorphicBelongsTo<any>;
      await expect(Reflect_.polymorphicTargets(Tagged, "subject", subject)).rejects.toThrow(
        /"subject" on TaggedNote: the discriminator column "subjectType" names \[Owner, Bogus\] but the association targets \[Owner, Widget\]/,
      );
    });

    test("a has side through `as` is refused when the member does not target the owner", () => {
      class Stranger extends Model.define("Stranger", "strangers", { id: Column.Int32 }).base() {
        stickers = Association.hasMany(Sticker, { as: (s) => s.subject });
      }
      const stickers = Reflect_.of(Stranger).associations.get("stickers")! as Association.HasMany<any>;
      expect(() => Reflect_.asRouting(Stranger, "stickers", stickers, Sticker)).toThrow(
        /"stickers" on Stranger: "subject" on Sticker targets \[Owner, Widget\], not Stranger/,
      );
    });

    afterEach(() => {
      Orm.configure({ polymorphic: undefined });
    });

    test("the delimited preset reads the configured delimiter when it declares none", async () => {
      class Tag extends Model.define("Tag", "tags", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.PolymorphicRef.delimited()),
        label: Column.String,
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner, Widget]);
      }
      // reflected (and so bound) before the delimiter is configured: the
      // delimiter is read when the ref is used, never captured at binding
      Model.columns(Tag);
      Orm.configure({ polymorphic: { delimiter: "/" } });
      const local = new FakeAdapter({ ...seed(), tags: [{ id: 1, subject_ref: "Owner/2", label: "t" }] });
      const subject = await (await Tag.on(local).find(1))!.subject;
      if (!Model.is(subject, Owner)) throw new Error("expected an Owner");
      expect(subject.id).toBe(2);
    });

    test("a declared delimiter beats the configured one", async () => {
      class Pin extends Model.define("Pin", "pins", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.PolymorphicRef.delimited.delimiter("|")()),
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner, Widget]);
      }
      Orm.configure({ polymorphic: { delimiter: "/" } });
      const local = new FakeAdapter({ ...seed(), pins: [{ id: 1, subject_ref: "Owner|2" }] });
      expect((await (await Pin.on(local).find(1))!.subject)!.id).toBe(2);
      expect(Reflect_.polymorphicRef(Pin, "subject", Reflect_.of(Pin).associations.get("subject") as never)).toEqual({
        layout: "delimited",
        column: "subject_ref",
        delimiter: "|",
      });
    });

    test("the columns convention binds <member>Type and <member>Id", async () => {
      class Flag extends Model.define("Flag", "flags", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns.nullable("subject", () => [Owner, Widget]),
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner, Widget]);
      }
      const local = new FakeAdapter({ ...seed(), flags: [{ id: 1, subject_type: "Owner", subject_id: 2 }] });
      expect((await (await Flag.on(local).find(1))!.subject)!.id).toBe(2);
    });

    test("pickers bind columns under any name", async () => {
      class Pair extends Model.define("Pair", "pairs", {
        id: Column.Int32,
        // Widget ids are strings, so the id column is declared as text
        ...Column.PolymorphicRef.columns.id(Column.String)("holder", () => [Owner, Widget]),
        thing: Column.Nullable(Column.PolymorphicRef.delimited()),
      }).base() {
        byPair = Association.belongsTo.polymorphic([Owner, Widget], {
          type: () => this.holderType,
          id: () => this.holderId,
        });
        byRef = Association.belongsTo.polymorphic([Owner, Widget], { ref: () => this.thing });
      }
      const local = new FakeAdapter({
        ...seed(),
        pairs: [{ id: 1, holder_type: "Widget", holder_id: "w-1", thing: "Owner:1" }],
      });
      const pair = (await Pair.on(local).find(1))!;
      expect((await pair.byPair)!.id).toBe("w-1");
      expect((await pair.byRef)!.id).toBe(1);
      const meta = Reflect_.of(Pair);
      expect(Reflect_.polymorphicRef(Pair, "byPair", meta.associations.get("byPair") as never)).toEqual({
        layout: "columns",
        typeColumn: "holder_type",
        idColumn: "holder_id",
      });
      expect(Reflect_.polymorphicRef(Pair, "byRef", meta.associations.get("byRef") as never)).toEqual({
        layout: "delimited",
        column: "thing",
        delimiter: ":",
      });
    });

    test("both conventions declared, or neither, refuse by name", () => {
      class Both extends Model.define("Both", "boths", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns("subject", () => [Owner]),
        subjectRef: Column.PolymorphicRef.delimited(),
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner]);
      }
      // bound at first reflection, before any query touches the member
      expect(() => Model.columns(Both)).toThrow(
        /"subject" on Both declares both subjectType\/subjectId and subjectRef; pick the columns with \{ type, id \} or \{ ref \}/,
      );
      class Neither extends Model.define("Neither", "neithers", {
        id: Column.Int32,
        subjectType: Column.String,
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner]);
      }
      expect(() => Model.columns(Neither)).toThrow(
        /"subject" on Neither: no reference columns found by convention \(subjectType and subjectId, or subjectRef\); declare them, or pick columns with \{ type, id \} or \{ ref \}/,
      );
      class Plain extends Model.define("Plain", "plains", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.String),
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner]);
      }
      expect(() => Model.columns(Plain)).toThrow(
        /"subject" on Plain: "subjectRef" is not a Column\.PolymorphicRef preset/,
      );
    });

    test("the discriminator's targets must agree with the association's, Model.self included", async () => {
      class Agree extends Model.define("Agree", "agrees", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns.nullable("parent", () => [Model.self, Owner]),
      }).base() {
        parent = Association.belongsTo.polymorphic([Agree, Owner]);
      }
      const local = new FakeAdapter({
        ...seed(),
        agrees: [
          { id: 1, parent_type: null, parent_id: null },
          { id: 2, parent_type: "Agree", parent_id: 1 },
        ],
      });
      const child = (await Agree.on(local).find(2))!;
      expect((await child.parent)!.id).toBe(1);
      class Disagree extends Model.define("Disagree", "disagrees", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns("subject", () => [Owner, Widget]),
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner]);
      }
      const other = new FakeAdapter({ ...seed(), disagrees: [{ id: 1, subject_type: "Owner", subject_id: 1 }] });
      await expect((await Disagree.on(other).find(1))!.subject).rejects.toThrow(
        /"subject" on Disagree: the discriminator column "subjectType" names \[Owner, Widget\] but the association targets \[Owner\]/,
      );
      await expect(Disagree.on(other).includes({ subject: {} }).find(1)).rejects.toThrow(
        /the discriminator column "subjectType" names/,
      );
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
