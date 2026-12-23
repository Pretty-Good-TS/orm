import { Association, Column, Model, Preload } from "../../../src/index.js";
import { Time } from "../../../src/plugins/time.js";
import type { KyselyAdapter } from "../../../src/adapters/kysely.js";

// The arrayColumns capability, NEGATIVE half: SQLite has no array columns, so
// the kysely adapter mounts no array operators there and every one of them,
// the criteria key and the write slot are refused at compile time. The
// positive half is ../arrays-contributed (and the main suite, on Postgres).
// tsc fails on an unused `@ts-expect-error`, so a vacuous pass is impossible.

interface SqliteDatabase {
  posts: { id: number; blog_id: number; title: string; tags: string };
  blogs: { id: number; tags: string };
  visits: { id: number; at: string };
}

declare module "../../../src/index.js" {
  interface Registry {
    adapter: KyselyAdapter<SqliteDatabase, "sqlite">;
  }
}

class Blog extends Model.define("Blog", "blogs", {
  id: Column.Int32,
  tags: Column.Array(Column.String),
})
  .associations(
    (Base) =>
      class extends Base {
        posts = Association.hasMany(Post, { inverse: (p) => p.blog });
      },
  )
  .base() {}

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

// @ts-expect-error an element filter
void Post.where((p) => p.tags.some((tag) => tag.eq("a")));
// @ts-expect-error a derived array has no operators to call
void Post.where((p) => p.tags.append("a").has("a"));
// @ts-expect-error nor has an element aggregate
void Post.order((p) => p.tags.max());
// @ts-expect-error an array of values per record: arrayAggregates, the adapter's own flag
void Blog.where((b) => b.posts.pluck((p) => p.title).has("a"));
// @ts-expect-error and per group
void Post.groupBy((p) => p.blogId).aggregate((g) => ({ titles: g.pluck((p) => p.title) }));
// @ts-expect-error and as a preload demand
void Blog.includes({ posts: Preload.aggregate(Post, (p) => p.pluck((x) => x.title)) });
// The whole relation's pluck reads one value per row, on every adapter.
void Post.pluck((p) => p.title, { order: [(p) => p.id, "desc"], distinct: false });

// The other plugin the kysely adapter mounts on Postgres alone, gated the
// same way (`timeDerivations`).
class Visit extends Model.define("Visit", "visits", { id: Column.Int32, at: Column.Instant }).base() {}
// @ts-expect-error a refused derivation has no operators to call
void Visit.where((v) => Time.startOf(v.at, { unit: "day", timeZone: "UTC" }).isNotNull());
// @ts-expect-error and is no group key
void Visit.groupBy((v) => Time.startOf(v.at, { unit: "day", timeZone: "UTC" }));
