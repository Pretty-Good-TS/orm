import Model from "../../Model.js";
import Bookable from "../Bookable.js";

export const asJson = Model.Preload.fn(
  Model.Preload.spec(Bookable, { bookings: {} }),
  (bookable) => ({ bookingCount: bookable.bookings.length }),
);
