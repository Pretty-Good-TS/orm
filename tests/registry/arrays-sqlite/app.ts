import { Association, Column, Model } from "../../../src/index.js";
import type { KyselyAdapter } from "../../../src/adapters/kysely.js";

// The arrayColumns capability, NEGATIVE half: SQLite has no array columns, so
// the kysely adapter mounts no array operators there and every one of them,
// the criteria key and the write slot are refused at compile time. The
// positive half is ../arrays-contributed (and the main suite, on Postgres).
// tsc fails on an unused `@ts-expect-error`, so a vacuous pass is impossible.

interface SqliteDatabase {
  posts: { id: number; blog_id: number; title: string; tags: string };
  blogs: { id: number; tags: string };
}

declare module "../../../src/index.js" {
  interface Registry {
    adapter: KyselyAdapter<SqliteDatabase, "sqlite">;
  }
}

class Blog extends Model.define("Blog", "blogs", {
  id: Column.Int32,
  tags: Column.Array(Column.String),
}).base() {}

// The declaration itself is never gated: model modules are shared between
// programs that have different adapters.
class Post extends Model.define("Post", "posts", {
  id: Column.Int32,
  blogId: Column.Int32.pipe(Column.foreignKey(() => Blog)),
  title: Column.String,
  tags: Column.Array(Column.String),
})
  .associations(
    (Base) =>
      class extends Base {
        blog = Association.belongsTo(Blog);
      },
  )
  .base() {}

// Reading the record and every other column are untouched.
void Post.where({ title: "a" }).all();

// @ts-expect-error a containment filter returns Orm.TypeError
void Post.where((p) => p.tags.has("a"));
// @ts-expect-error so do the other three
void Post.where((p) => p.tags.contains(["a"]));
// @ts-expect-error whole-array equality binds an array value
void Post.where((p) => p.tags.eq(["a"]));
// @ts-expect-error a length has no operators to call
void Post.where((p) => p.tags.length().gt(1));
// @ts-expect-error nor has an element
void Post.order((p) => p.tags.at(0));
// @ts-expect-error through a singular association too
void Post.where((p) => p.blog.tags.has("a"));
// @ts-expect-error the criteria key
void Post.where({ tags: ["a"] });
// @ts-expect-error the slot of a create
void Post.create({ id: 1, blogId: 1, title: "t", tags: ["a"] });
// @ts-expect-error the slot of an update
void Post.where({ id: 1 }).updateAll({ tags: ["a"] });
