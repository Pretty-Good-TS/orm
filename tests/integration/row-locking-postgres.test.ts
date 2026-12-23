import { Effect } from "effect";
import { SqlError } from "effect/sql";
import { Kysely, PostgresDialect, sql } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";

// Two transactions meeting on one row (row-locking.md), which takes a
// Postgres server: PGlite has one connection. Opt-in, skipped without
//
//     ORM_TEST_POSTGRES_URL=postgres://user@localhost/scratch pnpm test row-locking-postgres
//
// It works in a schema of its own, which it drops at the end.

const url = process.env["ORM_TEST_POSTGRES_URL"];
const schema = `orm_row_locking_${process.pid}`;

class Account extends Model.define("Account", "accounts", {
  id: Column.Int32.pipe(Column.primaryKey),
  balance: Column.Int32,
}).base() {}

describe.skipIf(url === undefined)("row locks between two connections", () => {
  const open = () => {
    const pool = new pg.Pool({ connectionString: url, options: `-c search_path=${schema}` });
    const db = new Kysely<any>({ dialect: new PostgresDialect({ pool }) });
    return { db, adapter: new KyselyAdapter(db, { dialect: "postgres" }) };
  };
  let one: ReturnType<typeof open>;
  let two: ReturnType<typeof open>;

  const over = <A>({ adapter }: ReturnType<typeof open>, use: (tx: Orm.DefaultAdapter) => Promise<A>): Promise<A> =>
    Effect.runPromise(
      Orm.transactionOver(adapter as never, (tx) =>
        Effect.tryPromise({ try: () => use(tx), catch: (error) => error }),
      ),
    );
  /** Resolves once a statement of this test's schema waits for a lock. */
  const someoneWaits = async () => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const { rows } = await sql`select 1 from pg_stat_activity
        where wait_event_type = 'Lock' and query like ${"%accounts%"} and datname = current_database()`.execute(one.db);
      if (rows.length > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("no statement waited for a lock");
  };
  /** Opens a transaction that holds account 1 until `release` is called. */
  const holding = async (options?: Model.LockOptions, change?: number) => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const holds = new Promise<void>((resolve) => (held = resolve));
    const done = over(one, async (tx) => {
      const account = (await Account.on(tx).lock(options).find(1))!;
      held();
      await released;
      if (change !== undefined) await account.update({ balance: change });
    });
    await Promise.race([holds, done]);
    return { release, done };
  };

  beforeAll(async () => {
    one = open();
    two = open();
    await sql`create schema ${sql.id(schema)}`.execute(one.db);
    await sql`create table accounts (id integer primary key, balance integer not null)`.execute(one.db);
    await sql`create table entries (id serial primary key, account_id integer not null references accounts(id))`.execute(one.db);
  });
  beforeEach(async () => {
    await sql`truncate accounts, entries`.execute(one.db);
    await sql`insert into accounts values (1, 10), (2, 20), (3, 30)`.execute(one.db);
  });
  afterAll(async () => {
    await sql`drop schema if exists ${sql.id(schema)} cascade`.execute(one.db);
    await one.db.destroy();
    await two.db.destroy();
  });

  test("a second lock waits, then reads the committed row: no update is lost", async () => {
    // loaded before either transaction, the usual pattern
    const account = (await Account.on(two.adapter).find(1))!;
    const first = await holding(undefined, 9);
    const second = over(two, async (tx) => {
      const fresh = await account.on(tx).lock();
      await fresh.update({ balance: fresh.balance - 5 });
      return fresh.balance;
    });
    try {
      await someoneWaits();
    } finally {
      first.release();
      await first.done;
    }
    expect(await second).toBe(9);
    expect((await Account.on(one.adapter).find(1))!.balance).toBe(4);
  });

  test("skipLocked leaves the held row out, noWait fails, and a plain read does not wait", async () => {
    const first = await holding();
    try {
      expect(await over(two, (tx) => Promise.resolve(Account.on(tx).order((a) => a.id).lock({ skipLocked: true }).ids()))).toEqual([2, 3]);
      const failure = await over(two, (tx) => Promise.resolve(Account.on(tx).lock({ noWait: true }).find(1))).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(SqlError.SqlError);
      expect((failure as SqlError.SqlError).reason).toBeInstanceOf(SqlError.LockTimeoutError);
      expect((await Account.on(two.adapter).find(1))!.balance).toBe(10);
    } finally {
      first.release();
      await first.done;
    }
  });

  test("a child insert waits for `update`, and not for `noKeyUpdate`", async () => {
    const insert = () => sql`insert into entries (account_id) select id from accounts where id = 1`.execute(two.db);
    const weak = await holding({ mode: "noKeyUpdate" });
    try {
      await insert();
    } finally {
      weak.release();
      await weak.done;
    }

    const strong = await holding({ mode: "update" });
    let inserted = false;
    const waiting = insert().then(() => (inserted = true));
    try {
      await someoneWaits();
      expect(inserted).toBe(false);
    } finally {
      strong.release();
      await strong.done;
    }
    await waiting;
    expect(inserted).toBe(true);
  });
});
