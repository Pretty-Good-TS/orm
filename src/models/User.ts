import Model from "../Model.js";
import CustomerProfile from "./CustomerProfile.js";
import PaymentMethod from "./PaymentMethod.js";

export default class User extends Model.define("User", "users", {
  id: Model.Number,
  email: Model.String,
  passwordDigest: Model.String,
})
  .scope({ scope1: (q) => q })
  .base() {
  customerProfiles = Model.hasMany(() => CustomerProfile);
  paymentMethods = Model.hasMany(() => PaymentMethod);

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
