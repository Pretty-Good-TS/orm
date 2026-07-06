import Model from "../../../src/Model.js";
import Tagging from "./Tagging.js";

export default class Tag extends Model.define("Tag", "tags", {
  id: Model.Number,
  label: Model.String,
}).base() {
  taggings = Model.hasMany(Tagging);
}
