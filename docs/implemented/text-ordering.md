# Text ordering in memory: the adapter owns it

Status: IMPLEMENTED, designed and built 2026-12-23; "As built" at the end
says what differs from the design. Ruled by Patrick the same
day: "The adapter owns text ordering. It supplies the text comparison
that in-memory code uses, through the adapter's existing extension of the
in-memory evaluator. […] With this in place, a member ordered by a text
column is always returned loaded and sorted from a write. Never return it
unloaded and never refuse a text order. This is one ORM-wide rule."

It replaces the rule of
[has-one-relation-target.md](has-one-relation-target.md)
("The matcher, and text": decline and ask the database) and the same
decline for `pluck` and an array's `min`/`max` (arrays, gaps.md §4).

## The problem

A database orders text by a collation. The in-memory evaluator
(`Matcher`) ordered it by JavaScript's `<`. So wherever the ORM orders
text in memory, the row or the order could differ from the database's:
the first row of a `hasOne` ordered by a text column, `min`/`max` of
text, an ordered `pluck`, a range condition on text served from loaded
rows (`name > "m"`), and soon the array of an ordered `hasMany` returned
by a write. The earlier answer was to decline those forms in memory and
run a database query. The new answer: the in-memory comparison is the
database's.

## The rule

1. The adapter supplies the comparison, in its `matcher` extension (the
   field every adapter already has for the evaluator). No second
   mechanism.
2. Each adapter has a default that matches its database, so no
   configuration is needed in the usual case.
3. The developer can state the comparison for the whole adapter, and for
   one column.
4. Nothing declines because of a text order. `Matcher.supports` and
   `evaluable` no longer answer false for one.

## Where the comparison lives

`Matcher.Extension` gains one field and keeps `compareText`, which the
array work added:

```ts
/** How this database compares text. */
readonly text?: Collation;
/** Kept: the order alone. `text.compare` wins when both are given. */
readonly compareText?: (a: string, b: string) => number;
```

```ts
// src/query/Collation.ts
type Collation = {
  /** ORDER BY, `<`, `>`, min, max. */
  readonly compare: (a: string, b: string) => number;
  /** `=`, `IN`, when the collation's equality is not "the same text".
   * Absent: two texts are equal when they are the same string. */
  readonly equal?: (a: string, b: string) => boolean;
  /** `LIKE`'s case and accent rule, with `equal`. */
  readonly fold?: (text: string) => string;
};
```

The matcher asks one question, "the collation of this column", and
answers it in this order:

1. the column's own declaration (`Column.collation`, below);
2. the adapter's `text`;
3. code-point order.

A column whose kind is unknown is compared as text when both values are
strings, by the same answer. (The earlier rule declined it; with a
comparison always present there is nothing to decline.)

