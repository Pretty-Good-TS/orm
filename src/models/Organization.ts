import Model from "../Model.js";
import Bookable from "./Bookable.js";
import CustomerProfile from "./CustomerProfile.js";

export default class Organization extends Model.define(
  "Organization",
  "organizations",
  {}
).base() {
  customerProfiles = Model.hasMany(() => CustomerProfile);
  bookables = Model.hasMany(() => Bookable);
}
