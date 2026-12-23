import { Effect } from "effect";
import { DummyDriver, Kysely, MysqlAdapter, MysqlIntrospector, MysqlQueryCompiler, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler } from "kysely";
import { describe, expect, test } from "vitest";
import { KyselyAdapter } from "../../src/adapters/kysely.js";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Orm from "../../src/Orm.js";
import type Query from "../../src/query/Query.js";
import { stateOf } from "../../src/model/Record.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { capturingDialect } from "../helpers/PGliteDialect.js";
import { configureAdapter, layerOf } from "../helpers/registry.js";

// Row locks (row-locking.md): `lock()` on a relation and on a record, the
// refusals, and the statement each dialect gets. What a lock DOES is on
// real databases: tests/integration/row-locking.test.ts.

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
  .scope({ funded: (q) => q.where((a) => a.balance.gt(0)) })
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

const seed = () => ({
  accounts: [
    { id: 1, owner: "a", balance: 10 },
    { id: 2, owner: "b", balance: 0 },
  ],
  entries: [{ id: 1, account_id: 1 }],
});
const fake = (options?: ConstructorParameters<typeof FakeAdapter>[1]) =>
  new FakeAdapter(seed(), { models: [Account, Entry], ...options });
const selects = (adapter: FakeAdapter) =>
  adapter.calls.filter((call) => call.method === "select").map((call) => call.query as Query.Select);
/** Runs `use` inside a transaction over `adapter`. */
const inside = <A, E>(adapter: FakeAdapter, use: () => Effect.Effect<A, E, Orm.Adapter>) =>
  Effect.runPromise(Orm.transaction(Effect.suspend(use)).pipe(Effect.provide(layerOf(adapter))));

describe("relation.lock", () => {
  test("carries the lock on the statement, and reads as the unlocked relation does", async () => {
    const adapter = fake();
    const accounts = await inside(adapter, () => Account.funded().lock().order((a) => a.id).all());
    expect(accounts.map((a) => a.id)).toEqual([1]);
    expect(selects(adapter)).toHaveLength(1);
    expect(selects(adapter)[0]!.lock).toEqual({ mode: "update" });
  });

  test("every option reaches the statement; a later lock replaces an earlier one", async () => {
    const adapter = fake();
    await inside(adapter, () =>
      Effect.gen(function* () {
        yield* Account.lock({ mode: "share" }).all();
        yield* Account.lock({ skipLocked: true }).limit(1).all();
        yield* Account.lock({ mode: "noKeyUpdate", noWait: true }).find(1);
        yield* Account.lock({ skipLocked: true }).lock({ mode: "keyShare" }).first();
        yield* Account.lock({ skipLocked: false, noWait: undefined }).findBy({ owner: "a" });
      }),
    );
    expect(selects(adapter).map((query) => query.lock)).toEqual([
      { mode: "share" },
      { mode: "update", onLocked: "skip" },
      { mode: "noKeyUpdate", onLocked: "fail" },
      { mode: "keyShare" },
      { mode: "update" },
    ]);
  });

  test("goes with every read that returns rows", async () => {
    const adapter = fake();
    await inside(adapter, () =>
      Effect.gen(function* () {
        const locked = Account.lock();
        yield* locked.last();
        yield* locked.find(1, 2);
        yield* locked.ids();
        yield* locked.pluck((a) => a.owner);
        yield* locked.select((a) => ({ owner: a.owner })).all();
        yield* locked.groupBy((a) => a.owner).all();
        yield* locked.exists();
      }),
    );
    expect(selects(adapter)).toHaveLength(7);
    for (const query of selects(adapter)) expect(query.lock).toEqual({ mode: "update" });
  });

  test("a relation without lock() sends no lock field", async () => {
    const adapter = fake();
    await Account.on(adapter).all();
    expect("lock" in selects(adapter)[0]!).toBe(false);
  });

  test("both ways not to wait, or an unknown mode, are refused at the call", () => {
    expect(() => Account.lock({ skipLocked: true, noWait: true } as never)).toThrow(/Account\.lock takes skipLocked or noWait, not both/);
    expect(() => Account.lock({ mode: "exclusive" } as never)).toThrow(/Account\.lock: "exclusive" is no lock mode/);
  });
});

