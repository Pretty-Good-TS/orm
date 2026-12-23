import { Schema } from "effect";
import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Author from "./Author.js";
import { Cents } from "./columns.js";
import { Archivable, SoftDelete } from "./SoftDelete.js";
import Tag from "./Tag.js";
import Tagging from "./Tagging.js";

const Stats = Schema.Struct({ pages: Schema.Number, press: Schema.Struct({ runs: Schema.Number }) });

export default class Book extends Model.define("Book", "books", {
  id: Column.Int32.pipe(Column.generated),
  title: Column.String,
  // a stated column name (Column.name): the property renames, the stored
  // name is a plain string and does not
  shelfMark: Column.Nullable(Column.String).pipe(Column.name("shelf_mark_v2")),
  genre: Column.Literal("fiction", "nonfiction"),
  rating: Column.Int32,
  price: Cents,
  authorId: Column.Int32.pipe(Column.foreignKey(() => Author)),
  sequelOfId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(Model.self))),
  stats: Column.Json(Stats).pipe(Column.sortKey((f) => [f.press.runs, f.pages])),
  coverRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Author])),
  ...Column.PolymorphicRef.columns({ ownerType: "type", ownerId: "id" }, () => [Author]),
  // a hand-written pair: the discriminator preset and a list-form id
  // column tagged with every target, bound by pickers
  holderType: Column.Nullable(Column.PolymorphicRef.discriminator(() => [Author, Tag])),
  holderId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => [Author, Tag]))),
  // a trait's required column declared by hand (not spread): the key is
  // not linked to the trait's, drift is a `.with` error
  deletedAt: Column.Nullable(Column.Instant),
  ...Archivable.columns,
})
  .associations(
    (Base) =>
      class extends Base {
        author = Association.belongsTo(Author, { foreignKey: () => this.authorId });
        sequelOf = Association.belongsTo(Book, { foreignKey: () => this.sequelOfId });
        owner = Association.belongsTo.polymorphic([Author], { type: () => this.ownerType, id: () => this.ownerId });
        cover = Association.belongsTo.polymorphic([Author], { ref: () => this.coverRef });
        holder = Association.belongsTo.polymorphic([Author, Tag], { type: () => this.holderType, id: () => this.holderId });
        taggings = Association.hasMany(Tagging, { inverse: (t) => t.book });
        tags = Association.hasMany(Tag, {
          through: Association.via(Tagging, (t) => [t.book, t.tag]),
        });
      },
  )
  // a parameter resolver keyed by the slot; a second trait colliding on a
  // member and a scope, resolved by the picker
  .with(SoftDelete, () => ({ cascade: true }))
  .with(Archivable)
  .override((a) => [a.isDeleted, a.scopes.active])
  .scope({
    recent: (q) => q.where({ title: "x" }),
    byGenre: (q) => (genre: "fiction" | "nonfiction") => q.where({ genre }),
    fiction: Model.scope((q) => q.where({ genre: "fiction" }), { narrows: { genre: "fiction" } }),
    ratedAbove: (q) => (args: { floor: number }) => q.where((b) => b.rating.gte(args.floor)),
  })
  .base() {}
