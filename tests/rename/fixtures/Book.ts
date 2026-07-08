import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Author from "./Author.js";
import Tag from "./Tag.js";
import Tagging from "./Tagging.js";

export default class Book extends Model.define("Book", "books", {
  id: Column.Number,
  title: Column.String,
  genre: Column.Literal("fiction", "nonfiction"),
})
  .scope({
    recent: (q) => q.where({ title: "x" }),
    byGenre: (q) => (genre: "fiction" | "nonfiction") => q.where({ genre }),
  })
  .base() {
  author = Association.belongsTo(Author, { inverse: (a) => a.books });
  owner = Association.belongsTo([Author]);
  taggings = Association.hasMany(Tagging);
  tags = Association.hasMany(Tag, {
    through: Association.via(Tagging, (t) => [t.book, t.tag]),
  });
}
