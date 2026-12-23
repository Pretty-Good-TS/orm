import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { arrays, Arrays } from "../../src/plugins/arrays.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { translateDriverDates } from "../../src/plugins/translate-driver-dates.js";
import Adapter from "../../src/query/Adapter.js";
import ArrayOperators from "../../src/query/ArrayOperators.js";
import Derived from "../../src/query/Derived.js";
import Preload from "../../src/model/Preload.js";
import { stateOf } from "../../src/model/Relation.js";
import Evaluate from "../../src/query/Evaluate.js";
import Matcher from "../../src/query/Matcher.js";
import Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json, predicate } from "../helpers/ir.js";
import Statements from "../helpers/statements.js";

// Array columns without a database (array-columns.md): the text format, the
// codec, the refusals, the IR the ref methods emit, and how the operators'
// semantics reach the matcher. The semantics themselves are pinned against
// Postgres in tests/integration/arrays.test.ts.

describe("Postgres array text", () => {
  const { parse, format } = Column.Array;

  test("reads what Postgres writes", () => {
    expect(parse("{}")).toEqual([]);
    expect(parse("{a,b}")).toEqual(["a", "b"]);
    expect(parse("{NULL,null,Null}")).toEqual([null, null, null]);
    expect(parse('{"NULL","null",""}')).toEqual(["NULL", "null", ""]);
    expect(parse('{"a,b","{x}"," y ","\\"","\\\\"}')).toEqual(["a,b", "{x}", " y ", '"', "\\"]);
    expect(parse('{ a b , "c" }')).toEqual(["a b", "c"]);
    expect(parse(" { } ")).toEqual([]);
    // an escaped character is itself, so an escaped null is the text
    expect(parse("{\\NULL,a\\,b}")).toEqual(["NULL", "a,b"]);
  });

  test("refuses what is not a one-dimensional array counted from 1", () => {
    expect(() => parse("[0:1]={1,2}")).toThrow(/states its bounds/);
    expect(() => parse("{{1,2},{3,4}}")).toThrow(/nested/);
    for (const text of ["", "a", "{a", '{"a}', "{a,}", "{,a}", "{a}b", '{"a"b}', '{a"b"}', "{a\\"])
      expect(() => parse(text), text).toThrow(/malformed array text/);
  });

  test("writes text that reads back the same", () => {
    expect(format([])).toBe("{}");
    expect(format(["a", null, 1, true])).toBe('{"a",NULL,"1","true"}');
    const elements = ['"', "\\", ",", "{}", "", "NULL", " ", "\n", "é", null];
    expect(parse(format(elements))).toEqual(elements);
  });

  test("refuses an element that is an array or an object", () => {
    expect(() => format([["a", "b"], ["c"]])).toThrow(/element 0 is an array/);
    expect(() => format(["a", { b: 1 }])).toThrow(/element 1 is an object/);
  });
});

describe("the declaration", () => {
  test("an element that cannot be one is refused, naming the cure", () => {
    const declare = (element: unknown) => () => Column.Array(element as never);
    expect(declare(Column.Array(Column.String))).toThrow(/a nested array is not supported; declare Column.Json/);
    expect(declare(Column.Json(Schema.Json))).toThrow(/an array of json documents is not supported/);
    expect(declare(Schema.String)).toThrow(/declares no column kind/);
    expect(declare(Column.Literal(1, 2))).toThrow(/declares no column kind/);
  });

  test("an order over the whole array is refused", () => {
    expect(() => (Column.Array(Column.String) as any).pipe(Column.declarationOrder)).toThrow();
    expect(() => (Column.Array(Column.String) as any).pipe((Column.sortKey as any)((f: any) => f.a))).toThrow(
      /no order as a whole; order by an element, at\(i\), or by length\(\)/,
    );
  });

  test("introspection reports the kind and the element's own declarations", () => {
    class Doc extends Model.define("IntrospectedArrays", "docs", {
      methods: Column.Nullable(Column.Array(Column.Literal("card", "cash").pipe(Column.meta({ label: "how" })))),
    }).base() {}
    const [methods] = Model.columns(Doc);
    expect(methods).toMatchObject({
      kind: "array",
      nullable: true,
      element: { kind: "text", literals: ["card", "cash"], meta: { label: "how" } },
    });
  });
});

