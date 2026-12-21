import { describe, expectTypeOf, test } from "vitest";
import { Schema, SchemaGetter } from "effect";
import type { Kysely } from "kysely";
import type {
  Dialect,
  DialectCapabilities,
  KyselyAdapter,
} from "../../src/adapters/kysely.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import Association from "../../src/model/Association.js";
import Model from "../../src/Model.js";
import type Orm from "../../src/Orm.js";
import type { DerivedRef } from "../../src/model/Relation.js";

const InstantText = Schema.String.pipe(
  Schema.decodeTo(Schema.instanceOf(Temporal.Instant), {
    decode: SchemaGetter.transform((text: string) => Temporal.Instant.from(text)),
    encode: SchemaGetter.transform((instant: Temporal.Instant) => instant.toString()),
  }),
);

class Doc extends Model.define("Doc", "docs", {
  id: Column.Int32,
  data: Column.Json(
    Schema.Struct({ tags: Schema.Array(Schema.String), weight: Schema.optional(Schema.Number) }),
  ),
  blob: Column.Nullable(Column.Json(Schema.Json)).pipe(Column.jsonNullAsNull),
  label: Column.Json(Schema.String),
  settings: Column.Json(Schema.Struct({ weight: Schema.Number, at: InstantText })),
  lvl: Column.Json(Schema.Literals(["a", "b"])),
  tup: Column.Json(Schema.Tuple([Schema.String, Schema.Number])),
}).base() {}

describe("Column.Json decoded types", () => {
  test("each column decodes to its schema's type, stripped of the brand at value positions", async () => {
    const doc = (await Doc.first())!;
    const tags: readonly string[] = doc.data.tags;
    const weight: number | undefined = doc.data.weight;
    const label: string = doc.label;
    const at: Temporal.Instant = doc.settings.at;
    void tags;
    void weight;
    void label;
    void at;
    // Freeform is effect's Json type minus top-level null; Nullable adds SQL NULL.
    expectTypeOf<Column.Untagged<typeof doc.blob>>().toEqualTypeOf<
      Exclude<Schema.Json, null> | null
    >();
    // @ts-expect-error a json column's decoded type is never a plain number
    const bad: number = doc.data;
    void bad;
  });

  test("the decoded type carries its schema as a phantom, stripped at every value position", () => {
    type Data = Column.JsonSchemaOf<Doc["data"]>;
    expectTypeOf<Data["Type"]>().toEqualTypeOf<{
      readonly tags: readonly string[];
      readonly weight?: number;
    }>();
    expectTypeOf<Column.JsonSchemaOf<Doc["blob"]>>().toEqualTypeOf<typeof Schema.Json>();
    expectTypeOf<Column.JsonSchemaOf<Doc["id"]>>().toEqualTypeOf<never>();
    // value positions see the plain shape: no brand, no phantom
    expectTypeOf<Column.Untagged<Doc["data"]>>().toEqualTypeOf<{
      readonly tags: readonly string[];
      readonly weight?: number;
    }>();
    expectTypeOf<Column.Untagged<Doc["label"]>>().toEqualTypeOf<string>();
    // the strip keeps the schema's exact type: a literal union and a tuple
    expectTypeOf<Column.Untagged<Doc["lvl"]>>().toEqualTypeOf<"a" | "b">();
    expectTypeOf<Column.Untagged<Doc["tup"]>>().toEqualTypeOf<readonly [string, number]>();
    void Doc.where({ data: { tags: [] } });
    void Doc.where({ lvl: "a" });
    // @ts-expect-error not a member of the literal union
    void Doc.where({ lvl: "zzz" });
  });

  test("the constructor takes a schema, always", () => {
    void Column.Json(Schema.Json);
    void Column.Json(Schema.Struct({ a: Schema.Number }));
    // @ts-expect-error no bare form: say Schema.Json for freeform
    void Column.Json();
  });

  test("the null pipe applies to a Nullable column only", () => {
    void Column.Nullable(Column.Json(Schema.Json)).pipe(Column.jsonNullAsNull);
    // @ts-expect-error not Column.Nullable
    void Column.Json(Schema.Json).pipe(Column.jsonNullAsNull);
  });

  test("criteria and update values take the plain shape", () => {
    void Doc.where({ data: { tags: ["a"] } });
    void Doc.where({ label: "x" });
    void Doc.where({ blob: null });
    // @ts-expect-error not the declared shape
    void Doc.where({ data: { tags: [1] } });
  });
});

