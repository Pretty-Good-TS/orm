import { Association, Column, Model } from "../../../src/index.js";
import { Time } from "../../../src/plugins/time.js";
import type { KyselyAdapter } from "../../../src/adapters/kysely.js";
import type Adapter from "../../../src/query/Adapter.js";

// The arrayColumns capability, POSITIVE half by declaration: an app that
// mounts a plugin with array columns of its own says so where it registers
// the adapter, since a mounted plugin is a run-time value the types cannot
// see (`Adapter.Contributes`). Every line ../arrays-sqlite refuses compiles.

interface SqliteDatabase {
  posts: { id: number; blog_id: number; title: string; tags: string };
  blogs: { id: number; tags: string };
  visits: { id: number; at: string };
}

declare module "../../../src/index.js" {
  interface Registry {
    adapter: KyselyAdapter<SqliteDatabase, "sqlite"> &
      Adapter.Contributes<{ arrayColumns: true; timeDerivations: true }>;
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

void Post.where((p) => p.tags.has("a"));
void Post.where((p) => p.tags.contains(["a"]));
void Post.where((p) => p.tags.eq(["a"]));
void Post.where((p) => p.tags.length().gt(1));
void Post.order((p) => p.tags.at(0));
void Post.where((p) => p.blog.tags.has("a"));
void Post.where({ tags: ["a"] });
void Post.create({ id: 1, blogId: 1, title: "t", tags: ["a"] });
void Post.where({ id: 1 }).updateAll({ tags: ["a"] });

void Post.where((p) => p.tags.some((tag) => tag.eq("a")));
void Post.where((p) => p.tags.append("a").has("a"));
void Post.order((p) => p.tags.max());
// `pluck` per record is the adapter's own capability, which a plugin's array
// columns do not bring.
// @ts-expect-error arrayAggregates is not declared
void Blog.where((b) => b.posts.pluck((p) => p.title).has("a"));

class Visit extends Model.define("Visit", "visits", { id: Column.Int32, at: Column.Instant }).base() {}
void Visit.where((v) => Time.startOf(v.at, { unit: "day", timeZone: "UTC" }).isNotNull());
void Visit.groupBy((v) => Time.startOf(v.at, { unit: "day", timeZone: "UTC" }));