describe("outside a transaction", () => {
  test("is refused before the statement, naming the cure", async () => {
    const adapter = fake();
    await expect(Account.on(adapter).lock().all()).rejects.toThrow(
      /Account: a row lock lasts until its transaction ends, and this read is not inside one\. Run it inside Orm\.transaction/,
    );
    expect(adapter.calls).toEqual([]);
  });

  test("the adapter bound with .on is the one that counts", async () => {
    const adapter = fake();
    await expect(inside(adapter, () => Account.on(adapter).lock().all())).rejects.toThrow(/not inside one/);
    await adapterTransaction(adapter, (tx) => Account.on(tx).lock().all());
    expect(selects(adapter)).toHaveLength(1);
  });

  test("an adapter over a transaction the application opened says so itself", async () => {
    const adapter = Object.assign(fake(), { inTransaction: true });
    expect(await Account.on(adapter).lock().all()).toHaveLength(2);
  });
});

const adapterTransaction = <T>(adapter: FakeAdapter, use: (tx: never) => PromiseLike<T>) =>
  Effect.runPromise(
    Orm.transactionOver(adapter, (tx) => Effect.promise(() => Promise.resolve(use(tx as never)))),
  );

describe("where a lock has no meaning", () => {
  test("reads that return no rows of the table are refused at the call", () => {
    const locked = Account.on(fake()).lock();
    expect(() => locked.count()).toThrow(/count on model Account: .*lock\(\)/);
    for (const verb of ["sum", "avg", "min", "max"] as const)
      expect(() => locked[verb]((a) => a.balance)).toThrow(new RegExp(`${verb} on model Account: .*lock\\(\\)`));
    expect(() => locked.groupBy((a) => a.owner).aggregate((g) => ({ n: g.count() }))).toThrow(/aggregate on model Account: .*lock/);
    expect(() => locked.select((a) => ({ owner: a.owner })).distinct()).toThrow(/distinct on model Account: .*lock/);
    expect(() => locked.pluck((a) => a.owner, { distinct: true })).toThrow(/distinct on model Account: .*lock/);
  });

  test("updateAll and deleteAll lock what they write, so a plain lock changes nothing; not waiting is refused", async () => {
    const adapter = fake();
    expect(await Account.on(adapter).lock().where({ owner: "a" }).updateAll({ balance: 5 })).toBe(1);
    expect(() => Account.on(adapter).lock({ skipLocked: true }).updateAll({ balance: 5 })).toThrow(/updateAll on model Account: .*skipLocked/);
    expect(() => Account.on(adapter).lock({ noWait: true }).deleteAll()).toThrow(/deleteAll on model Account: .*noWait/);
  });

  test("findOrCreateBy reads the row with the lock, and needs the transaction like any locked read", async () => {
    const adapter = fake({ unique: { accounts: [["owner"]] } });
    await inside(adapter, () => Account.lock({ mode: "noKeyUpdate" }).findOrCreateBy({ owner: "a" }, { balance: 1 }));
    expect(selects(adapter).map((query) => query.lock)).toEqual([{ mode: "noKeyUpdate" }]);
    await expect(Account.on(adapter).lock().findOrCreateBy({ owner: "a" }, { balance: 1 })).rejects.toThrow(/not inside one/);
    expect(selects(adapter)).toHaveLength(1);
  });

  test("the writes that wait for their rows refuse the ways not to wait", () => {
    const skipping = Account.on(fake()).lock({ skipLocked: true });
    expect(() => skipping.findOrCreateBy({ owner: "a" }, { balance: 1 })).toThrow(/findOrCreateBy on model Account: .*skipLocked/);
    expect(() => skipping.upsert({ id: 1, owner: "a", balance: 1 })).toThrow(/upsert on model Account: .*skipLocked/);
    expect(() => skipping.upsertAll([{ id: 1, owner: "a", balance: 1 }])).toThrow(/upsertAll on model Account: .*skipLocked/);
  });

  test("the native query of a locked relation is refused: it would read without the lock", () => {
    expect(() => Account.on(fake()).lock().query).toThrow(/relation\.query on model Account: .*lock.*forUpdate/);
  });

  test("a scope body and an association's target cannot carry one", () => {
    class Locking extends Model.define("Locking", "lockings", { id: Column.Int32 })
      .scope({ held: (q) => (q as any).lock() })
      .base() {}
    expect(() => Locking.held()).toThrow(/Scope "held" on model Locking sets a lock/);
    class Parent extends Model.define("LockParent", "lock_parents", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            children = Association.hasMany(Child.lock(), { inverse: (c) => c.parent });
          },
      )
      .base() {}
    class Child extends Model.define("LockChild", "lock_children", { id: Column.Int32, parentId: Column.Int32.pipe(Column.foreignKey(() => Parent)) })
      .associations(
        (Base) =>
          class extends Base {
            parent = Association.belongsTo(Parent);
          },
      )
      .base() {}
    expect(() => Parent.includes({ children: {} })).toThrow(/the hasMany target carries a lock/);
  });

  test("an adapter that does not declare rowLocks is refused, never read unlocked", async () => {
    const adapter = fake({ capabilities: { rowLocks: false } });
    await expect(inside(adapter, () => Account.lock().all())).rejects.toThrow(/`rowLocks`/);
    expect(selects(adapter)).toEqual([]);
  });
});

