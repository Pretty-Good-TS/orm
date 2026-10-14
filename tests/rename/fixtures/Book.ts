import { Schema } from "effect";
import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Author from "./Author.js";
import { Cents } from "./columns.js";
import Tag from "./Tag.js";
import Tagging from "./Tagging.js";

const Stats = Schema.Struct({ pages: Schema.Number, press: Schema.Struct({ runs: Schema.Number }) });

export default class Book extends Model.define("Book", "books", {
  id: Column.Int32,
  title: Column.String,
  genre: Column.Literal("fiction", "nonfiction"),
  rating: Column.Int32,
  price: Cents,
  authorId: Column.Int32.pipe(Column.tag(() => Author)),
  sequelOfId: Column.Nullable(Column.Int32.pipe(Column.tag(Model.self))),
  stats: Column.Json(Stats).pipe(Column.sortKey((f) => [f.press.runs, f.pages])),
  coverRef: Column.Nullable(Column.PolymorphicRef.delimited()),
  ...Column.PolymorphicRef.columns("owner", () => [Author]),
})
  .scope({
    recent: (q) => q.where({ title: "x" }),
    byGenre: (q) => (genre: "fiction" | "nonfiction") => q.where({ genre }),
    fiction: Model.scope((q) => q.where({ genre: "fiction" }), { narrows: { genre: "fiction" } }),
    ratedAbove: (q) => (args: { floor: number }) => q.where((b) => b.rating.gte(args.floor)),
  })
  .base() {
  author = Association.belongsTo(Author, { inverse: (a) => a.books, foreignKey: () => this.authorId });
  sequelOf = Association.belongsTo(Book, { foreignKey: () => this.sequelOfId });
  owner = Association.belongsTo.polymorphic([Author], { type: () => this.ownerType, id: () => this.ownerId });
  cover = Association.belongsTo.polymorphic([Author], { ref: () => this.coverRef });
  taggings = Association.hasMany(Tagging);
  tags = Association.hasMany(Tag, {
    through: Association.via(Tagging, (t) => [t.book, t.tag]),
  });
}
