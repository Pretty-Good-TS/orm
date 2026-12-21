import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.ts";
import Booking from "./Booking.js";
import Organization from "./Organization.ts";
import StaffProfile from "./StaffProfile.ts";
import BookableTemplate from "./BookableTemplate.js";

class Bookable extends Model.define("Bookable", "bookables", {
  publicId: Column.String,
  startAt: Column.Instant,
  endAt: Column.Instant,
  capacity: Column.Int32,
  templateId: Column.Int32,
})
  .associations(
    (Base) =>
      class extends Base {
        bookings = Association.hasMany(Booking, { inverse: (b) => b.bookable });
        organization = Association.belongsTo(Organization);
        staffProfile = Association.belongsTo(StaffProfile);
        template = Association.belongsTo(BookableTemplate);
      },
  )
  .base() {}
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
          bookable.capacity - bookable.bookings.active().count(),
        organizationId: bookable.organization.publicId,
        staffProfileId: bookable.staffProfile.publicId,
      })
    );
  }
}