describe("record.lock", () => {
  test("reads the row again, locked, as a new record with nothing loaded", async () => {
    const adapter = fake();
    await inside(adapter, () =>
      Effect.gen(function* () {
        const account = (yield* Account.includes({ entries: {} }).find(1))!;
        adapter.tables["accounts"]![0]!["balance"] = 7;
        const fresh = yield* account.lock();
        expect(fresh).toBeInstanceOf(Account);
        expect(fresh.balance).toBe(7);
        expect(account.balance).toBe(10);
        const before = selects(adapter).length;
        expect(yield* fresh.entries).toHaveLength(1);
        expect(selects(adapter)).toHaveLength(before + 1);
        yield* fresh.update({ balance: fresh.balance - 1 });
        yield* account.lock({ noWait: true });
      }),
    );
    const locks = selects(adapter).map((query) => query.lock);
    expect(locks.filter((lock) => lock !== undefined)).toEqual([{ mode: "update" }, { mode: "update", onLocked: "fail" }]);
    expect(adapter.tables["accounts"]![0]!["balance"]).toBe(6);
  });

  test("a row that is gone fails with Orm.StaleRecord", async () => {
    const adapter = fake();
    const failure = await inside(adapter, () =>
      Effect.gen(function* () {
        const account = (yield* Account.find(1))!;
        adapter.tables["accounts"] = [];
        return yield* Effect.flip(account.lock());
      }),
    );
    expect(failure).toBeInstanceOf(Orm.StaleRecord);
  });

  test("a model's own lock() method is kept: the ORM's is reached through the relation", async () => {
    class Door extends Model.define("Door", "doors", { id: Column.Int32, shut: Column.Boolean }).base() {
      lock() {
        return `door ${this.id}`;
      }
    }
    const adapter = new FakeAdapter({ doors: [{ id: 1, shut: true }] }, { models: [Door] });
    const door = (await Door.on(adapter).find(1))!;
    const own: string = door.lock();
    expect(own).toBe("door 1");
    await inside(adapter, () => Door.lock().find(1));
    expect(selects(adapter).at(-1)!.lock).toEqual({ mode: "update" });
  });

  test("a record loaded before the transaction is locked in the one the code runs in", async () => {
    const adapter = fake();
    const account = (await Account.on(adapter).find(1))!;
    const seen: (boolean | undefined)[] = [];
    const fresh = await inside(adapter, () =>
      Effect.gen(function* () {
        const tx = yield* Orm.Adapter;
        adapter.tables["accounts"]![0]!["balance"] = 7;
        const locked = yield* account.lock();
        seen.push(tx.inTransaction);
        // the new record is the transaction's: what follows runs inside it
        yield* locked.update({ balance: locked.balance - 1 });
        return locked;
      }),
    );
    expect(seen).toEqual([true]);
    expect(fresh.balance).toBe(7);
    expect(account.balance).toBe(10);
    expect(adapter.tables["accounts"]![0]!["balance"]).toBe(6);
    // the fresh record was the transaction's, which has completed
    await expect(fresh.lock()).rejects.toThrow(/no transaction/);
  });

  test("a record of an earlier transaction is locked in the current one", async () => {
    const adapter = fake();
    const earlier = await inside(adapter, () => Account.find(1));
    const fresh = await inside(adapter, () => earlier!.lock());
    expect(fresh.id).toBe(1);
  });

  test("a record bound to an open transaction is locked in that one, whatever the calling Effect runs in", async () => {
    const adapter = fake();
    const account = (await Account.on(adapter).find(1))!;
    await inside(adapter, () =>
      Effect.gen(function* () {
        const outer = yield* Orm.Adapter;
        const bound = account.on(outer);
        // a transaction of its own over the same adapter, not a nested one
        yield* Orm.transactionOver(adapter, () =>
          Effect.gen(function* () {
            const inner = yield* Orm.Adapter;
            expect(inner).not.toBe(outer);
            expect(stateOf(yield* bound.lock()).adapter).toBe(outer);
            expect(stateOf(yield* account.lock()).adapter).toBe(inner);
          }),
        );
      }),
    );
  });

  test("in promise code, record.on(tx) names the transaction", async () => {
    const adapter = fake();
    configureAdapter(adapter);
    try {
      const account = (await Account.includes({ entries: {} }).find(1))!;
      await Orm.transaction(async (tx) => {
        await expect(account.lock()).rejects.toThrow(/\.on\(tx\)\.lock\(\)/);
        const fresh = await account.on(tx).lock();
        expect(fresh.balance).toBe(10);
        await fresh.update({ balance: 1 });
      });
    } finally {
      configureAdapter(undefined);
    }
    expect(adapter.tables["accounts"]![0]!["balance"]).toBe(1);
  });

  test("with no transaction at all it is refused before any statement", async () => {
    const adapter = fake();
    const account = (await Account.on(adapter).find(1))!;
    const before = adapter.calls.length;
    await expect(account.lock()).rejects.toThrow(/lock on a Account record: .*no transaction/);
    expect(adapter.calls).toHaveLength(before);
  });

  test("a transaction over another database is not taken for the record's own", async () => {
    const adapter = fake();
    const other = fake();
    const account = (await Account.on(adapter).find(1))!;
    await expect(inside(other, () => account.lock())).rejects.toThrow(/another adapter/);
    expect(selects(other)).toEqual([]);
  });
});

