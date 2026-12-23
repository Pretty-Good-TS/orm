import type { PGlite } from "@electric-sql/pglite";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import type Adapter from "../../src/query/Adapter.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";

// A model named with a Rails class name (`Booking::BookableTemplate`, the
// name Rails stores in its type columns) as a target of the two-column
// polymorphic layout. The delimited layout refuses this name under ":"
// (polymorphic-layouts.test.ts); the two-column layout stores the name
// whole in the type column and must accept it everywhere. Each read runs
// against PGlite and the FakeAdapter, and the two must agree.

class Template extends Model.define("Booking::BookableTemplate", "bookable_templates", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        taggings = Association.hasMany(Tagging, { inverse: (t) => t.taggable });
      },
  )
  .base() {}

class Studio extends Model.define("Studio", "studios", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  name: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        taggings = Association.hasMany(Tagging, { inverse: (t) => t.taggable });
      },
  )
  .base() {}

class Tagging extends Model.define("Tagging", "taggings", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  ...Column.PolymorphicRef.columns({ taggableType: "type", taggableId: "id" }, () => [Template, Studio]),
  label: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        taggable = Association.belongsTo.polymorphic([Template, Studio]);
      },
  )
  .base() {}

const seed = () => ({
  bookable_templates: [
    { id: 1, name: "Yoga" },
    { id: 2, name: "Pilates" },
  ],
  studios: [{ id: 1, name: "Downtown" }],
  taggings: [
    { id: 1, taggable_type: "Booking::BookableTemplate", taggable_id: 1, label: "calm" },
    { id: 2, taggable_type: "Studio", taggable_id: 1, label: "central" },
    { id: 3, taggable_type: "Booking::BookableTemplate", taggable_id: 1, label: "morning" },
  ],
});

let client: PGlite;
let db: Kysely<any>;
let sqlAdapter: KyselyAdapter<any, "postgres">;
let fake: FakeAdapter;

beforeAll(async () => {
  client = pgliteClient();
  db = new Kysely({ dialect: pgliteDialect(client) });
  sqlAdapter = new KyselyAdapter(db, { dialect: "postgres" });
  await sql`create table bookable_templates (id serial primary key, name text not null)`.execute(db);
  await sql`create table studios (id serial primary key, name text not null)`.execute(db);
  await sql`create table taggings (
    id serial primary key,
    taggable_type text not null,
    taggable_id integer not null,
    label text not null
  )`.execute(db);
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(async () => {
  for (const table of ["taggings", "studios", "bookable_templates"]) await db.deleteFrom(table).execute();
  for (const [table, rows] of Object.entries(seed()))
    for (const row of rows) await db.insertInto(table).values(row).execute();
  await sql`select setval('taggings_id_seq', 3)`.execute(db);
  fake = new FakeAdapter(seed(), { models: [Template, Studio, Tagging] });
});

const both = async <T>(read: (adapter: Adapter) => PromiseLike<T>): Promise<T> => {
  const viaSql = await read(sqlAdapter);
  const viaFake = await read(fake);
  expect(viaFake).toEqual(viaSql);
  return viaSql;
};

const describeTarget = (target: unknown): string =>
  Model.is(target, Template) ? `template ${target.name}` : Model.is(target, Studio) ? `studio ${target.name}` : "none";

describe("a model named Booking::BookableTemplate in the two-column polymorphic layout", () => {
  test("the model defines and reflects under its Rails class name", () => {
    expect(Template.modelName).toBe("Booking::BookableTemplate");
    expect(Model.columns(Tagging).map((column) => column.column)).toEqual([
      "id",
      "taggable_type",
      "taggable_id",
      "label",
    ]);
  });

  test("the belongsTo side resolves through includes and lazy loads", async () => {
    const included = await both((a) =>
      Tagging.on(a)
        .order((t) => t.id)
        .includes({ taggable: {} })
        .all()
        .then((list) => list.map((t) => describeTarget(t.taggable))),
    );
    expect(included).toEqual(["template Yoga", "studio Downtown", "template Yoga"]);
    const lazy = await both(async (a) => describeTarget(await (await Tagging.on(a).find(1))!.taggable));
    expect(lazy).toBe("template Yoga");
  });

  test("the has side matches on the stored name: includes, existence filters, aggregates", async () => {
    const templates = await both((a) =>
      Template.on(a)
        .order((t) => t.id)
        .includes({ taggings: {} })
        .all()
        .then((list) => list.map((t) => [t.name, t.taggings.map((g) => g.label).sort()])),
    );
    expect(templates).toEqual([
      ["Yoga", ["calm", "morning"]],
      ["Pilates", []],
    ]);
    expect(await both((a) => Template.on(a).where((t) => t.taggings.some()).pluck((t) => t.name))).toEqual(["Yoga"]);
    expect(
      await both((a) =>
        Template.on(a)
          .order((t) => t.id)
          .select((t) => ({ name: t.name, n: t.taggings.count() }))
          .all(),
      ),
    ).toEqual([
      { name: "Yoga", n: 2 },
      { name: "Pilates", n: 0 },
    ]);
    expect(
      await both((a) => Tagging.on(a).where((t) => t.taggableType.eq("Booking::BookableTemplate")).count()),
    ).toBe(2);
  });

  test("a write through the member stores the name whole", async () => {
    for (const adapter of [sqlAdapter, fake] as Adapter[]) {
      const pilates = (await Template.on(adapter).find(2))!;
      const created = await Tagging.on(adapter).create({ label: "strong", taggable: pilates });
      expect(created.taggableType).toBe("Booking::BookableTemplate");
      await pilates.taggings.create({ label: "core" });
    }
    const rows = await db
      .selectFrom("taggings")
      .select(["taggable_type", "taggable_id", "label"])
      .where("id", ">", 3)
      .orderBy("id")
      .execute();
    expect(rows).toEqual([
      { taggable_type: "Booking::BookableTemplate", taggable_id: 2, label: "strong" },
      { taggable_type: "Booking::BookableTemplate", taggable_id: 2, label: "core" },
    ]);
    expect(
      fake.tables["taggings"]!.filter((row) => (row["id"] as number) > 3).map((row) => [row["taggable_type"], row["label"]]),
    ).toEqual([
      ["Booking::BookableTemplate", "strong"],
      ["Booking::BookableTemplate", "core"],
    ]);
  });
});
