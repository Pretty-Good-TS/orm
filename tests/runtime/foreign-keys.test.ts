import { describe, expect, test } from "vitest";
import { Schema } from "effect";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Reflect_ from "../../src/model/Reflect.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// The key has one home, the belongsTo: it binds to `<member>Id` by name
// or to the column its picker reads (`foreignKey: () => this.<column>`,
// on the reflection instance whose column properties echo their names).
// A has side NAMES the belongsTo or polymorphic member on the child that
// points back (`inverse`, required) and routes by that member's key;
// nothing on the has side is guessed from names or tags.

class Account extends Model.define("Account", "accounts", {
  id: Column.Int32,
  label: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        cards = Association.hasMany(Card, { inverse: (c) => c.holder });
        primaryCard = Association.hasOne(Card, { inverse: (c) => c.holder });
        notes = Association.hasMany(Memo, { inverse: (m) => m.account });
      },
  )
  .base() {}

class Card extends Model.define("Card", "cards", {
  id: Column.Int32,
  holderId: Column.Int32.pipe(Column.foreignKey(() => Account)),
  number: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        holder = Association.belongsTo(Account, { foreignKey: () => this.holderId });
      },
  )
  .base() {}

class Memo extends Model.define("Memo", "memos", {
  id: Column.Int32,
  accountId: Column.Int32,
  text: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        account = Association.belongsTo(Account);
      },
  )
  .base() {}

const seeded = () =>
  new FakeAdapter({
    accounts: [
      { id: 1, label: "a" },
      { id: 2, label: "b" },
    ],
    cards: [
      { id: 10, holder_id: 1, number: "x" },
      { id: 11, holder_id: 2, number: "y" },
    ],
    memos: [{ id: 5, account_id: 2, text: "m" }],
  });