Every place the matcher orders or compares text goes through it:
`sorted` (the first row of a `hasOne`, an in-memory adapter's ORDER BY),
`min` and `max` over rows, `Scalar.first`, the comparison operators
`gt`/`gte`/`lt`/`lte`, and, for a collation with `equal`, `eq`/`neq`/`in`
and `like`. An operator the developer overrides in `matcher.ops` stays
theirs.

**Code-point order is real code-point order.** JavaScript's `<` compares
UTF-16 code units, which puts U+1F600 before U+FF5E; a database's `C`
collation compares UTF-8 bytes, which is code-point order. The default
comparison is written to agree with the database.

## Defaults per dialect

### Postgres (Kysely)

The adapter reads the database's collation with one query and maps it.

```sql
select to_jsonb(d) as info from pg_database d where datname = current_database()
```

(`to_jsonb` because the locale column is `daticulocale` in 15 and 16 and
`datlocale` from 17.)

| What the database has | Comparison |
|---|---|
| provider `builtin` (any locale: `C`, `C.UTF-8`, `PG_UNICODE_FAST`) | code point |
| provider `libc`, `datcollate` `C`, `POSIX`, `C.UTF-8`, `C.utf8` | code point |
| provider `libc`, `ll_CC[.encoding][@modifier]` (`en_US.UTF-8`, `de_DE`) | `Intl.Collator("ll-CC")` |
| provider `icu`, a language tag (`en-US`, `und`, `de-u-co-phonebk`) | `Intl.Collator(tag)`, with `-u-ks-level1` as `sensitivity: "base"`, `level2` as `"accent"`, `-u-ka-shifted` as `ignorePunctuation`, `-u-kn` as `numeric` |
| anything else (a Windows locale name) | `Intl.Collator("und")` |

A column's own collation (`COLLATE "de-x-icu"`) is not read from the
database. The developer states it on the column, by the database's name
for it:

| Name on the column | Comparison |
|---|---|
| `C`, `POSIX`, `C.UTF-8`, `ucs_basic`, `pg_c_utf8` | code point |
| `<tag>-x-icu`, `unicode` (`und`) | `Intl.Collator(tag)` as above |
| `ll_CC`, `ll_CC.utf8` | `Intl.Collator("ll-CC")` |

Postgres equality is "the same text" for every deterministic collation,
so no `equal`. A nondeterministic collation (case-insensitive ICU, per
column) needs a stated comparison with `equal`.

**When "once" is.** The evaluator is synchronous and the read is a
query. So:

- The adapter reads lazily: the first statement it runs awaits the read
  first. The result is kept on the adapter (and shared with the
  transaction adapters made from it). One extra round trip per adapter,
  ever.
- In-memory work on a record always happens after a statement: a record
  exists because its adapter returned its row. So by the time anything
  is compared in memory for a record, the read has finished.
- Code that builds a matcher for an adapter that has run no statement
  (a test, a tool) gets the dialect's usual setup until the read
  finishes: `Intl.Collator("und")` on Postgres. No error, no waiting.
- A collation stated in the adapter's options is used as is, and the
  adapter does not read.
- If the read fails (a role that cannot read `pg_database`), the usual
  setup is kept and the statement goes on. The failure is not raised:
  ordering text in memory is not worth failing a query for.

### MySQL (Kysely)

Read once, the same way: `select @@collation_database as collation`.

| Collation name | `compare` | `equal`, `fold` |
|---|---|---|
| `*_bin` (`utf8mb4_bin`, `utf8mb4_0900_bin`) | code point | none |
| `*_ai_ci`, `*_general_ci`, `*_unicode_ci`, `*_unicode_520_ci` | `Intl.Collator(locale, { sensitivity: "base" })` | by that collator; folds case and accents |
| `*_as_ci` | `sensitivity: "accent"` | by that collator; folds case |
| `*_as_cs` | `sensitivity: "variant"` | by that collator (canonically equal texts are equal) |
| a language in the name (`utf8mb4_sv_0900_ai_ci`, `utf8mb4_de_pb_0900_ai_ci`) | the locale `sv`; `de-u-co-phonebk` for `de_pb` | |
| unknown | as `utf8mb4_0900_ai_ci` | |

Default before the read, and for an unknown name: `utf8mb4_0900_ai_ci`,
MySQL 8's default: accent- and case-insensitive.

**In-memory equality must follow on MySQL.** There `where({ email:
"A@x.com" })` finds the row holding `a@x.com`. If the same condition is
evaluated in memory over loaded rows (a scope served from a preload) by
"the same string", it finds nothing. That is a wrong result in ordinary
use, so `eq`, `neq`, `in` and `like` on text use the collation's `equal`
and `fold` there. Collations before `0900` also ignore trailing spaces in
`=` (`PAD SPACE`); their `equal` does too.

Not followed in memory: `groupBy` and `distinct` over text (MySQL runs
them in SQL; only an in-memory adapter folds them), and the uniqueness of
a text column, which only the database checks.

### SQLite (Kysely)

No read. SQLite's default is `BINARY` (bytes): code point. A column
declared `COLLATE NOCASE` states `Column.collation("NOCASE")`: ASCII
letters compare without case, in order and in equality. `RTRIM` ignores
trailing spaces.

## Stating it

**For the adapter**, beside `dialect`, the same kind of declaration as
`canonicalJson`:

```ts
new KyselyAdapter(db, { dialect: "postgres", collation: "C" });
new KyselyAdapter(db, { dialect: "postgres", collation: { compare: (a, b) => … } });
```

A string is the database's name for a collation, mapped by the tables
above. An object is a `Collation`.

**For one column**, as column metadata, a combinator like `Column.name`:

```ts
title: Column.String.pipe(Column.collation("de-x-icu")),
code:  Column.String.pipe(Column.collation("C")),
slug:  Column.String.pipe(Column.collation({ compare: … })),
```

It says what the database column has. It writes no DDL and adds no
`COLLATE` to a statement. `Model.columns` reports it as `collation`. A
name is mapped by the dialect of the adapter the record came from.

## Other runtimes

`Intl.Collator` exists in Node, Deno, Bun, browsers and Workers. Its data
can be smaller than the database's: a Node built with `small-icu` knows
English only. When the runtime does not know the locale
(`Intl.Collator.supportedLocalesOf` is empty), the comparison is
`Intl.Collator("und")`. Nothing is refused.

## Known limit

An operating-system collation (`glibc`, and the C library PGlite is
built with) can order rare characters, and sometimes punctuation,
differently from `Intl.Collator` for the same locale name. PGlite's
`en_US`, for example, orders as `C`. ICU collations agree with
`Intl.Collator` when the two ICU versions agree. A developer with a
column where this matters states the comparison for it
(`Column.collation`), or for the adapter.

## The in-memory test adapter

`FakeAdapter` is a database of its own, and its collation is code point
unless the test gives one (`{ collation: … }`, the same option). It
supplies it through its `matcher` like any adapter.

## The array work (`pluck`)

Done 2026-12-23, by the session that owns arrays:

- `picksByOrder` and the matcher's two tests that declined over text are
  deleted. With no `text` the comparison is code point.
- An evaluator is handed the order of a column, not of a kind, so an array
  column's element orders by its own `Column.collation`, else the adapter's.
- A `pluck` on a loaded handle is computed from the loaded rows
  ([array-columns.md](../partially-implemented/array-columns.md)).
- A language collation now places two different texts that `Intl.Collator`
  holds equal (a composed and a decomposed accent) by code point, as
  Postgres does. `distinct` relies on equal texts being next to each other.

## As built

1. **`Column.collation` names need no dialect.** The design said a name
   is mapped "by the dialect of the adapter the record came from". The
   three dialects' names do not overlap (`de-x-icu`, `en_US.UTF-8`,
   `utf8mb4_0900_ai_ci`, `NOCASE`), so one function,
   `Collation.named`, maps them all, and the matcher needs no dialect.
