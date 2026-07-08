import Model from "../Model.js";
import Association from "../model/Association.js";
import Bookable from "./Bookable.js";
import CustomerProfile from "./CustomerProfile.js";

export default class Booking extends Model.define(
  "Booking",
  "bookings",
  {}
).base() {
  bookable = Association.belongsTo(Bookable, {
    inverse: (b) => b.bookings,
  });
  customerProfile = Association.belongsTo(CustomerProfile, {
    inverse: (cp) => cp.bookings,
  });
}
