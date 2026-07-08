import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Tagging from "./Tagging.js";

export default class Tag extends Model.define("Tag", "tags", {
  id: Column.Number,
  label: Column.String,
}).base() {
  taggings = Association.hasMany(Tagging);
}
