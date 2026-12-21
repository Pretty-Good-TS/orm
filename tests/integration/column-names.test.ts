import type { PGlite } from "@electric-sql/pglite";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import type Adapter from "../../src/query/Adapter.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";

// Per-column name override (`Column.name`): a property whose stored column
// the snake_case rule cannot produce (`addressLine1` → `address_line1`, the
// table has `address_line_1`). Every statement kind runs against real
// Postgres (PGlite) and against the FakeAdapter, whose matcher evaluates the
// same IR in memory over rows keyed by the stored names, and the two must
// agree.

class Company extends Model.define("NamedCompany", "named_companies", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  displayName: Column.String.pipe(Column.name("company_title")),
})
  .associations(
    (Base) =>
      class extends Base {
        branches = Association.hasMany(Branch, { inverse: (b) => b.company });
        memos = Association.hasMany(Memo, { inverse: (m) => m.holder });
        stickers = Association.hasMany(Sticker, { inverse: (s) => s.subject });
      },
  )
  .base() {}

class Branch extends Model.define("NamedBranch", "named_branches", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  companyId: Column.Int32.pipe(Column.foreignKey(() => Company), Column.name("owner_company_id")),
  addressLine1: Column.String.pipe(Column.name("address_line_1")),
  addressLine2: Column.Nullable(Column.String).pipe(Column.name("address_line_2")),
  seats: Column.Int32.pipe(Column.name("seat_count")),
})
  .associations(
    (Base) =>
      class extends Base {
        company = Association.belongsTo(Company, { foreignKey: () => this.companyId });
        memos = Association.hasMany(Memo, { inverse: (m) => m.holder });
      },
  )
  .base() {}

// the two-column polymorphic layout, both columns renamed
class Memo extends Model.define("NamedMemo", "named_memos", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  holderType: Column.Nullable(Column.PolymorphicRef.discriminator(() => [Company, Branch])).pipe(
    Column.name("holder_kind"),
  ),
  holderId: Column.Nullable(Column.Int32.pipe(Column.foreignKey(() => [Company, Branch]))).pipe(
    Column.name("holder_key"),
  ),
  body: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        holder = Association.belongsTo.polymorphic([Company, Branch], {
          type: () => this.holderType,
          id: () => this.holderId,
        });
      },
  )
  .base() {}

// the single-column delimited layout, the column renamed
class Sticker extends Model.define("NamedSticker", "named_stickers", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  subjectRef: Column.Nullable(Column.PolymorphicRef.delimited(() => [Company])).pipe(Column.name("stuck_to")),
  label: Column.String,
})
  .associations(
    (Base) =>
      class extends Base {
        subject = Association.belongsTo.polymorphic([Company], { ref: () => this.subjectRef });
      },
  )
  .base() {}

const seed = () => ({
  named_companies: [
    { id: 1, company_title: "Acme" },
    { id: 2, company_title: "Beta" },
  ],
  named_branches: [
    { id: 1, owner_company_id: 1, address_line_1: "1 Main", address_line_2: null, seat_count: 10 },
    { id: 2, owner_company_id: 1, address_line_1: "2 Side", address_line_2: "Suite 4", seat_count: 3 },
    { id: 3, owner_company_id: 2, address_line_1: "3 High", address_line_2: "Suite 4", seat_count: 7 },
  ],
  named_memos: [
    { id: 1, holder_kind: "NamedCompany", holder_key: 1, body: "about acme" },
    { id: 2, holder_kind: "NamedBranch", holder_key: 3, body: "about high street" },
  ],
  named_stickers: [{ id: 1, stuck_to: "NamedCompany:2", label: "beta sticker" }],
});

let client: PGlite;
let db: Kysely<any>;
let sqlAdapter: KyselyAdapter<any, "postgres">;
let fake: FakeAdapter;

const reset = async () => {
  for (const table of ["named_stickers", "named_memos", "named_branches", "named_companies"])
    await db.deleteFrom(table).execute();
  for (const [table, rows] of Object.entries(seed()))
    for (const row of rows) await db.insertInto(table).values(row).execute();
  await sql`select setval('named_companies_id_seq', 2)`.execute(db);
  await sql`select setval('named_branches_id_seq', 3)`.execute(db);
  await sql`select setval('named_memos_id_seq', 2)`.execute(db);
  await sql`select setval('named_stickers_id_seq', 1)`.execute(db);
  fake = new FakeAdapter(seed(), { models: [Company, Branch, Memo, Sticker] });
};