describe("the codec", () => {
  test("a parsed array and array text decode alike, element by element", () => {
    const cases: readonly (readonly [Column.Any, readonly unknown[], string])[] = [
      [Column.String, ["a", "NULL"], '{a,"NULL"}'],
      [Column.Int32, [1, -2], "{1,-2}"],
      [Column.Int64.bigint, ["9007199254740993"], "{9007199254740993}"],
      [Column.Float64, [0.5], "{0.5}"],
      [Column.Numeric(12, 2), ["1.50"], "{1.50}"],
      [Column.Boolean, [true, false], "{t,f}"],
      [Column.Instant, ["2026-01-01T00:00:00Z"], '{"2026-01-01 00:00:00+00"}'],
      [Column.PlainDate, ["2026-01-01"], "{2026-01-01}"],
      [Column.Nullable(Column.Int32), [1, null], "{1,NULL}"],
    ];
    for (const [element, parsed, text] of cases) {
      const column = Column.Array(element as never) as Column.Any;
      const decoded = Column.decode(column, parsed) as readonly unknown[];
      expect(Column.encode(column, Column.decode(column, text))).toEqual(Column.encode(column, decoded));
      expect(Object.isFrozen(decoded)).toBe(true);
    }
  });

  test("a failing element names its index, in both directions", () => {
    const methods = Column.Array(Column.Literal("card", "cash"));
    expect(() => Column.decode(methods, ["card", "cheque"])).toThrow(/1/);
    expect(() => Column.decode(methods, "{card,cheque}")).toThrow(/1/);
    expect(() => Column.decode(Column.Array(Column.Int32), "{1,x}")).toThrow(/1/);
    expect(() => Column.encode(methods, ["card", null])).toThrow(/1/);
    expect(() => Column.decode(methods, "[0:1]={card,cash}")).toThrow(/bounds/);
    expect(() => Column.decode(methods, "card")).toThrow(/does not start with/);
  });

  test("a numeric array the driver parsed into numbers is refused, naming the parser", () => {
    const amounts = Column.Array(Column.Numeric(12, 2));
    expect(() => Column.decode(amounts, [1.5])).toThrow(/1231/);
    expect(Column.decode(amounts, ["1.50", "2"])).toEqual(["1.50", "2"]);
  });
});

class Owner extends Model.define("RuntimeOwner", "owners", {
  id: Column.Int32.pipe(Column.primaryKey),
  tags: Column.Array(Column.String),
})
  .associations(
    (Base) =>
      class extends Base {
        docs = Association.hasMany(Doc, { inverse: (d) => d.owner });
      },
  )
  .base() {}
class Doc extends Model.define("RuntimeDoc", "docs", {
  id: Column.Int32.pipe(Column.primaryKey),
  ownerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
  tags: Column.Array(Column.String),
  scores: Column.Nullable(Column.Array(Column.Nullable(Column.Int32))),
  amounts: Column.Array(Column.Numeric(12, 2)),
})
  .associations(
    (Base) =>
      class extends Base {
        owner = Association.belongsTo(Owner);
      },
  )
  .scope({
    tagged: (q) => q.where((d) => d.tags.has("a")),
    starting: (q) => (prefix: string) => q.where((d) => d.tags.some((t) => t.like(`${prefix}%`))),
  })
  .base() {}

const seeds = () => ({
  owners: [
    { id: 1, tags: ["x"] },
    { id: 2, tags: [] },
    { id: 3, tags: ["x", "y"] },
  ],
  docs: [
    { id: 1, owner_id: 1, tags: ["a", "b"], scores: [1, null], amounts: ["1.00"] },
    { id: 2, owner_id: 1, tags: "{a}", scores: null, amounts: "{2.5}" },
    { id: 3, owner_id: 2, tags: [], scores: [], amounts: [] },
  ],
});
const fakeOf = (options: ConstructorParameters<typeof FakeAdapter>[1] = {}) =>
  new FakeAdapter(seeds(), { models: [Owner, Doc], ...options });

