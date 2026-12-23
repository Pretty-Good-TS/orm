# Column names: a per-column override of the snake_case rule

Status: BUILT 2026-12-21. The "As built" section at the end is the record.
Asked for by the first consumer (crux-warden's TypeScript backend design,
"ORM changes"): its `branches` table has `address_line_1` and
`address_line_2`, and the property `addressLine1` maps to `address_line1`
under the snake_case rule. The mechanism was recorded in
[gaps.md](../gaps.md) section 3, "Column naming overrides".

## The problem

A model property maps to a database column by one rule,
`Reflect_.snakeCase`, with a type-level twin, `Naming.SnakeCase`, that the
types use for `Model.cols` and for the kysely schema seam
(`Naming.ColumnsMatch`). The rule puts an underscore before an upper-case
letter, never before a digit, so `addressLine1` becomes `address_line1`. A
table whose column is `address_line_1` cannot be reached by any property
name.

## Decided

1. **A per-column override, not a naming strategy.** `Column.name("address_line_1")`
   is a combinator piped onto the column, beside `Column.dbType`, the shape
   of Prisma's `@map`. A global strategy mounted at runtime is refused for
   the reason gaps.md gives: the type-level twin would no longer know the
   column names, and `Model.cols` and the schema seam would stop being
   checked.
2. **The name reaches the type level as a brand on the value type**:
   `orm/column:<name>`, applied inside `Nullable` like the write-side
   brands (`Column.Marked`). gaps.md named "the phantom-on-the-schema
   channel the ordering declaration in custom-columns.md uses"; the channel
   used is the one `define`'s property stamp uses (`orm/prop:<name>`,
   `Column.NameOf`), which is a phantom on the value type too and which
   every value door already strips (`Column.Untagged` removes every brand;
   `Column.TagOf` ignores `orm/` keys; `Column.KindOf` ignores keys that are
   not kinds). No reader had to learn a new key. `Column.ColumnNameOf<V>`
   reads it back; `Naming.StoredName<K, V>` is the type-level twin of
   `Reflect_.columnName`: the stated name, else `SnakeCase<K>`.
3. **The runtime half is the `orm/columnName` annotation**, read by
   `Column.info` as `Info.columnName`. `Reflect_.columnName(prop, column)`
   returns it, else the snake_case rule. `Meta.columnNames`,
   `Meta.propNames` and `Meta.columnsByName` are built from it, so every
   consumer of those maps (row decode, `rowOf` for the matcher, writes,
   returning, foreign keys, inverse lookups, polymorphic layouts, the
   driver-dates plugin) follows without its own change.
4. **The property is the authoring name everywhere in model space**:
   records, criteria keys, refs, payloads, `toJSON` and `Model.Serialized`
   keep the property name. Only database space (statements, rows,
   `Model.cols`, the `.query` anchor, `Condition.native`) sees the stored
   name.
5. **Refusals.** A name that is not a string literal is a type error at the
   pipe (`Column.name: the stored column name must be a string literal`),
   because the type level builds `Model.cols` and the seam from it. An
   empty string throws at the pipe. Two properties that map to one column
   (an override equal to another property's snake_case name, or two equal
   overrides) throw at reflection, naming the model, both properties and
   the column.
   The identity column stays `id` (review of 2026-12-21): includes,
   belongsTo loads, record dedupe and the MySQL returning emulation
   address it by that literal name, so `define` refuses a `Column.name`
   on `id` other than `"id"`, and `"id"` stated for any other property.
   Honoring a renamed identity column is the same future work as
   arbitrary primary keys.
6. **No matcher change.** The IR already speaks column names, and the
   matcher evaluates over rows keyed by column name (`rowOf`,
   `columnsByName`); the override changes which names those are, not how
   they are compared.

## As built

- `src/model/Column.ts`: `Column.name`, `Info.columnName`, the `info`
  reader, `Column.ColumnNameOf`.
- `src/model/Reflect.ts`: `Reflect_.columnName` (property and schema to
  column name), `Reflect_.columnOf` (model class and property to column
  name, through `columnNames`), the maps built from it, and the
  duplicate-column refusal.
- The five places that called `Reflect_.snakeCase` directly now go
  through the override: `Model.cols` and `Model.alias(...).cols`
  (`src/model/Define.ts`), the column ref builder behind `where`, `order`,
  `select`, `pluck`, group keys and aggregate picks, the singular-path
  scalar (`b.company.displayName`), the criteria door (`where({ ... })`,
  `findBy`), and the scalar decoder's column-to-property
  lookup (all in `src/model/Relation.ts`).
- `src/model/Naming.ts`: `StoredName`, used by `ColumnRefs`,
  `MissingColumns` and `MismatchedColumns`.
- The babel transform needed no change: it rewrites class references, and
  `Column.name` takes a string.
- Tests: `tests/integration/column-names.test.ts` runs every statement
  kind against PGlite and the FakeAdapter and compares them: records,
  criteria, ref filters, order, `findBy`, `count`, `select` through a
  belongsTo, `sum`, `max`, `groupBy(...).aggregate`, per-record aggregates,
  includes in both directions, `some`, lazy handle aggregates, the
  two-column polymorphic layout with both columns renamed, the delimited
  layout with its column renamed, `create`, `update`, `updateAll`,
  `delete`, nested writes through a renamed foreign key and a renamed
  polymorphic pair, `Model.cols` in hand-written kysely, and the
  `relation.query` anchor. Type pins in
  `tests/types/kysely-compose.test-d.ts` ("Column.name: ..."); the rename
  harness case "a column with a stated name" in `tests/rename/rename.test.ts`
  (the fixture column `Book.shelfMark`).
