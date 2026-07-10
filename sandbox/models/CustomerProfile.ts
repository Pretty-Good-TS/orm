import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Bookable from "./Bookable.js";
import Booking from "./Booking.js";
import Organization from "./Organization.js";
import User from "./User.js";

export default class CustomerProfile extends Model.define(
  "CustomerProfile",
  "customer_profiles",
  {}
)
  .scope({ scope1: (q) => q })
  .base() {
  user = Association.belongsTo(User, {
    inverse: (u) => u.customerProfiles,
  });
  organization = Association.belongsTo(Organization, {
    inverse: (o) => o.customerProfiles,
  });
  bookings = Association.hasMany(Booking);
  // many-to-many: bookables reached through the bookings join model
  bookables = Association.hasMany(Bookable, {
    through: Association.via(Booking, (b) => [b.customerProfile, b.bookable]),
  });

  static test() {
    return this;
  }
  static test2(a: string) {
    return this.test();
  }
}