describe("the ref methods", () => {
  const conditionOf = async (build: (d: any) => any): Promise<unknown> => {
    const adapter = fakeOf();
    await Doc.on(adapter).where(build).all();
    return json(adapter.lastSelect().conditions)[0];
  };

  test("emit equality as a comparison and the containment tests as predicates", async () => {
    expect(await conditionOf((d) => d.tags.eq(["a", "b"]))).toEqual({
      operand: { column: "tags" },
      op: "eq",
      value: ["a", "b"],
    });
    expect(await conditionOf((d) => d.tags.has("a"))).toEqual(predicate("orm.array.has", "tags", { value: "a" }));
    for (const verb of ["contains", "containedBy", "overlaps"] as const)
      expect(await conditionOf((d) => d.tags[verb](["a"]))).toEqual(
        predicate(`orm.array.${verb}`, "tags", { list: ["a"] }),
      );
    expect(await conditionOf((d) => d.tags.length().gte(2))).toEqual({
      operand: { derived: { of: { column: "tags" }, name: "orm.array.length", args: {}, kind: "int32" } },
      op: "gte",
      value: 2,
    });
    expect(await conditionOf((d) => d.tags.at(-1).eq("a"))).toEqual({
      operand: { derived: { of: { column: "tags" }, name: "orm.array.at", args: { index: -1 }, kind: "text" } },
      op: "eq",
      value: "a",
    });
  });

  test("criteria read an array as one value", async () => {
    const adapter = fakeOf();
    expect((await Doc.on(adapter).where({ tags: ["a", "b"] }).all()).map((d) => d.id)).toEqual([1]);
    expect(json(adapter.lastSelect().conditions)).toEqual([
      { operand: { column: "tags" }, op: "eq", value: ["a", "b"] },
    ]);
  });

  test("refuse by name what the types refuse", () => {
    const where = (build: (d: any) => any) => () => Doc.where(build);
    expect(where((d) => d.scores.has(null))).toThrow(/has on "scores" of RuntimeDoc.*null element against nothing/);
    expect(where((d) => d.scores.contains([1, null]))).toThrow(/contains on "scores"/);
    expect(where((d) => d.tags.overlaps("a"))).toThrow(/overlaps on "tags" of RuntimeDoc takes an array/);
    expect(where((d) => d.tags.at(1.5))).toThrow(/takes a whole number/);
    expect(where((d) => d.tags.gt(["a"]))).toThrow(/a whole array has no order/);
    expect(where((d) => d.tags.like("a"))).toThrow(/a whole array has no order/);
    expect(() => Doc.order((d) => d.tags as any)).toThrow(/picks a whole array/);
    expect(() => (Doc as any).max((d: any) => d.tags)).toThrow(/picks a whole array/);
    expect(() => Column.Array.has({} as any, { value: "a" })).toThrow(/takes a reference to an array column/);
    expect(() => Column.Array.length("abc" as any)).toThrow(/takes a reference to an array column/);
  });
});

