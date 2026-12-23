import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

// The cast for an ordered hasMany (docs/implemented/ordered-has-many.md):
// a writer with posts, declared several ways over the one table.

export class Writer extends Model.define("Writer", "writers", {
  id: Column.Int32.pipe(Column.generated),
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        // a model class: no order
        posts = Association.hasMany(Post, { inverse: (p) => p.writer });
        // ordered by a non-nullable column, descending; id breaks ties
        byRank = Association.hasMany(Post.order((p) => p.rank, "desc"), { inverse: (p) => p.writer });
        // a nullable order column: NULLs last
        byScore = Association.hasMany(Post.order((p) => p.score), { inverse: (p) => p.writer });
        // a text order: the adapter's collation
        byTitle = Association.hasMany(Post.order((p) => p.title), { inverse: (p) => p.writer });
        // conditions and an order
        published = Association.hasMany(Post.published().order((p) => p.title, "desc"), {
          inverse: (p) => p.writer,
        });
        // conditions only: plain-value ones fill new rows
        drafts = Association.hasMany(Post.where({ status: "draft" }), { inverse: (p) => p.writer });
      },
  )
  .base() {}

export class Post extends Model.define("Post", "posts", {
  id: Column.Int32.pipe(Column.generated),
  writerId: Column.Int32.pipe(Column.foreignKey(() => Writer)),
  title: Column.String,
  status: Column.Literal("draft", "published"),
  rank: Column.Int32,
  score: Column.Nullable(Column.Int32),
})
  .associations(
    (Base) =>
      class extends Base {
        writer = Association.belongsTo(Writer);
        notes = Association.hasMany(PostNote.order((n) => n.body), { inverse: (n) => n.post });
      },
  )
  .scope({
    published: (q) => q.where({ status: "published" }),
    ranked: (q) => (floor: number) => q.where((p) => p.rank.gte(floor)),
  })
  .base() {}

export class PostNote extends Model.define("PostNote", "post_notes", {
  id: Column.Int32.pipe(Column.generated),
  postId: Column.Int32.pipe(Column.foreignKey(() => Post)),
  body: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        post = Association.belongsTo(Post);
      },
  )
  .base() {}

export const orderedModels = [Writer, Post, PostNote];
export const orderedTables = ["writers", "posts", "post_notes"];

export const orderedSeed = (): { [table: string]: { [column: string]: unknown }[] } => ({
  writers: [
    { id: 1, name: "Ada" },
    { id: 2, name: "Bo" },
    { id: 3, name: "None" },
  ],
  posts: [
    { id: 1, writer_id: 1, title: "banana", status: "published", rank: 2, score: null },
    { id: 2, writer_id: 1, title: "Apple", status: "draft", rank: 5, score: 3 },
    { id: 3, writer_id: 1, title: "apple", status: "published", rank: 2, score: 1 },
    { id: 4, writer_id: 1, title: "Zebra", status: "published", rank: 9, score: null },
    { id: 5, writer_id: 2, title: "éclair", status: "published", rank: 1, score: 7 },
    { id: 6, writer_id: 2, title: "eclair", status: "draft", rank: 1, score: 7 },
  ],
  post_notes: [
    { id: 1, post_id: 4, body: "b" },
    { id: 2, post_id: 4, body: "a" },
    { id: 3, post_id: 1, body: "z" },
  ],
});
