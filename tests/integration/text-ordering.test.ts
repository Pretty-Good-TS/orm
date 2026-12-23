import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Reflect_ from "../../src/model/Reflect.js";
import Matcher from "../../src/query/Matcher.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";

// Text ordering, compared with Postgres (docs/implemented/text-ordering.md).
// PGlite's database collation is C; it also has the ICU collation
// "und-x-icu". So: the adapter reads C and orders by code point; a column
// declared COLLATE "und-x-icu" states it with Column.collation and orders
// as Intl.Collator("und") does; and each agrees with the database.

const WORDS = [
  "banana", "Apple", "apple", "Zebra", "éclair", "eclair", "zebra", "Österreich", "ost",
  "a b", "ab", "a-b", "Ab", "ÄB", "résumé", "resume", "Résumé", "10", "9", "_x", "\u{1F600}", "\uFF5E",
];

class Entry extends Model.define("CollEntry", "coll_entries", {
  id: Column.Int32,
  bookId: Column.Int32.pipe(Column.foreignKey(() => Book)),
  // the database's collation (C on PGlite)
  plain: Column.String,
  // COLLATE "und-x-icu" in the table
  icu: Column.String.pipe(Column.collation("und-x-icu")),
  // COLLATE "C" stated too: the same as the database's here
  code: Column.Nullable(Column.String).pipe(Column.collation("C")),
})
  .associations(
    (Base) =>
      class extends Base {
        book = Association.belongsTo(Book);
      },
  )
  .scope({
    plainAfterM: (q) => q.where((e) => e.plain.gt("m")),
    icuAfterM: (q) => q.where((e) => e.icu.gt("m")),
    icuUpToB: (q) => q.where((e) => e.icu.lte("b")),
  })
  .base() {}
class Book extends Model.define("CollBook", "coll_books", { id: Column.Int32 })
  .associations(
    (Base) =>
      class extends Base {
        entries = Association.hasMany(Entry, { inverse: (e) => e.book });
        firstPlain = Association.hasOne(Entry.order((e) => e.plain), { inverse: (e) => e.book });
        lastPlain = Association.hasOne(Entry.order((e) => e.plain, "desc"), { inverse: (e) => e.book });
        firstIcu = Association.hasOne(Entry.order((e) => e.icu), { inverse: (e) => e.book });
        lastIcu = Association.hasOne(Entry.order((e) => e.icu, "desc"), { inverse: (e) => e.book });
      },
  )
  .base() {}

let db: Kysely<any>;
let adapter: KyselyAdapter<any, "postgres">;

beforeAll(async () => {
  db = new Kysely({ dialect: pgliteDialect(pgliteClient()) });
  await sql`create table coll_books (id integer primary key)`.execute(db);
  await sql`create table coll_entries (
    id integer primary key,
    book_id integer not null,
    plain text not null,
    icu text collate "und-x-icu" not null,
    code text collate "C"
  )`.execute(db);
  await sql`insert into coll_books (id) values (1), (2)`.execute(db);
  for (const [index, word] of WORDS.entries())
    await db
      .insertInto("coll_entries")
      .values({ id: index + 1, book_id: 1, plain: word, icu: word, code: index % 5 === 0 ? null : word })
      .execute();
  adapter = new KyselyAdapter(db, { dialect: "postgres" });
  // its first statement reads the collation
  await Book.on(adapter).first();
}, 60000);

afterAll(async () => {
  await db?.destroy();
});

const inDatabase = async (column: "plain" | "icu" | "code", direction: "asc" | "desc" = "asc") =>
  (
    await db
      .selectFrom("coll_entries")
      .select("id")
      .where(column, "is not", null)
      .orderBy(sql`${sql.ref(column)} ${sql.raw(direction)}, id`)
      .execute()
  ).map((row) => row.id as number);

