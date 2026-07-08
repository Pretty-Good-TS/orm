import Model from "../Model.js";
import Association from "../model/Association.js";
import Bookable from "./Bookable.js";
import CustomerProfile from "./CustomerProfile.js";

export default class Organization extends Model.define(
  "Organization",
  "organizations",
  {}
).base() {
  customerProfiles = Association.hasMany(CustomerProfile);
  bookables = Association.hasMany(Bookable);
}
