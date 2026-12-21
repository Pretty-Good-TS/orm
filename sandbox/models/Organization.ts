import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.ts";
import Bookable from "./Bookable.js";
import CustomerProfile from "./CustomerProfile.js";
import StaffProfile from "./StaffProfile.ts";

export default class Organization extends Model.define(
  "Organization",
  "organizations",
  { publicId: Column.String }
)
  .associations(
    (Base) =>
      class extends Base {
        customerProfiles = Association.hasMany(CustomerProfile, { inverse: (c) => c.organization });
        staffProfiles = Association.hasMany(StaffProfile, { inverse: (s) => s.organization });
        bookables = Association.hasMany(Bookable, { inverse: (b) => b.organization });
      },
  )
  .base() {}