describe("derived arrays and element aggregates", () => {
  const where = (build: (d: any) => any) => () => Doc.where(build);
  const operandOf = async (pick: (d: any) => any) => {
    const adapter = fakeOf();
    await (Doc as any).on(adapter).select((d: any) => ({ v: pick(d) })).all();
    return json(adapter.lastSelect().projection!.entries[0]!.value);
  };

  test("append is concat of one element; each keeps the column's kinds", async () => {
    const of = { column: "scores" };
    const kinds = { kind: "array", element: "int32" };
    expect(await operandOf((d) => d.scores.append(3))).toEqual({
      derived: { of, name: "orm.array.concat", args: { list: [3] }, ...kinds },
    });
    expect(await operandOf((d) => d.scores.concat([3, null]))).toEqual({
      derived: { of, name: "orm.array.concat", args: { list: [3, null] }, ...kinds },
    });
    expect(await operandOf((d) => d.scores.remove(null))).toEqual({
      derived: { of, name: "orm.array.remove", args: { value: null }, ...kinds },
    });
    expect(await operandOf((d) => d.scores.sum())).toEqual({
      derived: { of, name: "orm.array.sum", args: {}, kind: "int64" },
    });
    expect(await operandOf((d) => d.scores.max())).toEqual({
      derived: { of, name: "orm.array.max", args: {}, kind: "int32" },
    });
  });

  test("refuse by name what the types refuse", () => {
    expect(where((d) => d.tags.append(null).has("a"))).toThrow(/append on "tags" of RuntimeDoc/);
    expect(where((d) => d.tags.remove(null).has("a"))).toThrow(/remove on "tags"/);
    expect(where((d) => d.tags.concat("a").has("a"))).toThrow(/concat on "tags".*takes an array/);
    expect(where((d) => d.scores.append(undefined).has(1))).toThrow(/append on "scores"/);
    expect(where((d) => d.tags.sum().gt(1))).toThrow(/text elements have no sum/);
    expect(where((d) => d.amounts.avg().gt(1))).toThrow(/numeric elements have no avg/);
  });

  test("the first or last text follows the adapter's collation, or the element column's own", () => {
    const picked = (adapter: FakeAdapter, tags: readonly string[], build: (d: any) => any) => {
      const condition = stateOf(Doc.where(build))!.conditions[0]!;
      const matcher = Matcher.forAdapter(adapter);
      expect(matcher.supports([condition])).toBe(true);
      return matcher.evaluate(condition, { tags }, "docs");
    };
    const tags = ["b", "A", "a", "B"];
    // code point with no comparison given, or "C"
    for (const plain of [fakeOf(), fakeOf({ matcher: { text: undefined } })]) {
      expect(picked(plain, tags, (d) => d.tags.min().eq("A"))).toBe(true);
      expect(picked(plain, tags, (d) => d.tags.max().eq("b"))).toBe(true);
    }
    const english = fakeOf({ collation: "en-US" });
    expect(picked(english, tags, (d) => d.tags.min().eq("a"))).toBe(true);
    expect(picked(english, tags, (d) => d.tags.max().eq("B"))).toBe(true);
    // the column's own wins, over the adapter's
    class Own extends Model.define("OwnCollationDoc", "own_docs", {
      id: Column.Int32,
      tags: Column.Array(Column.String.pipe(Column.collation("C"))),
    }).base() {}
    const own = stateOf(Own.where((d: any) => d.tags.min().eq("A")))!.conditions[0]!;
    expect(Matcher.forAdapter(english).evaluate(own, { tags }, "own_docs")).toBe(true);
    // and so does an element filter's comparison
    const some = stateOf(Own.where((d: any) => d.tags.some((t: any) => t.gt("a"))))!.conditions[0]!;
    const known = Matcher.create(english.matcher, {
      columns: () => ({ tags: Column.Array(Column.String.pipe(Column.collation("C"))) }),
    });
    expect(known.evaluate(some, { tags: ["B"] }, "own_docs")).toBe(false);
    expect(Matcher.forAdapter(english).evaluate(some, { tags: ["B"] }, "own_docs")).toBe(true);
    // the client-side plugins compute it too
    const condition = stateOf(Doc.where((d: any) => d.tags.max().eq("b")))!.conditions[0]!;
    const [largest] = Query.Condition.operands(condition) as [Query.StatementOperand];
    expect(() => Evaluate.assertEvaluable(english, largest, "a plugin")).not.toThrow();
  });
});

