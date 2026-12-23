import { describe, expectTypeOf, test } from "vitest";
import { Schema } from "effect";
import type { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import type { ColumnsMatch } from "../../src/model/Naming.js";
import type { DeclaredColumns } from "../../src/model/Relation.js";

// Array columns (array-columns.md) under the main program's registration,
// the kysely adapter on Postgres. The program without arrays is
// tests/registry/arrays-sqlite.

class Money {
  constructor(readonly cents: number) {}
}
const Cents = Column.Int32.pipe(
  Column.decodeTo(Schema.instanceOf(Money), {
    decode: (cents) => new Money(cents),
    encode: (money) => money.cents,
  }),
);

class Template extends Model.define("ArrayTemplate", "templates", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  name: Column.String,
  methods: Column.Array(Column.Literal("card", "cash", "credits")),
  tags: Column.Array(Column.String).pipe(Column.defaultTo([])),
  scores: Column.Array(Column.Nullable(Column.Int32)),
  small: Column.Array(Column.Int16),
  aliases: Column.Nullable(Column.Array(Column.String)),
  prices: Column.Array(Cents),
  days: Column.Array(Column.PlainDate),
  bigs: Column.Array(Column.Int64.bigint),
}).base() {}

class Booking extends Model.define("ArrayBooking", "bookings", {
  id: Column.Int32.pipe(Column.primaryKey),
  templateId: Column.Int32.pipe(Column.foreignKey(() => Template)),
  tags: Column.Array(Column.String),
})
  .associations(
    (Base) =>
      class extends Base {
        template = Association.belongsTo(Template);
      },
  )
  .base() {}

type Method = "card" | "cash" | "credits";

describe("the decoded value", () => {
  test("a readonly array of the element's plain type, nullable where it is declared", async () => {
    const template = (await Template.first())!;
    expectTypeOf<Column.Untagged<typeof template.methods>>().toEqualTypeOf<readonly Method[]>();
    expectTypeOf<Column.Untagged<typeof template.scores>>().toEqualTypeOf<readonly (number | null)[]>();
    expectTypeOf<Column.Untagged<typeof template.aliases>>().toEqualTypeOf<readonly string[] | null>();
    expectTypeOf<Column.Untagged<typeof template.prices>>().toEqualTypeOf<readonly Money[]>();
    expectTypeOf(template.methods[0]!).toEqualTypeOf<Method>();
    const plain: readonly string[] = template.tags;
    void plain;
    // @ts-expect-error a loaded array is frozen, and its type is readonly
    template.tags.push("x");
  });

  test("the declaration refuses an element that cannot be one", () => {
    // @ts-expect-error a nested array
    Column.Array(Column.Array(Column.String));
    // @ts-expect-error a json element
    Column.Array(Column.Json(Schema.Json));
    // @ts-expect-error an element with no kind
    Column.Array(Schema.String);
    // @ts-expect-error an integer literal union declares no kind
    Column.Array(Column.Literal(1, 2));
  });
});

