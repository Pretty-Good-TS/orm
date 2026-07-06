import Model from "../../../src/Model.js";
import Author from "./Author.js";

export default class Book extends Model.define("Book", "books", {
  id: Model.Number,
  title: Model.String,
  genre: Model.Literal("fiction", "nonfiction"),
})
  .scope({
    recent: (q) => q.where({ title: "x" }),
    byGenre: (q) => (genre: "fiction" | "nonfiction") => q.where({ genre }),
  })
  .base() {
  author = Model.belongsTo(Author, { inverse: (a) => a.books });
  owner = Model.belongsTo([Author]);
}
