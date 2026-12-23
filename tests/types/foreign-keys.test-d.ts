import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import type Orm from "../../src/Orm.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

class Account extends Model.define("Account", "accounts", { id: Column.Int32 })
  .associations(
    (Base) =>
      class extends Base {
        // the has side names the belongsTo whose key routes it; it picks no column
        cards = Association.hasMany(Card, { inverse: (c) => c.holder });
        one = Association.hasOne(Card, { inverse: (c) => c.holder });
        // @ts-expect-error the has side has no picker: the key has one home, the belongsTo
        bad1 = Association.hasMany(Card, { inverse: (c) => c.holder, foreignKey: (c) => c.holderId });
        // @ts-expect-error the string form is gone too
        bad2 = Association.hasMany(Card, { inverse: (c) => c.holder, foreignKey: "holder_id" });
      },
  )
  .base() {}

class Card extends Model.define("Card", "cards", {
  id: Column.Int32,
  holderId: Column.Int32.pipe(Column.foreignKey(() => Account)),
  otherId: Column.Int32.pipe(Column.foreignKey(() => Other)),
  plainId: Column.Nullable(Column.Int32),
})
  .associations(
    (Base) =>
      class extends Base {
        holder = Association.belongsTo(Account, { foreignKey: () => this.holderId });
        // @ts-expect-error an untagged column cannot be picked: the payload types read the key by its stamp
        loose = Association.belongsTo(Account, { foreignKey: () => this.plainId });
        // @ts-expect-error the picked column carries another model's tag
        wrong = Association.belongsTo(Account, { foreignKey: () => this.otherId });
        // @ts-expect-error an association member is not a column
        bad1 = Association.belongsTo(Account, { foreignKey: () => this.holder });
        // @ts-expect-error the own-side picker reads this, it takes no parameter
        bad2 = Association.belongsTo(Account, { foreignKey: (c) => c.holderId });
        // @ts-expect-error the string form is gone
        bad3 = Association.belongsTo(Account, { foreignKey: "holder_id" });
      },
  )
  .base() {
  describe() {
    return this.id;
  }
}

class Other extends Model.define("Other", "others", { id: Column.Int32 }).base() {}

describe("foreignKey pickers", () => {
  test("compile", () => {
    void [Account, Card, Other];
  });
});

class Memo extends Model.define("Memo", "memos", {
  id: Column.Int32.pipe(Column.generated),
  ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Account, Other]),
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([Account, Other]);
      },
  )
  .base() {}

class Bind extends Model.define("Bind", "binds", {
  id: Column.Int32.pipe(Column.generated),
  subjectId: Column.Int32.pipe(Column.foreignKey(() => [Account, Other])),
  parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => [Model.self, Account]))),
  seededId: Column.Int32.pipe(Column.foreignKey(() => [Account, Other]), Column.generated),
  madeId: Column.Int32.pipe(Column.foreignKey(() => [Model.self, Other]), Column.generate(() => 1)),
  madeSelfId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self), Column.generate(() => 1))),
}).base() {}

