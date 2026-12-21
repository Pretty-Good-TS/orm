import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Author from "./Author.js";
import Book from "./Book.js";
import Tag from "./Tag.js";

export default class Tagging extends Model.define("Tagging", "taggings", {
  id: Column.Int32,
  bookId: Column.Int32,
  tagId: Column.Int32,
  // the polymorphic side of a trait's has-many (Taggable on Author)
  ...Column.PolymorphicRef.columns({ taggableType: "type", taggableId: "id" }, () => [Author]),
})
  .associations(
    (Base) =>
      class extends Base {
        book = Association.belongsTo(Book);
        tag = Association.belongsTo(Tag);
        taggable = Association.belongsTo.polymorphic([Author], { type: () => this.taggableType, id: () => this.taggableId });
      },
  )
  .base() {}
