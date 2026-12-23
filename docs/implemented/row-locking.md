# Row locking: `lock()`

Status: BUILT 2026-12-23. Asked for by the first consumer, which wrote
`SELECT ... FOR UPDATE` through Kysely to hold a user's row while it wrote
rows that belong to the user. The four open questions were decided the same
day under Patrick's instruction to proceed; "Decisions" has them.

## The API

```ts
yield* Orm.transaction(
  Effect.gen(function* () {
    // on a relation: the rows a read returns are locked until the commit
    const user = yield* User.where({ anonymizedAt: null }).lock().findBy({ id });

    // on a record you hold: reads its row again, locked
    const fresh = yield* account.lock();
    yield* fresh.update({ balance: fresh.balance - 10 });
  }),
);

Job.where({ state: "ready" }).order((j) => j.id).limit(10).lock({ skipLocked: true });
```

`lock(options?)`, with ActiveRecord's name and default (`FOR UPDATE`), and
Kysely's names in the options:

| Option | SQL (Postgres) | Kysely |
|---|---|---|
| none | `FOR UPDATE` | `forUpdate` |
| `{ mode: "share" }` | `FOR SHARE` | `forShare` |
| `{ mode: "noKeyUpdate" }`, `{ mode: "keyShare" }` | `FOR NO KEY UPDATE`, `FOR KEY SHARE`; Postgres only | `forNoKeyUpdate`, `forKeyShare` |
| `{ skipLocked: true }` | `SKIP LOCKED` | `skipLocked` |
| `{ noWait: true }` | `NOWAIT` | `noWait` |

`skipLocked` and `noWait` together are a type error, and refused at the call.
One method with options is chosen over a method per form because the
terminals and the chain already carry many names, and a later `lock()` in a
chain simply replaces an earlier one. `noKeyUpdate` is worth having: a plain
`FOR UPDATE` on a parent also blocks other transactions from inserting its
children, because their foreign key check locks the parent row. MySQL has no
key modes, so the Kysely adapter sends the stronger mode that covers each:
`FOR UPDATE` for `noKeyUpdate`, `FOR SHARE` for `keyShare`.

`record.lock()` takes `mode` and `noWait`, not `skipLocked`: a skipped row
would read as a missing one. `lock` is a reserved scope name, like `where`. On a
record neither `lock` nor `on` is reserved: a model that has a column, an
association or a method of that name keeps it, and `Model.lock().find(id)` and
`Model.on(tx).find(id)` do the same there.