describe("the list form of Column.foreignKey", () => {
  test("one brand whose key is every target's tag, lazy like the single form", async () => {
    const bind = (await Bind.first())!;
    expectTypeOf(bind.subjectId).toEqualTypeOf<
      Column.Branded<number, "int32"> & Brand.Brand<"Account.id" | "Other.id"> & Brand.Brand<"orm/prop:subjectId">
    >();
    expectTypeOf<Column.TagOf<typeof bind.subjectId>>().toEqualTypeOf<"Account.id" | "Other.id">();
    expectTypeOf<Column.KindOf<typeof bind.subjectId>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.Untagged<typeof bind.subjectId>>().toEqualTypeOf<number>();
    expectTypeOf<Column.NameOf<typeof bind.subjectId>>().toEqualTypeOf<"subjectId">();
    expectTypeOf<Column.IsGenerated<typeof bind.subjectId>>().toEqualTypeOf<false>();
    expectTypeOf<Column.IsGenerated<typeof bind.seededId>>().toEqualTypeOf<true>();
    // through Nullable, with Model.self rewritten to the model's own tag by define
    expectTypeOf<Column.TagOf<typeof bind.parentId>>().toEqualTypeOf<"Bind.id" | "Account.id">();
    expectTypeOf<Column.Untagged<typeof bind.parentId>>().toEqualTypeOf<number | null>();
    expectTypeOf<Column.NameOf<typeof bind.parentId>>().toEqualTypeOf<"parentId">();
    expectTypeOf<Column.Unkinded<typeof bind.parentId>>().toEqualTypeOf<
      (number & Brand.Brand<"Bind.id" | "Account.id">) | null
    >();
    // the self rewrite sees through the generate wrapper, in the list form and the single form
    expectTypeOf<Column.TagOf<typeof bind.madeId>>().toEqualTypeOf<"Bind.id" | "Other.id">();
    expectTypeOf<Column.NameOf<typeof bind.madeId>>().toEqualTypeOf<"madeId">();
    expectTypeOf<Column.IsGenerate<typeof bind.madeId>>().toEqualTypeOf<true>();
    expectTypeOf<Column.GeneratorOf<typeof bind.madeId>>().toEqualTypeOf<{ readonly e: never; readonly r: never }>();
    expectTypeOf<Column.Untagged<typeof bind.madeId>>().toEqualTypeOf<number>();
    expectTypeOf<Model.Values<Bind>["madeId"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<Column.TagOf<typeof bind.madeSelfId>>().toEqualTypeOf<"Bind.id">();
    expectTypeOf<Column.IsGenerate<typeof bind.madeSelfId>>().toEqualTypeOf<true>();
    expectTypeOf<Column.Untagged<typeof bind.madeSelfId>>().toEqualTypeOf<number | null>();
    expectTypeOf<Model.Values<Bind>["subjectId"]>().toEqualTypeOf<number>();
    expectTypeOf<Model.Values<Bind>["seededId"]>().toEqualTypeOf<number | undefined>();
    expectTypeOf<Association.IdColumn<typeof bind.subjectId>>().toEqualTypeOf<unknown>();
    // a single-tag column is unchanged beside it
    const card = (await Card.first())!;
    expectTypeOf<Column.TagOf<typeof card.holderId>>().toEqualTypeOf<"Account.id">();
    expectTypeOf(card.holderId).toEqualTypeOf<
      Column.Branded<number, "int32"> & Brand.Brand<"Account.id"> & Brand.Brand<"orm/prop:holderId">
    >();
  });

  test("the list takes classes and Model.self only", () => {
    // @ts-expect-error a string is not a target
    void Column.Int32.pipe(Column.foreignKey(() => ["Account"]));
    // @ts-expect-error a class list is a thunk
    void Column.Int32.pipe(Column.foreignKey([Account, Other]));
    void Column.Int32.pipe(Column.foreignKey(() => [Model.self]));
  });

  test("a target's id passes in; the column's value does not pass into a single-tag door", async () => {
    const account = (await Account.first())!;
    const other = (await Other.first())!;
    const card = (await Card.first())!;
    const bind = (await Bind.first())!;
    void Bind.where({ subjectId: account.id });
    void Bind.where({ subjectId: other.id });
    void Bind.where({ subjectId: [account.id, other.id] });
    void Bind.where({ subjectId: bind.subjectId });
    void Bind.where({ subjectId: 1 });
    void Bind.create({ subjectId: account.id });
    // @ts-expect-error the value may be an Other.id
    void Account.find(bind.subjectId);
    // @ts-expect-error the same on where
    void Account.where({ id: bind.subjectId });
    // @ts-expect-error nor into a single-tag foreign key column
    void Card.where({ holderId: bind.subjectId });
    // @ts-expect-error nor a single-tag create
    void Card.create({ holderId: bind.subjectId, otherId: other.id });
    // @ts-expect-error a third model's id is refused by the list column
    void Bind.where({ subjectId: card.id });
    // @ts-expect-error at create too
    void Bind.create({ subjectId: card.id });
  });
});

describe("the subset rule", () => {
  test("a value passes a tagged column when every tag it carries is one the column carries", async () => {
    const account = (await Account.first())!;
    const other = (await Other.first())!;
    const card = (await Card.first())!;
    const memo = (await Memo.first())!;
    // one target's id into the union id column, alone, in a list, at create
    void Memo.where({ subjectId: account.id });
    void Memo.where({ subjectId: other.id });
    void Memo.where({ subjectId: [account.id, other.id] });
    void Memo.create({ subjectType: "Account", subjectId: account.id });
    // the same union passes itself; an untagged value makes no claim
    void Memo.where({ subjectId: memo.subjectId });
    void Memo.where({ subjectId: 1 });
    void Account.find(1);
    void Account.find(account.id);
    // @ts-expect-error a union-tagged value does not fit a single-tag column (it may be an Other.id)
    void Account.where({ id: memo.subjectId });
    // @ts-expect-error find is the same door
    void Account.find(memo.subjectId);
    // @ts-expect-error the list form too
    void Account.find(memo.subjectId, memo.subjectId);
    // @ts-expect-error nor a single-target foreign key column
    void Card.where({ holderId: memo.subjectId });
    // @ts-expect-error nor its update door
    void Card.updateAll({ holderId: memo.subjectId });
    // @ts-expect-error a third model's id is still refused by the union column
    void Memo.where({ subjectId: card.id });
    // @ts-expect-error and a single-tag column still refuses another model's tag
    void Card.where({ holderId: other.id });
  });

  test("a stacked tag (a shared primary key) is both identities and fits either column", async () => {
    class Shared extends Model.define("Shared", "shareds", {
      id: Column.Int32.pipe(Column.foreignKey(() => Account)),
    }).base() {}
    const shared = (await Shared.first())!;
    expectTypeOf<Column.TagOf<typeof shared.id>>().toEqualTypeOf<"Shared.id" | "Account.id">();
    // the value IS an Account.id, so the single-tag column and find take it
    void Account.where({ id: shared.id });
    void Account.find(shared.id);
    void Card.where({ holderId: shared.id });
    // and the union column that accepts Account ids does too
    void Memo.where({ subjectId: shared.id });
    // @ts-expect-error neither identity is an Other.id
    void Other.where({ id: shared.id });
    // @ts-expect-error nor a Card.id
    void Memo.where({ subjectId: (await Card.first())!.id });
  });
});

// A foreign key holds its target's id, so the column's value type must
// equal each target's id type (2026-10-24): refused at the declaration,
// naming the target whose id disagrees and both constructors.
class Text extends Model.define("Text", "texts", { id: Column.String }).base() {}
class Big extends Model.define("Big", "bigs", { id: Column.Int64.number }).base() {}
class Huge extends Model.define("Huge", "huges", { id: Column.Int64.bigint }).base() {}

describe("a foreign key's value type equals its target's id type", () => {
  test("the same constructor passes: single and list form, through Nullable and the generate wrappers, both Int64 modes, Model.self", () => {
    class Fine extends Model.define("Fine", "fines", {
      id: Column.Int32,
      accountId: Column.Int32.pipe(Column.foreignKey(() => Account)),
      textId: Column.Nullable(Column.String.pipe(Column.foreignKey(() => Text))),
      bigId: Column.Int64.number.pipe(Column.foreignKey(() => Big)),
      hugeId: Column.Int64.bigint.pipe(Column.foreignKey(() => Huge)),
      eitherId: Column.Int32.pipe(Column.foreignKey(() => [Account, Other]), Column.generated),
      parentId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))),
      kinId: Column.Int32.pipe(Column.foreignKey(() => [Model.self, Other]), Column.generate(() => 1)),
      ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Account, Other]),
      ...Column.PolymorphicRef.columns.id(Column.String)({ pageType: "type", pageId: "id" }, () => [Text]),
    }).base() {}
    void Fine;
  });

  test("another value type is refused at the declaration, naming the target and both constructors", () => {
    expectTypeOf(Column.String.pipe(Column.foreignKey(() => Account))).toEqualTypeOf<
      Orm.TypeError<"a foreign key holds its target's id: Account's id is a Column.Int32 column and this column is a Column.String column; declare the column with Account's id constructor">
    >();
    void Model.define("Wrong", "wrongs", {
      id: Column.Int32,
      // @ts-expect-error a string column cannot hold Account's number id
      accountId: Column.String.pipe(Column.foreignKey(() => Account)),
    });
    void Model.define("Wrapped", "wrappeds", {
      id: Column.Int32,
      // @ts-expect-error the same through Nullable
      accountId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => Text))),
    });
    void Model.define("Narrow", "narrows", {
      id: Column.Int32,
      // @ts-expect-error a narrower integer kind is not the target's id constructor either
      accountId: Column.Int16.pipe(Column.foreignKey(() => Account)),
    });
  });

  test("the same constructor with a different decoded value is refused naming the value, not the constructor twice", () => {
    expectTypeOf(Column.Literal("a", "b").pipe(Column.foreignKey(() => Text))).toEqualTypeOf<
      Orm.TypeError<"a foreign key holds its target's id: Text's id and this column are both Column.String columns but decode to different values (a literal, a codec or a refinement on one side); declare the column exactly as Text's id">
    >();
  });

  test("the list form refuses on the one target whose id disagrees", () => {
    expectTypeOf(Column.Int32.pipe(Column.foreignKey(() => [Account, Text]))).toEqualTypeOf<
      Orm.TypeError<"a foreign key holds its target's id: Text's id is a Column.String column and this column is a Column.Int32 column; declare the column with Text's id constructor">
    >();
    void Model.define("Mixed", "mixeds", {
      id: Column.Int32,
      // @ts-expect-error Text's id is a string
      subjectId: Column.Int32.pipe(Column.foreignKey(() => [Account, Text])),
    });
    // the columns spread's id column is the list form, so it refuses the
    // same way (reported on the columns object, a spread has no key of its own)
    // @ts-expect-error Text's id is a string
    void Model.define("MixedSpread", "mixed_spreads", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Account, Text]),
    });
    expectTypeOf(
      Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Account, Text]).subjectId,
    ).toEqualTypeOf<
      Orm.TypeError<"a foreign key holds its target's id: Text's id is a Column.String column and this column is a Column.Int32 column; declare the column with Text's id constructor">
    >();
  });

  test("the Int64 modes are two value types of one kind", () => {
    expectTypeOf(Column.Int64.bigint.pipe(Column.foreignKey(() => Big))).toEqualTypeOf<
      Orm.TypeError<"a foreign key holds its target's id: Big's id is a Column.Int64.number column and this column is a Column.Int64.bigint column; declare the column with Big's id constructor">
    >();
    expectTypeOf(Column.Int64.number.pipe(Column.foreignKey(() => Huge))).toEqualTypeOf<
      Orm.TypeError<"a foreign key holds its target's id: Huge's id is a Column.Int64.bigint column and this column is a Column.Int64.number column; declare the column with Huge's id constructor">
    >();
  });

  test("Model.self is compared at define, against the model's own id", () => {
    void Model.define("SelfWrong", "self_wrongs", {
      id: Column.Int32,
      // @ts-expect-error the column names this model, whose id is a number
      parentId: Column.Nullable(Column.String.pipe(Column.foreignKey(Model.self))),
    });
    void Model.define("SelfListWrong", "self_list_wrongs", {
      id: Column.Int32,
      // @ts-expect-error the same in a list
      kinId: Column.String.pipe(Column.foreignKey(() => [Model.self, Text])),
    });
    // and in the spread, whose default id column is Column.Int32
    // @ts-expect-error this model's id is a string
    void Model.define("SelfSpreadWrong", "self_spread_wrongs", {
      id: Column.String,
      ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [Model.self]),
    });
  });
});