describe("json operator surface under a normalizing dialect", () => {
  test("equality, in, and isNull are offered; comparison, like, order, aggregates are not", () => {
    void Doc.where((d) => d.data.eq({ tags: ["a"] }));
    void Doc.where((d) => d.data.neq({ tags: ["a"] }));
    void Doc.where((d) => d.data.in([{ tags: ["a"] }]));
    void Doc.where((d) => d.blob.isNull());
    void Doc.where((d) => d.label.eq("x"));
    // @ts-expect-error json has no order, even when the schema is a string
    void Doc.where((d) => d.label.gt("a"));
    // @ts-expect-error like is not offered on a json column of string shape
    void Doc.where((d) => d.label.like("%a%"));
    // @ts-expect-error order is refused (the unorderable marker)
    void Doc.order((d) => d.data);
    // @ts-expect-error min over json is refused
    void Doc.min((d) => d.label);
    // @ts-expect-error max likewise
    void Doc.max((d) => d.data);
    // @ts-expect-error isNull is offered only on a nullable column
    void Doc.where((d) => d.data.isNull());
  });

  test("group and distinct are offered when the dialect compares json by value", () => {
    void Doc.groupBy((d) => d.data);
    void Doc.select((d) => ({ data: d.data })).distinct().all();
  });
});

interface DocDatabase {
  docs: {
    id: number;
    data: string;
    blob: string | null;
    label: string;
    settings: string;
    lvl: string;
    tup: string;
  };
}
declare const docDb: Kysely<DocDatabase>;
declare const docAdapter: KyselyAdapter<DocDatabase, "postgres">;

interface ObjectDocDatabase {
  docs: {
    id: number;
    data: { tags: readonly string[]; weight?: number };
    blob: string | null;
    label: string;
    settings: string;
    lvl: string;
    tup: string;
  };
}
declare const objectDocDb: Kysely<ObjectDocDatabase>;
declare const objectDocAdapter: KyselyAdapter<ObjectDocDatabase, "postgres">;

describe("json columns against the kysely schema seam", () => {
  test("a json column matches a string-typed DB column, nullability aligned", () => {
    void docDb.selectFrom("docs").where(docAdapter.filter(Doc.where({ label: "x" })));
  });

  test("an object-typed DB column is refused: the json column decodes text only", () => {
    void objectDocDb
      .selectFrom("docs")
      // @ts-expect-error the DB column's read type must be text for a json column
      .where(objectDocAdapter.filter(Doc.where({ label: "x" })));
  });
});

describe("jsonEquality by dialect", () => {
  test("true on the normalizing dialects, gated on sqlite, and gated when the dialect is unknown", () => {
    expectTypeOf<DialectCapabilities<"postgres">["jsonEquality"]>().toEqualTypeOf<true>();
    expectTypeOf<DialectCapabilities<"mysql">["jsonEquality"]>().toEqualTypeOf<true>();
    expectTypeOf<DialectCapabilities<"sqlite">["jsonEquality"]>().toEqualTypeOf<false>();
    expectTypeOf<
      DialectCapabilities<"sqlite", { canonicalJson: true }>["jsonEquality"]
    >().toEqualTypeOf<true>();
    // A registration that names no dialect has not said what the database
    // compares, so the gate stays closed, as orderableDurations does.
    expectTypeOf<DialectCapabilities<Dialect>["jsonEquality"]>().toEqualTypeOf<false>();
    expectTypeOf<
      DialectCapabilities<Dialect, { canonicalJson: true }>["jsonEquality"]
    >().toEqualTypeOf<true>();
  });
});

