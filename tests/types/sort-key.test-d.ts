import { describe, expectTypeOf, test } from "vitest";
import { Schema } from "effect";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";

class Version {
  constructor(readonly major: number, readonly minor: number, readonly patch: number) {}
}
const VersionShape = Schema.Struct({ major: Schema.Number, minor: Schema.Number, patch: Schema.Number });
const Release = Column.Json(VersionShape).pipe(
  Column.decodeTo(Schema.instanceOf(Version), {
    decode: (s) => new Version(s.major, s.minor, s.patch),
    encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
  }),
  Column.sortKey((stored) => [stored.major, stored.minor, stored.patch]),
);
const Nested = Schema.Struct({ meta: Schema.Struct({ points: Schema.Number }), tags: Schema.Array(Schema.String) });
const Scored = Column.Json(Nested).pipe(Column.sortKey((stored) => stored.meta.points));

class Review extends Model.define("Review", "reviews", {
  id: Column.Int32,
  version: Release,
  scored: Scored,
  plain: Column.Json(VersionShape),
}).base() {}

describe("Column.sortKey types", () => {
  test("the brand rides the value; the kind and tags read through two reserved brands", async () => {
    const review = (await Review.first())!;
    expectTypeOf(review.version).toMatchTypeOf<Version & Brand.Brand<"orm/json"> & Brand.Brand<"orm/sortKey">>();
    expectTypeOf<Column.KindOf<Review["version"]>>().toEqualTypeOf<"json">();
    expectTypeOf<Column.TagOf<Review["version"]>>().toEqualTypeOf<never>();
    expectTypeOf<Column.Untagged<Review["version"]>>().toEqualTypeOf<Version>();
    expectTypeOf<Column.JsonSchemaOf<Review["version"]>>().toEqualTypeOf<typeof VersionShape>();
  });

  test("a sort-keyed json ref orders and compares with decoded values; min/max stay refused; eq stays by value", () => {
    void Review.order((r) => r.version, "desc");
    void Review.where((r) => r.version.gt(new Version(1, 9, 0)));
    void Review.where((r) => r.scored.lte({ meta: { points: 1 }, tags: [] }));
    void Review.where((r) => r.version.eq(new Version(1, 9, 0)));
    void Review.where((r) => r.version.at((f) => f.major).gt(1));
    void Review.where((r) => Condition.composite(r.version, r.id).lt([new Version(2, 0, 0), 9]));
    // through a singular path, the same surface
    class Detail extends Model.define("Detail", "details", { id: Column.Int32, jobId: Column.Int32, version: Release, plain: Column.Json(VersionShape) })
      .associations(
        (Base) =>
          class extends Base {
            job = Association.belongsTo(Job);
          },
      )
      .base() {}
    class Job extends Model.define("Job", "jobs", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            detail = Association.hasOne(Detail, { inverse: (d) => d.job });
          },
      )
      .base() {}
    void Job.order((j) => j.detail.version);
    void Job.where((j) => j.detail.version.gt(new Version(1, 0, 0)));
    void Job.where((j) => Condition.composite(j.detail.version, j.id).gt([new Version(1, 0, 0), 1]));
    // @ts-expect-error a json column through a path still has no order without a sort key
    void Job.order((j) => j.detail.plain);
    // @ts-expect-error min is refused under a sort key
    void Review.min((r) => r.version);
    // @ts-expect-error max likewise
    void Review.max((r) => r.scored);
    // @ts-expect-error a json column without a sort key still has no order
    void Review.order((r) => r.plain);
    // @ts-expect-error nor a comparison
    void Review.where((r) => r.plain.gt(new Version(1, 0, 0)));
  });

  test("the pick is typed from the schema: a subtree or an unknown key fails to compile", () => {
    // @ts-expect-error a subtree yields a json value, which has no order
    void Column.Json(Nested).pipe(Column.sortKey((stored) => stored.meta));
    // @ts-expect-error not a key of the shape
    void Column.Json(Nested).pipe(Column.sortKey((stored) => stored.nope));
    // @ts-expect-error a scalar base takes no sort key
    void Column.String.pipe(Column.sortKey((stored) => stored.x));
    void Column.Json(Nested).pipe(Column.sortKey((stored) => stored.tags[0]));
  });
});
