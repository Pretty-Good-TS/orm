import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.ts";
import Organization from "./Organization.ts";
import User from "./User.ts";

class StaffProfile extends Model.define("StaffProfile", "staff_profiles", {
  publicId: Column.String,
}).base() {
  user = Association.belongsTo(User, {
    inverse: (u) => u.staffProfiles,
  });
  organization = Association.belongsTo(Organization, {
    inverse: (o) => o.staffProfiles,
  });
}
export default StaffProfile;

namespace StaffProfile {
  export class Serializer {
    static asJson = Preload.fn(
      Preload.spec(StaffProfile, {
        user: User.Serializer.asJson.preloadSpec,
        organization: {},
      }),
      (staffProfile) => ({
        ...User.Serializer.asJson(staffProfile.user),
        publicId: staffProfile.publicId,
        organization: staffProfile.organization.publicId,
      })
    );
  }
}