describe("the SQL of each dialect", () => {
  const over = (dialect: "postgres" | "mysql" | "sqlite") => {
    const sql: string[] = [];
    const base = {
      createAdapter: () => (dialect === "mysql" ? new MysqlAdapter() : new PostgresAdapter()),
      createDriver: () => new DummyDriver(),
      createIntrospector: (db: Kysely<any>) => (dialect === "mysql" ? new MysqlIntrospector(db) : new PostgresIntrospector(db)),
      createQueryCompiler: () => (dialect === "mysql" ? new MysqlQueryCompiler() : new PostgresQueryCompiler()),
    };
    const db = new Kysely<any>({ dialect: capturingDialect(base, sql) });
    return { sql, adapter: new KyselyAdapter(db, { dialect, collation: "C" }) };
  };
  const locks = async (dialect: "postgres" | "mysql" | "sqlite") => {
    const { sql, adapter } = over(dialect);
    await Effect.runPromise(
      Orm.transactionOver(adapter as never, (tx) =>
        Effect.promise(async () => {
          const accounts = Account.on(tx);
          await accounts.lock().all();
          await accounts.lock({ mode: "noKeyUpdate" }).all();
          await accounts.lock({ mode: "share" }).all();
          await accounts.lock({ mode: "keyShare" }).all();
          await accounts.lock({ skipLocked: true }).all();
          await accounts.lock({ noWait: true }).all();
          await accounts.lock().includes({ entries: {} }).order((a) => a.id).limit(2).all();
        }),
      ),
    );
    return sql.map((text) => /( for .*)?$/.exec(text)![0].trim());
  };

  test("Postgres sends the mode as asked", async () => {
    expect(await locks("postgres")).toEqual([
      "for update",
      "for no key update",
      "for share",
      "for key share",
      "for update skip locked",
      "for update nowait",
      "for update",
    ]);
  });

  test("MySQL has two modes: the key modes take the stronger one that covers them", async () => {
    expect(await locks("mysql")).toEqual([
      "for update",
      "for update",
      "for share",
      "for share",
      "for update skip locked",
      "for update nowait",
      "for update",
    ]);
  });

  test("SQLite sends the read without a lock clause", async () => {
    expect(await locks("sqlite")).toEqual(["", "", "", "", "", "", ""]);
  });

  test("a hand-built lock beside distinct or the first row per group is refused", async () => {
    const adapter = Object.assign(fake(), { inTransaction: true });
    const base: Query.Select = { type: "select", model: "Account", table: "accounts", conditions: [], order: [], includes: [], lock: { mode: "update" } };
    const { default: Statements } = await import("../helpers/statements.js");
    await expect(
      Statements.select(adapter, { ...base, projection: { entries: [{ key: "owner", value: { column: "owner" } }], distinct: true } }),
    ).rejects.toThrow(/lock/);
    await expect(Statements.count(adapter, base)).rejects.toThrow(/lock/);
  });
});

