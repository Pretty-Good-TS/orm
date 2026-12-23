import { Schema } from "effect";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import Reflect_ from "../../src/model/Reflect.js";
import Polymorphic from "../../src/query/Polymorphic.js";
import type Query from "../../src/query/Query.js";
import { codeSplit } from "../helpers/codeSplit.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import {
  Badge,
  BigBadge,
  Ledger,
  Owner,
  Sticker,
  Widget,
  polymorphicModels,
  polymorphicSeed as seed,
} from "../helpers/polymorphic.js";

describe("polymorphic storage layouts", () => {
  let adapter: FakeAdapter;
  beforeEach(() => {
    // `models` gives the matcher the column kinds: the json-layout ref
    // column is a json column, so whole-ref equality parses both sides.
    adapter = new FakeAdapter(seed(), { models: polymorphicModels });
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
      // database drift under a correct program: the typed decode failure on
      // the row's model, with the parse facts as a structured cause
      await expect(sticker.subject).rejects.toMatchObject({
        _tag: "DecodeFailed",
        model: "Sticker",
        cause: { _tag: "MalformedPolymorphicRef", column: "subject_ref", layout: "delimited", value: "garbage" },
      });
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

    test("a malformed child ref never matches on the has side", async () => {
      // The has side batches by `ref IN (owner refs)`, which is false for a
      // value that is not a ref, so SQL never selects the row and neither
      // does the walk; the row that holds the ref surfaces it on its own
      // reads (the fan-out and the lazy read, decode failures by name).
      const local = new FakeAdapter(
        { ...seed(), badges: [{ id: 9, subject_ref: "not json", label: "x" }] },
        { models: polymorphicModels },
      );
      const owner = (await Owner.on(local).includes({ badges: {} }).find(1))!;
      expect(owner.badges).toEqual([]);
      // The json ref column validates its text at row decode, so the row's
      // own read fails as a column schema failure before any ref is read
      // (the delimited layout, a plain text column, reaches
      // Polymorphic.read and fails as MalformedPolymorphicRef instead).
      const read = Badge.on(local).find(9);
      await expect(read).rejects.toMatchObject({ _tag: "DecodeFailed", model: "Badge" });
      await expect(read).rejects.toThrow(/malformed JSON text/);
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

  describe("the ref reader under the single-column layouts", () => {
    test("a target whose id is a codec: ref.id is the decoded value, delimited and json alike", async () => {
      class CoinId {
        constructor(readonly code: string) {}
      }
      class Coin extends Model.define("Coin", "coins", {
        id: Column.String.pipe(Column.decodeTo(Schema.instanceOf(CoinId), { decode: (s) => new CoinId(s), encode: (c) => c.code })),
      }).base() {}
      class Tag extends Model.define("Tag", "tags", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Coin])),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Coin]);
            },
        )
        .base() {}
      class JsonTag extends Model.define("JsonTag", "json_tags", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.PolymorphicRef.json(() => [Coin])),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Coin]);
            },
        )
        .base() {}
      const local = new FakeAdapter(
        { coins: [{ id: "c-1" }], tags: [{ id: 1, subject_ref: "Coin:c-1" }], json_tags: [{ id: 1, subject_ref: JSON.stringify({ type: "Coin", id: "c-1" }) }] },
        { models: [Coin, Tag, JsonTag] },
      );
      const tag = (await Tag.on(local).find(1))!;
      const ref = tag.subject.ref!;
      expect(ref.id).toBeInstanceOf(CoinId);
      expect(ref.id.code).toBe("c-1");
      const jsonTag = (await JsonTag.on(local).find(1))!;
      expect(jsonTag.subject.ref!.id).toBeInstanceOf(CoinId);
      // and a load through the reference still finds the row
      expect((await tag.subject)!.id).toBeInstanceOf(CoinId);
    });

    test("delimited: the id comes back as the target's id column holds it", async () => {
      const [onOwner, onWidget, orphan] = await Sticker.on(adapter).find(1, 3, 4);
      adapter.calls = [];
      expect(onOwner!.subject.ref).toEqual({ type: "Owner", id: 1 });
      expect(onWidget!.subject.ref).toEqual({ type: "Widget", id: "w-1" });
      expect(orphan!.subject.ref).toBeUndefined();
      expect(adapter.calls).toHaveLength(0);
    });

    test("json: the id keeps its native type, a bigint restored from its decimal string", async () => {
      const [onOwner, onWidget, unassigned] = await Badge.on(adapter).find(1, 2, 3);
      expect(onOwner!.subject.ref).toEqual({ type: "Owner", id: 1 });
      expect(onWidget!.subject.ref).toEqual({ type: "Widget", id: "w-1" });
      expect(unassigned!.subject.ref).toBeUndefined();
      const big = (await BigBadge.on(adapter).find(1))!;
      expect(big.subject.ref).toEqual({ type: "Ledger", id: 9007199254740993n });
    });

    test("columns: the id is decoded through the id column, as the record's own column is", async () => {
      class Pinned extends Model.define("Pinned", "pinneds", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns.id(Column.Int64.bigint)({ subjectType: "type", subjectId: "id" }, () => [Ledger]),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Ledger]);
            },
        )
        .base() {}
      // the row holds int8 as text, as a Postgres driver delivers it
      const local = new FakeAdapter(
        { ...seed(), pinneds: [{ id: 1, subject_type: "Ledger", subject_id: "9007199254740993" }] },
        { models: [...polymorphicModels, Pinned] },
      );
      const pinned = (await Pinned.on(local).find(1))!;
      expect(pinned.subjectId).toBe(9007199254740993n);
      expect(pinned.subject.ref).toEqual({ type: "Ledger", id: 9007199254740993n });
      const bad = new FakeAdapter(
        { ...seed(), pinneds: [{ id: 2, subject_type: "Ledger", subject_id: "12x" }] },
        { models: [...polymorphicModels, Pinned] },
      );
      await expect(Pinned.on(bad).find(2)).rejects.toMatchObject({ _tag: "DecodeFailed", model: "Pinned" });
    });

    test("a malformed stored ref fails as the load does", async () => {
      const local = new FakeAdapter(
        {
          ...seed(),
          stickers: [{ id: 9, subject_ref: "garbage", label: "x" }],
          big_badges: [{ id: 3, subject_ref: '{"id":"12x","type":"Ledger"}', label: "bad" }],
        },
        { models: polymorphicModels },
      );
      const sticker = (await Sticker.on(local).find(9))!;
      expect(() => sticker.subject.ref).toThrow(
        expect.objectContaining({
          _tag: "DecodeFailed",
          model: "Sticker",
          cause: expect.objectContaining({ _tag: "MalformedPolymorphicRef", value: "garbage" }),
        }),
      );
      const badge = (await BigBadge.on(local).find(3))!;
      expect(() => badge.subject.ref).toThrow(
        expect.objectContaining({
          _tag: "DecodeFailed",
          model: "BigBadge",
          cause: expect.objectContaining({ _tag: "UnreadablePolymorphicId", idKind: "bigint", id: "12x" }),
        }),
      );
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

    test("a has side naming a polymorphic inverse is refused at reflection when the member does not target the owner", () => {
      class Stranger extends Model.define("Stranger", "strangers", { id: Column.Int32 })
        .associations(
          (Base) =>
            class extends Base {
              stickers = Association.hasMany(Sticker, { inverse: (s) => s.subject });
            },
        )
        .base() {}
      expect(() => Reflect_.of(Stranger)).toThrow(
        /"stickers" on Stranger: "subject" on Sticker targets \[Owner, Widget\], not Stranger/,
      );
    });

    afterEach(() => {
      Orm.configure({ polymorphic: undefined });
    });

    test("the delimited preset reads the configured delimiter when it declares none", async () => {
      class Tag extends Model.define("Tag", "tags", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Owner, Widget])),
        label: Column.String,
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Owner, Widget]);
            },
        )
        .base() {}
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
        subjectRef: Column.Nullable(Column.PolymorphicRef.delimited.delimiter("|")(() => [Owner, Widget])),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Owner, Widget]);
            },
        )
        .base() {}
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
      // the pair's id column holds every target's id, so Widget (a string
      // id) cannot share a pair with Owner (an Int32 id)
      class Flag extends Model.define("Flag", "flags", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns.nullable({ subjectType: "type", subjectId: "id" }, () => [Owner]),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Owner]);
            },
        )
        .base() {}
      const local = new FakeAdapter({ ...seed(), flags: [{ id: 1, subject_type: "Owner", subject_id: 2 }] });
      expect((await (await Flag.on(local).find(1))!.subject)!.id).toBe(2);
    });

    test("pickers bind columns under any name", async () => {
      class Pair extends Model.define("Pair", "pairs", {
        id: Column.Int32,
        // Widget ids are strings, so the id column is declared as text,
        // and a text pair cannot also hold Owner's Int32 ids
        ...Column.PolymorphicRef.columns.id(Column.String)({ holderType: "type", holderId: "id" }, () => [Widget]),
        thing: Column.Nullable(Column.PolymorphicRef.delimited(() => [Owner, Widget])),
      })
        .associations(
          (Base) =>
            class extends Base {
              byPair = Association.belongsTo.polymorphic([Widget], {
                type: () => this.holderType,
                id: () => this.holderId,
              });
              byRef = Association.belongsTo.polymorphic([Owner, Widget], { ref: () => this.thing });
            },
        )
        .base() {}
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
        ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Owner]),
        subjectRef: Column.PolymorphicRef.delimited(() => [Owner]),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Owner]);
            },
        )
        .base() {}
      // bound at first reflection, before any query touches the member
      expect(() => Model.columns(Both)).toThrow(
        /"subject" on Both declares both subjectType\/subjectId and subjectRef; pick the columns with \{ type, id \} or \{ ref \}/,
      );
      class Neither extends Model.define("Neither", "neithers", {
        id: Column.Int32,
        subjectType: Column.String,
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Owner]);
            },
        )
        .base() {}
      expect(() => Model.columns(Neither)).toThrow(
        /"subject" on Neither: no reference columns found by convention \(subjectType and subjectId, or subjectRef\); declare them, or pick columns with \{ type, id \} or \{ ref \}/,
      );
      class Plain extends Model.define("Plain", "plains", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.String),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Owner]);
            },
        )
        .base() {}
      expect(() => Model.columns(Plain)).toThrow(
        /"subject" on Plain: "subjectRef" is not a Column\.PolymorphicRef preset/,
      );
    });

    test("a single-column preset's targets must agree with the association's", async () => {
      class Loose extends Model.define("Loose", "looses", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Owner, Widget])),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Owner]);
            },
        )
        .base() {}
      const local = new FakeAdapter({ ...seed(), looses: [{ id: 1, subject_ref: "Owner:1" }] });
      await expect((await Loose.on(local).find(1))!.subject).rejects.toThrow(
        /"subject" on Loose: the reference column "subjectRef" names \[Owner, Widget\] but the association targets \[Owner\]/,
      );
      class Doc extends Model.define("Doc", "docs", {
        id: Column.Int32,
        subjectRef: Column.PolymorphicRef.json(() => [Model.self]),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Doc, Owner]);
            },
        )
        .base() {}
      const docs = new FakeAdapter(
        { ...seed(), docs: [{ id: 1, subject_ref: '{"id":1,"type":"Owner"}' }] },
        { models: [...polymorphicModels, Doc] },
      );
      await expect((await Doc.on(docs).find(1))!.subject).rejects.toThrow(
        /"subject" on Doc: the reference column "subjectRef" names \[Doc\] but the association targets \[Doc, Owner\]/,
      );
    });

    test("the discriminator's targets must agree with the association's, Model.self included", async () => {
      class Agree extends Model.define("Agree", "agrees", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns.nullable({ parentType: "type", parentId: "id" }, () => [Model.self, Owner]),
      })
        .associations(
          (Base) =>
            class extends Base {
              parent = Association.belongsTo.polymorphic([Agree, Owner]);
            },
        )
        .base() {}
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
        ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Owner, Model.self]),
      })
        .associations(
          (Base) =>
            class extends Base {
              subject = Association.belongsTo.polymorphic([Owner]);
            },
        )
        .base() {}
      const other = new FakeAdapter({ ...seed(), disagrees: [{ id: 1, subject_type: "Owner", subject_id: 1 }] });
      await expect((await Disagree.on(other).find(1))!.subject).rejects.toThrow(
        /"subject" on Disagree: the discriminator column "subjectType" names \[Owner, Disagree\] but the association targets \[Owner\]/,
      );
      await expect(Disagree.on(other).includes({ subject: {} }).find(1)).rejects.toThrow(
        /the discriminator column "subjectType" names/,
      );
    });
  });
});

