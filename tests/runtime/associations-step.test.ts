import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Reflect_ from "../../src/model/Reflect.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// The `.associations` chain step at runtime (traits.md): the factories
// run inside `base()` as layers over the define base, reflection reads
// the members off the layered instance like body members, and records
// carry the handles.

class Venue extends Model.define("Venue", "venues", {
  id: Column.Int32.pipe(Column.generated),
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        bookings = Association.hasMany(Booking, { inverse: (b) => b.venue });
      },
  )
  .base() {}

class Booking extends Model.define("Booking", "bookings", {
  id: Column.Int32.pipe(Column.generated),
  venueId: Column.Int32.pipe(Column.foreignKey(() => Venue)),
  seats: Column.Int32,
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
        // a later step sees the earlier one's members
        place = this.venue;
      },
  )
  .scope({
    big: (q) => q.where((b) => b.seats.gt(2)),
  })
  .base() {
  label() {
    return `${this.seats} seats`;
  }
}

const seed = () => ({
  venues: [
    { id: 1, name: "Hall" },
    { id: 2, name: "Yard" },
  ],
  bookings: [
    { id: 1, venue_id: 1, seats: 4 },
    { id: 2, venue_id: 1, seats: 1 },
    { id: 3, venue_id: 2, seats: 3 },
  ],
});

describe(".associations at runtime", () => {
  test("reflection collects a member declared in the step", () => {
    const meta = Reflect_.of(Booking);
    expect(meta.associations.get("venue")?.kind).toBe("belongsTo");
    expect(Reflect_.of(Venue).associations.get("bookings")?.kind).toBe("hasMany");
  });

  test("a second step sees the first's members", () => {
    expect(Reflect_.of(Booking).associations.get("place")?.kind).toBe("belongsTo");
  });

  test("the host's prototype chain runs base, layers, then the class", () => {
    const definition = (Booking as any)[Reflect_.defMeta] as Reflect_.Definition;
    expect(definition.steps).toHaveLength(2);
    expect(Object.getPrototypeOf(Booking)).toBe(definition.layered);
    expect(definition.layered.name).toBe("Booking");
    expect(Booking.modelName).toBe("Booking");
  });

  test("records carry the handle and includes loads through it", async () => {
    const adapter = new FakeAdapter(seed());
    const booking = await Booking.on(adapter).includes({ venue: {} }).find(1);
    expect(booking!.venue.name).toBe("Hall");
    expect(booking!.label()).toBe("4 seats");
    const lazy = await Booking.on(adapter).find(3);
    expect((await lazy!.venue).name).toBe("Yard");
    const venue = await Venue.on(adapter).includes({ bookings: {} }).find(1);
    expect(venue!.bookings.map((b) => b.id)).toEqual([1, 2]);
  });

  test("a scope after the step filters through the member", async () => {
    const adapter = new FakeAdapter(seed());
    const bookings = await Booking.on(adapter)
      .big()
      .where((b) => b.venue.some((v) => v.name.eq("Yard")))
      .all();
    expect(bookings.map((b) => b.id)).toEqual([3]);
  });

  test("a method or field in the step is refused at first reflection, naming the body", () => {
    class Chatty extends Model.define("Chatty", "chatties", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            shout() {
              return "hi";
            }
          },
      )
      .base() {}
    expect(() => Reflect_.of(Chatty)).toThrow(
      /"shout" on model Chatty is declared in an \.associations step but is not an association; methods, fields and accessors belong in the class body/,
    );
    class Fieldy extends Model.define("Fieldy", "fieldies", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            limit = 3;
          },
      )
      .base() {}
    expect(() => Reflect_.of(Fieldy)).toThrow(/"limit" on model Fieldy is declared in an \.associations step/);
  });

  test("an association in the class body is refused at first reflection, naming the step", () => {
    class Bodied extends Model.define("Bodied", "bodieds", {
      id: Column.Int32,
      venueId: Column.Int32.pipe(Column.foreignKey(() => Venue)),
    }).base() {
      venue = Association.belongsTo(Venue);
    }
    expect(() => Reflect_.of(Bodied)).toThrow(
      /Association "venue" on model Bodied is declared in the class body; associations are declared in the \.associations chain step so scopes can see them/,
    );
  });

  test("a later step redeclaring an earlier step's member is refused at first reflection", () => {
    class Twice extends Model.define("Twice", "twices", {
      id: Column.Int32,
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
            // @ts-expect-error the compiler refuses the redeclaration (TS2416); the runtime catches a cast
            venue = Association.belongsTo(Venue, { foreignKey: () => this.venueId });
          },
      )
      .base() {}
    expect(() => Reflect_.of(Twice)).toThrow(
      /Association "venue" on model Twice is declared twice across \.associations steps; a member has one declaration/,
    );
  });

  test("a class-body association shadowing a step's member is refused, naming the body", () => {
    class Shadow extends Model.define("Shadow", "shadows", {
      id: Column.Int32,
      venueId: Column.Int32.pipe(Column.foreignKey(() => Venue)),
    })
      .associations(
        (Base) =>
          class extends Base {
            venue = Association.belongsTo(Venue);
          },
      )
      .base() {
      // @ts-expect-error the compiler refuses the shadowing (TS2416); the runtime catches a cast
      venue = Association.belongsTo(Venue, { foreignKey: () => this.venueId });
    }
    expect(() => Reflect_.of(Shadow)).toThrow(/Association "venue" on model Shadow is declared in the class body/);
  });

  test("a step field named like an Object.prototype member is still refused", () => {
    class Proto extends Model.define("Proto", "protos", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            override valueOf = 7;
          },
      )
      .base() {}
    expect(() => Reflect_.of(Proto)).toThrow(/"valueOf" on model Proto is declared in an \.associations step/);
  });

  test("the step refuses a class passed in place of a factory with its own message", () => {
    expect(() =>
      Model.define("Classy", "classies", { id: Column.Int32 })
        .associations(class {} as never)
        .base(),
    ).toThrow(/must return a class extending its argument/);
  });

  test("the step refuses a factory that does not return a class over its argument", () => {
    expect(() =>
      Model.define("Loose", "looses", { id: Column.Int32 })
        .associations(() => class {})
        .base(),
    ).toThrow(/must return a class extending its argument/);
  });
});
