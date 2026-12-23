import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { lowerProjection } from "../../src/plugins/lower-projection.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { agreeingIds } from "../helpers/parity.js";
import { pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";
import { sqliteDialect } from "../helpers/SqliteDialect.js";

// Temporal values are equal by value and not by spelling, as Postgres' `=`,
// GROUP BY and DISTINCT have them (driver-dates.md, "Equality is by value").
// Both executors read the same driver rows: an instant is the driver's text
// (`2026-01-01 00:00:00+00`), never the ISO text a condition value encodes to.

class Shift extends Model.define("EqualityShift", "equality_shifts", {
  id: Column.Int32.pipe(Column.primaryKey),
  at: Column.Instant,
  local: Column.PlainDateTime,
  clock: Column.PlainTime,
  took: Column.Nullable(Column.Duration),
  spans: Column.Array(Column.Duration),
}).base() {}

const instant = (text: string) => Temporal.Instant.from(text);
const span = (text: string) => Temporal.Duration.from(text);

let db: Kysely<any>;
let adapter: KyselyAdapter<any, "postgres">;
let fake: FakeAdapter;

beforeAll(async () => {
  db = new Kysely({ dialect: pgliteDialect(pgliteClient()) });
  adapter = new KyselyAdapter(db, { dialect: "postgres" });
  await sql`set intervalstyle = 'iso_8601'`.execute(db);
  await sql`create table equality_shifts (
    id integer primary key, at timestamptz not null, local timestamp not null,
    clock time not null, took interval, spans interval[] not null)`.execute(db);
  await sql`insert into equality_shifts values
    (1, '2026-01-01T00:00:00Z', '2026-01-01T09:00:00', '09:00', 'PT90M', '{P1M}'),
    (2, '2026-01-01T05:30:00+05:30', '2026-01-01T09:00:00', '09:00', 'PT1H30M', '{P30D}'),
    (3, '2026-01-01T00:00:00.5Z', '2026-01-01T09:00:00.5', '09:00:00.5', 'P1D', '{P1D}'),
    (4, '2026-01-02T00:00:00Z', '2026-01-02T09:00:00', '10:00', 'PT24H', '{PT24H}'),
    (5, '2026-01-02T00:00:00Z', '2026-01-02T09:00:00', '10:00', 'P1M', '{}'),
    (6, '2026-01-02T00:00:00Z', '2026-01-02T09:00:00', '10:00', 'P30D', '{}'),
    (7, '2026-01-02T00:00:00Z', '2026-01-02T09:00:00', '10:00', NULL, '{}')`.execute(db);
  const rows = (await db.selectFrom("equality_shifts").selectAll().execute()) as any[];
  fake = new FakeAdapter({ equality_shifts: rows }, { models: [Shift] });
}, 60000);

afterAll(async () => {
  await db?.destroy();
});

const idsOf = (build: (s: any) => any) => agreeingIds({ sql: adapter, fake }, Shift, build);

describe("filters", () => {
  test("an instant, a local date-time and a clock time match the driver's own text", async () => {
    expect(await idsOf((s) => s.at.eq(instant("2026-01-01T00:00:00Z")))).toEqual([1, 2]);
    expect(await idsOf((s) => s.at.neq(instant("2026-01-01T00:00:00Z")))).toEqual([3, 4, 5, 6, 7]);
    expect(await idsOf((s) => s.at.in([instant("2026-01-01T00:00:00.500Z")]))).toEqual([3]);
    expect(await idsOf((s) => s.local.eq(Temporal.PlainDateTime.from("2026-01-01T09:00")))).toEqual([1, 2]);
    expect(await idsOf((s) => s.clock.eq(Temporal.PlainTime.from("09:00")))).toEqual([1, 2]);
  });

  test("durations of one length are equal, however either is written", async () => {
    expect(await idsOf((s) => s.took.eq(span("PT90M")))).toEqual([1, 2]);
    expect(await idsOf((s) => s.took.eq(span("PT1H30M")))).toEqual([1, 2]);
    expect(await idsOf((s) => s.took.eq(span("PT24H")))).toEqual([3, 4]);
    expect(await idsOf((s) => s.took.eq(span("P30D")))).toEqual([5, 6]);
    // NULL is neither equal nor unequal
    expect(await idsOf((s) => s.took.neq(span("P30D")))).toEqual([1, 2, 3, 4]);
    expect(await idsOf((s) => s.took.in([span("PT5400S"), span("P1D")]))).toEqual([1, 2, 3, 4]);
  });
});

describe("groups and distinct rows", () => {
  const executors = () => [adapter, fake] as const;

  test("a group holds every spelling of its key, and is found by any of them", async () => {
    for (const on of executors()) {
      const groups = await Shift.on(on).groupBy((s) => s.took).aggregate((g) => ({ n: g.count() })).all();
      expect(groups.size).toBe(4);
      expect(groups.get(span("PT90M"))).toEqual({ n: 2 });
      expect(groups.get(span("P1D"))).toEqual({ n: 2 });
      expect(groups.get(span("PT24H"))).toEqual({ n: 2 });
      expect(groups.get(span("P1M"))).toEqual({ n: 2 });
      expect(groups.get(null)).toEqual({ n: 1 });
      expect(groups.has(span("P2D"))).toBe(false);
    }
  });

  test("the records of a group are bucketed by value too", async () => {
    for (const on of executors()) {
      const buckets = await Shift.on(on).groupBy((s) => s.took).all();
      expect([...buckets.get(span("P30D"))!].map((s) => s.id).sort()).toEqual([5, 6]);
    }
  });

  test("an array key groups by the values of its elements", async () => {
    for (const on of executors()) {
      const groups = await Shift.on(on).groupBy((s) => s.spans).aggregate((g) => ({ n: g.count() })).all();
      expect(groups.size).toBe(3);
      expect(groups.get([span("P30D")])).toEqual({ n: 2 });
      expect(groups.get([span("PT24H")])).toEqual({ n: 2 });
    }
  });

  test("a distinct projection keeps one row per value", async () => {
    // The last one fetches whole rows and removes the duplicates itself; it
    // knows a column's kind only from the matcher's `columns` setting.
    const lowered = Object.assign(
      new KyselyAdapter(db, { dialect: "postgres", plugins: [lowerProjection()] }),
      { matcher: { columns: () => ({ at: Column.Instant, took: Column.Duration, spans: Column.Array(Column.Duration) }) } },
    );
    for (const [name, on] of [["sql", adapter], ["memory", fake], ["lowered", lowered]] as const) {
      expect(await Shift.on(on).pluck((s) => s.took, { distinct: true }), name).toHaveLength(4);
      expect(await Shift.on(on).pluck((s) => s.at, { distinct: true })).toHaveLength(3);
      // whole arrays compare element by element, by value
      expect(await Shift.on(on).pluck((s) => s.spans, { distinct: true })).toHaveLength(3);
    }
  });
});

describe("a database that stores durations as text", () => {
  class Job extends Model.define("EqualityJob", "equality_jobs", {
    id: Column.Int32.pipe(Column.primaryKey),
    took: Column.Duration,
  }).base() {}

  test("keeps a group for each spelling, and loses none", async () => {
    const lite = new Kysely<any>({ dialect: sqliteDialect() });
    await sql`create table equality_jobs (id integer primary key, took text not null)`.execute(lite);
    await sql`insert into equality_jobs values (1, 'PT90M'), (2, 'PT90M'), (3, 'PT1H30M')`.execute(lite);
    const on = new KyselyAdapter(lite, { dialect: "sqlite" });
    const counts = await Job.on(on).groupBy((j) => j.took).aggregate((g) => ({ n: g.count() })).all();
    expect(counts.size).toBe(2);
    expect(counts.get(span("PT90M"))).toEqual({ n: 2 });
    expect(counts.get(span("PT1H30M"))).toEqual({ n: 1 });
    const buckets = await Job.on(on).groupBy((j) => j.took).all();
    expect(buckets.size).toBe(2);
    await lite.destroy();
  });

  test("refuses two groups that decode to one key, where one would be lost", async () => {
    class Tick extends Model.define("EqualityTick", "equality_ticks", {
      id: Column.Int32.pipe(Column.primaryKey),
      at: Column.Instant,
    }).base() {}
    const lite = new Kysely<any>({ dialect: sqliteDialect() });
    await sql`create table equality_ticks (id integer primary key, at text not null)`.execute(lite);
    await sql`insert into equality_ticks values (1, '2026-01-01T00:00:00Z'), (2, '2026-01-01 00:00:00+00')`.execute(lite);
    const on = new KyselyAdapter(lite, { dialect: "sqlite" });
    await expect(
      Tick.on(on).groupBy((t) => t.at).aggregate((g) => ({ n: g.count() })).all(),
    ).rejects.toThrow(/two groups for one key/);
    await lite.destroy();
  });
});
