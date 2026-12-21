import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import type Orm from "../../src/Orm.js";
import { Charge, PaymentMethod, User } from "../helpers/models.js";

// The two include surfaces and the narrowing rule (immutable-records.md
// "Narrowing follows the columns"): the plain surface refetches, so it
// drops query narrowing; keepColumns keeps the receiver's columns, so it
// keeps their narrowing, except a polymorphic discriminator, which is
// always refetched and is told apart by its phantom.

class Tagged extends Model.define("Tagged", "tagged", {
  id: Column.Int32,
  ...Column.PolymorphicRef.columns({ subjectType: "type", subjectId: "id" }, () => [User, PaymentMethod]),
  visibility: Column.Literal("public", "private"),
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
      },
  )
  .base() {}

describe("the two surfaces", () => {
  test("both accept a tree and a tuple of trees; keepColumns is a property of include", async () => {
    const user = (await User.first())!;
    const tree = await user.include({ paymentMethods: {} });
    void tree.paymentMethods[0];
    const tuple = await user.include([{ paymentMethods: {} }, { profile: {} }]);
    void tuple.paymentMethods[0];
    void tuple.profile?.bio;
    const kept = await user.include.keepColumns({ paymentMethods: {} });
    void kept.paymentMethods[0];
    const keptTuple = await user.include.keepColumns([{ paymentMethods: {} }, { profile: {} }]);
    void keptTuple.profile?.bio;
    // @ts-expect-error keepColumns is not a method on the record
    void user.keepColumns;
    // @ts-expect-error the receiver's type is untouched
    void user.paymentMethods[0];
  });

  test("annotations ride both surfaces", async () => {
    const user = (await User.first())!;
    const spec = Preload.annotate(User, (u) => ({ n: u.paymentMethods.count() }));
    expectTypeOf((await user.include(spec)).n).toEqualTypeOf<number>();
    expectTypeOf((await user.include.keepColumns(spec)).n).toEqualTypeOf<number>();
  });
});

describe("narrowing follows the columns", () => {
  test("the plain surface drops narrowing, keepColumns keeps it", async () => {
    const admin = (await User.admins().first())!;
    expectTypeOf(admin.role).toEqualTypeOf<Column.Branded<"admin", "text">>();
    const refetched = await admin.include({ paymentMethods: {} });
    expectTypeOf(refetched.role).toEqualTypeOf<Column.Branded<"admin" | "member", "text">>();
    void refetched.paymentMethods[0];
    const kept = await admin.include.keepColumns({ paymentMethods: {} });
    expectTypeOf(kept.role).toEqualTypeOf<Column.Branded<"admin", "text">>();
    void kept.paymentMethods[0];
    // criteria narrowing is the same channel
    const card = (await PaymentMethod.findBy({ kind: "card" }))!;
    expectTypeOf((await card.include.keepColumns({ charges: {} })).kind).toEqualTypeOf<
      Column.Branded<"card", "text">
    >();
    expectTypeOf((await card.include({ charges: {} })).kind).toEqualTypeOf<
      Column.Branded<"card" | "bank", "text">
    >();
  });

  test("a discriminator narrowing is dropped by keepColumns while a sibling survives", async () => {
    const tagged = (await Tagged.where({ subjectType: "User", visibility: "public" }).first())!;
    expectTypeOf<Column.Untagged<typeof tagged.subjectType>>().toEqualTypeOf<"User">();
    expectTypeOf<Column.Untagged<typeof tagged.visibility>>().toEqualTypeOf<"public">();
    const kept = await tagged.include.keepColumns({ subject: {} });
    expectTypeOf<Column.Untagged<typeof kept.subjectType>>().toEqualTypeOf<"User" | "PaymentMethod">();
    expectTypeOf<Column.Untagged<typeof kept.visibility>>().toEqualTypeOf<"public">();
    void kept.subject.id;
  });

  test("a narrow<> on a tagged foreign key is dropped by keepColumns, since the key is refetched", async () => {
    const charge = (await Charge.relation().narrow<{ paymentMethodId: 1 }>().first())!;
    expectTypeOf<Column.Untagged<typeof charge.paymentMethodId>>().toEqualTypeOf<1>();
    const kept = await charge.include.keepColumns({ paymentMethod: {} });
    expectTypeOf<Column.Untagged<typeof kept.paymentMethodId>>().toEqualTypeOf<number>();
  });

  test("a narrowed record is still a plain record", async () => {
    // a parameter takes a record in any preload state
    const wantsUser = (user: Model.RecordType<User>) => user;
    const admin = (await User.admins().first())!;
    wantsUser(admin);
    wantsUser(await admin.include.keepColumns({ profile: {} }));
    wantsUser(await admin.include({ profile: {} }));
  });

  test("a branch record keeps its narrowing shape", async () => {
    const user = (await User.includes({ paymentMethods: PaymentMethod.scopes.ok }).first())!;
    expectTypeOf(user.paymentMethods.ok()[0]!.status).toEqualTypeOf<Column.Branded<"ok", "text">>();
  });
});

describe("SomeModel.include over a list", () => {
  test("one include type for the list, from the element type; both doors on both surfaces", async () => {
    const users = await User.all();
    const loaded = await User.include(users, { paymentMethods: {} });
    // exactly what the record surface returns, as a list
    const one = await users[0]!.include({ paymentMethods: {} });
    expectTypeOf(loaded).toEqualTypeOf<(typeof one)[]>();
    void loaded[0]!.paymentMethods[0];
    const tuple = await User.include(users, [{ paymentMethods: {} }, { profile: {} }]);
    void tuple[0]!.paymentMethods[0];
    void tuple[0]!.profile?.bio;
    const kept = await User.include.keepColumns(users, [{ paymentMethods: {} }, { profile: {} }]);
    void kept[0]!.profile?.bio;
    // the inputs' type is untouched
    // @ts-expect-error still lazy
    void users[0]!.paymentMethods[0];
    // @ts-expect-error not an association of User
    void User.include(users, { charges: {} });
  });

  test("the merge keeps what the elements had loaded", async () => {
    const users = await User.includes({ profile: {} }).all();
    const loaded = await User.include(users, { paymentMethods: { charges: {} } });
    void loaded[0]!.profile?.bio;
    void loaded[0]!.paymentMethods[0]!.charges[0];
  });

  test("the plain surface drops narrowing, keepColumns keeps it", async () => {
    const admins = await User.admins().all();
    const refetched = await User.include(admins, { paymentMethods: {} });
    expectTypeOf(refetched[0]!.role).toEqualTypeOf<Column.Branded<"admin" | "member", "text">>();
    const kept = await User.include.keepColumns(admins, { paymentMethods: {} });
    expectTypeOf(kept[0]!.role).toEqualTypeOf<Column.Branded<"admin", "text">>();
    void kept[0]!.paymentMethods[0];
  });

  test("annotations ride, and the result is lazy and dual", async () => {
    const users = await User.all();
    const spec = Preload.annotate(User, (u) => ({ n: u.paymentMethods.count() }));
    const pending = User.include(users, spec);
    expectTypeOf(pending).toMatchTypeOf<Orm.EffectPromise<unknown[], Orm.ReadError, never>>();
    expectTypeOf((await pending)[0]!.n).toEqualTypeOf<number>();
  });

  test("records of another model do not fit the spec", async () => {
    const methods = await PaymentMethod.all();
    // @ts-expect-error the tree is checked against the records' model
    void User.include(methods, { paymentMethods: {} });
    // @ts-expect-error a plain object is not a record
    void User.include([{ id: 1 }], {});
  });
});
