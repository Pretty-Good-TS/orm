import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Reflect_ from "../../src/model/Reflect.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// foreignKey is a picker over the refs of the model that HOLDS the key
// (renamable-references.md): the target for hasMany/hasOne, the own model
// for belongsTo, where the picker reads `this.<column>` on the reflection
// instance (its column properties echo their names). Defaults keep their
// shape but must be DECLARED columns of the holder.

class Account extends Model.define("Account", "accounts", {
  id: Column.Int32,
  label: Column.String,
}).base() {
  cards = Association.hasMany(Card, { foreignKey: (c) => c.holderId });
  primaryCard = Association.hasOne(Card, { foreignKey: (c) => c.holderId });
  notes = Association.hasMany(Memo);
}

class Card extends Model.define("Card", "cards", {
  id: Column.Int32,
  holderId: Column.Int32.pipe(Column.tag(() => Account)),
  number: Column.String,
}).base() {
  holder = Association.belongsTo(Account, { foreignKey: () => this.holderId });
}

class Memo extends Model.define("Memo", "memos", {
  id: Column.Int32,
  accountId: Column.Int32,
  text: Column.String,
}).base() {
  account = Association.belongsTo(Account);
}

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

describe("foreignKey pickers", () => {
  test("hasMany and hasOne pick over the target's columns", async () => {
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

  test("defaults keep their shape when declared", async () => {
    const a = seeded();
    const memo = (await Memo.on(a).find(5))!;
    expect((await memo.account)!.id).toBe(2);
    const account = (await Account.on(a).find(2))!;
    expect((await account.notes).map((m) => m.id)).toEqual([5]);
    expect(a.lastSelect().conditions).toEqual([{ operand: { column: "account_id" }, op: "eq", value: 2 }]);
  });

  test("an undeclared default is refused by name, on both sides", () => {
    class Loose extends Model.define("Loose", "looses", { id: Column.Int32 }).base() {
      owner = Association.belongsTo(Account);
    }
    expect(() => Model.columns(Loose)).toThrow(
      /"owner" on Loose: the default foreign key "ownerId" is not a declared column of Loose; declare it, or pick the column with foreignKey: \(\) => this\.<column>/,
    );
    class Holder extends Model.define("Holder", "holders", { id: Column.Int32 }).base() {
      memos = Association.hasMany(Memo);
    }
    expect(() => Model.columns(Holder)).toThrow(
      /"memos" on Holder: the default foreign key "holder_id" is not a declared column of Memo; declare it, or pick the column with foreignKey: \(m\) => m\.<column>/,
    );
  });

  test("a picker that reaches a non-column is refused by name", () => {
    class Odd extends Model.define("Odd", "odds", { id: Column.Int32 }).base() {
      account = Association.belongsTo(Account, { foreignKey: (() => this.account) as never });
    }
    expect(() => Model.columns(Odd)).toThrow(
      /"account" on Odd: foreignKey picked something that is not a declared column of Odd/,
    );
    class Odd2 extends Model.define("Odd2", "odd2s", { id: Column.Int32 }).base() {
      memos = Association.hasMany(Memo, { foreignKey: ((m: any) => m.account) as never });
    }
    expect(() => Model.columns(Odd2)).toThrow(
      /"memos" on Odd2: foreignKey picked "account", which is not a declared column of Memo/,
    );
  });

  test("an inverse guessed before its split target settles is dropped once it settles elsewhere", async () => {
    let settle: (cls: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (settle = resolve));
    class Thing extends Model.define("Thing", "things", { id: Column.Int32, otherId: Column.Int32 }).base() {
      other = Association.belongsTo((() => pending) as unknown as typeof Holder, { inverse: (h) => h.things });
    }
    class Holder extends Model.define("Holder", "holders", { id: Column.Int32 }).base() {
      things = Association.hasMany(Thing);
    }
    class Elsewhere extends Model.define("Elsewhere", "elsewheres", { id: Column.Int32 }).base() {
      things = Association.hasMany(Thing);
    }
    const things = Reflect_.of(Holder).associations.get("things")! as Association.HasMany<any>;
    // before the split target settles, the sole unverified inverse is the guess
    expect(Reflect_.hasForeignKey(Holder, "things", things, Thing)).toBe("other_id");
    settle(Elsewhere);
    await pending;
    await Association.resolveTarget(Reflect_.of(Thing).associations.get("other")! as Association.BelongsTo<any>);
    // settled elsewhere: the guess is gone and the undeclared default is refused
    expect(() => Reflect_.hasForeignKey(Holder, "things", things, Thing)).toThrow(
      /"things" on Holder: the default foreign key "holder_id" is not a declared column of Thing/,
    );
  });

  test("the fk-tag check applies to the picked column", () => {
    class Other extends Model.define("Other", "others", { id: Column.Int32 }).base() {}
    class Wrong extends Model.define("Wrong", "wrongs", {
      id: Column.Int32,
      otherId: Column.Int32.pipe(Column.tag(() => Other)),
    }).base() {
      account = Association.belongsTo(Account, { foreignKey: () => this.otherId as never });
    }
    expect(() => Model.columns(Wrong)).toThrow(/foreign-key column "other_id" on Wrong is tagged \[Other\.id\]/);
  });
});
