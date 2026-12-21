import Model from "../../src/Model.js";
import Preload from "../../src/model/Preload.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import CustomerProfile from "./CustomerProfile.js";
import PaymentMethod from "./PaymentMethod.js";
import StaffProfile from "./StaffProfile.ts";

class User extends Model.define("User", "users", {
  id: Column.Int32,
  publicId: Column.String,
  email: Column.String,
  passwordDigest: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        customerProfiles = Association.hasMany(CustomerProfile, { inverse: (c) => c.user });
        paymentMethods = Association.hasMany(PaymentMethod, { inverse: (p) => p.user });
        staffProfiles = Association.hasMany(StaffProfile, { inverse: (s) => s.user });
        config = Association.hasOne(User.Config, { inverse: (c) => c.user });
      },
  )
  .scope({ scope1: (q) => q })
  .base() {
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
  })
    .associations(
      (Base) =>
        class extends Base {
          user = Association.belongsTo(User);
        },
    )
    .base() {}
}