describe("pluck as an aggregate", () => {
  const plucked = async (pick: (o: any) => any) => {
    const adapter = fakeOf();
    await (Owner as any).on(adapter).select((o: any) => ({ v: pick(o) })).all();
    const { value } = adapter.lastSelect().projection!.entries[0]!;
    return json((value as any).scalar.select);
  };

  test("states its order in full, the value last; no placement where nothing is NULL", async () => {
    expect(await plucked((o) => o.docs.pluck((d: any) => d.id))).toEqual({
      agg: "pluck",
      operand: { column: "id" },
      kind: "array",
      element: "int32",
      order: [{ operand: { column: "id" }, direction: "asc" }],
    });
    const byCount = {
      derived: { of: { column: "scores" }, name: "orm.array.length", args: {}, kind: "int32" },
    };
    expect(
      await plucked((o) => o.docs.pluck((d: any) => d.id, { order: [[(d: any) => d.scores.length(), "desc"], [(d: any) => d.ownerId]] })),
    ).toMatchObject({
      order: [
        { operand: byCount, direction: "desc", nulls: "last" },
        { operand: { column: "owner_id" }, direction: "asc" },
        { operand: { column: "id" }, direction: "asc" },
      ],
    });
    const distinct = await plucked((o) =>
      o.docs.pluck((d: any) => d.id, { distinct: true, order: [(d: any) => d.id, "desc"] }),
    );
    expect(distinct).toMatchObject({ distinct: true, order: [{ operand: { column: "id" }, direction: "desc" }] });
    expect((distinct as any).order).toHaveLength(1);
  });

  test("refuses by name what the types refuse", () => {
    const pluck = (pick: any, options?: any) => () => (Owner as any).where((o: any) => o.docs.pluck(pick, options).has(1));
    expect(pluck((d: any) => d.tags)).toThrow(/pluck\(\.\.\.\).*picks a whole array/);
    expect(pluck((d: any) => d.owner.id)).toThrow(/association scalars cannot aggregate/);
    expect(pluck("id")).toThrow(/takes a column pick/);
    expect(pluck((d: any) => d.id, { distinct: true, order: [(d: any) => d.ownerId] })).toThrow(
      /distinct values can be ordered by the value itself only/,
    );
    expect(pluck((d: any) => d.id, { order: [(d: any) => d.owner.id] })).toThrow(/ordered by an association value/);
    expect(pluck((d: any) => d.id, { order: ["id"] })).toThrow(/takes what order\(\) takes/);
    // the options come last: after a filter, or alone
    const filtered = (...rest: any[]) => () =>
      (Owner as any).where((o: any) => o.docs.pluck((d: any) => d.id, ...rest).has(1));
    expect(filtered({ distinct: true }, (d: any) => d.id.eq(1))).toThrow(/takes a filter .* before its options/);
    expect(filtered((d: any) => d.id.eq(1), (d: any) => d.id.eq(1))).toThrow(/takes \{ order, distinct \}/);
    expect(filtered("id")).toThrow(/takes \{ order, distinct \}/);
    expect(pluck((d: any) => d.id, { order: "id" })).toThrow(/takes \{ order, distinct \}/);
    expect(pluck((d: any) => d.id, { order: [(d: any) => d.id, "asc", { nulls: "last; drop" }] })).toThrow(
      /`nulls` is "first" or "last"/,
    );
    expect(() => (Doc as any).pluck((d: any) => d.id, { distinct: true, order: [(d: any) => d.ownerId] })).toThrow(
      /ordered by the value itself only/,
    );
    const groups = (Doc as any).groupBy((d: any) => d.ownerId).aggregate((g: any) => ({ n: g.count() }));
    const having = (build: any) => () => groups.having(build);
    expect(having((g: any) => g.pluck((d: any) => d.id).some())).toThrow(/having takes a comparison/);
    expect(having((g: any) => g.pluck((d: any) => d.id).length())).toThrow(/having takes a comparison/);
    expect(having((g: any) => g.count().eq(g.count()))).toThrow(/compares with a value, not with a ref/);
    expect(() =>
      (Doc as any).groupBy((d: any) => d.ownerId).aggregate((g: any) => ({ n: g.pluck((d: any) => d.id).length() })),
    ).toThrow(/is not an aggregate ref/);
  });

  test("needs the arrayAggregates capability, in every position", async () => {
    const without = fakeOf({ capabilities: { arrayAggregates: false } });
    const refused = async (run: any) => await expect(run).rejects.toThrow(/arrayAggregates/);
    await refused(Owner.on(without).where((o) => o.docs.pluck((d) => d.id).has(1)).all());
    await refused(Owner.on(without).select((o) => ({ v: o.docs.pluck((d) => d.id).length() })).all());
    await refused(
      Owner.on(without).includes({ docs: Preload.aggregate(Doc, (p) => p.pluck((d) => d.id)) }).all(),
    );
    const groups = Doc.on(without).groupBy((d) => d.ownerId);
    await refused(groups.aggregate((g) => ({ v: g.pluck((d) => d.id) })).all());
    await refused(
      groups.aggregate((g) => ({ n: g.count() })).having((g) => g.pluck((d) => d.id).length().gt(1)).all(),
    );
    expect((await groups.aggregate((g) => ({ n: g.count() })).all()).get(1)).toEqual({ n: 2 });
  });

  test("lower-scalar-aggregates computes it, an owner with no row having an empty array", async () => {
    const lowered = fakeOf({ plugins: [lowerScalarAggregates()], capabilities: { scalarSubqueries: false } });
    const owners = async (build: (o: any) => any) =>
      (await (Owner as any).on(lowered).where(build).all()).map((o: any) => o.id);
    const ids = (o: any) => o.docs.pluck((d: any) => d.id);
    expect(await owners((o) => ids(o).eq([1, 2]))).toEqual([1]);
    expect(await owners((o) => ids(o).eq([]))).toEqual([3]);
    expect(await owners((o) => ids(o).has(3))).toEqual([2]);
    expect(await owners((o) => ids(o).length().lt(2))).toEqual([2, 3]);
    expect(await owners((o) => ids(o).some((id: any) => id.gt(2)))).toEqual([2]);
    await expect(
      (Owner as any).on(lowered).where((o: any) => ids(o).some((id: any) => id.eq(o.id))).all(),
    ).rejects.toThrow(/compared against an outer COLUMN/);
    const values = await (Owner as any).on(lowered).select((o: any) => ({ v: ids(o) })).all();
    expect(values.map((row: any) => row.v)).toEqual([[1, 2], [3], []]);
    const annotated = await (Owner as any).on(lowered).annotate((o: any) => ({ v: ids(o) })).all();
    expect(annotated.map((row: any) => row.v)).toEqual([[1, 2], [3], []]);
  });

  test("a preload demand of a derived value, or of a derived order, is refused", async () => {
    const demand = (pick: any, options?: any) =>
      Owner.on(fakeOf()).includes({ docs: (Preload as any).aggregate(Doc, (p: any) => p.pluck(pick, options)) }).all();
    await expect(demand((d: any) => d.tags.length())).rejects.toThrow(/a derived pick or a derived order cannot be served/);
    await expect(demand((d: any) => d.id, { order: [(d: any) => d.tags.length()] })).rejects.toThrow(
      /cannot be served/,
    );
  });
});

