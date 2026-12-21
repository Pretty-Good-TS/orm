import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";

// A sort key declares an order over a json base's stored shape
// (docs/designing/custom-columns.md "Ordering"): paths picked from the
// schema, lowered through orm.json.at operands. `order` emits one entry per
// path with the query's direction; `gt`/`lt` read the paths off the
// encoded value and compare one path directly or a tuple through
// Condition.composite; eq/in/group stay by value; min/max are refused.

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
class Rating {
  constructor(readonly points: number, readonly note: string) {}
}
const RatingShape = Schema.Struct({ points: Schema.optional(Schema.Number), note: Schema.String });
const Score = Column.Json(RatingShape).pipe(
  Column.decodeTo(Schema.instanceOf(Rating), {
    decode: (s) => new Rating(s.points ?? 0, s.note),
    encode: (r) => ({ points: r.points, note: r.note }),
  }),
  Column.sortKey((stored) => stored.points),
);
// a plain json column takes a sort key the same way
const Plain = Column.Json(RatingShape).pipe(Column.sortKey((stored) => stored.points));

class Review extends Model.define("Review", "reviews", {
  id: Column.Int32,
  version: Release,
  score: Score,
  plain: Column.Nullable(Plain),
}).base() {}

const at = (column: string, path: readonly string[], kind: string) => ({
  derived: { of: { column }, name: "orm.json.at", args: { path }, kind },
});

const reviews = () =>
  new FakeAdapter(
    {
      reviews: [
        { id: 1, version: '{"major":1,"minor":9,"patch":0}', score: '{"points":80,"note":"b"}', plain: '{"points":2,"note":"x"}' },
        { id: 2, version: '{"major":1,"minor":10,"patch":0}', score: '{"points":95,"note":"a"}', plain: null },
        { id: 3, version: '{"major":2,"minor":0,"patch":0}', score: '{"note":"c"}', plain: '{"points":1,"note":"y"}' },
      ],
    },
    { models: [Review] },
  );

