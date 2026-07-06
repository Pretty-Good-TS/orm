import Model from "../../../src/Model.js";
import Book from "./Book.js";
import Tag from "./Tag.js";

export default class Tagging extends Model.define("Tagging", "taggings", {
  id: Model.Number,
  bookId: Model.Number,
  tagId: Model.Number,
}).base() {
  book = Model.belongsTo(Book, { inverse: (b) => b.taggings });
  tag = Model.belongsTo(Tag, { inverse: (t) => t.taggings });
}