class AtDoc extends Model.define("AtDoc", "docs", {
  id: Column.Int32,
  data: Column.Json(
    Schema.Struct({
      weight: Schema.optional(Schema.Number),
      tags: Schema.Array(Schema.String),
      meta: Schema.Struct({
        at: InstantText,
        flags: Schema.Array(Schema.Struct({ on: Schema.Boolean })),
        level: Schema.Literals(["low", "high"]),
        pair: Schema.String.pipe(
          Schema.decodeTo(Schema.Struct({ a: Schema.String, b: Schema.String }), {
            decode: SchemaGetter.transform((text: string) => {
              const [a = "", b = ""] = text.split(":");
              return { a, b };
            }),
            encode: SchemaGetter.transform((pair: { a: string; b: string }) => `${pair.a}:${pair.b}`),
          }),
        ),
        nested: Schema.Struct({ a: Schema.String }).pipe(
          Schema.decodeTo(Schema.Struct({ upper: Schema.String }), {
            decode: SchemaGetter.transform((o: { a: string }) => ({ upper: o.a.toUpperCase() })),
            encode: SchemaGetter.transform((o: { upper: string }) => ({ a: o.upper.toLowerCase() })),
          }),
        ),
      }),
      flag: Schema.Boolean,
      // a field named like an operator is just a field on the proxy
      gt: Schema.optional(Schema.Number),
    }),
  ),
  blob: Column.Nullable(Column.Json(Schema.Json)),
  scores: Column.Json(Schema.Record(Schema.String, Schema.Number)),
}).base() {}

describe("at through a singular association path", () => {
  class PathDetail extends Model.define("PathDetail", "details", {
    id: Column.Int32,
    jobId: Column.Int32,
    data: Column.Json(Schema.Struct({ weight: Schema.optional(Schema.Number), meta: Schema.Struct({ note: Schema.String }) })),
    blob: Column.Json(Schema.Json),
  })
    .associations(
      (Base) =>
        class extends Base {
          job = Association.belongsTo(PathJob);
        },
    )
    .base() {}
  class PathJob extends Model.define("PathJob", "jobs", { id: Column.Int32 })
    .associations(
      (Base) =>
        class extends Base {
          detail = Association.hasOne(PathDetail, { inverse: (d) => d.job });
        },
    )
    .base() {}
  test("the leaf is a scalar-rooted derived ref with the leaf's operators and kind", () => {
    void PathJob.where((j) => {
      expectTypeOf(j.detail.data.at((f) => f.weight)).toEqualTypeOf<DerivedRef<number, "scalar", false, "float64">>();
      expectTypeOf(j.detail.data.at((f) => f.meta.note)).toEqualTypeOf<DerivedRef<string, "scalar", false, "text">>();
      expectTypeOf(j.detail.blob.at((f) => f.x)).toEqualTypeOf<DerivedRef<string, "scalar", false, "text">>();
      return j.detail.data.at((f) => f.weight).gt(1);
    });
    void PathJob.where((j) => j.detail.data.at((f) => f.meta.note).like("a%"));
    void PathJob.where((j) => j.detail.data.at((f) => f.weight).isNull());
    void PathJob.order((j) => j.detail.data.at((f) => f.weight));
    void PathJob.where((j) => Condition.composite(j.detail.data.at((f) => f.weight), j.id).gt([1, 1]));
    // @ts-expect-error a subtree has no operators
    void PathJob.where((j) => j.detail.data.at((f) => f.meta).gt(1));
    // @ts-expect-error not a key of the shape
    void PathJob.where((j) => j.detail.data.at((f) => f.wieght).gt(1));
    // @ts-expect-error the leaf's kind types the value
    void PathJob.where((j) => j.detail.data.at((f) => f.weight).gt("2"));
  });
});