describe("the operators", () => {
  test("needles are the element's type, never null", () => {
    Template.where((t) => t.methods.has("card"));
    Template.where((t) => t.methods.contains(["card", "cash"]));
    Template.where((t) => t.methods.containedBy(["card", "cash"]));
    Template.where((t) => t.methods.overlaps(["card", "credits"]));
    Template.where((t) => t.prices.has(new Money(5)));
    Template.where((t) => t.aliases.has("x"));
    Template.where((t) => t.aliases.isNull());
    // @ts-expect-error not in the union
    Template.where((t) => t.methods.has("cheque"));
    // @ts-expect-error not in the union
    Template.where((t) => t.methods.overlaps(["card", "cheque"]));
    // @ts-expect-error a null needle matches nothing
    Template.where((t) => t.scores.has(null));
    // @ts-expect-error a null needle matches nothing
    Template.where((t) => t.scores.contains([1, null]));
    // @ts-expect-error a custom element's needle is its decoded value
    Template.where((t) => t.prices.has(5));
    // @ts-expect-error not an array column
    Template.where((t) => t.name.overlaps(["a"]));
    // @ts-expect-error the array is not nullable
    Template.where((t) => t.tags.isNull());
  });

  test("whole-array equality, against a value or an array of the same element kind", () => {
    Template.where((t) => t.tags.eq(["a", "b"]));
    Template.where((t) => t.tags.neq([]));
    Template.where((t) => t.tags.in([["a"], ["b"]]));
    Template.where((t) => t.scores.eq([1, null]));
    Template.where((t) => t.tags.eq(t.aliases));
    // @ts-expect-error the elements differ
    Template.where((t) => t.tags.eq([1]));
    // @ts-expect-error Postgres has no int2[] = int4[]
    Template.where((t) => t.small.eq(t.scores));
    // @ts-expect-error an array against a scalar
    Template.where((t) => t.tags.eq(t.name));
  });

  test("a whole array has no order", () => {
    // @ts-expect-error order
    Template.order((t) => t.tags);
    // @ts-expect-error comparison
    Template.where((t) => t.tags.gt(["a"]));
    // @ts-expect-error like
    Template.where((t) => t.tags.like("a"));
    // @ts-expect-error max needs an order
    void Template.max((t) => t.tags);
    // @ts-expect-error sum needs a number
    void Template.sum((t) => t.scores);
  });

  test("an element filter has the element's operators, and compares with the row's columns", () => {
    Template.where((t) => t.tags.some());
    Template.where((t) => t.aliases.none());
    Template.where((t) => t.tags.some((tag) => tag.like("a%")));
    Template.where((t) => t.tags.some((tag) => tag.eq(t.name)));
    Template.where((t) => t.methods.every((method) => method.in(["card", "cash"])));
    Template.where((t) => t.scores.none((score) => score.isNull()));
    Template.where((t) => t.scores.every((score) => Model.or(score.gte(50), score.isNull())));
    Template.where((t) => t.prices.some((price) => price.eq(new Money(5))));
    Booking.where((b) => b.template.tags.some((tag) => tag.like("a%")));
    // @ts-expect-error every asks about a filter
    Template.where((t) => t.tags.every());
    // @ts-expect-error the element is not nullable
    Template.where((t) => t.tags.some((tag) => tag.isNull()));
    // @ts-expect-error like is for text
    Template.where((t) => t.scores.some((score) => score.like("a")));
    // @ts-expect-error not in the union
    Template.where((t) => t.methods.some((method) => method.eq("cheque")));
    // @ts-expect-error the column is not of the element's type
    Template.where((t) => t.scores.some((score) => score.eq(t.name)));
    // @ts-expect-error an element is not a comparison value
    Template.where((t) => t.tags.some((tag) => t.name.eq(tag)));
    // @ts-expect-error the filter returns a condition
    Template.where((t) => t.tags.some((tag) => tag));
  });

  test("length is NULL only for a NULL array; at always may be", async () => {
    const [row] = await Template.select((t) => ({
      length: t.tags.length(),
      aliases: t.aliases.length(),
      first: t.methods.at(0),
      day: t.days.at(-1),
      price: t.prices.at(0),
      tagged: Column.Array.has(t.tags, { value: "urgent" }),
      aliased: Column.Array.overlaps(t.aliases, { list: ["a"] }),
      tags: t.tags,
    })).all();
    expectTypeOf(row!.length).toEqualTypeOf<number>();
    expectTypeOf(row!.aliases).toEqualTypeOf<number | null>();
    expectTypeOf(row!.first).toEqualTypeOf<Method | null>();
    expectTypeOf(row!.day).toEqualTypeOf<Temporal.PlainDate | null>();
    expectTypeOf(row!.price).toEqualTypeOf<Money | null>();
    expectTypeOf(row!.tagged).toEqualTypeOf<boolean>();
    expectTypeOf(row!.aliased).toEqualTypeOf<boolean | null>();
    expectTypeOf(row!.tags).toEqualTypeOf<readonly string[]>();
  });

  test("length and at compare, sort and aggregate as their own kinds", () => {
    Template.where((t) => t.tags.length().gte(2));
    Template.where((t) => t.methods.at(0).eq("card"));
    Template.where((t) => t.days.at(0).lt(Temporal.PlainDate.from("2026-01-01")));
    Template.order((t) => t.tags.length(), "desc");
    Template.order((t) => t.tags.at(0), "asc", { nulls: "last" });
    void Template.max((t) => t.tags.length());
    // @ts-expect-error not in the union
    Template.where((t) => t.methods.at(0).eq("cheque"));
    // @ts-expect-error a length is a number
    Template.where((t) => t.tags.length().eq("2"));
  });

  test("append, concat and remove give an array of the same elements", async () => {
    const [row] = await Template.select((t) => ({
      appended: t.aliases.append("a"),
      removed: t.aliases.remove("a"),
      own: t.tags.remove("a"),
      methods: t.methods.concat(["card"]),
      scores: t.scores.remove(null),
    })).all();
    // a NULL array counts as empty for append, and stays NULL for remove
    expectTypeOf(row!.appended).toEqualTypeOf<readonly string[]>();
    expectTypeOf(row!.removed).toEqualTypeOf<readonly string[] | null>();
    expectTypeOf(row!.own).toEqualTypeOf<readonly string[]>();
    expectTypeOf(row!.methods).toEqualTypeOf<readonly Method[]>();
    expectTypeOf(row!.scores).toEqualTypeOf<readonly (number | null)[]>();
    Template.where((t) => t.tags.append("a").remove("b").length().gt(1));
    Template.where((t) => t.tags.append("a").some((tag) => tag.eq(t.name)));
    // @ts-expect-error not in the union
    Template.where((t) => t.methods.append("cheque").has("card"));
    // @ts-expect-error the element is not nullable
    Template.where((t) => t.tags.append(null).has("a"));
    // @ts-expect-error nor has the array a null to remove
    Template.where((t) => t.tags.remove(null).has("a"));
    // @ts-expect-error a derived array has no order either
    Template.order((t) => t.tags.append("a"));
    const [through] = await Booking.select((b) => ({ all: b.template.tags.append("a") })).all();
    // no template row
    expectTypeOf(through!.all).toEqualTypeOf<readonly string[] | null>();
  });

  test("min and max are elements; sum and avg are numbers of numbers", async () => {
    const [row] = await Template.select((t) => ({
      first: t.days.min(),
      last: t.tags.max(),
      big: t.bigs.max(),
      sum: t.scores.sum(),
      avg: t.small.avg(),
    })).all();
    expectTypeOf(row!.first).toEqualTypeOf<Temporal.PlainDate | null>();
    expectTypeOf(row!.last).toEqualTypeOf<string | null>();
    expectTypeOf(row!.big).toEqualTypeOf<bigint | null>();
    expectTypeOf(row!.sum).toEqualTypeOf<number | null>();
    expectTypeOf(row!.avg).toEqualTypeOf<number | null>();
    Template.order((t) => t.scores.sum(), "desc", { nulls: "last" });
    void Template.max((t) => t.scores.max());
    // @ts-expect-error text has no sum
    Template.where((t) => t.tags.sum().gt(1));
    // @ts-expect-error nor has a date
    Template.where((t) => t.days.avg().gt(1));
  });

  test("the functions take an array ref and its element", () => {
    Template.select((t) => ({ n: Column.Array.length(t.tags), x: Column.Array.at(t.tags, { index: 0 }) }));
    // @ts-expect-error not in the union
    Template.select((t) => ({ x: Column.Array.has(t.methods, { value: "cheque" }) }));
    // @ts-expect-error not an array column
    Template.select((t) => ({ x: Column.Array.has(t.name, { value: "a" }) }));
  });

  test("the same operators through a singular association", () => {
    Booking.where((b) => b.template.methods.has("card"));
    Booking.where((b) => b.template.tags.length().gt(1));
    Booking.where((b) => b.template.tags.eq(["a"]));
    Booking.order((b) => b.template.tags.at(0));
    // @ts-expect-error not in the union
    Booking.where((b) => b.template.methods.has("cheque"));
    // @ts-expect-error order
    Booking.order((b) => b.template.tags);
  });
});