2. **`Matcher.Instance.collationOf(column)`** is new: the collation the
   matcher would use for a column. The fold of loaded records
   (`handle.min(...)`, `handle.max(...)` served from a preload) orders by
   it. The parity test found that fold ordering by JavaScript's `<`.
3. **An adapter's first statement is preceded by the read.** Two existing
   tests count the statements an adapter sends; they now state the
   collation in the adapter's options, which is also how an application
   avoids the read.
4. **The in-memory test adapter orders through `Matcher.sorted`** in place
   of a sort of its own, so its ORDER BY and the first row of a `hasOne`
   use one comparison.
5. **Not run on MySQL or SQLite.** Their tables are unit-tested
   (`Collation.named`); the MySQL read (`select @@collation_database`)
   has not been run against a server.
6. **MySQL's legacy collations** (`_general_ci`, `_unicode_ci`) are
   mapped to `Intl.Collator` at base sensitivity with trailing spaces
   ignored. They predate the Unicode Collation Algorithm that
   `Intl.Collator` implements and differ from it on some characters
   (`ß` and `s` are equal under `_general_ci`). This is the "known
   limit" again: state the comparison for such a column.

7. **From the review at the end of the work** (2026-12-23):
   - a Postgres database's own collation never equates: an ICU locale
     with a strength (`und-u-ks-level2`) orders by it and keeps exact
     equality, because a database default is always deterministic. The
     same tag stated on a column (`Column.collation`) does equate;
   - MySQL names: `cs` before the flags is Czech, not "case-sensitive";
     any character set is read; a name the table cannot read keeps
     MySQL's usual setup (`Collation.mysqlDatabase`);
   - the collation state belongs to the adapter and is handed to the
     transactions it opens, not shared by options object;
   - over a transaction the **caller** opened, the adapter reads nothing
     (a failed statement would abort their transaction) and keeps the
     usual setup unless the collation is stated;
   - a failed read is kept on the adapter as `collationReadError`. The
     adapter has no diagnostics channel to send it to;
   - a later matcher extension's `compareText` replaces an earlier
     extension's `text`, so `Orm.configure({ matcher: { compareText } })`
     still wins over the adapter;
   - SQLite's `LIKE` ignores the case of ASCII letters: its usual setup
     has a `fold` for `like` and exact equality.

Known and not changed:

- **Keys compared outside the matcher are exact.** The include plan
  groups children by the foreign key's exact value, and a record's
  identity is its id's exact value. On MySQL a text key that differs
  from its parent's id only in case (`abc` and `ABC`) is matched by the
  database's `IN` and not attached by the plan. Foreign keys are
  written from the parent's id, so the two are the same bytes in
  practice.
- **`groupBy` and `distinct` over text in memory** bucket by exact text.
  The database runs them; only an in-memory adapter folds them.
- **`lower-scalar-aggregates`** compares a spliced aggregate with
  `Matcher.defaults`, which has no adapter: code point and exact
  equality. It compared the same way before.
- **A column that states `BINARY` on SQLite** gets a case-sensitive
  `like` in memory, where SQLite's `LIKE` still ignores ASCII case.

Where it lives: `src/query/Collation.ts`; `Matcher` (`text`,
`collationOf`, the default operators) in `src/query/Matcher.ts`;
`Column.collation` in `src/model/Column.ts`; the read and the
`collation` option in `src/adapters/kysely.ts`; the fold in
`src/model/Relation.ts` (`foldAggregate`). Tests:
`tests/runtime/text-ordering.test.ts`,
`tests/integration/text-ordering.test.ts` (PGlite: the database's `C`
and a column declared `COLLATE "und-x-icu"`),
`tests/types/columns.test-d.ts`.

## IR questions for Patrick

None. The IR does not change: a collation is a property of the database
and of a column declaration, not of a statement.

## Choices, accepted 2026-12-23

Accepted under Patrick's rule that the common case works by default and
the rare case gets a setting.

1. **What is used before the adapter has read the collation.** Built:
   the dialect's usual setup (`und` on Postgres, `utf8mb4_0900_ai_ci` on
   MySQL), silently. Alternative: throw "run a statement first". The
   case arises only for code that compares in memory before any query on
   that adapter.
2. **A failed read is silent.** Alternative: fail the first statement.
3. **`Column.collation` takes the database's name.** Alternative: a
   locale tag only (`"de"`), one vocabulary for all dialects; the
   developer then translates `utf8mb4_sv_0900_ai_ci` by hand.
