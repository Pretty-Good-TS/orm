import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.ts";
import Booking from "./Booking.js";
import Organization from "./Organization.ts";
import StaffProfile from "./StaffProfile.ts";

class Bookable extends Model.define("Bookable", "bookables", {
  publicId: Column.String,
  startAt: Column.Instant,
  endAt: Column.Instant,
  capacity: Column.Int32,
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
    static asJson = Preload.fn(
      Preload.spec(Bookable, {
        organization: {},
        staffProfile: {},
        bookings: Preload.aggregate(Booking, (b) => b.active().count()),
      }),
      (bookable) => ({
        id: bookable.publicId,
        startAt: bookable.startAt,
        endAt: bookable.endAt,
        capacity: bookable.capacity,
        availablility:
          bookable.capacity - bookable.bookings.active().count().value,
        organizationId: bookable.organization.publicId,
        staffProfileId: bookable.staffProfile.publicId,
      })
    );
  }
}
