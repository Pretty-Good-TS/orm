import Model from "../../../src/Model.js";
import Association from "../../../src/model/Association.js";
import Column from "../../../src/model/Column.js";
import Book from "./Book.js";

export default class Author extends Model.define("Author", "authors", {
  id: Column.Int32.pipe(Column.generated),
  fullName: Column.String,
  slug: Column.String,
})
  .scope({
    prolific: (q) => q.where((a) => a.fullName.like("%")),
  })
  // a row-aware generator: the block key is the column, the draft read
  // is a property access
  .generate({
    slug: (draft) => draft.fullName.toLowerCase(),
  })
  .base() {
  books = Association.hasMany(Book, { inverse: (b) => b.author });
  latestBook = Association.hasOne(Book, { inverse: (b) => b.author });
  ownedBooks = Association.hasMany(Book, { inverse: (b) => b.owner });

  // a hook: the draft is `this`, the context destructures `changes`, the
  // patch literal's keys are columns
  beforeUpdate(this: Model.Draft<this>, { changes }: Model.Update<this>) {
    return changes.fullName === undefined ? undefined : this.patch({ slug: changes.fullName.toLowerCase() });
  }
}
