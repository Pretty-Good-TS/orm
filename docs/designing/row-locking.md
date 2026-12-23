# Row locking: `lock()` (plan)

Status: DESIGN, not implemented. Date: 2026-12-23. Asked for by the first
consumer, which writes `SELECT ... FOR UPDATE` through Kysely to hold a
user's row while it writes rows that belong to the user. Waits on the four
questions at the end.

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

`skipLocked` and `noWait` together are a type error. One method with options
is chosen over a method per form because the terminals and the chain already
carry many names, and a second `lock()` in a chain then simply replaces the
first. `noKeyUpdate` is worth having: a plain `FOR UPDATE` on a parent also
blocks other transactions from inserting its children, because their
foreign key check locks the parent row.

There is no `withLock(fn)` (Rails' `with_lock`). It is `Orm.transaction` with
`record.lock()` as its first line, and one spelling keeps the transaction
visible. It can be added later without changing anything here.

## What is locked

- **The rows of the relation's own table** that the read returns, and nothing
  else: tables read in `exists` conditions, scalars and annotations are not
  locked, and included associations are read by statements of their own,
  without a lock.
- **A lock always runs a query.** A loaded association or a preload never
  answers a locked read, whatever it holds.
- **It goes with reads that return rows**: `all`, `first`, `last`, `find`,
  `findBy`, `select`, `pluck` and `ids`. With `count`, the aggregates,
  `groupBy` and `distinct` it is a type error, and refused at run time by
  name: the SQL does not exist (checked on Postgres through PGlite:
  "FOR UPDATE is not allowed with DISTINCT clause", "... GROUP BY clause",
  "... aggregate functions"). A filter, a scalar and an annotation did
  combine with it there.
- **Scope bodies cannot lock**: they are conditions only.

`record.lock()` returns a new record, as `update` does. A row that is gone
fails with `Orm.StaleRecord`, as `update` on it does. Its columns are the
database's current ones. Query narrowing is dropped, because another
transaction may have changed the column it came from.

## Waiting

- A locked read waits for the other transaction. On Postgres at the default
  isolation level it then checks the conditions again on the committed row,
  so a row that no longer matches is left out. With `order` and `limit` a
  read that waited can return rows out of order, or fewer than the limit.
- `noWait` fails with the adapter's lock error. The Kysely adapter already
  classifies Postgres `55P03` as `LockTimeoutError`, and deadlocks (`40P01`)
  as `DeadlockError`. MySQL's code for `NOWAIT` (3572) is not classified yet.

## Outside a transaction

Refused before the statement runs. The lock would end with the statement, so
nothing would be held and nothing would say so:

> `User.lock(): a row lock lasts until its transaction ends, and this read is
> not inside one. Run it inside Orm.transaction.`

A Kysely adapter built over a transaction the application opened itself
counts as inside one. Question 2 is how core learns that.

## Capability and adapters

A capability `rowLocks`, read by the types like `conflictTargets`: true on
Postgres and MySQL, absent on SQLite, which locks the whole database file.
`mode: "noKeyUpdate" | "keyShare"` needs Postgres, which a second value of
the capability says (`"postgres"` modes against the common two).

An adapter that receives a locked select and cannot lock must refuse it.
Reading without the lock would return rows that look held.

The library ships no in-memory adapter; memory only serves preloads, which a
lock never reads. The test suite's `FakeAdapter` would run a locked select as
a plain one inside `begin()` and record the field, so tests can assert it. It
has no second connection to wait for; waiting, `skipLocked` and `noWait` need
a Postgres server with two connections, which PGlite does not have.

## IR questions for Patrick

**1. The shape on `Query.Select`.** Recommended:

```ts
readonly lock?: {
  readonly mode: "update" | "noKeyUpdate" | "share" | "keyShare";
  /** What to do with a row another transaction holds; absent, wait. */
  readonly onLocked?: "skip" | "fail";
};
```

One optional field; the two ways not to wait cannot both be present. The
alternative is Kysely's own flags, `{ strength, skipLocked?: true,
noWait?: true }`: it reads like the builder and the option bag, and admits a
statement with both, which every adapter must then refuse.

**2. How core knows it is inside a transaction.** Core knows the adapters its
own `Orm.transaction` made, but not a Kysely adapter over the application's
own transaction. Recommended: an optional adapter member,
`readonly inTransaction?: boolean`, which the Kysely adapter answers with
`db.isTransaction`. The alternative is that each adapter refuses a locked
select itself: no new member, but the message and the rule are repeated in
every adapter, and one that forgets returns rows that look held.

## Choices for Patrick

**3. SQLite.** Recommended: refuse, in the types and at run time, as for
other missing capabilities. The alternative is Rails' behaviour, which
ignores the lock on SQLite: code written for Postgres then also runs on a
SQLite test database, where a test cannot show that the lock matters.

**4. What `record.lock()` keeps loaded.** Recommended: nothing, so the result
holds only what was read under the lock (`account.lock()` then `include` for
more). The alternative is to keep the loaded associations as `update` does:
fewer queries, but rows read before the lock sit beside a locked one.

## Confidence

The SQL limits were probed on PGlite; the Kysely methods were read from the
installed version. The MySQL behaviour, the order-and-limit effect and the
Rails comparison come from knowledge of those systems and were not run. The
weakest part is question 2: it adds a member to the adapter contract for one
check. If it proves wrong, removing it touches one adapter and one message.