describe("model names containing the delimited layout's delimiter", () => {
  // The delimited layout stores "<model name><delimiter><id>" and splits on
  // the first delimiter, so a Rails-style name such as
  // Booking::BookableTemplate cannot ride it under ":".
  class Template extends Model.define("Booking::BookableTemplate", "bookable_templates", {
    id: Column.Int32,
    name: Column.String,
  }).base() {}

  afterEach(() => {
    Orm.configure({ polymorphic: undefined });
  });

  test("a delimited member targeting such a model is refused at first reflection, naming the model, the member and the delimiter", () => {
    class Pin extends Model.define("DelimitedPin", "delimited_pins", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Template])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Template]);
          },
      )
      .base() {}
    expect(() => Model.columns(Pin)).toThrow(
      '"subject" on DelimitedPin: the target model "Booking::BookableTemplate" contains the delimiter ":" ' +
        'of the delimited reference column "subjectRef".',
    );
  });

  test("the configured default delimiter is the one checked", () => {
    Orm.configure({ polymorphic: { delimiter: "::" } });
    class Pin extends Model.define("ConfiguredPin", "configured_pins", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Template])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Template]);
          },
      )
      .base() {}
    expect(() => Model.columns(Pin)).toThrow(/contains the delimiter "::"/);
  });

  test("a name ending in the start of a self-overlapping delimiter is refused (\"Foo:\" under \"::\")", () => {
    class Foo extends Model.define("Foo:", "foos", { id: Column.Int32 }).base() {}
    class Pin extends Model.define("OverlapPin", "overlap_pins", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited.delimiter("::")(() => [Foo])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Foo]);
          },
      )
      .base() {}
    expect(() => Model.columns(Pin)).toThrow(/the target model "Foo:" contains the delimiter "::"/);
  });

  test("an empty delimiter is refused with its own message", () => {
    class Pin extends Model.define("EmptyPin", "empty_pins", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited.delimiter("")(() => [Owner])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Owner]);
          },
      )
      .base() {}
    expect(() => Model.columns(Pin)).toThrow(
      '"subject" on EmptyPin: the delimited reference column "subjectRef" has an empty delimiter',
    );
  });

  test("a default delimiter configured after first reflection is checked when the reference is used", async () => {
    Orm.configure({ polymorphic: { delimiter: "|" } });
    class Pin extends Model.define("LatePin", "late_pins", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Template])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Template]);
          },
      )
      .base() {}
    // reflected, and the targets resolved and checked, under "|", which
    // the name does not contain
    const piped = new FakeAdapter({
      late_pins: [{ id: 1, subject_ref: "Booking::BookableTemplate|1" }],
      bookable_templates: [{ id: 1, name: "Yoga" }],
    });
    expect((await Pin.on(piped).includes({ subject: {} }).find(1))!.subject?.name).toBe("Yoga");
    Orm.configure({ polymorphic: { delimiter: ":" } });
    const adapter = new FakeAdapter({
      late_pins: [{ id: 1, subject_ref: "Booking::BookableTemplate:1" }],
      bookable_templates: [{ id: 1, name: "Yoga" }],
    });
    await expect(Pin.on(adapter).includes({ subject: {} }).all()).rejects.toThrow(
      /"subject" on LatePin: the target model "Booking::BookableTemplate" contains the delimiter ":"/,
    );
  });

  test("a split target is checked when it resolves", async () => {
    class Pin extends Model.define("SplitPin", "split_pins", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [codeSplit(Template)])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([codeSplit(Template)]);
          },
      )
      .base() {}
    // nothing is known at reflection, so reflection passes
    expect(Model.columns(Pin).map((column) => column.name)).toEqual(["id", "subjectRef"]);
    const adapter = new FakeAdapter({
      split_pins: [{ id: 1, subject_ref: "Booking::BookableTemplate:1" }],
      bookable_templates: [{ id: 1, name: "Yoga" }],
    });
    await expect(Pin.on(adapter).includes({ subject: {} }).all()).rejects.toThrow(
      /"subject" on SplitPin: the target model "Booking::BookableTemplate" contains the delimiter ":"/,
    );
  });

  test("a delimiter the name does not contain is accepted, and the reference round-trips", async () => {
    class Pin extends Model.define("PipePin", "pipe_pins", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited.delimiter("|")(() => [Template])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Template]);
          },
      )
      .base() {}
    const adapter = new FakeAdapter({
      pipe_pins: [{ id: 1, subject_ref: "Booking::BookableTemplate|1" }],
      bookable_templates: [{ id: 1, name: "Yoga" }],
    });
    const pin = (await Pin.on(adapter).includes({ subject: {} }).find(1))!;
    expect(pin.subject?.name).toBe("Yoga");
  });

  test("the json layout stores the name whole and accepts it", async () => {
    class Pin extends Model.define("JsonPin", "json_pins", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.json(() => [Template])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Template]);
          },
      )
      .base() {}
    const adapter = new FakeAdapter(
      {
        json_pins: [{ id: 1, subject_ref: '{"id":1,"type":"Booking::BookableTemplate"}' }],
        bookable_templates: [{ id: 1, name: "Yoga" }],
      },
      { models: [Pin, Template] },
    );
    const pin = (await Pin.on(adapter).includes({ subject: {} }).find(1))!;
    expect(pin.subject?.name).toBe("Yoga");
  });
});

