import Model from "../Model.js";
import Booking from "./Booking.js";

export default class Bookable extends Model.define(
  "Bookable",
  "bookables",
  {}
).base() {
  bookings = Model.hasMany(() => Booking);
}
