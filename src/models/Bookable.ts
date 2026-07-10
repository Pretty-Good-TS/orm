import Model from "../Model.js";
import Association from "../model/Association.js";
import Column from "../model/Column.ts";
import Booking from "./Booking.js";
import Organization from "./Organization.ts";
import StaffProfile from "./StaffProfile.ts";

class Bookable extends Model.define("Bookable", "bookables", {
  publicId: Column.String,
  startAt: Column.Instant,
  endAt: Column.Instant,
  capacity: Column.Number,
}).base() {
  bookings = Association.hasMany(Booking);
  organization = Association.belongsTo(Organization, {
    inverse: (o) => o.bookables,
  });
  staffProfile = Association.belongsTo(StaffProfile);
}
export default Bookable;

namespace Bookable {
  export class Serializer {
    static asJson = Model.Preload.fn(
      Model.Preload.spec(Bookable, {
        bookings: Model.scoped(
          Model.or(Booking.scopes.active, Booking.scopes.active),
          {}
        ),
        organization: {},
        staffProfile: {},
      }),
      (bookable) => ({
        id: bookable.publicId,
        startAt: bookable.startAt,
        endAt: bookable.endAt,
        capacity: bookable.capacity,
        availablility: bookable.capacity - bookable.bookings.active().length,
        organizationId: bookable.organization.publicId,
        staffProfileId: bookable.staffProfile.publicId,
      })
    );
  }
}