beforeAll(async () => {
  client = pgliteClient();
  db = new Kysely({ dialect: pgliteDialect(client) });
  sqlAdapter = new KyselyAdapter(db, { dialect: "postgres" });
  await sql`create table named_companies (
    id serial primary key,
    company_title text not null
  )`.execute(db);
  await sql`create table named_branches (
    id serial primary key,
    owner_company_id integer not null references named_companies(id),
    address_line_1 text not null,
    address_line_2 text,
    seat_count integer not null
  )`.execute(db);
  await sql`create table named_memos (
    id serial primary key,
    holder_kind text,
    holder_key integer,
    body text not null
  )`.execute(db);
  await sql`create table named_stickers (
    id serial primary key,
    stuck_to text,
    label text not null
  )`.execute(db);
});

afterAll(async () => {
  await db.destroy();
});

beforeEach(reset);

/** Runs one read on both executors and asserts they agree. */
const both = async <T>(read: (adapter: Adapter) => PromiseLike<T>): Promise<T> => {
  const viaSql = await read(sqlAdapter);
  const viaFake = await read(fake);
  expect(viaFake).toEqual(viaSql);
  return viaSql;
};

describe("Column.name: reflection and introspection", () => {
  test("Model.columns reports the stored name, and the property keeps its own", () => {
    const columns = Model.columns(Branch);
    expect(columns.map((column) => [column.name, column.column])).toEqual([
      ["id", "id"],
      ["companyId", "owner_company_id"],
      ["addressLine1", "address_line_1"],
      ["addressLine2", "address_line_2"],
      ["seats", "seat_count"],
    ]);
    // Column.info carries the stated name; a column without one has none
    expect(columns.map((column) => column.columnName)).toEqual([
      undefined,
      "owner_company_id",
      "address_line_1",
      "address_line_2",
      "seat_count",
    ]);
  });

  test("Model.cols and Model.alias().cols use the stored name", () => {
    expect(Branch.cols.addressLine1).toBe("named_branches.address_line_1");
    expect(Branch.cols.companyId).toBe("named_branches.owner_company_id");
    expect(Branch.cols.id).toBe("named_branches.id");
    expect(Branch.alias("b").cols.addressLine2).toBe("b.address_line_2");
  });

  test("two properties mapping to one column are refused by name at reflection", () => {
    class Clash extends Model.define("Clash", "clashes", {
      id: Column.Int32,
      addressLine1: Column.String,
      legacy: Column.String.pipe(Column.name("address_line1")),
    }).base() {}
    expect(() => Model.columns(Clash)).toThrow(
      'Model Clash: properties "addressLine1" and "legacy" both map to the column "address_line1".',
    );
  });

  test("the id column stays \"id\": a stated name on id, or \"id\" stated for another property, is refused at define", () => {
    expect(
      () =>
        class extends Model.define("MovedId", "moved_ids", {
          id: Column.Int32.pipe(Column.primaryKey, Column.name("user_id")),
        }).base() {},
    ).toThrow('Model MovedId states the column name "user_id" for "id", but the runtime currently fixes identity');
    expect(
      () =>
        class extends Model.define("TakenId", "taken_ids", {
          key: Column.Int32.pipe(Column.name("id")),
        }).base() {},
    ).toThrow('Model TakenId states the column name "id" for "key"');
    // stating "id" on id itself is the rule's own output and allowed
    expect(Model.columns(
      class extends Model.define("SameId", "same_ids", { id: Column.Int32.pipe(Column.name("id")) }).base() {},
    ).map((column) => column.column)).toEqual(["id"]);
  });

  test("an empty name is refused at the pipe", () => {
    expect(() => Column.String.pipe(Column.name("" as "x"))).toThrow(
      "Column.name: the stored column name must be a non-empty string.",
    );
  });
});

