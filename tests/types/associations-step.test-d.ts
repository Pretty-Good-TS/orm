import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

// The `.associations` chain step (traits.md "`.associations`: the one home
// for associations"): a class expression over the chain's base, before
// every `.scope`, so a scope body sees the members. The parent here does
// not point back; the D2 topology (a parent pointing back with an inverse
// selector) is pinned in refs-by-name.test-d.ts once the refs types filter
// keys by name.

class Venue extends Model.define("Venue", "venues", {
  id: Column.Int32.pipe(Column.generated),
  public: Column.Boolean,
}).base() {}

class Booking extends Model.define("Booking", "bookings", {
  id: Column.Int32.pipe(Column.generated),
  venueId: Column.Int32.pipe(Column.foreignKey(() => Venue)),
  startsAt: Column.Instant,
})
  .associations(
    (Base) =>
      class extends Base {
        venue = Association.belongsTo(Venue);
      },
  )
  .scope({
    open: (q) => q.where((b) => b.venue.some((v) => v.public.eq(true))),
  })
  .base() {}

describe(".associations", () => {
  test("a scope after the step filters through the member", () => {
    expectTypeOf(Booking.open).toBeFunction();
    void Booking.open().where((b) => b.venue.public.eq(true));
  });

  test("a scope before the step cannot see the member, and the step cannot follow a scope", () => {
    void Model.define("Early", "earlies", {
      id: Column.Int32.pipe(Column.generated),
      venueId: Column.Int32.pipe(Column.foreignKey(() => Venue)),
    })
      // @ts-expect-error `venue` is declared by the later step
      .scope({ open: (q) => q.where((b) => b.venue.some()) })
      // @ts-expect-error the fixed steps precede the free ones (traits.md "One vocabulary")
      .associations(() => class {});
  });

  test("the step's members type as association handles on records", async () => {
    type Rec = Model.RecordType<Booking>;
    expectTypeOf<Rec["venue"]>().toHaveProperty("query");
    const loaded = await Booking.includes({ venue: {} }).first();
    expectTypeOf(loaded!.venue.public).toExtend<boolean>();
    // a second step sees the first's members through `this`
    void Model.define("Twice", "twices", {
      id: Column.Int32.pipe(Column.generated),
      venueId: Column.Int32.pipe(Column.foreignKey(() => Venue)),
    })
      .associations(
        (Base) =>
          class extends Base {
            venue = Association.belongsTo(Venue);
          },
      )
      .associations(
        (Base) =>
          class extends Base {
            again = this.venue;
          },
      );
  });

  test("the own-side picker reads the base's columns through `this`", () => {
    class Shared extends Model.define("Shared", "shareds", {
      id: Column.Int32.pipe(Column.generated, Column.foreignKey(() => Venue)),
    })
      .associations(
        (Base) =>
          class extends Base {
            venue = Association.belongsTo(Venue, { foreignKey: () => this.id });
          },
      )
      .base() {}
    expectTypeOf<Model.RecordType<Shared>["venue"]>().toHaveProperty("query");
  });
});
