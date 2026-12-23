import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { Kysely, sql } from "kysely";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import { pgliteClient, pgliteDialect } from "../helpers/PGliteDialect.js";
import { sqliteDialect } from "../helpers/SqliteDialect.js";

// What a lock does on a real database (row-locking.md). PGlite has ONE
// connection, so no second transaction can be made to wait here; which rows
// are locked is read off `xmax`, the transaction holding a row's lock.
// SQLite runs with two connections on one file.

class Account extends Model.define("Account", "accounts", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  owner: Column.String,
  balance: Column.Int32,
})
  .associations(
    (Base) =>
      class extends Base {
        entries = Association.hasMany(Entry, { inverse: (e) => e.account });
      },
  )
  .base() {}

class Entry extends Model.define("Entry", "entries", {
  id: Column.Int32.pipe(Column.primaryKey, Column.generated),
  accountId: Column.Int32.pipe(Column.foreignKey(() => Account)),
})
  .associations(
    (Base) =>
      class extends Base {
        account = Association.belongsTo(Account);
      },
  )
  .base() {}

const over = <A>(adapter: KyselyAdapter<any, any>, use: (tx: any) => Promise<A>): Promise<A> =>
  Effect.runPromise(Orm.transactionOver(adapter as never, (tx) => Effect.promise(() => use(tx))));

describe("Postgres (PGlite)", () => {
  let db: Kysely<any>;
  let adapter: KyselyAdapter<any, "postgres">;

  beforeAll(async () => {
    db = new Kysely({ dialect: pgliteDialect(pgliteClient()) });
    adapter = new KyselyAdapter(db, { dialect: "postgres" });
    await sql`create table accounts (id serial primary key, owner text not null, balance integer not null)`.execute(db);
    await sql`create table entries (id serial primary key, account_id integer not null references accounts(id))`.execute(db);
  });
  beforeEach(async () => {
    await sql`truncate accounts, entries restart identity`.execute(db);
    await sql`insert into accounts (owner, balance) values ('a', 10), ('b', 0), ('c', 5)`.execute(db);
    await sql`insert into entries (account_id) values (1), (1), (3)`.execute(db);
  });
  afterAll(() => db.destroy());

  /** The ids whose row lock the current transaction holds. */
  const held = async (tx: any, table: string): Promise<number[]> => {
    const { rows } = await sql<{ id: number }>`select id from ${sql.table(table)} where xmax::text = txid_current()::text order by id`.execute(tx.db);
    return rows.map((row) => row.id);
  };

  test("locks the rows returned, and no others", async () => {
    await over(adapter, async (tx) => {
      expect(await held(tx, "accounts")).toEqual([]);
      const read = await Account.on(tx).where((a) => a.balance.gt(0)).order((a) => a.id).limit(1).lock().all();
      expect(read.map((a) => a.id)).toEqual([1]);
      expect(await held(tx, "accounts")).toEqual([1]);
    });
  });

  test("a filter, an annotation and an include read other tables without locking them", async () => {
    await over(adapter, async (tx) => {
      const read = await Account.on(tx)
        .where((a) => a.entries.some())
        .annotate((a) => ({ entryCount: a.entries.count() }))
        .includes({ entries: {} })
        .order((a) => a.id)
        .lock()
        .all();
      expect(read.map((a) => [a.id, a.entryCount, a.entries.length])).toEqual([[1, 2, 2], [3, 1, 1]]);
      expect(await held(tx, "accounts")).toEqual([1, 3]);
      expect(await held(tx, "entries")).toEqual([]);
    });
  });

  test("every option and every read that returns rows runs", async () => {
    await over(adapter, async (tx) => {
      const accounts = Account.on(tx);
      for (const mode of ["update", "noKeyUpdate", "share", "keyShare"] as const) {
        expect(await accounts.lock({ mode }).all()).toHaveLength(3);
        expect(await accounts.lock({ mode, skipLocked: true }).all()).toHaveLength(3);
        expect(await accounts.lock({ mode, noWait: true }).find(2)).toMatchObject({ owner: "b" });
      }
      const locked = accounts.lock();
      expect(await locked.ids()).toHaveLength(3);
      expect(await locked.pluck((a) => a.owner)).toHaveLength(3);
      expect(await locked.select((a) => ({ n: a.entries.count() })).all()).toHaveLength(3);
      expect(await locked.exists()).toBe(true);
      expect((await locked.groupBy((a) => a.owner).all()).size).toBe(3);
    });
  });

  test("record.lock holds the row and reads its current columns", async () => {
    await over(adapter, async (tx) => {
      const account = (await Account.on(tx).find(2))!;
      await sql`update accounts set balance = 3 where id = 2`.execute(tx.db);
      const fresh = await account.lock();
      expect(fresh.balance).toBe(3);
      expect((await fresh.update({ balance: 4 })).balance).toBe(4);
      expect(await held(tx, "accounts")).toContain(2);
    });
  });

  test("a kysely transaction the application opened counts as inside one", async () => {
    await expect(Account.on(adapter).lock().all()).rejects.toThrow(/not inside one/);
    const trx = await db.startTransaction().execute();
    try {
      expect(await Account.on(new KyselyAdapter(trx, { dialect: "postgres" })).lock().all()).toHaveLength(3);
    } finally {
      await trx.rollback().execute();
    }
  });
});

describe("SQLite", () => {
  test("runs the same code, sends no lock, and a second writer fails instead of losing the first write", async () => {
    const folder = mkdtempSync(join(tmpdir(), "orm-lock-"));
    const file = join(folder, "test.db");
    const [one, two] = [file, file].map((path) => {
      const db = new Kysely<any>({ dialect: sqliteDialect(path) });
      return { db, adapter: new KyselyAdapter(db, { dialect: "sqlite" }) };
    }) as [{ db: Kysely<any>; adapter: KyselyAdapter<any, "sqlite"> }, { db: Kysely<any>; adapter: KyselyAdapter<any, "sqlite"> }];
    try {
      await sql`pragma journal_mode = wal`.execute(one.db);
      await sql`create table accounts (id integer primary key, owner text not null, balance integer not null)`.execute(one.db);
      await sql`insert into accounts values (1, 'a', 10)`.execute(one.db);
      await expect(
        over(one.adapter, async (first) => {
          const mine = (await Account.on(first).lock().find(1))!;
          // the read takes no write lock: another connection reads too, and writes first
          await over(two.adapter, async (second) => {
            const theirs = (await Account.on(second).lock({ noWait: true }).find(1))!;
            await theirs.update({ balance: theirs.balance - 1 });
          });
          await mine.update({ balance: mine.balance - 5 });
        }),
      ).rejects.toThrow(/locked/);
      // the first write stands, the second was refused by the database
      expect((await Account.on(one.adapter).find(1))!.balance).toBe(9);

      // a write first is what holds the database
      await over(one.adapter, async (first) => {
        await Account.on(first).where({ id: 1 }).updateAll({ owner: "a" });
        const mine = (await Account.on(first).lock().find(1))!;
        await expect(
          over(two.adapter, async (second) => {
            await Account.on(second).where({ id: 1 }).updateAll({ balance: 0 });
          }),
        ).rejects.toThrow(/locked/);
        await mine.update({ balance: mine.balance - 5 });
      });
      expect((await Account.on(one.adapter).find(1))!.balance).toBe(4);
    } finally {
      await one.db.destroy();
      await two.db.destroy();
      rmSync(folder, { recursive: true });
    }
  });
});
