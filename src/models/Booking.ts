import Model from "../Model.js";
import Association from "../model/Association.js";
import Column from "../model/Column.ts";
import Bookable from "./Bookable.js";
import CustomerProfile from "./CustomerProfile.js";

export default class Booking extends Model.define("Booking", "bookings", {
  status: Column.Literal("pending", "confirmed", "cancelled"),
})
  .scope({
    active: (q) => q.where({ status: "confirmed" }),
    pending: (q) => q.where({ status: "pending" }),
  })
  .base() {
  bookable = Association.belongsTo(Bookable, {
    inverse: (b) => b.bookings,
  });
  customerProfile = Association.belongsTo(CustomerProfile, {
    inverse: (cp) => cp.bookings,
  });
}
