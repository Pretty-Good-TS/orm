# Changelog

## 0.1.0-alpha.2

### Breaking

- **`Derivation.startOf` is removed.** Import `Time` from the new export
  `@pretty-good/orm/plugins/time` and call `Time.startOf` with the same
  arguments. The Kysely adapter mounts the plugin by default on Postgres; on
  MySQL and SQLite the call is a type error.
- **`groupBy(...).aggregate(...)` throws when two groups the database returned
  decode to one key.** It used to keep the last group and lose the others'
  rows from every total.

- **`lock` is a reserved scope name.** A column, an association or a method named
  `lock` or `on` is kept.
- **A derived schema is registered through an `interface`.** Replace
  `type Database = KyselyAdapter.Database<typeof models>` with
  `interface Database extends KyselyAdapter.Database<typeof models> {}`. The alias
  is circular (TS2456, TS2506) once a model has a scope written as an expression
  and a two-way association.

For adapter authors, `Adapter.queryTypes` is no longer a map by table. Declare
an interface extending `Adapter.QueryTypes`, with the same members typed for one
table read as `this["table"]`, and `tables`, the names it types.

For custom adapters and stored queries, the serialized query changed:

- A `hasOne` include node over an ordered relation carries its order in
  `order`, no longer in `first.order`. `first` holds only an optional
  `filter`.
- A `having` condition is `{ operand, op, value }` or `{ predicate }`; it was
  `{ agg, op, value }`.
- A condition can compare two operands
  (`{ operand, op, outer: { table, operand } }`). An adapter must handle it to
  support `is(Target)` on the delimited and JSON layouts.

- A select can carry `lock`, `{ mode, onLocked? }`. An adapter that holds rows
  declares the capability `rowLocks`; without it a locked read is refused.

### Changed

- **Text is ordered and compared in memory as the database does it.** This
  covers the first row of a `hasOne`, `min` and `max` over loaded rows, and
  scopes served from a preload. The Kysely adapter reads the database's
  collation with one query before its first statement on Postgres and MySQL;
  its `collation` option states it instead. On MySQL's default collation,
  equality in memory now ignores case and accents, as MySQL does.
- **Temporal values are equal by value in memory**, and durations by length:
  90 minutes equals `PT1H30M`, as in Postgres.

### Added

- **Row locks**: `Account.lock().find(id)` inside `Orm.transaction` holds the row
  until the commit (`SELECT ... FOR UPDATE`), and `record.lock()` reads a record's
  row again, locked, also for a record loaded before the transaction (in promise
  code, `record.on(tx).lock()`). Options: `skipLocked`, `noWait` and `mode`. On SQLite the
  read runs without a lock, since SQLite lets one transaction write at a time
  ([docs/implemented/row-locking.md](docs/implemented/row-locking.md)).
- **`record.on(tx)`** is the record over a transaction, so that
  `record.on(tx).update(...)` runs inside it, as `Model.on(tx)` is for a query.
- **An ordered `hasMany`**: `Association.hasMany` takes a relation, as in
  `Association.hasMany(Post.order((p) => p.position), { inverse: (p) => p.writer })`.
  Its conditions choose the rows, and its order is the array's order in an
  include, a lazy load and the record a write returns.
- **`Column.collation`** states the collation of a column that has its own.
- **Conditions on an array column's elements**: `some`, `none` and `every`,
  as in `Template.where((t) => t.tags.some((tag) => tag.like("urgent%")))`.
  A NULL array counts as empty.
- **`pluck` per record and per group** (Postgres): one column of the related
  rows, or of a group's rows, as an array. It takes `order` and `distinct`,
  and on an association a filter:
  `pm.charges.pluck((c) => c.id, (c) => c.amount.gte(500), { order: [(c) => c.amount] })`.
  In a grouping, `g.pluck` can be tested in `having`. When the association is
  already loaded, a record's `pluck` of a column is computed from its rows,
  without a query.
- **Array values**: `append`, `concat` and `remove` give a changed copy;
  `min`, `max`, `sum` and `avg` aggregate the elements.
- **`is(Target)` in queries on every polymorphic layout**: filters, orders,
  annotations, projections and aggregates now work on the delimited and JSON
  layouts too. There, a target with a Postgres `uuid` id must declare it with
  `Column.dbType("uuid")`. The MySQL form has not run on a server yet.
- **Filtering on a polymorphic type column narrows the member's type**, when
  that column is not nullable: after
  `where({ subjectType: User.modelName })`, `note.subject` is a `User` record.

### Fixed

- **`KyselyAdapter.Database` in the Registry** no longer breaks models that have
  expression scopes and two-way associations, in the `interface` form above.
- `Condition.native` compiles in a scope of a model whose table is derived. A
  predicate that uses the expression builder writes its return type there:
  `(eb): Expression<SqlBool> => ...`. A misspelled table name is now an error at
  `where`, no longer at the call.
- `Column.Nullable(X).pipe(Column.foreignKey(...))` keeps `null` in the column's
  type; it made the association required.
- A check on a nullable foreign key is kept when the model is defined.
- MySQL's error for a `NOWAIT` read of a held row is a `LockTimeoutError`.
- The Kysely adapter now checks an order's direction and NULL placement
  before writing them into SQL. A query that arrives as data, such as JSON
  from a client, could put other text there.
- A `distinct` projection ordered by a selected expression that binds a
  parameter now runs.
- A write that names a polymorphic member no longer keeps the old narrowing
  of its type column.
- The in-memory matcher now orders `NaN` as Postgres does, above every other
  number.

### Releases

- Versions are published from GitHub Actions by npm trusted publishing
  ([docs/releasing.md](docs/releasing.md)).

Changes before this version are in the dated records of
[docs/implementation-plan.md](docs/implementation-plan.md).
