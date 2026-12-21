import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.ts";
import Bookable from "./Bookable.js";
import CustomerProfile from "./CustomerProfile.js";

export default class Booking extends Model.define("Booking", "bookings", {
  status: Column.Literal("pending", "confirmed", "cancelled"),
})
  .associations(
    (Base) =>
      class extends Base {
        bookable = Association.belongsTo(Bookable);
        customerProfile = Association.belongsTo(CustomerProfile);
      },
  )
  .scope({
    active: (q) => q.where({ status: "confirmed" }),
    pending: (q) => q.where({ status: "pending" }),
  })
  .base() {}