describe("Column.sortKey", () => {
  test("the declaration is readable; reserved brands are not tags", () => {
    expect(Column.info(Release).sortKey!.map((p) => p.path)).toEqual([["major"], ["minor"], ["patch"]]);
    expect(Column.info(Score).sortKey!.map((p) => p.path)).toEqual([["points"]]);
    expect(Column.info(Column.Nullable(Plain)).sortKey!.map((p) => p.path)).toEqual([["points"]]);
    expect(Column.info(Release).tags).toBeUndefined();
    expect(Column.info(Release).kind).toBe("json");
  });

  test("a single path: order emits one at entry, gt reads the path off the encoded value", async () => {
    const a = reviews();
    // nulls last: the missing path (row 3) would lead under Postgres's desc placement
    expect((await Review.on(a).order((r) => r.score, "desc", { nulls: "last" }).all()).map((r) => r.id)).toEqual([2, 1, 3]);
    expect(json(a.lastSelect().order)).toEqual([
      { operand: at("score", ["points"], "float64"), direction: "desc", nulls: "last" },
    ]);
    expect((await Review.on(a).where((r) => r.score.gt(new Rating(85, ""))).all()).map((r) => r.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: at("score", ["points"], "float64"), op: "gt", value: 85 }]);
    // the plain json column, nullable outside
    expect((await Review.on(a).where((r) => r.plain.gte({ points: 2, note: "" })).all()).map((r) => r.id)).toEqual([1]);
  });

  test("a tuple: order emits one entry per path, gt lowers to a composite", async () => {
    const a = reviews();
    expect((await Review.on(a).order((r) => r.version).all()).map((r) => r.id)).toEqual([1, 2, 3]);
    expect(json(a.lastSelect().order)).toEqual([
      { operand: at("version", ["major"], "float64"), direction: "asc" },
      { operand: at("version", ["minor"], "float64"), direction: "asc" },
      { operand: at("version", ["patch"], "float64"), direction: "asc" },
    ]);
    expect((await Review.on(a).order((r) => r.version, "desc", { nulls: "last" }).all()).map((r) => r.id)).toEqual([3, 2, 1]);
    expect(json(a.lastSelect().order)[0]).toEqual({ operand: at("version", ["major"], "float64"), direction: "desc", nulls: "last" });
    expect((await Review.on(a).where((r) => r.version.gt(new Version(1, 9, 0))).all()).map((r) => r.id)).toEqual([2, 3]);
    expect(json(a.lastSelect().conditions)).toEqual([
      {
        composite: [at("version", ["major"], "float64"), at("version", ["minor"], "float64"), at("version", ["patch"], "float64")],
        op: "gt",
        value: [1, 9, 0],
      },
    ]);
  });

  test("eq, in, and group keys stay by value", async () => {
    const a = reviews();
    expect((await Review.on(a).where((r) => r.version.eq(new Version(1, 10, 0))).all()).map((r) => r.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { operand: { column: "version" }, op: "eq", value: '{"major":1,"minor":10,"patch":0}' },
    ]);
    const groups = await Review.on(a).groupBy((r) => r.score).all();
    expect(groups.get(new Rating(80, "b"))!.map((r) => r.id)).toEqual([1]);
  });

  test("a missing path is SQL NULL, placed by the dialect's rule on both executors", async () => {
    // Postgres: NULLS LAST under asc, NULLS FIRST under desc
    expect((await Review.on(reviews()).order((r) => r.score).all()).map((r) => r.id)).toEqual([1, 2, 3]);
    expect((await Review.on(reviews()).order((r) => r.score, "desc").all()).map((r) => r.id)).toEqual([3, 2, 1]);
    // gt against a missing path is UNKNOWN: row 3 never selects
    expect((await Review.on(reviews()).where((r) => r.score.lt(new Rating(1000, ""))).all()).map((r) => r.id)).toEqual([1, 2]);
  });

  test("a sort-keyed ref is a composite component, expanded to its paths", async () => {
    const a = reviews();
    const rows = await Review.on(a)
      .where((r) => Condition.composite(r.version, r.id).gt([new Version(1, 10, 0), 1]))
      .all();
    expect(rows.map((r) => r.id)).toEqual([2, 3]);
    expect(json(a.lastSelect().conditions)).toEqual([
      {
        composite: [
          at("version", ["major"], "float64"),
          at("version", ["minor"], "float64"),
          at("version", ["patch"], "float64"),
          { column: "id" },
        ],
        op: "gt",
        value: [1, 10, 0, 1],
      },
    ]);
  });

  test("through a singular path: order and comparison push each path inside the scalar", async () => {
    class Detail extends Model.define("Detail", "details", { id: Column.Int32, jobId: Column.Int32, version: Release })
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
    const a = new FakeAdapter(
      {
        jobs: [{ id: 1 }, { id: 2 }, { id: 3 }],
        details: [
          { id: 10, job_id: 1, version: '{"major":1,"minor":9,"patch":0}' },
          { id: 11, job_id: 2, version: '{"major":2,"minor":0,"patch":0}' },
          { id: 12, job_id: 3, version: '{"major":1,"minor":10,"patch":0}' },
        ],
      },
      { models: [Job, Detail] },
    );
    expect((await Job.on(a).order((j) => j.detail.version, "desc").all()).map((j) => j.id)).toEqual([2, 3, 1]);
    const entries = json(a.lastSelect().order) as unknown as { operand: { scalar: { select: { operand: unknown } } } }[];
    expect(entries).toHaveLength(3);
    expect(entries[0]!.operand.scalar.select.operand).toEqual(at("version", ["major"], "float64"));
    expect((await Job.on(a).where((j) => j.detail.version.gt(new Version(1, 9, 0))).all()).map((j) => j.id)).toEqual([2, 3]);
    const [condition] = json(a.lastSelect().conditions) as unknown as { composite: { scalar: unknown }[]; value: unknown[] }[];
    expect(condition!.composite).toHaveLength(3);
    expect(condition!.composite.every((c) => "scalar" in c)).toBe(true);
    expect(condition!.value).toEqual([1, 9, 0]);
  });

  test("the value side reads each path through the leaf's node, as the row side does", async () => {
    // a freeform base: every path reads as text (`#>>`), so a number value
    // compares as its text on both executors; a negative array index counts
    // from the end, as the derivation does
    const Free = Column.Json(Schema.Json).pipe(Column.sortKey((s) => s.x));
    const Last = Column.Json(Schema.Struct({ scores: Schema.Array(Schema.Number) })).pipe(
      Column.sortKey((s) => s.scores[-1]),
    );
    class Loose extends Model.define("Loose", "loose", { id: Column.Int32, data: Free, tail: Last }).base() {}
    const a = new FakeAdapter(
      {
        loose: [
          { id: 1, data: '{"x":5}', tail: '{"scores":[9,1]}' },
          { id: 2, data: '{"x":10}', tail: '{"scores":[0,3]}' },
          { id: 3, data: '{"x":"7"}', tail: '{"scores":[5]}' },
        ],
      },
      { models: [Loose] },
    );
    expect((await Loose.on(a).where((l) => l.data.gt({ x: 5 })).all()).map((l) => l.id)).toEqual([3]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: at("data", ["x"], "text"), op: "gt", value: "5" }]);
    expect((await Loose.on(a).where((l) => l.data.gt({ x: 10 })).all()).map((l) => l.id)).toEqual([1, 3]);
    expect((await Loose.on(a).where((l) => l.tail.gt({ scores: [0, 2] })).all()).map((l) => l.id)).toEqual([2, 3]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { operand: { derived: { of: { column: "tail" }, name: "orm.json.at", args: { path: ["scores", -1] }, kind: "float64" } }, op: "gt", value: 2 },
    ]);
  });

  test("min and max are refused by name under a sort key", async () => {
    // builder misuse throws at the call, like every other pick
    expect(() => Review.on(reviews()).max((r) => r.score as never)).toThrow(
      /max over "score" is refused: the column declares a sort key/,
    );
    expect(() =>
      Review.on(reviews())
        .groupBy((r) => r.id)
        .aggregate((g) => ({ top: g.min((r) => r.version as never) })),
    ).toThrow(/min over "version" is refused/);
  });

  test("declaration-time refusals: a scalar base, a Nullable wrapper, an empty tuple, a subtree, a non-path pick", () => {
    // The types refuse every one of these; the runtime refuses them by
    // name for a caller past the types, so the pipe is applied untyped.
    const sortKeyOf = (pick: (stored: any) => unknown) =>
      Column.sortKey(pick as never) as unknown as (column: Column.Any) => unknown;
    expect(() => sortKeyOf(() => null)(Column.String)).toThrow(
      /Column\.sortKey declares an order over a json base's stored shape; this column is Column\.String/,
    );
    expect(() => sortKeyOf(() => null)(Column.Nullable(Column.Json(RatingShape)))).toThrow(
      /Column\.sortKey: pipe it onto the json column, inside Column\.Nullable/,
    );
    expect(() => sortKeyOf(() => [])(Column.Json(RatingShape))).toThrow(
      /Column\.sortKey: an empty tuple orders by nothing/,
    );
    const Nested = Schema.Struct({ meta: Schema.Struct({ points: Schema.Number }) });
    expect(() => sortKeyOf((s) => s.meta)(Column.Json(Nested))).toThrow(
      /Column\.sortKey: path "meta" yields a json value/,
    );
    expect(() => sortKeyOf((s) => s.nope)(Column.Json(Nested))).toThrow(
      /Column\.sortKey: the schema says nothing about path "nope"/,
    );
    expect(() => sortKeyOf(() => "points")(Column.Json(RatingShape))).toThrow(
      /Column\.sortKey: the pick must return a field of its argument \(or a tuple of them\)/,
    );
    expect(() => (Column.sortKey as unknown as (pick: unknown) => unknown)("points")).toThrow(
      /Column\.sortKey takes a pick over the stored shape \(\(f\) => f\.someField, or a tuple of them\)/,
    );
    // a sort key piped before the codec would vanish with the base's top
    // node (the types already refuse it); the runtime refuses it by name
    expect(() =>
      Column.Json(RatingShape).pipe(
        Column.sortKey((s) => s.points),
        Column.decodeTo(Schema.instanceOf(Rating), {
          decode: (s) => {
            const stored = s as { readonly points?: number; readonly note: string };
            return new Rating(stored.points ?? 0, stored.note);
          },
          encode: (r) => ({ points: r.points, note: r.note }),
        }) as never,
      ),
    ).toThrow(/Column\.decodeTo: the base declares a sort key; pipe Column\.sortKey after Column\.decodeTo/);
  });
});