describe("the belongsTo key and the has side's named inverse", () => {
  test("hasMany and hasOne route by the named belongsTo's picked key", async () => {
    const a = seeded();
    const account = (await Account.on(a).find(1))!;
    expect((await account.cards).map((c) => c.id)).toEqual([10]);
    expect(a.lastSelect().conditions).toEqual([{ operand: { column: "holder_id" }, op: "eq", value: 1 }]);
    expect((await account.primaryCard)!.id).toBe(10);
    const preloaded = (await Account.on(a).includes({ cards: {} }).find(2))!;
    expect(preloaded.cards.map((c) => c.id)).toEqual([11]);
  });

  test("belongsTo picks over its own columns through this", async () => {
    const a = seeded();
    const card = (await Card.on(a).find(11))!;
    expect((await card.holder)!.id).toBe(2);
    expect(a.lastSelect().conditions).toEqual([{ operand: { column: "id" }, op: "eq", value: 2 }]);
  });

  test("a convention key routes both sides when declared", async () => {
    const a = seeded();
    const memo = (await Memo.on(a).find(5))!;
    expect((await memo.account)!.id).toBe(2);
    const account = (await Account.on(a).find(2))!;
    expect((await account.notes).map((m) => m.id)).toEqual([5]);
    expect(a.lastSelect().conditions).toEqual([{ operand: { column: "account_id" }, op: "eq", value: 2 }]);
  });

  test("an undeclared belongsTo default is refused by name", () => {
    class Loose extends Model.define("Loose", "looses", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(Account);
          },
      )
      .base() {}
    expect(() => Model.columns(Loose)).toThrow(
      /"owner" on Loose: the default foreign key "ownerId" is not a declared column of Loose; declare it, or pick the column with foreignKey: \(\) => this\.<column>/,
    );
  });

  test("a has side with no inverse is refused by name at reflection", () => {
    class Holder extends Model.define("Holder", "holders", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            memos = (Association.hasMany as unknown as (target: unknown) => Association.HasMany<typeof Memo>)(Memo);
          },
      )
      .base() {}
    expect(() => Model.columns(Holder)).toThrow(
      /"memos" on Holder: a hasMany names the belongsTo or polymorphic member on Memo that points back, \{ inverse: \(m\) => m\.<member> \}; none was declared/,
    );
  });

  test("an inverse naming a missing member, a has-side member, a belongsTo to another class, or a polymorphic member that does not list the owner is refused by name", () => {
    class Missing extends Model.define("Missing", "missings", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            memos = Association.hasMany(Memo, { inverse: ((m: any) => m.nope) as never });
          },
      )
      .base() {}
    expect(() => Model.columns(Missing)).toThrow(
      /"memos" on Missing: inverse names "nope", which is not an association member of Memo/,
    );
    class WrongKind extends Model.define("WrongKind", "wrong_kinds", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            accounts = Association.hasMany(Account, { inverse: ((a: any) => a.cards) as never });
          },
      )
      .base() {}
    expect(() => Model.columns(WrongKind)).toThrow(
      /"accounts" on WrongKind: inverse names "cards" on Account, which is a hasMany, not a belongsTo or polymorphic belongsTo/,
    );
    class Stranger extends Model.define("Stranger", "strangers", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            memos = Association.hasMany(Memo, { inverse: (m) => m.account });
          },
      )
      .base() {}
    expect(() => Model.columns(Stranger)).toThrow(
      /"memos" on Stranger: "account" on Memo targets Account, not Stranger/,
    );
    class Tag extends Model.define("Tag", "tags", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Account]),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Account]);
          },
      )
      .base() {}
    class Unlisted extends Model.define("Unlisted", "unlisteds", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            tags = Association.hasMany(Tag, { inverse: (t) => t.subject });
          },
      )
      .base() {}
    expect(() => Model.columns(Unlisted)).toThrow(
      /"tags" on Unlisted: "subject" on Tag targets \[Account\], not Unlisted/,
    );
  });

  test("a picker that reaches a non-column is refused by name", () => {
    class Odd extends Model.define("Odd", "odds", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            account = Association.belongsTo(Account, { foreignKey: (() => this.account) as never });
          },
      )
      .base() {}
    expect(() => Model.columns(Odd)).toThrow(
      /"account" on Odd: foreignKey picked something that is not a declared column of Odd/,
    );
  });

  test("an inverse named before its split target settles routes by the member's key and is checked once the target settles", async () => {
    let settle: (cls: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (settle = resolve));
    class Thing extends Model.define("Thing", "things", { id: Column.Int32, otherId: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            other = Association.belongsTo((() => pending) as unknown as typeof Holder);
          },
      )
      .base() {}
    class Holder extends Model.define("Holder", "holders", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            things = Association.hasMany(Thing, { inverse: (t) => t.other });
          },
      )
      .base() {}
    class Elsewhere extends Model.define("Elsewhere", "elsewheres", { id: Column.Int32 }).base() {}
    const things = Reflect_.of(Holder).associations.get("things")! as Association.HasMany<any>;
    // the named member's key needs no target: it routes while the import is in flight
    expect(Reflect_.hasForeignKey(Holder, "things", things, Thing)).toBe("other_id");
    settle(Elsewhere);
    await pending;
    await Association.resolveTarget(Reflect_.of(Thing).associations.get("other")! as Association.BelongsTo<any>);
    // settled elsewhere: the next read refuses by name, nothing was memoized
    expect(() => Reflect_.hasForeignKey(Holder, "things", things, Thing)).toThrow(
      /"things" on Holder: "other" on Thing targets Elsewhere, not Holder/,
    );
  });

  test("a split target is checked once it settles: the next load or write on the model refuses", async () => {
    let settle: (cls: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (settle = resolve));
    class Text extends Model.define("Text", "texts", { id: Column.String }).base() {}
    class Split extends Model.define("Split", "splits", {
      id: Column.Int32,
      textId: Column.Int32.pipe(Column.foreignKey((() => pending) as unknown as () => typeof Text)) as never,
    })
      .associations(
        (Base) =>
          class extends Base {
            text = Association.belongsTo((() => pending) as unknown as typeof Text);
          },
      )
      .base() {}
    const a = new FakeAdapter({ splits: [{ id: 1, text_id: 7 }], texts: [{ id: "t" }] }, { models: [Split, Text] });
    // before the import settles nothing can be compared: the write lands
    await Split.on(a).create({ id: 2, textId: 8 } as never);
    settle(Text);
    await pending;
    await Association.resolveTarget(Reflect_.of(Split).associations.get("text")! as Association.BelongsTo<any>);
    // the model's next reflection refuses (a defect, thrown where the
    // model is reached: `.on` reflects the scopes synchronously)
    const refusal = /"text" on Split: the foreign-key column "textId" is a Column\.Int32 column but Text's id is a Column\.String column/;
    expect(() => Split.on(a)).toThrow(refusal);
    expect(() => Model.columns(Split)).toThrow(refusal);
  });

  test("a polymorphic write checks the reference columns against the targets before encoding", async () => {
    class Big extends Model.define("Big", "bigs", { id: Column.Int64.bigint }).base() {}
    class Small extends Model.define("Small", "smalls", { id: Column.Int32 }).base() {}
    class Note extends Model.define("Note", "notes", {
      id: Column.Int32,
      ...(Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Small, Big]) as never as {
        subjectType: typeof Column.String;
        subjectId: typeof Column.Int32;
      }),
    })
      .associations(
        (Base) =>
          class extends Base {
            subject = Association.belongsTo.polymorphic([Small, Big]);
          },
      )
      .base() {}
    const a = new FakeAdapter({ bigs: [{ id: 1n }], smalls: [], notes: [] }, { models: [Note, Small, Big] });
    const big = (await Big.on(a).find(1n))!;
    const refusal = /"subject" on Note: the id column "subjectId" is a Column\.Int32 column but Big's id is a Column\.Int64\.bigint column/;
    await expect(Note.on(a).create({ subject: big } as never)).rejects.toThrow(refusal);
    // the plain-column form of the same write is checked the same way
    await expect(Note.on(a).create({ subjectType: "Big", subjectId: 1 } as never)).rejects.toThrow(refusal);
    expect(a.tables["notes"]).toHaveLength(0);
  });

  test("a foreign-key column whose value type is not its target's id type is refused by name at reflection, with the cure", () => {
    // the type refuses these declarations too; the casts reach the runtime check
    class Text extends Model.define("Text", "texts", { id: Column.String }).base() {}
    class Wrong extends Model.define("Wrong", "wrongs", {
      id: Column.Int32,
      textId: Column.Int32.pipe(Column.foreignKey(() => Text)) as never,
    })
      .associations(
        (Base) =>
          class extends Base {
            text = Association.belongsTo(Text);
          },
      )
      .base() {}
    expect(() => Model.columns(Wrong)).toThrow(
      /"text" on Wrong: the foreign-key column "textId" is a Column\.Int32 column but Text's id is a Column\.String column; a foreign key holds its target's id, so declare the column with Text's id constructor\./,
    );
    // the two Int64 modes are two value types of one kind
    class Big extends Model.define("Big", "bigs", { id: Column.Int64.number }).base() {}
    class Mode extends Model.define("Mode", "modes", {
      id: Column.Int32,
      bigId: Column.Int64.bigint.pipe(Column.foreignKey(() => Big)) as never,
    })
      .associations(
        (Base) =>
          class extends Base {
            big = Association.belongsTo(Big);
          },
      )
      .base() {}
    expect(() => Model.columns(Mode)).toThrow(
      /"big" on Mode: the foreign-key column "bigId" is a Column\.Int64\.bigint column but Big's id is a Column\.Int64\.number column/,
    );
    // a narrower integer kind of the same value type is not the id's constructor either
    class Narrow extends Model.define("Narrow", "narrows", {
      id: Column.Int32,
      accountId: Column.Int16.pipe(Column.foreignKey(() => Account)) as never,
    })
      .associations(
        (Base) =>
          class extends Base {
            account = Association.belongsTo(Account);
          },
      )
      .base() {}
    expect(() => Model.columns(Narrow)).toThrow(
      /"account" on Narrow: the foreign-key column "accountId" is a Column\.Int16 column but Account's id is a Column\.Int32 column/,
    );
    // Model.self compares with the owner's own id
    class Tree extends Model.define("Tree", "trees", {
      id: Column.Int32,
      parentId: Column.Nullable(Column.String.pipe(Column.foreignKey(Model.self))) as never,
    })
      .associations(
        (Base) =>
          class extends Base {
            parent = Association.belongsTo(Tree);
          },
      )
      .base() {}
    expect(() => Model.columns(Tree)).toThrow(
      /"parent" on Tree: the foreign-key column "parentId" is a Column\.String column but Tree's id is a Column\.Int32 column/,
    );
    // an agreeing declaration reflects, through Nullable and the generate wrappers
    class Fine extends Model.define("Fine", "fines", {
      id: Column.Int32,
      textId: Column.Nullable(Column.String.pipe(Column.foreignKey(() => Text))),
      bigId: Column.Int64.number.pipe(Column.foreignKey(() => Big), Column.generated),
      parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))),
    })
      .associations(
        (Base) =>
          class extends Base {
            text = Association.belongsTo(Text);
            big = Association.belongsTo(Big);
            parent = Association.belongsTo(Fine);
          },
      )
      .base() {}
    expect(Model.columns(Fine).map((c) => c.name)).toEqual(["id", "textId", "bigId", "parentId"]);
  });

  test("the fk-tag check applies to the picked column", () => {
    class Other extends Model.define("Other", "others", { id: Column.Int32 }).base() {}
    class Wrong extends Model.define("Wrong", "wrongs", {
      id: Column.Int32,
      otherId: Column.Int32.pipe(Column.foreignKey(() => Other)),
    })
      .associations(
        (Base) =>
          class extends Base {
            account = Association.belongsTo(Account, { foreignKey: () => this.otherId as never });
          },
      )
      .base() {}
    expect(() => Model.columns(Wrong)).toThrow(/foreign-key column "other_id" on Wrong is tagged \[Other\.id\]/);
  });
});

