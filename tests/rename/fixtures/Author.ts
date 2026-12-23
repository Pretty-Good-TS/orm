import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Book from "./Book.js";
import { Trashable } from "./SoftDelete.js";
import { Taggable } from "./Taggable.js";

export default class Author extends Model.define("Author", "authors", {
  id: Column.Int32.pipe(Column.generated),
  fullName: Column.String,
  slug: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        books = Association.hasMany(Book, { inverse: (b) => b.author });
        latestBook = Association.hasOne(Book, { inverse: (b) => b.author });
        ownedBooks = Association.hasMany(Book, { inverse: (b) => b.owner });
        // hasOne targets written as queries (has-one-relation-target.md): a
        // scope call, a criteria key and an order pick in the target, and
        // the inverse selector beside it
        topBook = Association.hasOne(Book.fiction().order((b) => b.rating, "desc"), {
          inverse: (pick) => pick.author,
        });
        // an ordered hasMany (ordered-has-many.md): a criteria key, a scope
        // call and an order pick in the target
        rankedBooks = Association.hasMany(Book.byGenre("fiction").order((b) => b.rating, "desc"), {
          inverse: (ranked) => ranked.author,
        });
        nonfiction = Association.hasMany(Book.where({ genre: "nonfiction" }).order((b) => b.title), {
          inverse: (b) => b.author,
        });
        firstTitled = Association.hasOne(Book.where({ genre: "nonfiction" }).order((b) => b.title), {
          inverse: (b) => b.author,
        });
      },
  )
  // traits: an association-bearing one, and one requiring a member
  .with(Taggable)
  .with(Trashable)
  .scope({
    prolific: (q) => q.where((a) => a.fullName.like("%")),
  })
  // a row-aware generator: the block key is the column, the draft read
  // is a property access
  .generate({
    slug: (draft) => draft.fullName.toLowerCase(),
  })
  // a hook block: the draft is the first argument, the context destructures
  // `changes`, the patch literal's keys are columns
  .hooks({
    beforeUpdate: (draft, { changes }) =>
      changes.fullName === undefined ? undefined : draft.patch({ slug: changes.fullName.toLowerCase() }),
  })
  .base() {
  // the member Trashable requires: declared here, not linked to the
  // abstract declaration (structural, no `implements`)
  trashName() {
    return this.fullName;
  }
}