describe("the Kysely adapter on Postgres reads the database's collation once", () => {
  test("before any statement the usual setup stands in; the first statement reads; a stated collation is not read", async () => {
    const fresh = new KyselyAdapter(db, { dialect: "postgres" });
    // the usual setup: a language order ("a" before "B")
    expect(fresh.matcher.text!.compare("a", "B")).toBeLessThan(0);
    await Book.on(fresh).first();
    // PGlite's database is C: code point ("B" before "a")
    expect(fresh.matcher.text!.compare("a", "B")).toBeGreaterThan(0);
    expect(fresh.matcher.text!.equal).toBeUndefined();
    const stated = new KyselyAdapter(db, { dialect: "postgres", collation: "und-x-icu" });
    await Book.on(stated).first();
    expect(stated.matcher.text!.compare("a", "B")).toBeLessThan(0);
    const custom = new KyselyAdapter(db, { dialect: "postgres", collation: { compare: (a, b) => b.length - a.length } });
    expect(custom.matcher.text!.compare("aa", "b")).toBeLessThan(0);
  });

  test("each adapter reads its own database, even from one options object; a caller's transaction is not read in", async () => {
    const options = { dialect: "postgres" } as const;
    const first = new KyselyAdapter(db, options);
    const second = new KyselyAdapter(db, options);
    await Book.on(first).first();
    // `second` has run nothing: it still has the usual setup, not `first`'s read
    expect(first.matcher.text!.compare("a", "B")).toBeGreaterThan(0);
    expect(second.matcher.text!.compare("a", "B")).toBeLessThan(0);
    expect(first.collationReadError).toBeUndefined();
    // over a transaction the caller opened, no statement is added to it
    await db.transaction().execute(async (trx) => {
      const inside = new KyselyAdapter(trx, { dialect: "postgres" });
      await Book.on(inside).first();
      expect(inside.matcher.text!.compare("a", "B")).toBeLessThan(0);
      const stated = new KyselyAdapter(trx, { dialect: "postgres", collation: "C" });
      await Book.on(stated).first();
      expect(stated.matcher.text!.compare("a", "B")).toBeGreaterThan(0);
    });
  });

  test("a transaction's adapter shares what was read", async () => {
    const fresh = new KyselyAdapter(db, { dialect: "postgres" });
    const transaction = await fresh.begin();
    try {
      expect((transaction.adapter as KyselyAdapter<any, "postgres">).matcher.text!.compare("a", "B")).toBeGreaterThan(0);
    } finally {
      await transaction.rollback();
    }
  });
});