describe("the element filters", () => {
  const db = new FakeAdapter({ docs: [], owners: [] }, { models: [Doc, Owner] });
  const condition = async (build: (d: any) => any) => {
    await Doc.on(db).where(build).all();
    return json(db.lastSelect().conditions[0]);
  };

  test("are one arm, and none and every are its negations", async () => {
    const some = (conditions: readonly unknown[]) => ({
      element: { of: { column: "tags" }, kind: "text", conditions },
    });
    const isA = { operand: { column: "value" }, op: "eq", value: "a" };
    expect(await condition((d) => d.tags.some())).toEqual(some([]));
    expect(await condition((d) => d.tags.some((t: any) => t.eq("a")))).toEqual(some([isA]));
    expect(await condition((d) => d.tags.none((t: any) => t.eq("a")))).toEqual({ not: some([isA]) });
    expect(await condition((d) => d.tags.every((t: any) => t.eq("a")))).toEqual({ not: some([{ not: isA }]) });
  });

  test("refuse a filter that is not about the element, by name", () => {
    const where = (build: (d: any) => any) => () => Doc.on(db).where(build);
    // a condition on the row, which would otherwise read the element
    expect(where((d) => d.tags.some(() => d.id.eq(1)))).toThrow(/some on "tags".*compares the element it is given/s);
    expect(where((d) => d.tags.some(() => d.owner.some()))).toThrow(/compares the element it is given/);
    expect(where((d) => d.tags.some((t: any) => Model.or(t.eq("a"), d.tags.has("b"))))).toThrow(
      /compares the element it is given/,
    );
    expect(where((d) => d.tags.every())).toThrow(/every on "tags".*takes a filter/s);
    expect(where((d) => d.tags.some("a"))).toThrow(/takes a filter over one element/);
    // an element is no comparison value, in either direction
    expect(where((d) => d.tags.some((t: any) => d.id.eq(t)))).toThrow(/element cannot be a comparison value/);
    // one level: the row the array is on, and no further
    expect(() =>
      Owner.on(db).where((o: any) => o.docs.some((d: any) => d.tags.some((t: any) => t.eq(o.id)))),
    ).toThrow(/a column of the row its array is on/);
    expect(where((d) => d.tags.some((t: any) => t.eq(d.owner.id)))).toThrow(/a column of the row its array is on/);
  });

  test("need the arrayColumns capability", async () => {
    const without = new FakeAdapter({ docs: [] }, { models: [Doc] });
    (without.capabilities as { arrayColumns: boolean }).arrayColumns = false;
    await expect(Doc.on(without).where((d) => d.tags.some()).all()).rejects.toThrow(/arrayColumns/);
    await expect(Owner.on(without).where((o) => o.docs.some((d) => d.tags.none())).all()).rejects.toThrow(
      /arrayColumns/,
    );
  });

  test("a preload serves a scope that filters by elements from the loaded records", async () => {
    const rows = {
      owners: [{ id: 1, tags: [] }],
      docs: [
        { id: 1, owner_id: 1, tags: ["ab"], scores: null, amounts: [] },
        { id: 2, owner_id: 1, tags: [], scores: null, amounts: [] },
      ],
    };
    const served = new FakeAdapter(rows, { models: [Doc, Owner] });
    const owner = (await Owner.on(served).includes({ docs: {} }).first())!;
    const before = served.calls.length;
    expect((await owner.docs.starting("a")).map((d) => d.id)).toEqual([1]);
    expect(served.calls.length).toBe(before);
  });
});