describe("foreignKey piped outside Nullable", () => {
  class Person extends Model.define("Person", "people", { id: Column.Int32.pipe(Column.generated) }).base() {}
  class Letter extends Model.define("Letter", "letters", {
    id: Column.Int32.pipe(Column.generated),
    toId: Column.Nullable(Column.Int32).pipe(Column.foreignKey(() => Person)),
    fromId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Person))),
    replyToId: Column.Nullable(Column.Int32).pipe(Column.foreignKey(Model.self)),
  })
    .associations(
      (Base) =>
        class extends Base {
          to = Association.belongsTo(Person);
          replyTo = Association.belongsTo(Letter);
        },
    )
    .base() {}

  test("builds the column the inner form builds: nullable, tagged, and the reference may be left out", async () => {
    const byName = Object.fromEntries(Model.columns(Letter).map(({ name, column, ...rest }) => [name, rest]));
    expect(byName["toId"]).toEqual({ nullable: true, kind: "int32", tags: ["Person.id"] });
    expect(byName["toId"]).toEqual(byName["fromId"]);
    expect(byName["replyToId"]).toEqual({ nullable: true, kind: "int32", tags: ["Letter.id"] });
    const adapter = new FakeAdapter({ people: [], letters: [] }, { models: [Person, Letter] });
    const none = await Letter.on(adapter).create({});
    expect(none.toId).toBeNull();
    const person = await Person.on(adapter).create({});
    const letter = await Letter.on(adapter).create({ to: person });
    expect(letter.toId).toBe(person.id);
    expect(await letter.replyTo).toBeUndefined();
  });

  test("keeps a check on the nullable column, piped before or after it, and through define", () => {
    const positive = Schema.makeFilter((value: number | null) => value === null || value > 0);
    class Checked extends Model.define("Checked", "checkeds", {
      id: Column.Int32,
      beforeId: Column.Nullable(Column.Int32).check(positive).pipe(Column.foreignKey(() => Person)),
      afterId: Column.Nullable(Column.Int32).pipe(Column.foreignKey(() => Person)).check(positive),
      selfId: Column.Nullable(Column.Int32).check(positive).pipe(Column.foreignKey(Model.self)),
    }).base() {}
    for (const name of ["beforeId", "afterId", "selfId"]) {
      const column = Reflect_.of(Checked).columns[name]!;
      const decode = Schema.decodeUnknownSync(column as never);
      expect(decode(null)).toBeNull();
      expect(decode(5)).toBe(5);
      expect(() => decode(-5)).toThrow();
      expect(Column.info(column)).toMatchObject({ nullable: true, kind: "int32" });
      expect(Column.info(column).tags).toHaveLength(1);
    }
  });

  test("keeps what is piped on either side of it", () => {
    const column = Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Account))).pipe(
      Column.meta({ label: "Owner" }),
      Column.foreignKey(() => Person),
      Column.dbType("bigint"),
    );
    expect(Column.info(column)).toEqual({
      nullable: true,
      kind: "int32",
      dbType: "bigint",
      meta: { label: "Owner" },
      tags: ["Account.id", "Person.id"],
    });
  });
});