describe("foreignKey piped outside Nullable", () => {
  class Person extends Model.define("Person", "people", { id: Column.Int64.number }).base() {}
  class Crowd extends Model.define("Crowd", "crowds", { id: Column.Int64.number }).base() {}
  class Letter extends Model.define("Letter", "letters", {
    id: Column.Int32.pipe(Column.generated),
    toId: Column.Nullable(Column.Int64.number).pipe(Column.foreignKey(() => Person)),
    fromId: Column.Nullable(Column.Int64.number.pipe(Column.foreignKey(() => Person))),
    replyToId: Column.Nullable(Column.Int32).pipe(Column.foreignKey(Model.self)),
    anyId: Column.Nullable(Column.Int64.number).pipe(Column.foreignKey(() => [Person, Crowd])),
  })
    .associations(
      (Base) =>
        class extends Base {
          to = Association.belongsTo(Person);
          from = Association.belongsTo(Person);
          replyTo = Association.belongsTo(Letter);
        },
    )
    .base() {}

  test("means the same as inside: null stays, the tag is kept, the reference is optional", () => {
    type Plain<V> = Column.Untagged<V>;
    expectTypeOf<Plain<Letter["toId"]>>().toEqualTypeOf<Plain<Letter["fromId"]>>();
    expectTypeOf<null extends Letter["toId"] ? true : false>().toEqualTypeOf<true>();
    expectTypeOf<Column.TagOf<Letter["toId"]>>().toEqualTypeOf<"Person.id">();
    expectTypeOf<Column.TagOf<Letter["replyToId"]>>().toEqualTypeOf<"Letter.id">();
    const none: Model.Values<Letter> = {};
    const some: Model.Values<Letter> = { toId: null, fromId: null, replyToId: null };
    void none;
    void some;
    const letter = null as unknown as Model.RecordType.Strict<Letter>;
    expectTypeOf(letter.to).toExtend<PromiseLike<Model.RecordType.Strict<Person> | undefined>>();
  });

  test("a target id of another constructor is still refused by name", () => {
    void Model.define("Bad", "bads", {
      id: Column.Int32,
      // @ts-expect-error Person's id is int64 and this column is int32
      personId: Column.Nullable(Column.Int32).pipe(Column.foreignKey(() => Person)),
    });
  });
});