describe("at: typed paths", () => {
  test("a path yields a derived ref of the field's decoded type, kinded by its encoded JSON primitive", () => {
    void AtDoc.where((d) => {
      expectTypeOf(d.data.at((f) => f.weight)).toEqualTypeOf<DerivedRef<number, "column", false, "float64">>();
      expectTypeOf(d.data.at((f) => f.tags[0])).toEqualTypeOf<DerivedRef<string, "column", false, "text">>();
      expectTypeOf(d.data.at((f) => f.meta.level)).toEqualTypeOf<DerivedRef<"low" | "high", "column", false, "text">>();
      expectTypeOf(d.data.at((f) => f.flag)).toEqualTypeOf<DerivedRef<boolean, "column", false, "boolean">>();
      expectTypeOf(d.data.at((f) => f.meta.flags[2]!.on)).toEqualTypeOf<DerivedRef<boolean, "column", false, "boolean">>();
      expectTypeOf(d.data.at((f) => f.meta.at)).toEqualTypeOf<DerivedRef<Temporal.Instant, "column", false, "text">>();
      expectTypeOf(d.data.at((f) => f.meta.pair)).toEqualTypeOf<DerivedRef<{ readonly a: string; readonly b: string }, "column", false, "text">>();
      expectTypeOf(d.scores.at((f) => f.anything)).toEqualTypeOf<DerivedRef<number, "column", false, "float64">>();
      expectTypeOf(d.blob.at((f) => f.k![0]!.deep)).toEqualTypeOf<DerivedRef<string, "column", false, "text">>();
      // a field named like an operator is just a field
      expectTypeOf(d.data.at((f) => f.gt)).toEqualTypeOf<DerivedRef<number, "column", false, "float64">>();
      return d.data.at((f) => f.weight).gt(1);
    });
    void AtDoc.where((d) => d.data.at((f) => f.weight).isNull());
    void AtDoc.where((d) => d.data.at((f) => f.tags[0]).like("a%"));
    void AtDoc.where((d) => d.data.at((f) => f.meta.at).lt(Temporal.Instant.from("2026-01-01T00:00:00Z")));
    void AtDoc.where((d) => d.data.at((f) => f.meta.pair).eq({ a: "x", b: "y" }));
    // @ts-expect-error the codec field takes its decoded type, not its text
    void AtDoc.where((d) => d.data.at((f) => f.meta.at).lt("2026-01-01T00:00:00Z"));
    // @ts-expect-error not a key of the struct
    void AtDoc.where((d) => d.data.at((f) => f.wieght).gt(1));
    // @ts-expect-error a codec leaf has no keys of its own
    void AtDoc.where((d) => d.data.at((f) => f.meta.at.epochNanoseconds).gt(1));
    // @ts-expect-error a string key does not index an array
    void AtDoc.where((d) => d.data.at((f) => f.tags["first"]).eq("a"));
    // @ts-expect-error the field is a number, so the value must be one
    void AtDoc.where((d) => d.data.at((f) => f.weight).gt("2"));
    // @ts-expect-error the string form is gone
    void AtDoc.where((d) => d.data.at("weight").gt(1));
    // @ts-expect-error no operator lives on a proxy node
    void AtDoc.where((d) => d.data.at((f) => f.weight.gt(1)));
  });

  test("a subtree, the root, and a codec from a struct are refused as paths", () => {
    void AtDoc.where((d) => {
      expectTypeOf(d.data.at((f) => f.meta)).toEqualTypeOf<
        Orm.TypeError<"This path yields a json value; extracting a subtree is not supported yet, name a scalar field">
      >();
      expectTypeOf(d.data.at((f) => f.meta.nested)).toEqualTypeOf<
        Orm.TypeError<"This path yields a json value; extracting a subtree is not supported yet, name a scalar field">
      >();
      return d.data.at((f) => f.weight).gt(1);
    });
    // @ts-expect-error the root is not a path
    void AtDoc.where((d) => d.data.at((f) => f).gt(1));
    // @ts-expect-error a json column of scalar shape has no paths
    void Doc.where((d) => d.label.at((f) => f.x).eq("a"));
  });

  test("a derived ref is accepted by order, group, and aggregate picks, refused as a comparison value", () => {
    void AtDoc.order((d) => d.data.at((f) => f.weight), "desc", { nulls: "last" });
    void AtDoc.select((d) => ({ id: d.id })).order((d) => d.data.at((f) => f.weight));
    // @ts-expect-error a derived ref is not a comparison value
    void AtDoc.where((d) => d.id.gt(d.data.at((f) => f.weight)));
    void AtDoc.groupBy((d) => d.data.at((f) => f.weight));
    void AtDoc.min((d) => d.data.at((f) => f.weight));
    void AtDoc.sum((d) => d.data.at((f) => f.weight));
    void AtDoc.select((d) => ({ w: d.data.at((f) => f.weight) }));
    // @ts-expect-error a derived ref has no at of its own this slice
    void AtDoc.where((d) => d.data.at((f) => f.meta).at((f) => f.at));
  });
});

