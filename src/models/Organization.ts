import Model from "../Model.js";
import Association from "../model/Association.js";
import Column from "../model/Column.ts";
import Bookable from "./Bookable.js";
import CustomerProfile from "./CustomerProfile.js";
import StaffProfile from "./StaffProfile.ts";

export default class Organization extends Model.define(
  "Organization",
  "organizations",
  { publicId: Column.String }
).base() {
  customerProfiles = Association.hasMany(CustomerProfile);
  staffProfiles = Association.hasMany(StaffProfile);
  bookables = Association.hasMany(Bookable);
}