describe("in memory, text orders as the database orders it", () => {
  /** The matcher of the Kysely adapter itself (the collation it read),
   * over rows it returned. */
  const sortedInMemory = async (column: "plain" | "icu" | "code", direction: "asc" | "desc" = "asc") => {
    const rows = (await db.selectFrom("coll_entries").selectAll().execute()).filter((row) => row[column] !== null);
    return Matcher.forAdapter(adapter, { columns: () => Reflect_.of(Entry).columnsByName })
      .sorted(rows, [{ operand: { column }, direction }, { operand: { column: "id" }, direction: "asc" }], "coll_entries")
      .map((row) => row["id"] as number);
  };

  test("the matcher's sort over each column equals ORDER BY", async () => {
    const memory = new FakeAdapter(
      { coll_entries: (await db.selectFrom("coll_entries").selectAll().execute()) as never, coll_books: [{ id: 1 }, { id: 2 }] },
      { models: [Entry, Book] },
    );
    for (const column of ["plain", "icu", "code"] as const)
      for (const direction of ["asc", "desc"] as const) {
        const expected = await inDatabase(column, direction);
        const viaFake = (
          await Entry.on(memory)
            .where((e) => (column === "code" ? e.code.isNotNull() : e.id.gte(0)))
            .order((e) => e[column], direction)
            .order((e) => e.id)
            .all()
        ).map((entry) => entry.id);
        expect(viaFake, `${column} ${direction}`).toEqual(expected);
        expect(await sortedInMemory(column, direction), `kysely matcher, ${column} ${direction}`).toEqual(expected);
      }
    // the two collations do order these words differently
    expect(await inDatabase("plain")).not.toEqual(await inDatabase("icu"));
  });

  test("a hasOne's first row by text: preload, lazy load, where through it, on SQL and in memory", async () => {
    const memory = new FakeAdapter(
      { coll_entries: (await db.selectFrom("coll_entries").selectAll().execute()) as never, coll_books: [{ id: 1 }, { id: 2 }] },
      { models: [Entry, Book] },
    );
    const expected = {
      firstPlain: (await inDatabase("plain"))[0],
      lastPlain: (await inDatabase("plain", "desc"))[0],
      firstIcu: (await inDatabase("icu"))[0],
      lastIcu: (await inDatabase("icu", "desc"))[0],
    };
    expect(expected.firstPlain).not.toBe(expected.firstIcu);
    for (const executor of [adapter, memory]) {
      const book = (await Book.on(executor).where({ id: 1 }).includes({ firstPlain: {}, lastPlain: {}, firstIcu: {}, lastIcu: {} }).first())!;
      expect({
        firstPlain: book.firstPlain?.id,
        lastPlain: book.lastPlain?.id,
        firstIcu: book.firstIcu?.id,
        lastIcu: book.lastIcu?.id,
      }).toEqual(expected);
      const lazy = (await Book.on(executor).where({ id: 1 }).first())!;
      expect((await lazy.firstIcu)?.id).toBe(expected.firstIcu);
      expect(
        (await Book.on(executor).where((b) => b.firstIcu.id.eq(expected.firstIcu as never)).all()).map((b) => b.id),
      ).toEqual([1]);
    }
  });

  test("scopes over loaded rows are served in memory and agree with the database's WHERE", async () => {
    const book = (await Book.on(adapter).where({ id: 1 }).includes({ entries: {} }).first())!;
    const ids = (entries: readonly { readonly id: number }[]) => entries.map((entry) => entry.id).sort((a, b) => a - b);
    for (const scope of ["plainAfterM", "icuAfterM", "icuUpToB"] as const) {
      const served = ids(book.entries[scope]());
      const asked = ids(await Entry.on(adapter)[scope]().all());
      expect(served, scope).toEqual(asked);
      expect(served.length).toBeGreaterThan(0);
    }
    // the two columns hold the same words and select different rows
    expect(ids(book.entries.plainAfterM())).not.toEqual(ids(book.entries.icuAfterM()));
  });

  test("min and max of text over loaded rows agree with the database", async () => {
    const book = (await Book.on(adapter).where({ id: 1 }).includes({ entries: {} }).first())!;
    for (const column of ["plain", "icu"] as const) {
      const [row] = (await sql<{ low: string; high: string }>`select min(${sql.ref(column)}) as low, max(${sql.ref(column)}) as high from coll_entries`.execute(db)).rows;
      expect([await book.entries.min((e) => e[column]), await book.entries.max((e) => e[column])], column).toEqual([row!.low, row!.high]);
    }
  });
});

describe("pluck and an array's least and greatest text", () => {
  test("loaded records give the database's list, in each column's collation", async () => {
    const lazy = (await Book.on(adapter).find(1))!;
    const loaded = (await Book.on(adapter).includes({ entries: {} }).find(1))! as any;
    const picks: readonly ((entries: any) => any)[] = [
      (entries) => entries.pluck((e: any) => e.plain),
      (entries) => entries.pluck((e: any) => e.icu),
      (entries) => entries.pluck((e: any) => e.id, { order: [(e: any) => e.icu, "desc"] }),
      (entries) => entries.pluck((e: any) => e.code, { distinct: true }),
      (entries) => entries.icuAfterM().pluck((e: any) => e.icu),
    ];
    for (const pick of picks) {
      const served = pick(loaded.entries);
      expect(Array.isArray(served)).toBe(true);
      expect(served).toEqual(await pick(lazy.entries));
    }
  });
});