describe("how the semantics reach the matcher", () => {
  test("every signature has one definition of its name and input, and the reverse", () => {
    const signatures = Object.values(ArrayOperators).filter(
      (value): value is Derived.Signature => typeof value === "object" && "input" in value,
    );
    const definitions = Object.values(Arrays).map((carrier) => carrier[Derived.ref]);
    expect(definitions.map(({ name, input }) => ({ name, input })).sort((a, b) => a.name.localeCompare(b.name))).toEqual(
      signatures.map(({ name, input }) => ({ name, input })).sort((a, b) => a.name.localeCompare(b.name)),
    );
    const bound = new KyselyAdapter({} as any, { dialect: "postgres" }).plugins.find((p) => p.name === "orm.arrays")!;
    expect(bound.derivations!.map((binding) => binding.definition)).toEqual(definitions);
  });

  test("the default stack carries the operators on Postgres only", () => {
    const names = (dialect: "postgres" | "mysql" | "sqlite") =>
      new KyselyAdapter({} as any, { dialect }).plugins.map((plugin) => plugin.name);
    expect(names("postgres")).toContain("orm.arrays");
    expect(names("mysql")).not.toContain("orm.arrays");
    expect(names("sqlite")).not.toContain("orm.arrays");
    const capable = (dialect: "postgres" | "sqlite") =>
      Adapter.effectiveCapabilities(new KyselyAdapter({} as any, { dialect })).arrayColumns;
    expect(capable("postgres")).toBe(true);
    expect(capable("sqlite")).toBeUndefined();
  });

  test("array text in a row is read through the column", async () => {
    const adapter = fakeOf();
    expect((await Doc.on(adapter).where((d) => d.tags.eq(["a"])).all()).map((d) => d.id)).toEqual([2]);
    expect((await Doc.on(adapter).where((d) => d.amounts.has("2.50")).all()).map((d) => d.id)).toEqual([2]);
  });

  test("numeric elements compare by value; a node from JSON takes the column from the matcher", () => {
    const row = { amounts: ["1.00"] };
    const node = predicate("orm.array.has", "amounts", { value: "1" }) as Query.Condition;
    const adapter = fakeOf();
    expect(Matcher.forAdapter(adapter).evaluate(node, row, "docs")).toBe(true);
  });

  test("a preload serves an array filter where the operators are mounted, and queries where they are not", async () => {
    const run = async (adapter: FakeAdapter) => {
      const owner = (await Owner.on(adapter).includes({ docs: {} }).find(1))!;
      const before = adapter.calls.length;
      const tagged = await owner.docs.tagged();
      return { ids: tagged.map((d) => d.id), queries: adapter.calls.length - before };
    };
    expect(await run(fakeOf())).toEqual({ ids: [1, 2], queries: 0 });
    // an adapter whose stack carries no array semantics: the matcher cannot
    // answer, so the filter is sent (the fake's own executor cannot run it)
    await expect(run(fakeOf({ plugins: () => [] }))).rejects.toThrow(/orm\.array\.has/);
  });

  test("an override in the matcher configuration wins", async () => {
    const adapter = fakeOf({
      matcher: { derivations: { "orm.array.has": () => true } },
    });
    expect((await Doc.on(adapter).where((d) => d.tags.has("nope")).all()).length).toBe(3);
  });
});

