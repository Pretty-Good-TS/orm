import Model from "../Model.js";
import Association from "../model/Association.js";
import Column from "../model/Column.js";
import CustomerProfile from "./CustomerProfile.js";
import PaymentMethod from "./PaymentMethod.js";

export default class User extends Model.define("User", "users", {
  id: Column.Number,
  email: Column.String,
  passwordDigest: Column.String,
})
  .scope({ scope1: (q) => q })
  .base() {
  customerProfiles = Association.hasMany(CustomerProfile);
  paymentMethods = Association.hasMany(PaymentMethod);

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
