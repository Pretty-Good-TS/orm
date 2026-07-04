import Model from "../Model.js";
import User from "./User.js";

export default class PaymentMethod extends Model.define(
  "PaymentMethod",
  "payment_methods",
  {}
).base() {
  user = Model.belongsTo(() => User, {
    inverse: (u) => u.paymentMethods,
  });
}