describe("toJSON", () => {
  test("an array column serializes its elements' wire forms, a bigint as a string", async () => {
    class Serial extends Model.define("ArraySerial", "serials", {
      id: Column.Int32,
      bigs: Column.Array(Column.Int64.bigint),
      days: Column.Nullable(Column.Array(Column.Nullable(Column.PlainDate))),
    }).base() {}
    const adapter = new FakeAdapter({ serials: [{ id: 1, bigs: "{9007199254740993}", days: "{2026-01-02,NULL}" }] });
    expect((await Serial.on(adapter).first())!.toJSON()).toEqual({
      id: 1,
      bigs: ["9007199254740993"],
      days: ["2026-01-02", null],
    });
  });
});

describe("the predicate condition form", () => {
  const evaluate = (condition: Query.Condition, row: Record<string, unknown>) =>
    Matcher.forAdapter({ plugins: [arrays()], matcher: undefined } as any).evaluate(condition, row);
  const has = predicate("orm.array.has", "tags", { value: "a" }) as Query.Condition;

  test("NULL is UNKNOWN: selected neither way", () => {
    expect(evaluate(has, { tags: ["a"] })).toBe(true);
    expect(evaluate({ not: has }, { tags: ["b"] })).toBe(true);
    expect(evaluate(has, { tags: null })).toBe(false);
    expect(evaluate({ not: has }, { tags: null })).toBe(false);
  });

  test("lower-scalar-aggregates splices one over an aggregate, and refuses it under not", async () => {
    // a boolean derivation over a per-record aggregate, as a filter
    const isEven = {
      [Derived.ref]: {
        name: "test.isEven",
        input: ["int64"],
        evaluate: (value: any) => Number(value) % 2 === 0,
      },
    } as Derived.Carrier<{}>;
    const scalar: Query.Scalar = {
      model: "RuntimeDoc",
      table: "docs",
      select: { agg: "count", kind: "int64" },
      conditions: [
        { operand: { column: "owner_id" }, op: "eq", outerColumn: "id", outerTable: "owners" },
      ],
    };
    const even: Query.Condition = {
      predicate: Derived.node(isEven[Derived.ref], {}, { scalar }, "int64", Column.Boolean, "test"),
    };
    const select = (condition: Query.Condition): Query.Select => ({
      type: "select",
      model: "RuntimeOwner",
      table: "owners",
      conditions: [condition],
      includes: [],
      order: [],
    });
    const adapter = fakeOf({
      plugins: [lowerScalarAggregates()],
      capabilities: { scalarSubqueries: false },
    });
    const run = (condition: Query.Condition) => Statements.select(adapter, select(condition));
    // two docs for owner 1, one for owner 2, none (0, even) for owner 3
    const rows = await run(even);
    expect(rows.map((row) => row.id)).toEqual([1, 3]);
    const sent = adapter.lastSelect().conditions;
    expect(JSON.stringify(sent)).not.toContain("scalar");
    await expect(run({ not: even })).rejects.toThrow(/under NOT/);
  });
});

describe("translate-driver-dates", () => {
  test("converts each Date of an array column, in rows, keys and annotations", async () => {
    class Visit extends Model.define("ArrayVisit", "visits", {
      id: Column.Int32,
      at: Column.Array(Column.Instant),
      on: Column.Nullable(Column.Array(Column.Nullable(Column.PlainDate))),
    }).base() {}
    const date = new Date("2026-01-15T00:00:00.000Z");
    const adapter = new FakeAdapter(
      { visits: [{ id: 1, at: [date], on: [date, null] }] },
      { plugins: [translateDriverDates({ models: [Visit], plainDate: "+00:00" })] },
    );
    const visit = (await Visit.on(adapter).first())!;
    expect(visit.at.map(String)).toEqual(["2026-01-15T00:00:00Z"]);
    expect(visit.on!.map(String)).toEqual(["2026-01-15", "null"]);
  });
});
