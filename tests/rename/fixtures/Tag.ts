import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Tagging from "./Tagging.js";

export default class Tag extends Model.define("Tag", "tags", {
  id: Column.Int32,
  label: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        taggings = Association.hasMany(Tagging, { inverse: (t) => t.tag });
      },
  )
  .base() {}
