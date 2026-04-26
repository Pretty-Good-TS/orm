import Model from "../Model.js";

export default class TestModel extends Model {
  static scope1 = this.scope(() => ({}));
  static scope2 = this.scope(() => this.scope1);
}

const a = TestModel.where(() => true);
