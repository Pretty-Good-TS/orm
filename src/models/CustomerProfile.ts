import Model from "../Model.js";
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
  user = Model.belongsTo(User, {
    inverse: (u) => u.customerProfiles,
  });
  organization = Model.belongsTo(Organization, {
    inverse: (o) => o.customerProfiles,
  });
  bookings = Model.hasMany(Booking);
  // many-to-many: bookables reached through the bookings join model
  bookables = Model.hasMany(Bookable, { through: Booking });

  static test() {
    return this;
  }
  static test2(a: string) {
    return this.test();
  }
}