describe("criteria", () => {
  test("an array is one value, not a list of them", () => {
    Template.where({ tags: ["a", "b"] });
    Template.where({ aliases: null });
    // @ts-expect-error a list of arrays is the ref's `in`
    Template.where({ tags: [["a"], ["b"]] });
    // @ts-expect-error not in the union
    Template.where({ methods: ["cheque"] });
  });

  test("an array of a literal union narrows to the value; any other array does not", async () => {
    const cards = (await Template.where({ methods: ["card"] }).first())!;
    const narrowed: readonly ["card"] = cards.methods;
    void narrowed;
    expectTypeOf(cards.methods[0]).toEqualTypeOf<"card">();
    const both = (await Template.where({ methods: ["card", "cash"] }).first())!;
    expectTypeOf(both.methods[1]).toEqualTypeOf<"cash">();
    const tagged = (await Template.where({ tags: ["a"] }).first())!;
    expectTypeOf<Column.Untagged<typeof tagged.tags>>().toEqualTypeOf<readonly string[]>();
    const found = (await Template.findBy({ methods: ["card"] }))!;
    expectTypeOf(found.methods[0]).toEqualTypeOf<"card">();
    // a value whose length the type does not know
    const some: Method[] = ["card"];
    const wide = (await Template.where({ methods: some }).first())!;
    const methods: readonly Method[] = wide.methods;
    void methods;
  });
});

