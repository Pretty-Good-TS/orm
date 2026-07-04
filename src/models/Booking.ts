import Model from "../Model.js";
import Bookable from "./Bookable.js";
import CustomerProfile from "./CustomerProfile.js";

export default class Booking extends Model.define(
  "Booking",
  "bookings",
  {}
).base() {
  bookable = Model.belongsTo(() => Bookable, {
    inverse: (b) => b.bookings,
  });
  customerProfile = Model.belongsTo(() => CustomerProfile, {
    inverse: (cp) => cp.bookings,
  });
}