There is no `withLock(fn)` (Rails' `with_lock`). It is `Orm.transaction` with
`record.lock()` as its first line, and one spelling keeps the transaction
visible. It can be added later without changing anything here.

## What is locked

- **The rows of the relation's own table** that the read returns, and nothing
  else: tables read in `exists` conditions, scalars and annotations are not
  locked, and included associations are read by statements of their own,
  without a lock.
- **On MySQL more can be held.** InnoDB locks every index entry it scans to find
  the rows, and at its default isolation level the gaps between them. A locked
  read whose filter has no index can block other rows of the table.
- **A lock always runs a query.** A loaded association or a preload never
  answers a locked read, whatever it holds.
- **It goes with reads that return rows**: `all`, `first`, `last`, `find`,
  `findBy`, `batches`, `select`, `pluck`, `ids`, `exists` and
  `groupBy(...).all()`. `count`, the aggregates, `groupBy(...).aggregate` and
  `distinct` are refused at the call by name, because the SQL does not exist
  (Postgres: "FOR UPDATE is not allowed with DISTINCT clause", "... GROUP BY
  clause", "... aggregate functions"). At run time only: a type that dropped
  those verbs after `lock()` would need a second relation type.
- **`updateAll`, `deleteAll`, `upsert` and `upsertAll`** lock the rows they
  write themselves, so a plain `lock()` before them changes nothing.
  **`findOrCreateBy`** reads the row with the lock, and is refused outside a
  transaction: it would open one of its own and release the lock with it.
  With `skipLocked` or `noWait` all five are refused, because they would wait.
- **`relation.query`** is refused on a locked relation: the native builder takes
  over the conditions only. Kysely's own `forUpdate()` goes there.
- **Scope bodies and an association's target relation cannot lock**: they say
  which rows, not how a read holds them.

`record.lock()` returns a new record, as `update` does. A row that is gone
fails with `Orm.StaleRecord`, as `update` on it does. Its columns are the
database's current ones. Query narrowing is dropped, because another
transaction may have changed the column it came from.

## Waiting

- A locked read waits for the other transaction. On Postgres at the default
  isolation level it then checks the conditions again on the committed row,
  so a row that no longer matches is left out. With `order` and `limit` a
  read that waited can return rows out of order, or fewer than the limit.
- `noWait` fails with the adapter's lock error: `LockTimeoutError` from the
  Kysely adapter, on Postgres (`55P03`) and MySQL (`3572`).

## Outside a transaction

Refused before the statement runs, on every dialect. The lock would end with
the statement, so nothing would be held and nothing would say so.

Core knows the transactions `Orm.transaction` opened. For one the application
opened on the driver, the adapter answers: `Adapter.inTransaction?: boolean`,
which the Kysely adapter reads from `db.isTransaction`.

## A record loaded before the transaction

The usual order is to load a record, open a transaction, and lock it. A record
keeps the adapter it was loaded over and runs its loads and writes there, so
its own adapter would read on another connection, outside the transaction.
Two spellings reach the transaction:

- **`record.lock()` in Effect code** reads in the transaction the calling
  Effect runs in, when that was opened over the record's adapter. (A record
  bound to a transaction that is still open is locked in that one.) (Built
  first as a refusal; corrected the same day, 2026-12-23.)
- **`record.on(tx).lock()` in promise code**, which has no ambient
  transaction. `record.on(adapter)` is `Model.on(adapter)` for a record: a new
  record with the same columns and narrowing, bound to that adapter, with
  nothing loaded and nothing read. `record.on(tx).update(...)` puts a write
  into the transaction the same way.

The record that comes back is the transaction's, so what follows on it stays
inside. The one it came from is unchanged: an `update` on THAT one still runs
over its own adapter, outside.

Refused: no transaction here at all; and a transaction opened over another
adapter than the record's, which may be another database. `on(tx)` states
that it is meant.

## SQLite

SQLite has no row locks. The Kysely adapter accepts `lock()` there and sends
the read without a clause, as Rails does, so code written for Postgres runs
on a SQLite test database unchanged.

That is sound for the usual pattern, read a row under a lock and then write
it: SQLite lets one transaction write at a time, and a transaction whose read
is out of date cannot start writing. Two connections on one file, tested:
both read the row, the second writes and commits, and the first one's write
fails with "database is locked". The update is refused, not lost; run the
transaction again.

**The limit**: a transaction that has only read holds no write lock (SQLite
begins one with the first write). Until then another connection can change
the row, `noWait` does not fail, and `skipLocked` leaves nothing out. Where
the row must be held from the start, write first: any `updateAll` on the
table, or `record.update`, takes the lock for the whole database. Whether
code waits correctly can only be tested on Postgres or MySQL.

## The IR and the capability

```ts
// Query.Select
readonly lock?: {
  readonly mode: "update" | "noKeyUpdate" | "share" | "keyShare";
  readonly onLocked?: "skip" | "fail"; // absent: wait
};
```

It gates on the capability `rowLocks`, which the Kysely adapter declares on
all three dialects. An adapter without it is refused before any round trip:
reading without the lock would return rows that look held. A locked count,
and a lock beside `distinct` or `first`, are refused as well.

The library ships no in-memory adapter; memory only serves preloads, which a
lock never reads. The test suite's `FakeAdapter` runs a locked select as the
unlocked one, with the lock on the recorded call.

## Decisions, 2026-12-23

1. **IR shape**: `{ mode, onLocked? }`, over Kysely's separate flags, because
   it cannot hold both ways not to wait. The options keep the known words.
2. **`inTransaction` on the adapter**, over a refusal repeated in each one.
3. **SQLite accepts the lock**, over a refusal: tests on SQLite and
   production on Postgres must not need a branch.
4. **`record.lock()` loads nothing**: everything on the new record was read
   under the lock.

## What was checked

- `tests/runtime/row-locking.test.ts`: the chain, the refusals, the SQL per
  dialect. `tests/types/row-locking.test-d.ts`: the types.
- `tests/integration/row-locking.test.ts`: on PGlite, which rows a transaction
  holds, read from `xmax`; on SQLite, two connections on one file.
- `tests/integration/row-locking-postgres.test.ts`, opt-in with
  `ORM_TEST_POSTGRES_URL`, since PGlite has one connection: the second
  `lock()` waits and then reads the committed row, `skipLocked` leaves the held
  row out, `noWait` fails with `LockTimeoutError`, and a child insert waits on
  `update` and not on `noKeyUpdate`. Run on Postgres 18. CI skips it.
- Not run on a MySQL server: its SQL is pinned as text.
