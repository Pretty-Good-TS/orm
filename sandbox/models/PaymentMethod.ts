import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import User from "./User.js";

export default class PaymentMethod extends Model.define(
  "PaymentMethod",
  "payment_methods",
  {}
)
  .associations(
    (Base) =>
      class extends Base {
        user = Association.belongsTo(User);
      },
  )
  .base() {}
