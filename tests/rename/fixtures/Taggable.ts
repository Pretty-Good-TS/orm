import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Tagging from "./Tagging.js";

// A trait association: declared in the trait's `.associations` step, the
// inverse selector naming the join model's member.
export class Taggable extends Model.trait()
  .associations(
    (Base) =>
      class extends Base {
        taggings = Association.hasMany(Tagging, { inverse: (t) => t.taggable });
      },
  )
  .base() {}