describe("Column.name: reads", () => {
  test("records decode from the stored columns", async () => {
    const branches = await both((a) => Branch.on(a).order((b) => b.id).all());
    expect(branches.map((b) => [b.addressLine1, b.addressLine2, b.seats, b.companyId])).toEqual([
      ["1 Main", null, 10, 1],
      ["2 Side", "Suite 4", 3, 1],
      ["3 High", "Suite 4", 7, 2],
    ]);
  });

  test("criteria, ref filters and order", async () => {
    const byCriteria = await both((a) => Branch.on(a).where({ addressLine2: "Suite 4" }).order((b) => b.id).pluck((b) => b.id));
    expect(byCriteria).toEqual([2, 3]);
    const byRef = await both((a) =>
      Branch.on(a)
        .where((b) => b.seats.gt(5))
        .order((b) => b.addressLine1, "desc")
        .pluck((b) => b.addressLine1),
    );
    expect(byRef).toEqual(["3 High", "1 Main"]);
    expect(await both((a) => Branch.on(a).findBy({ addressLine1: "2 Side" }).then((b) => b?.id))).toBe(2);
    expect(await both((a) => Branch.on(a).where((b) => b.addressLine2.isNull()).count())).toBe(1);
  });

  test("projection and aggregates", async () => {
    const rows = await both((a) =>
      Branch.on(a)
        .order((b) => b.id)
        .select((b) => ({ line: b.addressLine1, owner: b.company.displayName }))
        .all(),
    );
    expect(rows).toEqual([
      { line: "1 Main", owner: "Acme" },
      { line: "2 Side", owner: "Acme" },
      { line: "3 High", owner: "Beta" },
    ]);
    expect(await both((a) => Branch.on(a).sum((b) => b.seats))).toBe(20);
    expect(await both((a) => Branch.on(a).max((b) => b.addressLine1))).toBe("3 High");
    const grouped = await both((a) =>
      Branch.on(a)
        .groupBy((b) => b.addressLine2)
        .aggregate((g) => ({ n: g.count(), seats: g.sum((b) => b.seats) }))
        .all()
        .then((groups) => [...groups].sort(([x], [y]) => String(x).localeCompare(String(y)))),
    );
    expect(grouped).toEqual([
      [null, { n: 1, seats: 10 }],
      ["Suite 4", { n: 2, seats: 10 }],
    ]);
    const perCompany = await both((a) =>
      Company.on(a)
        .order((c) => c.id)
        .select((c) => ({ name: c.displayName, n: c.branches.count(), seats: c.branches.sum((b) => b.seats) }))
        .all(),
    );
    expect(perCompany).toEqual([
      { name: "Acme", n: 2, seats: 13 },
      { name: "Beta", n: 1, seats: 7 },
    ]);
  });

  test("foreign keys and inverse lookups: includes, existence filters, lazy handles", async () => {
    const companies = await both((a) =>
      Company.on(a)
        .order((c) => c.id)
        .includes({ branches: {}, memos: {}, stickers: {} })
        .all()
        .then((list) =>
          list.map((c) => ({
            name: c.displayName,
            branches: c.branches.map((b) => b.addressLine1).sort(),
            memos: c.memos.map((m) => m.body),
            stickers: c.stickers.map((s) => s.label),
          })),
        ),
    );
    expect(companies).toEqual([
      { name: "Acme", branches: ["1 Main", "2 Side"], memos: ["about acme"], stickers: [] },
      { name: "Beta", branches: ["3 High"], memos: [], stickers: ["beta sticker"] },
    ]);
    const owners = await both((a) =>
      Branch.on(a)
        .order((b) => b.id)
        .includes({ company: {} })
        .all()
        .then((list) => list.map((b) => b.company.displayName)),
    );
    expect(owners).toEqual(["Acme", "Acme", "Beta"]);
    const withBigBranch = await both((a) =>
      Company.on(a)
        .where((c) => c.branches.some((b) => b.seats.gt(8)))
        .pluck((c) => c.displayName),
    );
    expect(withBigBranch).toEqual(["Acme"]);
    const lazy = await both(async (a) => {
      const acme = (await Company.on(a).find(1))!;
      return [await acme.branches.count(), await acme.branches.sum((b) => b.seats)];
    });
    expect(lazy).toEqual([2, 13]);
  });

  test("polymorphic layouts: two renamed columns, and a renamed delimited column", async () => {
    const holders = await both((a) =>
      Memo.on(a)
        .order((m) => m.id)
        .includes({ holder: {} })
        .all()
        .then((list) =>
          list.map((m) =>
            Model.is(m.holder, Company) ? m.holder.displayName : Model.is(m.holder, Branch) ? m.holder.addressLine1 : null,
          ),
        ),
    );
    expect(holders).toEqual(["Acme", "3 High"]);
    const stuck = await both((a) =>
      Sticker.on(a)
        .includes({ subject: {} })
        .all()
        .then((list) => list.map((s) => s.subject?.displayName)),
    );
    expect(stuck).toEqual(["Beta"]);
    expect(await both((a) => Memo.on(a).where((m) => m.holderType.eq("NamedBranch")).count())).toBe(1);
  });
});

