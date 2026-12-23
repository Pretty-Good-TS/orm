import type { PGlite } from "@electric-sql/pglite";
import { PGlite as DefaultPGlite } from "@electric-sql/pglite";
import { Schema } from "effect";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import { arrays } from "../../src/plugins/arrays.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { forwardScopes } from "../../src/plugins/forward-scopes.js";
import { lowerCompositeComparisons } from "../../src/plugins/lower-composite-comparisons.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { lowerScopes } from "../../src/plugins/lower-scopes.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { pglite as preset, translateDriverDates } from "../../src/plugins/translate-driver-dates.js";
import type Adapter from "../../src/query/Adapter.js";
import type Query from "../../src/query/Query.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import Statements from "../helpers/statements.js";
import { capturingDialect, pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";

// Array columns against real Postgres (array-columns.md): every operator on
// both executors over the same driver rows, so the matcher's table is
// Postgres' by test and not by reading; then the binding round trips.

class Money {
  constructor(readonly cents: number) {}
}
const Cents = Column.Int32.pipe(
  Column.decodeTo(Schema.instanceOf(Money), {
    decode: (cents) => new Money(cents),
    encode: (money) => money.cents,
  }),
);

class Thing extends Model.define("ArrayThing", "array_things", {
  id: Column.Int32.pipe(Column.primaryKey),
  ownerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
  tags: Column.Array(Column.String).pipe(Column.defaultTo([])),
  opt: Column.Nullable(Column.Array(Column.Nullable(Column.String))),
  scores: Column.Array(Column.Nullable(Column.Int32)).pipe(Column.defaultTo([])),
  bigs: Column.Array(Column.Int64.number).pipe(Column.defaultTo([])),
  floats: Column.Array(Column.Float64).pipe(Column.defaultTo([])),
  amounts: Column.Array(Column.Numeric(12, 2)).pipe(Column.defaultTo([])),
  flags: Column.Array(Column.Boolean).pipe(Column.defaultTo([])),
  methods: Column.Array(Column.Literal("card", "cash", "credits")).pipe(Column.defaultTo([])),
  ranks: Column.Array(Column.Literal("low", "high", "top").pipe(Column.declarationOrder)).pipe(
    Column.defaultTo([]),
  ),
  instants: Column.Array(Column.Instant).pipe(Column.defaultTo([])),
  days: Column.Array(Column.PlainDate).pipe(Column.defaultTo([])),
  spans: Column.Array(Column.Duration).pipe(Column.defaultTo([])),
  prices: Column.Array(Cents).pipe(Column.defaultTo([])),
})
  .associations(
    (Base) =>
      class extends Base {
        owner = Association.belongsTo(Owner);
      },
  )
  .scope({
    carded: (q) => q.where((t) => t.methods.has("card")),
    tagged: (q) => (tags: readonly string[], count: number) =>
      q.where((t) => t.tags.overlaps(tags)).where((t) => t.tags.length().eq(count)),
  })
  .base() {}

class Owner extends Model.define("ArrayOwner", "array_owners", {
  id: Column.Int32.pipe(Column.primaryKey),
  tags: Column.Array(Column.String),
  data: Column.Json(Schema.Struct({ kinds: Schema.Array(Schema.String) })),
})
  .associations(
    (Base) =>
      class extends Base {
        things = Association.hasMany(Thing, { inverse: (t) => t.owner });
      },
  )
  .base() {}

class Item extends Model.define("ArrayItem", "array_items", {
  id: Column.Int32.pipe(Column.primaryKey),
  ownerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
})
  .associations(
    (Base) =>
      class extends Base {
        owner = Association.belongsTo(Owner);
      },
  )
  .base() {}

let client: PGlite;
let db: Kysely<any>;
let adapter: KyselyAdapter<any, "postgres">;
let fake: FakeAdapter;
const statements: string[] = [];

/** Element texts that array syntax gives a meaning. */
const odd = ['"', "\\", "a,b", "{}", "NULL", "", " a "];
const instant = (text: string) => Temporal.Instant.from(text);
const day = (text: string) => Temporal.PlainDate.from(text);
const span = (text: string) => Temporal.Duration.from(text);

const createTables = async (on: Kysely<any>) => {
  await sql`set intervalstyle = 'iso_8601'`.execute(on);
  await sql`create type pay_method as enum ('card', 'cash', 'credits')`.execute(on);
  await sql`create table array_owners (id integer primary key, tags text[] not null, data jsonb not null)`.execute(on);
  await sql`create table array_items (id integer primary key, owner_id integer not null)`.execute(on);
  await sql`create table array_things (
    id integer primary key,
    owner_id integer not null,
    tags text[] not null default '{}',
    opt text[],
    scores int4[] not null default '{}',
    bigs int8[] not null default '{}',
    floats float8[] not null default '{}',
    amounts numeric[] not null default '{}',
    flags bool[] not null default '{}',
    methods pay_method[] not null default '{}',
    ranks text[] not null default '{}',
    instants timestamptz[] not null default '{}',
    days date[] not null default '{}',
    spans interval[] not null default '{}',
    prices int4[] not null default '{}'
  )`.execute(on);
};

beforeAll(async () => {
  client = pgliteClient();
  db = new Kysely({ dialect: capturingDialect(pgliteDialect(client), statements) });
  adapter = new KyselyAdapter(db, { dialect: "postgres" });
  await createTables(db);
  await sql`insert into array_owners values
    (1, '{x,y}', '{"kinds":["p"]}'), (2, '{}', '{"kinds":[]}')`.execute(db);
  await sql`insert into array_items values (1, 1), (2, 2), (3, 1)`.execute(db);
  await sql`insert into array_things
    (id, owner_id, tags, opt, scores, bigs, floats, amounts, flags, methods, ranks, instants, days, spans, prices) values
    (1, 1, '{a,b}', '{a}', '{1,NULL,3}', '{1,9007199254740991}', '{0.5,2}', '{1.0,2.50}', '{t,f}', '{card,cash}', '{low}',
      '{2026-01-01T00:00:00Z}', '{2026-01-01,2026-02-01}', '{P1M,PT1H}', '{100,250}'),
    (2, 1, '{}', NULL, '{}', '{}', '{}', '{}', '{}', '{}', '{}', '{}', '{}', '{}', '{}'),
    (3, 2, '{a,a}', '{}', '{NULL}', '{1}', '{2}', '{1}', '{t}', '{credits}', '{top}',
      '{2026-01-01T05:30:00+05:30,2025-01-01T00:00:00Z}', '{2025-01-01}', '{P30D}', '{100}'),
    (4, 2, '{b,a}', '{b,NULL}', '{3,1}', '{2,1}', '{2,0.5}', '{2.5,1}', '{f}', '{cash,card}', '{high,low}',
      '{2025-01-01T00:00:00Z}', '{}', '{PT60M}', '{250}'),
    (5, 1, ${Column.Array.format(odd)}::text[], '{NULL,NULL}', '{1,1}', '{}', '{}', '{}', '{}', '{}', '{}', '{}', '{}', '{}', '{}')
  `.execute(db);
  // The driver's own rows: parsed arrays for the types PGlite knows, array
  // text for the enum and the temporal ones.
  const rows = async (table: string) => (await db.selectFrom(table).selectAll().execute()) as any[];
  fake = new FakeAdapter(
    { array_things: await rows("array_things"), array_owners: await rows("array_owners"), array_items: await rows("array_items") },
    { models: [Thing, Owner, Item] },
  );
}, 60000);

afterAll(async () => {
  await db?.destroy();
});

/** The ids a filter selects on Postgres; the same ids must come from the
 * matcher, and from both again once the conditions crossed JSON (no
 * definition riding them, so each executor resolves the operator by name). */
const idsOf = async (
  model: { on(adapter: any): any },
  build: (r: any) => any,
): Promise<number[]> => {
  const ids = (rows: readonly any[]) => rows.map((row) => row.id as number).sort((a, b) => a - b);
  const onSql = ids(await model.on(adapter).where(build).all());
  expect(ids(await model.on(fake).where(build).all())).toEqual(onSql);
  const query: Query.Select = json(fake.lastSelect());
  expect(ids(await adapter.select(query))).toEqual(onSql);
  expect(ids(await fake.select(query))).toEqual(onSql);
  return onSql;
};
const things = (build: (t: any) => any) => idsOf(Thing, build);

describe("the operators agree with the matcher", () => {
  test("eq, neq, in: order and count matter, null elements are equal, a NULL array is UNKNOWN", async () => {
    expect(await things((t) => t.tags.eq(["a", "b"]))).toEqual([1]);
    expect(await things((t) => t.tags.eq([]))).toEqual([2]);
    expect(await things((t) => t.tags.eq(["a"]))).toEqual([]);
    expect(await things((t) => t.tags.neq(["a", "a"]))).toEqual([1, 2, 4, 5]);
    expect(await things((t) => t.tags.in([["a", "b"], []]))).toEqual([1, 2]);
    expect(await things((t) => t.tags.in([]))).toEqual([]);
    expect(await things((t) => t.scores.eq([1, null, 3]))).toEqual([1]);
    expect(await things((t) => t.scores.eq([null]))).toEqual([3]);
    expect(await things((t) => t.opt.eq([null, null]))).toEqual([5]);
    expect(await things((t) => t.opt.neq(["a"]))).toEqual([3, 4, 5]);
    expect(await things((t) => Model.not(t.opt.eq(["a"])))).toEqual([3, 4, 5]);
    expect(await things((t) => t.opt.isNull())).toEqual([2]);
    expect(await things((t) => t.opt.isNotNull())).toEqual([1, 3, 4, 5]);
  });

  test("has: false over an empty array and for a null element, UNKNOWN over NULL", async () => {
    expect(await things((t) => t.tags.has("a"))).toEqual([1, 3, 4]);
    expect(await things((t) => Model.not(t.tags.has("a")))).toEqual([2, 5]);
    expect(await things((t) => t.opt.has("b"))).toEqual([4]);
    // 5 holds only nulls: not UNKNOWN, so the negation keeps it; 2 is NULL
    expect(await things((t) => Model.not(t.opt.has("b")))).toEqual([1, 3, 5]);
    expect(await things((t) => t.scores.has(1))).toEqual([1, 4, 5]);
    expect(await things((t) => Model.not(t.scores.has(1)))).toEqual([2, 3]);
  });

  test("contains: every needle, whatever the counts; any array contains []", async () => {
    expect(await things((t) => t.tags.contains(["a", "b"]))).toEqual([1, 4]);
    expect(await things((t) => t.tags.contains(["a", "a", "a"]))).toEqual([1, 3, 4]);
    expect(await things((t) => t.tags.contains([]))).toEqual([1, 2, 3, 4, 5]);
    expect(await things((t) => t.opt.contains([]))).toEqual([1, 3, 4, 5]);
    expect(await things((t) => Model.not(t.opt.contains(["a"])))).toEqual([3, 4, 5]);
  });

  test("containedBy: [] always, never an array with a null element", async () => {
    expect(await things((t) => t.tags.containedBy(["a", "c"]))).toEqual([2, 3]);
    expect(await things((t) => t.tags.containedBy([]))).toEqual([2]);
    expect(await things((t) => t.scores.containedBy([1, 3]))).toEqual([2, 4, 5]);
    expect(await things((t) => t.opt.containedBy(["a", "b"]))).toEqual([1, 3]);
    expect(await things((t) => Model.not(t.opt.containedBy(["a", "b"])))).toEqual([4, 5]);
  });

  test("overlaps: an element in common, null ones aside", async () => {
    expect(await things((t) => t.tags.overlaps(["b", "c"]))).toEqual([1, 4]);
    expect(await things((t) => t.tags.overlaps([]))).toEqual([]);
    expect(await things((t) => t.opt.overlaps(["b"]))).toEqual([4]);
    expect(await things((t) => Model.not(t.opt.overlaps(["b"])))).toEqual([1, 3, 5]);
  });

  test("length counts nulls, 0 for an empty array, NULL for a NULL one", async () => {
    expect(await things((t) => t.scores.length().eq(1))).toEqual([3]);
    expect(await things((t) => t.opt.length().gte(0))).toEqual([1, 3, 4, 5]);
    expect(await things((t) => t.opt.length().isNull())).toEqual([2]);
    expect(await things((t) => t.tags.length().eq(0))).toEqual([2]);
  });

  test("at: zero-based, from the end when negative, NULL out of range and for a null element", async () => {
    expect(await things((t) => t.tags.at(0).eq("a"))).toEqual([1, 3]);
    expect(await things((t) => t.tags.at(-1).eq("a"))).toEqual([3, 4]);
    expect(await things((t) => t.tags.at(1).isNull())).toEqual([2]);
    expect(await things((t) => t.tags.at(-2).isNull())).toEqual([2]);
    expect(await things((t) => t.tags.at(-3).isNull())).toEqual([1, 2, 3, 4]);
    expect(await things((t) => t.scores.at(1).isNull())).toEqual([1, 2, 3]);
    expect(await things((t) => t.scores.at(-1).gt(1))).toEqual([1]);
    expect(await things((t) => t.opt.at(0).isNull())).toEqual([2, 3, 5]);
  });

  test("elements compare by their kind's value", async () => {
    // numeric and float by number, whatever the scale the text shows
    expect(await things((t) => t.amounts.has("1.00"))).toEqual([1, 3, 4]);
    expect(await things((t) => t.amounts.eq(["1", "2.5"]))).toEqual([1]);
    expect(await things((t) => t.amounts.containedBy(["1.000", "2.5"]))).toEqual([1, 2, 3, 4, 5]);
    expect(await things((t) => t.floats.contains([2]))).toEqual([1, 3, 4]);
    expect(await things((t) => t.bigs.has(9007199254740991))).toEqual([1]);
    // temporal values by instant and by calendar day, whatever the text
    expect(await things((t) => t.instants.has(instant("2026-01-01T00:00:00Z")))).toEqual([1, 3]);
    expect(await things((t) => t.instants.eq([instant("2025-01-01T00:00:00Z")]))).toEqual([4]);
    expect(await things((t) => t.days.overlaps([day("2025-01-01"), day("2026-02-01")]))).toEqual([1, 3]);
    // durations by magnitude: a month is 30 days, an hour 60 minutes
    expect(await things((t) => t.spans.has(span("P30D")))).toEqual([1, 3]);
    expect(await things((t) => t.spans.has(span("PT1H")))).toEqual([1, 4]);
    expect(await things((t) => t.flags.has(false))).toEqual([1, 4]);
    // an enum element, which the driver hands back as array text
    expect(await things((t) => t.methods.has("card"))).toEqual([1, 4]);
    expect(await things((t) => t.methods.eq(["cash", "card"]))).toEqual([4]);
    expect(await things((t) => t.methods.in([["credits"], []]))).toEqual([2, 3, 5]);
    // a custom column's element, by its stored value
    expect(await things((t) => t.prices.has(new Money(250)))).toEqual([1, 4]);
    expect(await things((t) => t.ranks.at(0).gt("low"))).toEqual([3, 4]);
    expect(await things((t) => t.prices.at(0).eq(new Money(100)))).toEqual([1, 3]);
    expect(await things((t) => t.days.at(0).lt(day("2026-01-01")))).toEqual([3]);
  });

  test("an element read by index compares by its kind's value too", async () => {
    expect(await things((t) => t.amounts.at(0).eq("1.000"))).toEqual([1, 3]);
    expect(await things((t) => t.amounts.at(0).in(["1", "2.50"]))).toEqual([1, 3, 4]);
    expect(await things((t) => t.amounts.at(0).neq("1.000"))).toEqual([4]);
    expect(await things((t) => t.instants.at(0).eq(instant("2025-01-01T00:00:00Z")))).toEqual([4]);
    expect(await things((t) => t.instants.at(0).in([instant("2025-01-01T00:00:00Z")]))).toEqual([4]);
    expect(await things((t) => t.days.at(0).eq(day("2025-01-01")))).toEqual([3]);
  });

  test("an index no array reaches is NULL, not an overflow", async () => {
    for (const index of [2 ** 31 - 1, 2 ** 40, -(2 ** 31), -(2 ** 40)])
      expect(await things((t) => t.tags.at(index).isNull())).toEqual([1, 2, 3, 4, 5]);
  });

  test("text that array syntax gives a meaning is matched as itself", async () => {
    for (const element of odd)
      expect(await things((t) => t.tags.has(element))).toEqual([5]);
    expect(await things((t) => t.tags.at(4).eq("NULL"))).toEqual([5]);
    expect(await things((t) => t.tags.eq(odd))).toEqual([5]);
  });

  test("through a singular association, inside the scalar", async () => {
    expect(await idsOf(Item, (i) => i.owner.tags.has("x"))).toEqual([1, 3]);
    expect(await idsOf(Item, (i) => Model.not(i.owner.tags.has("x")))).toEqual([2]);
    expect(await idsOf(Item, (i) => i.owner.tags.eq([]))).toEqual([2]);
    expect(await idsOf(Item, (i) => i.owner.tags.length().gt(1))).toEqual([1, 3]);
    expect(await idsOf(Item, (i) => i.owner.tags.at(-1).eq("y"))).toEqual([1, 3]);
    // json's two predicates reach through the path the same way
    expect(await idsOf(Item, (i) => i.owner.data.contains({ kinds: ["p"] }))).toEqual([1, 3]);
    expect(await idsOf(Item, (i) => Model.not(i.owner.data.has("nope")))).toEqual([1, 2, 3]);
  });

  test("in an existence filter, compared with the outer row's array", async () => {
    expect(await idsOf(Owner, (o) => o.things.some((t: any) => t.tags.has("b")))).toEqual([1, 2]);
    expect(await idsOf(Owner, (o) => o.things.some((t: any) => t.tags.eq(o.tags)))).toEqual([]);
    expect(await idsOf(Owner, (o) => o.things.max((t: any) => t.tags.length()).gte(3))).toEqual([1]);
  });
});

describe("the other positions agree", () => {
  const both = async <T>(run: (on: any) => PromiseLike<T>): Promise<T> => {
    const onSql = await run(adapter);
    expect(await run(fake)).toEqual(onSql);
    return onSql;
  };

  test("order by length and by an element, which sorts by the element's order", async () => {
    const ids = (rows: readonly { id: number }[]) => rows.map((row) => row.id);
    expect(
      await both(async (on) =>
        ids(await Thing.on(on).order((t) => t.scores.length(), "desc").order((t) => t.id).all()),
      ),
    ).toEqual([1, 4, 5, 3, 2]);
    // the literals' declared order, NULLs last
    expect(
      await both(async (on) =>
        ids(await Thing.on(on).order((t) => t.ranks.at(0), "desc", { nulls: "last" }).order((t) => t.id).all()),
      ),
    ).toEqual([3, 4, 1, 2, 5]);
  });

  test("projection, distinct, group keys, aggregates and annotations", async () => {
    expect(
      await both((on) =>
        Thing.on(on)
          .order((t) => t.id)
          .select((t) => ({
            n: t.opt.length(),
            last: t.tags.at(-1),
            a: Column.Array.has(t.tags, { value: "a" }),
            within: Column.Array.containedBy(t.opt, { list: ["a"] }),
          }))
          .all(),
      ),
    ).toEqual([
      { n: 1, last: "b", a: true, within: true },
      { n: null, last: null, a: false, within: null },
      { n: 0, last: "a", a: true, within: true },
      { n: 2, last: "a", a: true, within: false },
      { n: 2, last: " a ", a: false, within: false },
    ]);
    const flags = await both(async (on) =>
      (await Thing.on(on).select((t) => ({ flags: t.flags })).distinct().all()).map((row) => row.flags.join()).sort(),
    );
    expect(flags).toEqual(["", "false", "true", "true,false"]);
    // the order names the selected expression, which SELECT DISTINCT requires
    expect(
      await both((on) =>
        Thing.on(on)
          .where((t) => t.id.lt(5))
          .order((t) => t.tags.at(0), "asc", { nulls: "last" })
          .select((t) => ({ first: t.tags.at(0) }))
          .distinct()
          .all(),
      ),
    ).toEqual([{ first: "a" }, { first: "b" }, { first: null }]);
    const byLength = await both(async (on) => [
      ...(await Thing.on(on).groupBy((t) => t.tags.length()).aggregate((g) => ({ n: g.count() })).all()),
    ].sort((a, b) => Number(a[0]) - Number(b[0])));
    expect(byLength).toEqual([[0, { n: 1 }], [2, { n: 3 }], [7, { n: 1 }]]);
    const byArray = await Thing.on(adapter).groupBy((t) => t.methods).aggregate((g) => ({ n: g.count() })).all();
    expect(byArray.get([])).toEqual({ n: 2 });
    expect(byArray.get(["card", "cash"])).toEqual({ n: 1 });
    const inMemory = await Thing.on(fake).groupBy((t) => t.methods).aggregate((g) => ({ n: g.count() })).all();
    expect(inMemory.get([])).toEqual({ n: 2 });
    expect(inMemory.size).toBe(byArray.size);
    expect(await both((on) => Thing.on(on).max((t) => t.tags.length()))).toBe(7);
    expect(await both((on) => Thing.on(on).min((t) => t.days.at(0)).then(String))).toBe("2025-01-01");
  });

  test("having over an aggregate of length, and of an element", async () => {
    const longest = (on: any, atLeast: number) =>
      Thing.on(on)
        .groupBy((t) => t.ownerId)
        .aggregate((g) => ({ longest: g.max((t) => t.tags.length()), total: g.sum((t) => t.tags.length()) }))
        .having((g) => g.max((t) => t.tags.length()).gte(atLeast))
        .all()
        .then((groups) => [...groups]);
    expect(await both((on) => longest(on, 3))).toEqual([[1, { longest: 7, total: 9 }]]);
    expect(await both((on) => longest(on, 8))).toEqual([]);
    // owner 1's arrays start with 1, nothing and 1, owner 2's with NULL and 3
    expect(
      await both((on) =>
        Thing.on(on)
          .groupBy((t) => t.ownerId)
          .aggregate((g) => ({ n: g.count() }))
          .having((g) => g.min((t) => t.scores.at(0)).gt(1))
          .all()
          .then((groups) => [...groups]),
      ),
    ).toEqual([[2, { n: 2 }]]);
    // length as the group key
    expect(
      await both((on) =>
        Thing.on(on)
          .groupBy((t) => t.tags.length())
          .aggregate((g) => ({ n: g.count() }))
          .having((g) => g.count().gte(2))
          .all()
          .then((groups) => [...groups]),
      ),
    ).toEqual([[2, { n: 3 }]]);
  });

  test("a preload serves an array filter from loaded records, as the database answers it", async () => {
    const owner = (await Owner.on(adapter).includes({ things: {} }).find(1))!;
    statements.length = 0;
    const served = owner.things.carded();
    expect(statements).toEqual([]);
    const queried = await Thing.on(adapter).where({ ownerId: 1 }).where((t) => t.methods.has("card")).all();
    expect(served.map((t) => t.id)).toEqual(queried.map((t) => t.id));
  });
});

describe("the SQL", () => {
  const sqlOf = async (run: () => PromiseLike<unknown>): Promise<string> => {
    statements.length = 0;
    await run();
    return statements.join("\n");
  };

  test("a filter is the bare operator, which a GIN index serves", async () => {
    expect(await sqlOf(() => Thing.on(adapter).where((t) => t.tags.has("a")).all())).toContain(
      `where ("tags" @> $1)`,
    );
    expect(await sqlOf(() => Thing.on(adapter).where((t) => t.tags.overlaps(["a"])).all())).toContain(
      `where ("tags" && $1)`,
    );
    await db.transaction().execute(async (trx) => {
      await sql`create index on array_things using gin (tags)`.execute(trx);
      await sql`set local enable_seqscan = off`.execute(trx);
      const inside = adapter.filter(Thing.where((t) => t.tags.has("a")));
      const plan = await trx.selectFrom("array_things").selectAll().where(inside).explain();
      expect(JSON.stringify(plan)).toContain("Bitmap Index Scan");
    });
  });

  test("a comparison with a boolean column keeps its own form", async () => {
    class Flagged extends Model.define("Flagged", "flagged", { id: Column.Int32, on: Column.Boolean }).base() {}
    await sql`create table flagged (id integer, "on" boolean)`.execute(db);
    expect(await sqlOf(() => Flagged.on(adapter).where((f) => f.on.eq(true)).all())).toContain(`where "on" = $1`);
  });

  test("composed filters qualify the array column under a join and an alias", async () => {
    const joined = await db
      .selectFrom("array_things")
      .innerJoin("array_owners", "array_owners.id", "array_things.owner_id")
      .where(adapter.filter(Thing.where((t) => t.tags.has("b"))))
      .where(adapter.filter(Owner.where((o) => o.tags.length().eq(2))))
      .select("array_things.id")
      .execute();
    expect(joined).toEqual([{ id: 1 }]);
    const aliased = await db
      .selectFrom("array_things as t")
      .where(adapter.filter(Thing.where((t) => t.tags.at(0).eq("b")), "t"))
      .select("t.id")
      .execute();
    expect(aliased).toEqual([{ id: 4 }]);
  });
});

describe("writes", () => {
  const values = {
    ownerId: 1,
    tags: ['"', "\\", "a,b", "{", "}", "", "NULL", "null", " a ", "\n"],
    opt: ["a", null],
    scores: [1, null],
    bigs: [9007199254740991],
    floats: [0.1, 1e21],
    amounts: ["12345678.90"],
    flags: [true, false],
    methods: ["credits", "card"],
    instants: [instant("2026-01-02T03:04:05.123456Z")],
    days: [day("2026-01-02")],
    spans: [span("P1M2DT3H")],
    prices: [new Money(5)],
  } as const;
  const plain = (record: Model.RecordType<Thing>) => {
    const { id: _id, ...rest } = record.toJSON();
    return rest;
  };

  test("every element type round-trips through insert, reload and update", async () => {
    const created = await Thing.on(adapter).create({ id: 100, ...values });
    const reloaded = (await Thing.on(adapter).find(100))!;
    expect(plain(reloaded)).toEqual(plain(created));
    expect(reloaded.tags).toEqual(values.tags);
    expect(reloaded.scores).toEqual([1, null]);
    expect(reloaded.instants[0]!.equals(values.instants[0])).toBe(true);
    expect(reloaded.prices).toEqual([new Money(5)]);
    expect(Object.isFrozen(reloaded.tags)).toBe(true);
    const updated = await reloaded.update({ tags: ["z"], opt: null, methods: [], days: [day("2027-01-01")] });
    expect(updated.tags).toEqual(["z"]);
    expect(updated.opt).toBeNull();
    await Thing.on(adapter).where({ id: 100 }).updateAll({ scores: [7], methods: ["cash"] });
    const bulk = (await Thing.on(adapter).find(100))!;
    expect(bulk.scores).toEqual([7]);
    expect(bulk.methods).toEqual(["cash"]);
    expect(bulk.days.map(String)).toEqual(["2027-01-01"]);
    // the column's database default
    const bare = await Thing.on(adapter).create({ id: 101, ownerId: 1 });
    expect(bare.tags).toEqual([]);
    expect(await Thing.on(adapter).where({ tags: ["z"] }).ids()).toEqual([100]);
    await Thing.on(adapter).where((t) => t.id.gte(100)).deleteAll();
  });

  test("upsert and findOrCreateBy bind arrays, and equality criteria fill a create", async () => {
    await Thing.on(adapter).upsert({ id: 110, ownerId: 1, tags: ["one"] });
    await Thing.on(adapter).upsert({ id: 110, ownerId: 1, tags: ["two"] });
    expect((await Thing.on(adapter).find(110))!.tags).toEqual(["two"]);
    const filled = await Thing.on(adapter).where({ tags: ["seed"] }).create({ id: 111, ownerId: 1 });
    expect(filled.tags).toEqual(["seed"]);
    await Thing.on(adapter).where((t) => t.id.gte(110)).deleteAll();
  });

  test("a null element in a column that has none is a validation failure naming the index", async () => {
    await expect(
      Thing.on(adapter).create({ id: 120, ownerId: 1, tags: ["a", null as any] }),
    ).rejects.toMatchObject({ _tag: "ValidationFailed" });
  });
});

describe("drivers and plugins", () => {
  test("translate-driver-dates converts an array of driver Dates element by element", async () => {
    const plainClient = new DefaultPGlite();
    const plain = new Kysely<any>({ dialect: pgliteDialect(plainClient) });
    try {
      await createTables(plain);
      await sql`insert into array_things (id, owner_id, instants, days) values
        (1, 1, '{2026-01-15T08:30:00Z,2025-01-01T00:00:00Z}', '{2026-01-15}')`.execute(plain);
      const raw = await plain.selectFrom("array_things").select(["instants"]).executeTakeFirstOrThrow();
      expect(raw.instants[0]).toBeInstanceOf(Date);
      const on = new KyselyAdapter(plain, {
        dialect: "postgres",
        plugins: [translateDriverDates({ models: [Thing], ...preset })],
      });
      const thing = (await Thing.on(on).first())!;
      expect(thing.instants.map(String)).toEqual(["2026-01-15T08:30:00Z", "2025-01-01T00:00:00Z"]);
      expect(thing.days.map(String)).toEqual(["2026-01-15"]);
      const grouped = await Thing.on(on).groupBy((t) => t.days).aggregate((g) => ({ n: g.count() })).all();
      expect(grouped.get([day("2026-01-15")])).toEqual({ n: 1 });
    } finally {
      await plain.destroy();
    }
  }, 60000);

  test("the client-side plugins read arrays as the database does", async () => {
    const lowered = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: [lowerScalarAggregates(), lowerProjection()],
    });
    const longest = (on: any) =>
      Owner.on(on).where((o) => o.things.max((t) => t.tags.length()).gte(3)).ids();
    expect(await longest(lowered)).toEqual(await longest(adapter));
    const projected = (on: any) =>
      Thing.on(on).order((t) => t.id).select((t) => ({ last: t.methods.at(-1), has: Column.Array.has(t.methods, { value: "card" }), one: Column.Array.has(t.amounts, { value: "1.00" }) })).all();
    expect(await projected(lowered)).toEqual(await projected(adapter));
  });

  describe("a plugin that rewrites statements carries array operands and values", () => {
    const ids = (rows: readonly { id: number }[]) => rows.map((row) => row.id).sort((a, b) => a - b);
    const withPlugins = (...plugins: Adapter.Plugin[]) =>
      // the collation is stated, so the adapter sends no statement to read it
      new KyselyAdapter(db, { dialect: "postgres", collation: "C", plugins: plugins as never });
    /** The rows and the SQL of one run. */
    const run = async <T>(query: (on: any) => PromiseLike<T>, on: unknown) => {
      statements.length = 0;
      const result = await query(on);
      return { result, sql: statements.join("\n") };
    };
    /** The same rows with the plugin as without it, from SQL that differs. */
    const rewritten = async <T>(query: (on: any) => PromiseLike<T>, on: unknown) => {
      const plain = await run(query, adapter);
      const lowered = await run(query, on);
      expect(lowered.result).toEqual(plain.result);
      expect(lowered.sql).not.toBe(plain.sql);
      return { rows: plain.result, plain: plain.sql, sql: lowered.sql };
    };

    test("lower-composite-comparisons: derived components, beside predicates and whole arrays", async () => {
      const on = withPlugins(lowerCompositeComparisons());
      const ordered = await rewritten(
        async (on) =>
          ids(
            await Thing.on(on)
              .where((t) => Condition.composite(t.tags.length(), t.id).gt([2, 1]))
              .where((t) => t.tags.overlaps(["a", "a,b"]))
              .all(),
          ),
        on,
      );
      expect(ordered.rows).toEqual([3, 4, 5]);
      const equal = await rewritten(
        async (on) =>
          ids(
            await Thing.on(on)
              .where((t) => Condition.composite(t.tags.at(0), t.methods.at(-1)).in([["a", "cash"], ["b", "card"]]))
              .where((t) => t.methods.in([["card", "cash"], ["credits"]]))
              .all(),
          ),
        on,
      );
      expect(equal.rows).toEqual([1]);
    });

    test("lower-uncorrelated-subqueries: predicates and values inside and beside the subquery", async () => {
      const { rows, sql: sent } = await rewritten(
        async (on) =>
          ids(
            await Owner.on(on)
              .where((o) => o.things.some((t) => Model.and(t.tags.has("a"), t.methods.eq(["cash", "card"]))))
              .where((o) => Model.not(o.tags.contains(["x"])))
              .order((o) => o.tags.length())
              .all(),
          ),
        withPlugins(lowerUncorrelatedSubqueries()),
      );
      expect(rows).toEqual([2]);
      expect(sent.split("\n")).toHaveLength(2);
    });

    test("lower-includes: a scoped child and its array columns, as an in-memory tree loads them", async () => {
      const load = async (on: any) =>
        (await Owner.on(on).includes({ things: Thing.scopes.tagged(["a"], 2) }).order((o: any) => o.id).all()).map((o: any) => ({
          tags: o.tags,
          things: o.things
            .tagged(["a"], 2)
            .map((t: any) => [t.id, t.tags, t.methods, t.instants.map(String)])
            .sort((a: any, b: any) => a[0] - b[0]),
        }));
      const { result, sql: sent } = await run(load, adapter);
      expect(result).toEqual(await load(fake));
      expect(result.map((o) => o.things.map((t: any) => t[0]))).toEqual([[1], [3, 4]]);
      expect(sent.split("\n")).toHaveLength(2);
      expect(sent).toContain(`"tags" && $`);
    });

    const scoped = async (on: any) => ids(await Thing.on(on).carded().tagged(["b", "z"], 2).all());

    test("flatten-scopes: a scope's predicates and its array argument", async () => {
      const captured: Query.Condition[][] = [];
      const recorder: Adapter.Plugin = {
        name: "recorder",
        execute: (request: any, next: any) => {
          captured.push(request.query.conditions);
          return next(request);
        },
      };
      const on = withPlugins(flattenScopes(), recorder);
      expect(await scoped(on)).toEqual([1, 4]);
      expect(await scoped(adapter)).toEqual([1, 4]);
      // `carded` is one condition and is unwrapped; `tagged` keeps its two
      expect(json(captured[0]!)[0]).toHaveProperty("predicate");
      expect(json(captured[0]!)[1]).toHaveProperty("and");
    });

    test("forward-scopes and lower-scopes: the array argument and bare predicates cross JSON", async () => {
      const sent: any[] = [];
      const backend = withPlugins(lowerScopes({ models: [Thing, Owner] }));
      const client = {
        select: (query: Query.Select) => {
          sent.push(json(query));
          return Statements.select(backend, json(query));
        },
        classifyError: (error: unknown) => backend.classifyError(error),
        capabilities: { correlatedSubqueries: true, scalarSubqueries: true, arrayColumns: true },
        plugins: [forwardScopes(), arrays()],
      };
      expect(await scoped(client)).toEqual([1, 4]);
      expect(sent[0].conditions).toEqual([
        { scope: { name: "carded", args: [] }, model: "ArrayThing" },
        { scope: { name: "tagged", args: [["b", "z"], 2] }, model: "ArrayThing" },
      ]);
      // beside a scope, and inside an existence filter
      const mixed = async (on: any) =>
        ids(
          await Owner.on(on)
            .where((o) => o.things.some(Thing.scopes.carded))
            .where((o) => o.tags.containedBy(["x", "y"]))
            .where((o) => o.tags.neq([]))
            .all(),
        );
      expect(await mixed(client)).toEqual([1]);
      expect(await mixed(adapter)).toEqual([1]);
    });
  });

  test("without orm.arrays: reads, writes and equality work, each operator is refused by name", async () => {
    const bare = new KyselyAdapter(db, {
      dialect: "postgres",
      plugins: (defaults) => defaults.filter((plugin) => plugin.name !== "orm.arrays"),
    });
    expect((await Thing.on(bare).where((t) => t.tags.eq(["a", "b"])).all()).map((t) => t.id)).toEqual([1]);
    await expect(Thing.on(bare).where((t) => t.tags.has("a")).all()).rejects.toThrow(/orm\.array\.has/);
    await expect(Thing.on(bare).order((t) => t.tags.length()).all()).rejects.toThrow(/orm\.array\.length/);
  });

  test("MySQL and SQLite refuse an array value and every operator by name", async () => {
    for (const dialect of ["mysql", "sqlite"] as const) {
      const other = new KyselyAdapter(db, { dialect });
      await expect(Thing.on(other).where((t) => t.tags.eq(["a"])).all()).rejects.toThrow(
        new RegExp(`${dialect}.*an array value cannot be bound`),
      );
      await expect(Thing.on(other).where({ id: 1 }).updateAll({ tags: ["a"] })).rejects.toThrow(
        /an array value cannot be bound/,
      );
      await expect(Thing.on(other).where((t) => t.tags.has("a")).all()).rejects.toThrow(/orm\.array\.has/);
    }
  });
});
