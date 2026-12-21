import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { Charge, PaymentMethod, Profile, User } from "../helpers/models.js";

describe("typed preloads", () => {
  test("associations are Promises by default; includes() resolves them", async () => {
    const bare = await User.relation().first();
    expectTypeOf(bare!.paymentMethods).resolves.toEqualTypeOf<
      Model.RecordType.Strict<PaymentMethod>[]
    >();
    // @ts-expect-error — not loaded: no synchronous access
    void bare!.paymentMethods[0];

    const loaded = await User.includes({ paymentMethods: {} }).first();
    // synchronous AND awaitable
    expectTypeOf(loaded!.paymentMethods[0]!.kind).toEqualTypeOf<
      Column.Branded<"card" | "bank", "text">
    >();
    const awaited = await loaded!.paymentMethods;
    expectTypeOf(awaited[0]!.kind).toEqualTypeOf<Column.Branded<"card" | "bank", "text">>();
  });

  test("only the included branch resolves; siblings stay lazy", async () => {
    const user = await User.includes({ paymentMethods: {} }).first();
    // @ts-expect-error — profile was not included
    void user!.profile.bio;
  });

  test("nesting resolves through the tree", async () => {
    const user = await User.includes({
      paymentMethods: { charges: {} },
    }).first();
    expectTypeOf(
      user!.paymentMethods[0]!.charges[0]!.amount,
    ).toEqualTypeOf<Column.Branded<number, "int32">>();
    // @ts-expect-error — paymentMethod on charges was not included
    void user!.paymentMethods[0]!.charges[0]!.paymentMethod.id;
  });

  test("serializer demands: exact, over-, and under-preloaded", async () => {
    type Demand = Preload.Resolved<
      typeof User,
      { paymentMethods: { charges: {} } }
    >;
    const serialize = (user: Demand): void => void user;

    serialize(
      (await User.includes({ paymentMethods: { charges: {} } }).first())!,
    );
    // over-preloading is fine — loaded members are subtypes of lazy ones
    serialize(
      (await User.includes({
        paymentMethods: { charges: {} },
        profile: {},
      }).first())!,
    );
    // @ts-expect-error — un-preloaded record rejected
    serialize((await User.relation().first())!);
    // @ts-expect-error — shallow preload where deep was required
    serialize((await User.includes({ paymentMethods: {} }).first())!);
  });

  test("belongsTo includes are non-optional; hasOne includes are optional", async () => {
    const charge = await Charge.includes({ paymentMethod: {} }).first();
    expectTypeOf(charge!.paymentMethod.id).toEqualTypeOf<
      Column.Branded<number, "int32"> & Brand.Brand<"orm/generated"> & Brand.Brand<"PaymentMethod.id"> & Brand.Brand<"orm/prop:id">
    >();
    const user = await User.includes({ profile: {} }).first();
    expectTypeOf(user!.profile).toMatchTypeOf<
      Model.RecordType<Profile, {}> | undefined
    >();
    // @ts-expect-error — hasOne can be absent; must narrow before access
    void user!.profile.bio;
    if (user!.profile) expectTypeOf(user!.profile.bio).toEqualTypeOf<Column.Branded<string, "text"> | null>();
  });

  test("record.include accumulates the tree", async () => {
    const user = (await User.relation().first())!;
    const more = await user.include({ paymentMethods: {} });
    void more.paymentMethods[0];
    const deep = await more.include({ paymentMethods: { charges: {} } });
    void deep.paymentMethods[0]!.charges[0];
  });

  test("include-tree keys are checked", () => {
    // @ts-expect-error — not an association
    void User.includes({ email: {} });
    // @ts-expect-error — unknown key
    void User.includes({ nope: {} });
  });

  test("demands work on models with no scopes at all", async () => {
    class Shelf extends Model.define("Shelf", "shelves", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            items = Association.hasMany(Item, { inverse: (i) => i.shelf });
            label = Association.hasOne(Label, { inverse: (l) => l.shelf });
          },
      )
      .base() {}
    class Item extends Model.define("Item", "items", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            shelf = Association.belongsTo(Shelf);
            label = Association.hasOne(Label, { inverse: (l) => l.item });
          },
      )
      .base() {}
    class Label extends Model.define("Label", "labels", {
      id: Column.Int32,
      shelfId: Column.Int32,
      itemId: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            shelf = Association.belongsTo(Shelf);
            item = Association.belongsTo(Item);
          },
      )
      .base() {}

    type Deep = Preload.Resolved<typeof Shelf, { items: { label: {} } }>;
    const wantsDeep = (shelf: Deep): void => void shelf;

    wantsDeep((await Shelf.includes({ items: { label: {} } }).first())!);
    // over-preloading is fine
    wantsDeep(
      (await Shelf.includes({ items: { label: {} }, label: {} }).first())!,
    );
    // @ts-expect-error — un-preloaded record rejected
    wantsDeep((await Shelf.relation().first())!);
    // @ts-expect-error — shallow preload where deep was required
    wantsDeep((await Shelf.includes({ items: {} }).first())!);

    // loaded members are synchronous; the scope-call surface is just empty
    const shelf = (await Shelf.includes({ items: { label: {} } }).first())!;
    expectTypeOf(shelf.items[0]!.id).toEqualTypeOf<
      Column.Branded<number, "int32"> & Brand.Brand<"Item.id"> & Brand.Brand<"orm/prop:id">
    >();
    // @ts-expect-error — no scopes exist on the target
    void shelf.items.anything();
  });

  test("cyclic include trees typecheck at depth", async () => {
    class Bookable extends Model.define("Bookable", "bookables", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            bookings = Association.hasMany(Booking, { inverse: (b) => b.bookable });
          },
      )
      .base() {}
    class Booking extends Model.define("Booking", "bookings", {
      id: Column.Int32,
    })
      .associations(
        (Base) =>
          class extends Base {
            bookable = Association.belongsTo(Bookable);
          },
      )
      .base() {}
    const booking = await Booking.includes({
      bookable: { bookings: { bookable: { bookings: { bookable: {} } } } },
    }).first();
    expectTypeOf(
      booking!.bookable.bookings[0]!.bookable.bookings[0]!.bookable.id,
    ).toEqualTypeOf<Column.Branded<number, "int32"> & Brand.Brand<"Bookable.id"> & Brand.Brand<"orm/prop:id">>();
  });
});