describe("bigint ids under the json layout", () => {
  const big = "9007199254740993"; // the helper's ledger id: 2^53 + 1
  const adapter = () => new FakeAdapter(seed(), { models: polymorphicModels });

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

  test("targetId restores a ref's id by layout and id kind, refusing what the ORM never wrote", () => {
    const columns: Query.PolymorphicRef = { layout: "columns", typeColumn: "t", idColumn: "i" };
    const delimited: Query.PolymorphicRef = { layout: "delimited", column: "ref", delimiter: ":" };
    const json: Query.PolymorphicRef = { layout: "json", column: "ref" };
    const id = (ref: Query.PolymorphicRef, kind: "number" | "bigint" | "string", value: unknown) =>
      Polymorphic.targetId(ref, { type: "T", id: value }, kind);
    const refuses = (ref: Query.PolymorphicRef, kind: "number" | "bigint" | "string", value: unknown) =>
      expect(() => id(ref, kind, value)).toThrow(
        expect.objectContaining({ _tag: "UnreadablePolymorphicId", idKind: kind, layout: ref.layout, id: value }),
      );
    // columns: the id column is native, whatever it holds
    expect(id(columns, "number", 7)).toBe(7);
    expect(id(columns, "string", "w-1")).toBe("w-1");
    // delimited: the one text parse; integer text in the Int64 codec's grammar
    expect(id(delimited, "number", "12")).toBe(12);
    expect(id(delimited, "number", "-3")).toBe(-3);
    expect(id(delimited, "bigint", "9007199254740993")).toBe(9007199254740993n);
    expect(id(delimited, "string", "w-1")).toBe("w-1");
    for (const bad of ["", " 12 ", "12.5", "1e2", "0x10", "abc"]) refuses(delimited, "number", bad);
    for (const bad of ["", "12.5", "abc"]) refuses(delimited, "bigint", bad);
    // json: the writer emits the native type, so the native type is required
    expect(id(json, "number", 12)).toBe(12);
    refuses(json, "number", "12");
    refuses(json, "number", 12.5);
    expect(id(json, "string", "w-1")).toBe("w-1");
    refuses(json, "string", 5);
    expect(id(json, "bigint", "9007199254740993")).toBe(9007199254740993n);
    expect(id(json, "bigint", 12)).toBe(12n); // a hand-seeded safe integer loses nothing
    refuses(json, "bigint", 9007199254740993); // already rounded by JSON.parse
    refuses(json, "bigint", "12x");
    refuses(json, "bigint", 1.5);
  });

  test("a target's id kind is read from the id column's declaration, never probed", () => {
    expect(Reflect_.idKind(Owner)).toBe("number");
    expect(Reflect_.idKind(Widget)).toBe("string");
    expect(Reflect_.idKind(Ledger)).toBe("bigint");
    class Narrow extends Model.define("Narrow", "narrows", { id: Column.Int64.number, n: Column.Int32 }).base() {}
    expect(Reflect_.idKind(Narrow)).toBe("number");
    class Coded extends Model.define("Coded", "codeds", { id: Column.Literal("a", "b") }).base() {}
    expect(Reflect_.idKind(Coded)).toBe("string");
    class Stamped extends Model.define("Stamped", "stampeds", { id: Column.Instant }).base() {}
    expect(Reflect_.idKind(Stamped)).toBeUndefined();
  });

  test("an id kind a reference cannot carry is refused only where a single-column layout needs it", async () => {
    // The columns layout keeps the native id column, so any id kind loads
    // through it; a delimited or json ref has to restore the id, so there
    // the unsupported kind is refused by name, at include build and on the
    // lazy read.
    class Priced extends Model.define("Priced", "priceds", { id: Column.Numeric(10, 2), name: Column.String }).base() {}
    class Tag extends Model.define("PricedTag", "priced_tags", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns.nullable.id(Column.Numeric(10, 2))({ subjectType: "type", subjectId: "id" }, () => [Priced]),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Priced]);
          },
      )
      .base() {}
    class Label extends Model.define("PricedLabel", "priced_labels", {
      id: Column.Int32,
      subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Priced])),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Priced]);
          },
      )
      .base() {}
    const local = new FakeAdapter(
      {
        priceds: [{ id: "12.50", name: "p" }],
        priced_tags: [{ id: 1, subject_type: "Priced", subject_id: "12.50" }],
        priced_labels: [{ id: 1, subject_ref: "Priced:12.50" }],
      },
      { models: [Priced, Tag, Label] },
    );
    const tag = (await Tag.on(local).includes({ subject: {} }).find(1))!;
    expect(tag.subject!.name).toBe("p");
    expect((await (await Tag.on(local).find(1))!.subject)!.name).toBe("p");
    const refused = /Priced.*numeric.*single-column polymorphic reference/s;
    await expect(Label.on(local).includes({ subject: {} }).find(1)).rejects.toThrow(refused);
    const label = (await Label.on(local).find(1))!;
    await expect(label.subject).rejects.toThrow(refused);
  });

  test("a ref whose id cannot be read as the target's id kind is a decode failure", async () => {
    const a = new FakeAdapter(
      {
        ...seed(),
        big_badges: [{ id: 3, subject_ref: '{"id":"12x","type":"Ledger"}', label: "bad" }],
      },
      { models: polymorphicModels },
    );
    const badge = (await BigBadge.on(a).find(3))!;
    await expect(badge.subject).rejects.toMatchObject({
      _tag: "DecodeFailed",
      model: "BigBadge",
      cause: { _tag: "UnreadablePolymorphicId", idKind: "bigint", id: "12x" },
    });
    await expect(BigBadge.on(a).includes({ subject: {} }).find(3)).rejects.toMatchObject({
      _tag: "DecodeFailed",
      model: "BigBadge",
      cause: { _tag: "UnreadablePolymorphicId", idKind: "bigint", id: "12x" },
    });
  });

  test("preloading resolves the bigint target on the has side and the belongs side", async () => {
    const a = adapter();
    const [gold] = await BigBadge.on(a).includes({ subject: {} }).where({ id: 1 }).all();
    expect(Model.is(gold!.subject, Ledger) && gold!.subject.name).toBe("L");
    const withBadges = (await Ledger.on(a).includes({ badges: {} }).find(BigInt(big)))!;
    expect(withBadges.badges.map((b) => b.id)).toEqual([1]);
  });
});
