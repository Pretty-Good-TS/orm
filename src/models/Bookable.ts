import Model from "../Model.js";
import Association from "../model/Association.js";
import Booking from "./Booking.js";

export default class Bookable extends Model.define(
  "Bookable",
  "bookables",
  {}
).base() {
  bookings = Association.hasMany(Booking);
}
// The asJson serializer lives in ./serializers/bookable.ts.
