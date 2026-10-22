import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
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
}).base() {
  subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
}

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