describe("writes and serialization", () => {
  test("a payload takes a plain array", () => {
    const required = {
      name: "n",
      methods: ["card"],
      scores: [1, null],
      small: [],
      prices: [new Money(1)],
      days: [],
      bigs: [1n],
      aliases: null,
    } as const;
    void Template.create(required);
    void Template.create({ ...required, tags: ["a"] });
    // @ts-expect-error the element is not nullable
    void Template.create({ ...required, tags: [null] });
    // @ts-expect-error not in the union
    void Template.create({ ...required, methods: ["cheque"] });
    void Template.where({ id: 1 }).updateAll({ tags: [] });
  });

  test("an array serializes as an array of its elements' serialized forms", async () => {
    const json = (await Template.first())!.toJSON();
    expectTypeOf(json.methods).toEqualTypeOf<readonly Method[]>();
    expectTypeOf(json.scores).toEqualTypeOf<readonly (number | null)[]>();
    expectTypeOf(json.aliases).toEqualTypeOf<readonly string[] | null>();
    expectTypeOf(json.prices).toEqualTypeOf<readonly number[]>();
    expectTypeOf(json.days).toEqualTypeOf<readonly string[]>();
    expectTypeOf(json.bigs).toEqualTypeOf<readonly string[]>();
  });
});

describe("the kysely schema", () => {
  class Row extends Model.define("ArrayRow", "rows", {
    tags: Column.Array(Column.String),
    scores: Column.Nullable(Column.Array(Column.Nullable(Column.Int32))),
    bigs: Column.Array(Column.Int64.bigint),
  }).base() {}
  type Fits<Table> = unknown extends ColumnsMatch<DeclaredColumns<Row>, Table> ? true : false;

  test("an array column fits an array its element fits, or text", () => {
    expectTypeOf<Fits<{ tags: string[]; scores: number[] | null; bigs: string[] }>>().toEqualTypeOf<true>();
    expectTypeOf<
      Fits<{ tags: readonly string[]; scores: (number | null)[] | null; bigs: bigint[] }>
    >().toEqualTypeOf<true>();
    expectTypeOf<Fits<{ tags: string; scores: string | null; bigs: string }>>().toEqualTypeOf<true>();
    expectTypeOf<Fits<{ tags: number[]; scores: number[] | null; bigs: string[] }>>().toEqualTypeOf<false>();
    expectTypeOf<Fits<{ tags: number; scores: number[] | null; bigs: string[] }>>().toEqualTypeOf<false>();
    expectTypeOf<Fits<{ tags: string[]; scores: number[]; bigs: string[] }>>().toEqualTypeOf<false>();
  });

  test("KyselyAdapter.Table writes one, and the written table fits", () => {
    expectTypeOf<KyselyAdapter.Table<typeof Row>>().toEqualTypeOf<{
      tags: string[];
      scores: (number | null)[] | null;
      bigs: (number | bigint | string)[];
    }>();
    expectTypeOf<KyselyAdapter.Table<typeof Row, { int64: string }>["bigs"]>().toEqualTypeOf<string[]>();
    expectTypeOf<KyselyAdapter.Table<typeof Row, { array: string }>["tags"]>().toEqualTypeOf<string>();
    expectTypeOf<Fits<KyselyAdapter.Table<typeof Row>>>().toEqualTypeOf<true>();
  });
});

describe("a trait's array column", () => {
  class Tagged extends Model.trait({ tags: Column.Array(Column.Int32) }).base() {}

  test("only the same element satisfies it", () => {
    void Model.define("TaggedSame", "a", { id: Column.Int32, tags: Column.Array(Column.Int32) })
      .with(Tagged)
      .base();
    void Model.define("TaggedInt16", "a", { id: Column.Int32, tags: Column.Array(Column.Int16) })
      .with(Tagged)
      // @ts-expect-error an array of another integer kind
      .base();
    void Model.define("TaggedNullable", "a", { id: Column.Int32, tags: Column.Array(Column.Nullable(Column.Int32)) })
      .with(Tagged)
      // @ts-expect-error null elements the trait does not expect
      .base();
  });
});