class Scores extends Model.define("Scores", "scores", {
  id: Column.Int32,
  list: Column.Json(Schema.Array(Schema.Number)),
  events: Column.Json(Schema.Array(Schema.Struct({ at: InstantText, n: Schema.Number }))),
  stamps: Column.Json(Schema.Array(InstantText)),
}).base() {}

describe("contains and has types", () => {
  test("contains takes a deep subset of the shape; has takes a string", () => {
    void AtDoc.where((d) => d.data.contains({ tags: ["a"] }));
    void AtDoc.where((d) =>
      d.data.contains({ meta: { at: Temporal.Instant.from("2026-01-01T00:00:00Z") } }),
    );
    void AtDoc.where((d) => d.data.contains({}));
    void AtDoc.where((d) => d.blob.contains({ anything: [1, "x", null] }));
    void AtDoc.where((d) => d.blob.contains(1));
    void AtDoc.where((d) => d.data.has("tags"));
    // An array-shaped column takes one element as the needle (the top-level quirk).
    void Scores.where((d) => d.list.contains(2));
    void Scores.where((d) => d.list.contains([2, 1]));
    // @ts-expect-error one element, not a nested array
    void Scores.where((d) => d.list.contains([[2]]));
    // Only a primitive element is read as contained in a top-level array; a
    // declared temporal element is one on the wire.
    void Scores.where((d) => d.stamps.contains(Temporal.Instant.from("2026-01-01T00:00:00Z")));
    void Scores.where((d) => d.events.contains([{ at: Temporal.Instant.from("2026-01-01T00:00:00Z") }]));
    // @ts-expect-error an object element is not contained in a top-level array
    void Scores.where((d) => d.events.contains({ n: 1 }));
    // @ts-expect-error not a member of the shape
    void AtDoc.where((d) => d.data.contains({ weigth: 1 }));
    // @ts-expect-error the wrong type at the member
    void AtDoc.where((d) => d.data.contains({ tags: [1] }));
    // @ts-expect-error has takes a key
    void AtDoc.where((d) => d.data.has(1));
    // @ts-expect-error not offered on a non-json column
    void AtDoc.where((d) => d.id.contains(1));
    // a codec leaf is its decoded type in the needle, never a partial of its members
    void AtDoc.where((d) => d.data.contains({ meta: { at: Temporal.Instant.from("2026-01-01T00:00:00Z") } }));
    // @ts-expect-error a codec leaf is not written as its text
    void AtDoc.where((d) => d.data.contains({ meta: { at: "2026-01-01T00:00:00Z" } }));
    // @ts-expect-error a codec leaf is not a partial of its members
    void AtDoc.where((d) => d.data.contains({ meta: { at: { epochNanoseconds: 1n } } }));
    // a codec from a struct is a leaf too: its decoded struct, whole
    void AtDoc.where((d) => d.data.contains({ meta: { nested: { upper: "Q" } } }));
    // @ts-expect-error a codec from a struct is not a partial of its decoded fields
    void AtDoc.where((d) => d.data.contains({ meta: { nested: {} } }));
  });
});