describe("Column.name: writes", () => {
  test("create, update and delete write the stored columns and read them back through returning", async () => {
    for (const adapter of [sqlAdapter, fake] as Adapter[]) {
      const created = await Branch.on(adapter).create({
        companyId: 2,
        addressLine1: "9 New",
        addressLine2: null,
        seats: 1,
      });
      expect(created.id).toBe(4);
      expect(created.addressLine1).toBe("9 New");
      const updated = await created.update({ addressLine2: "Floor 2", seats: 2 });
      expect([updated.addressLine2, updated.seats]).toEqual(["Floor 2", 2]);
      expect(await Branch.on(adapter).where({ addressLine1: "9 New" }).updateAll({ seats: 5 })).toBe(1);
    }
    const stored = await db.selectFrom("named_branches").selectAll().where("id", "=", 4).executeTakeFirst();
    expect(stored).toEqual({ id: 4, owner_company_id: 2, address_line_1: "9 New", address_line_2: "Floor 2", seat_count: 5 });
    expect(fake.tables["named_branches"]!.find((row) => row["id"] === 4)).toEqual(stored);
    for (const adapter of [sqlAdapter, fake] as Adapter[]) {
      const branch = (await Branch.on(adapter).find(4))!;
      await branch.delete();
      expect(await Branch.on(adapter).count()).toBe(3);
    }
  });

  test("a nested payload writes the renamed foreign key and the renamed polymorphic pair", async () => {
    for (const adapter of [sqlAdapter, fake] as Adapter[]) {
      const acme = (await Company.on(adapter).find(1))!;
      await acme.branches.create({ addressLine1: "5 Nest", addressLine2: null, seats: 4 });
      await Memo.on(adapter).create({ body: "nested", holder: acme });
    }
    const branch = await db.selectFrom("named_branches").selectAll().where("address_line_1", "=", "5 Nest").executeTakeFirst();
    expect(branch?.owner_company_id).toBe(1);
    const memo = await db.selectFrom("named_memos").selectAll().where("body", "=", "nested").executeTakeFirst();
    expect([memo?.holder_kind, memo?.holder_key]).toEqual(["NamedCompany", 1]);
    expect(fake.tables["named_memos"]!.find((row) => row["body"] === "nested")).toMatchObject({
      holder_kind: "NamedCompany",
      holder_key: 1,
    });
  });
});

describe("Column.name: the native kysely anchor", () => {
  test("Model.cols plugs into hand-written kysely, and relation.query pre-applies the renamed criteria", async () => {
    const rows = await db
      .selectFrom(Branch.table)
      .select([Branch.cols.addressLine1, Branch.cols.seats])
      .where(Branch.cols.companyId, "=", 1)
      .orderBy(Branch.cols.id)
      .execute();
    expect(rows).toEqual([
      { address_line_1: "1 Main", seat_count: 10 },
      { address_line_1: "2 Side", seat_count: 3 },
    ]);
    Orm.configure({ adapter: sqlAdapter });
    try {
      const anchored = await (Branch.where({ addressLine2: "Suite 4" }) as any).query.select
        .select(["named_branches.id"])
        .orderBy("named_branches.id")
        .execute();
      expect(anchored.map((row: any) => row.id)).toEqual([2, 3]);
    } finally {
      Orm.configure({ adapter: undefined });
    }
  });
});
