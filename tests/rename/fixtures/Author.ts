import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Book from "./Book.js";

export default class Author extends Model.define("Author", "authors", {
  id: Column.Int32,
  fullName: Column.String,
})
  .scope({
    prolific: (q) => q.where((a) => a.fullName.like("%")),
  })
  .base() {
  books = Association.hasMany(Book, { foreignKey: (b) => b.authorId });
  latestBook = Association.hasOne(Book, { foreignKey: (b) => b.authorId });
  ownedBooks = Association.hasMany(Book, { as: (b) => b.owner });
}
