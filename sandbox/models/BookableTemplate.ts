import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Bookable from "./Bookable.js";

export default class BookableTemplate extends Model.define(
  "BookableTemplate",
  "bookable_templates",
  {}
)
  .associations(
    (Base) =>
      class extends Base {
        bookables = Association.hasMany(Bookable, { inverse: (b) => b.template });
      },
  )
  .base() {}