describe("record.on", () => {
  test("is the same record over another adapter: its columns, nothing loaded, no statement", async () => {
    const adapter = fake();
    const account = (await Account.on(adapter).includes({ entries: {} }).find(1))!;
    const before = adapter.calls.length;
    await adapterTransaction(adapter, async (tx) => {
      const bound = account.on(tx);
      expect(bound).toBeInstanceOf(Account);
      expect(bound).not.toBe(account);
      expect({ ...bound }).toEqual({ ...account });
      expect(adapter.calls.filter((call) => call.query !== null)).toHaveLength(before);
      // its lazy loads and writes run over the transaction
      expect(await bound.entries).toHaveLength(1);
      expect((await bound.update({ balance: 3 })).balance).toBe(3);
    });
    expect(account.balance).toBe(10);
  });

  test("carries the values the record shows, not the row a keepColumns include fetched", async () => {
    class Page extends Model.define("Page", "pages", { id: Column.Int32, title: Column.String, version: Column.Int32.pipe(Column.lockVersion) }).base() {}
    const adapter = new FakeAdapter({ pages: [{ id: 1, title: "mine", version: 1 }] }, { models: [Page] });
    const page = (await Page.on(adapter).find(1))!;
    Object.assign(adapter.tables["pages"]![0]!, { title: "theirs", version: 2 });
    const kept = await page.include.keepColumns({});
    await adapterTransaction(adapter, async (tx) => {
      const bound = kept.on(tx);
      expect({ ...bound }).toEqual({ id: 1, title: "mine", version: 1 });
      // the version read first is the one compared, so their change is not overwritten
      await expect(bound.update({ title: "again" })).rejects.toBeInstanceOf(Orm.StaleRecord);
    });
  });

  test("a column or an association named on or lock is the model's own, and is kept", async () => {
    class Switch extends Model.define("Switch", "switches", { id: Column.Int32, on: Column.Boolean, lock: Column.String }).base() {}
    const adapter = new FakeAdapter({ switches: [{ id: 1, on: true, lock: "k" }] }, { models: [Switch] });
    const found = (await Switch.on(adapter).find(1))!;
    expect(found.on).toBe(true);
    expect(found.lock).toBe("k");
    await adapterTransaction(adapter, async (tx) => {
      expect((await Switch.on(tx).lock().find(1))!.on).toBe(true);
    });
  });

  test("a model's own on() method is kept", async () => {
    class Lamp extends Model.define("Lamp", "lamps", { id: Column.Int32 }).base() {
      on() {
        return "lit";
      }
    }
    const adapter = new FakeAdapter({ lamps: [{ id: 1 }] }, { models: [Lamp] });
    const lamp = (await Lamp.on(adapter).find(1))!;
    const lit: string = lamp.on();
    expect(lit).toBe("lit");
  });
});
