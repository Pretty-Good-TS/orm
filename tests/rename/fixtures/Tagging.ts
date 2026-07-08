import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Book from "./Book.js";
import Tag from "./Tag.js";

export default class Tagging extends Model.define("Tagging", "taggings", {
  id: Column.Number,
  bookId: Column.Number,
  tagId: Column.Number,
}).base() {
  book = Association.belongsTo(Book, { inverse: (b) => b.taggings });
  tag = Association.belongsTo(Tag, { inverse: (t) => t.taggings });
}
