import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Preload from "../../src/model/Preload.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import {
  expectOddReferences,
  expectParseIsBuild,
  expectUnusualIds,
  oddRows,
  unusualIds,
} from "../helpers/odd-references.js";
import { Service, Slip, Stamp, singleColumnCases, singleColumnModels, singleColumnSeed, singleColumnTables } from "../helpers/single-column.js";
import { sqliteDialect } from "../helpers/SqliteDialect.js";

// The SQLite bindings of `orm.polymorphic.id`, run on SQLite: the same
// cases and the same answers as on Postgres and in memory.

const open = async (seed: { readonly [table: string]: readonly object[] }) => {
  const db = new Kysely<any>({ dialect: sqliteDialect() });
  for (const statement of [
    sql`create table areas (id integer primary key, name text not null)`,
    sql`create table services (id integer primary key, area_id integer, name text not null, price integer)`,
    sql`create table service_notes (id integer primary key, service_id integer not null)`,
    sql`create table rooms (id text primary key, name text not null)`,
    sql`create table ledgers (id integer primary key, name text not null)`,
    sql`create table guests (id text primary key, name text not null)`,
    sql`create table slips (id integer primary key, text_ref text, json_ref text)`,
    sql`create table stamps (id integer primary key, slip_id integer)`,
  ])
    await statement.execute(db);
  for (const table of singleColumnTables)
    for (const row of seed[table] ?? []) await db.insertInto(table).values(row).execute();
  return {
    db,
    adapter: new KyselyAdapter(db, { dialect: "sqlite", canonicalJson: true }),
    undeclared: new KyselyAdapter(db, { dialect: "sqlite" }),
  };
};

let seeded: Awaited<ReturnType<typeof open>>;
let odd: Awaited<ReturnType<typeof open>>;

beforeAll(async () => {
  seeded = await open(singleColumnSeed());
  odd = await open({ slips: oddRows });
});

afterAll(async () => {
  await seeded?.db.destroy();
  await odd?.db.destroy();
});

describe("is(Target) on the delimited and json layouts, on SQLite", () => {
  test.each(singleColumnCases)("$name", async ({ read, expected }) => {
    expect(await read(seeded.adapter)).toEqual(expected);
  });

  // `is` compares no json text, so it needs no `canonicalJson` declaration.
  test.each(singleColumnCases)("without canonicalJson: $name", async ({ read, expected }) => {
    expect(await read(seeded.undeclared)).toEqual(expected);
  });

  test("a scalar in every other position, without canonicalJson", async () => {
    const { undeclared } = seeded;
    const slips = Slip.on(undeclared).order((s) => s.id);
    const names = ["Massage", "Boxing", "Yoga", null, null, null, null, null, null, "Massage", null];
    const annotated = await slips.annotate((s) => ({ name: s.json.is(Service).name })).all();
    expect(annotated.map((slip) => slip.name)).toEqual(names);
    const stamps = await Stamp.on(undeclared)
      .where((s) => s.slip.some((l) => l.json.is(Service).some()))
      .includes({ slip: Preload.annotate(Slip, (s) => ({ name: s.json.is(Service).name })) })
      .all();
    expect(stamps.map((stamp) => [stamp.id, stamp.slip?.name])).toEqual([
      [1, "Massage"],
      [5, "Yoga"],
    ]);
    const matched = await slips.where((s) => s.json.is(Service).some((v) => v.id.eq(s.id))).pluck((s) => s.id);
    expect(matched).toEqual([1, 2, 3]);
  });

  test("references the ORM never writes", async () => {
    await expectOddReferences(odd.adapter, "text");
    await expectOddReferences(odd.undeclared, "text");
  });

  test("text that is not JSON names no target, and does not fail the statement", async () => {
    const broken = await open({ slips: [{ id: 1, text_ref: null, json_ref: "{not json" }] });
    const slips = Slip.on(broken.undeclared);
    expect(await slips.where((s) => s.json.is(Service).none()).pluck((s) => s.id)).toEqual([1]);
    expect(await slips.where((s) => s.json.is(Service).some()).pluck((s) => s.id)).toEqual([]);
    await broken.db.destroy();
  });

  test("a uuid id in uppercase, and a number past a double, as in memory", async () => {
    const seed = unusualIds();
    const { db, adapter, undeclared } = await open(seed);
    await expectUnusualIds(adapter);
    await expectUnusualIds(undeclared);
    await expectUnusualIds(new FakeAdapter(seed, { models: singleColumnModels }));
    await db.destroy();
  });

  test("the text parse gives an id exactly where the built reference is equal", async () => {
    // SQLite compares json by its text, so the json half holds for
    // canonical text only and is not asserted here.
    await expectParseIsBuild(odd.adapter, ["text"], "text");
  });
});
