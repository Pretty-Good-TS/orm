import Model from "../../../src/Model.js";
import Book from "./Book.js";

export default class Author extends Model.define("Author", "authors", {
  id: Model.Number,
  fullName: Model.String,
})
  .scope({
    prolific: (q) => q.where((a) => a.fullName.like("%")),
  })
  .base() {
  books = Model.hasMany(Book);
  ownedBooks = Model.hasMany(Book, { as: (b) => b.owner });
}
