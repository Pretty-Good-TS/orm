import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import CustomerProfile from "./CustomerProfile.js";
import PaymentMethod from "./PaymentMethod.js";
import StaffProfile from "./StaffProfile.ts";

class User extends Model.define("User", "users", {
  id: Column.Number,
  publicId: Column.String,
  email: Column.String,
  passwordDigest: Column.String,
})
  .scope({ scope1: (q) => q })
  .base() {
  customerProfiles = Association.hasMany(CustomerProfile);
  paymentMethods = Association.hasMany(PaymentMethod);
  staffProfiles = Association.hasMany(StaffProfile);
  config = Association.hasOne(User.Config);

  static test() {
    return this;
  }
  static test2(a: string) {
    return this.test();
  }
  test3() {
    return this;
  }
}
export default User;

namespace User {
  export class Serializer {
    static asJson = Preload.fn(
      Preload.spec(User, {
        config: {},
      }),
      (user) => ({
        id: user.publicId,
        email: user.email,
        config: user.config,
      })
    );
  }

  export class Config extends Model.define("UserConfig", "user_configs", {
    someFlag: Column.Boolean,
  }).base() {
    user = Association.belongsTo(User, { inverse: (u) => u.config });
  }
}
