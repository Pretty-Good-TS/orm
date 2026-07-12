# JSON ergonomics: the column, the predicates, the serializer (plan)

Status: DESIGN, not implemented. Date: 2026-07-11. Fills three gaps.md
entries: "JSON/serialized column helpers" and "Serialization"
([gaps.md](../gaps.md) §6), and the JSON slice of "Operator breadth" (§4).
Three grains, deliberately independent — each is adoptable and testable
alone, and they share no machinery beyond what already exists.

Examples use the generic cast: `SomeModel` (table `some_models`) with a
`data` JSON column; `Thing` where a `things` association exists.

## What already exists (build on, don't rebuild)

More is in place than the gap entries suggest; the design's job is mostly
to name, close, and extend:

- **Matcher: semantic JSON equality** (`jsonEqual`, Matcher.ts). Plain
  objects AND arrays equality-compare with jsonb `=` semantics — key
  order irrelevant, numbers by value, a json value never equals a
  non-json value. Dates and Temporal values are explicitly NOT json
  composites (their state lives in internal slots; entry-wise comparison
  would read them all as `{}`).
- **Kysely: object binding**. `encodeValue` serializes plain objects to
  JSON text and lets Postgres infer jsonb from the compared column —
  `where(SomeModel.cols.data.eq({ a: 1 }))` works today with parity.
  Polymorphic refs ride exactly this (the json layout).
- **The top-level-array hole**: `isJsonObject` deliberately EXCLUDES
  arrays (a JS array parameter is node-postgres's spelling of a *Postgres
  array*, not json — binding one raw against a jsonb column is the
  classic driver footgun). Consequence today: `eq` with an array value
  binds wrong on SQL while the matcher would compare it fine — a parity
  hole grain 1 must close, not a feature to preserve.
- **Records already stringify sanely**: columns are enumerable own
  properties (decoded values; Temporal types carry their own `toJSON` →
  ISO text), associations are NON-enumerable getters, `$state` is
  symbol-keyed — `JSON.stringify(record)` yields exactly the column
  payload. Grain 3 adds the loaded-associations walk on top of this, it
  doesn't fight it.
- **Custom conditions + plugin defaults** (2026-07-10/11): the
  graduation path for predicates that aren't core ops, with `matches`
  giving matcher parity by construction, and adapter default plugin sets
  giving core-blessed bindings a mounting point. Grain 2 is their first
  in-core consumer.

## First principles

1. **JSON values are the IR's native currency.** A json column value
   travels the wire as itself; no new IR kind, no codec, no capability
   flag is involved anywhere in this plan. What needs design is typing
   (grain 1), predicate vocabulary (grain 2), and output shape (grain 3)
   — never portability.
2. **Parity is the whole cost.** Every predicate must mean exactly the
   same thing in Postgres jsonb and in the matcher, or be refused loudly
   by whichever side can't honor it. jsonb has quirky corners
   (containment's scalar-in-array rule below); the design pins them as a
   test matrix rather than approximating.
3. **JSON values are PLAIN JSON.** Temporal values, Dates, and other
   rich objects inside a json column value are a category error the
   system must not paper over: `JSON.stringify` would silently flatten a
   Temporal to ISO text (its own `toJSON`) while the matcher refuses it
   as a json composite — a parity break wearing a convenience costume.
   Refuse rich values at the boundary instead (grain 1).

## Grain 1: `Column.Json`

```ts
class SomeModel extends Model.define("SomeModel", "some_models", {
  id: Column.Number.pipe(Column.primaryKey),
  data: Column.Json<{ tags: string[]; weight?: number }>(),
  blob: Column.Json(),                    // Json.Value — the honest default
  settings: Column.Json(SettingsSchema),  // validated decode
}).base() {}
```

- **Three constructor forms, one schema kind.** Bare `Column.Json()`
  types as `Json.Value` (the recursive
  `string | number | boolean | null | readonly Json.Value[] |
  { [key: string]: Json.Value }` — a `Json` namespace type core doesn't
  have yet and this grain adds). `Column.Json<T>()` is the PHANTOM form:
  the decoded value is trusted-cast to `T`, documented as a claim the
  database keeps honest, not a check (`T` must extend `Json.Value` —
  the constraint is where rule 3's refusal lives at the type level).
  `Column.Json(schema)` is the VALIDATED form: the parsed value decodes
  through the given effect Schema, failures surfacing like any column
  decode failure. Same trade Prisma (`Json`, trusted) and typed-schema
  users make; here both are one keystroke apart and the honest one is
  not the default only because per-row validation is a real cost the
  user should choose knowingly.
- **Decode is driver-tolerant** like the temporal columns: an
  already-parsed object/array/scalar passes through (node-postgres and
  PGlite parse json/jsonb themselves); a string input is `JSON.parse`d
  first (drivers that hand json back as text — and pg's own `json` type
  in some paths). Built as the same `Schema.declareConstructor` shape as
  `temporal`.
- **`dbType` defaults to `jsonb`.** `Column.dbType("json")` remains the
  override for insert-preserving storage — with the documented cost that
  Postgres defines NO `=` operator for `json`, so equality conditions on
  such a column fail in the database (loudly, its own error). The ORM's
  json semantics ARE jsonb semantics; `json`-typed columns are a storage
  choice, not a semantic one.
- **The op surface narrows.** A Json column ref offers
  `eq`/`neq`/`in`/`isNull` (plus grain 2's predicates) — no
  `gt`/`lt`/`like`: jsonb's btree ordering exists but means nothing
  anyone intends, and offering it would demand matcher ordering parity
  for a semantics nobody wants. (Where-builder refs already type ops per
  column; this is one more mapping, not new machinery.)
- **Close the array hole by fiat**: an `eq`/`neq` condition value that
  is a top-level array IS json — `encodeValue` stringifies it like
  objects. The fiat is sound because nothing else competes for the
  spelling: the ORM has no Postgres-array column type, and `in`'s value
  array is consumed per-element before `encodeValue` ever sees it.
  RECORD THE INTERLOCK: if array columns ever land (own gaps.md entry),
  the fiat must be revisited — that design inherits a marked decision,
  not a silent assumption.
- **Refuse rich values at the boundary.** The Json ref's condition
  builders (`eq`/`in`, and grain 2's) deep-scan the authored value and
  refuse Temporal/Date/class instances with an error naming the path
  (`data.meta.at — Temporal values are not JSON; store ISO text
  explicitly`). Values are condition-sized, the scan is build-time only.
  The validated constructor form gets the same guarantee from its schema
  instead.

## Grain 2: predicates inside the value

Three routes were considered:

1. **Core IR ops** (`jsonAt` as a new `Query.Op` arm) — every adapter
   inherits an obligation, the closed op set opens, and the matcher
   needs path semantics in core. Heaviest; justified only if json
   predicates were universal table stakes. Declined.
2. **App-side custom conditions** — possible TODAY with zero core work
   (`Condition.custom("app.jsonAt")` + a kysely binding + `matches`).
   That existing door is the null alternative every addition below must
   beat.
3. **Core-defined custom conditions, adapter-default bindings** — core
   ships the dialect-independent halves; the kysely adapter mounts its
   bindings in its DEFAULT plugin set. Chosen.

Route 3 is route 2 with the work done once, in the right place — and it
is deliberately the first real consumer of both recent mechanisms: the
definitions prove out `Condition.custom` as core's own graduation path
(the IR stays `{ custom: "orm.json.at", args }` — plain JSON, portable,
refused loudly by adapters without bindings), and the kysely bindings
prove out the default plugin set (a consumer using the `plugins` option's
array form keeps them for free; one taking the FUNCTION form and
dropping defaults loses json predicates — its stated responsibility).
Matcher parity rides each definition's `matches`; derived preload
serving works with no registration, per the custom-conditions contract.

The predicate set, smallest honest grain first:

- **`orm.json.at`** — path extraction + scalar comparison:
  `{ path: readonly (string | number)[], op: "eq" | "neq" | "gt" |
  "gte" | "lt" | "lte", value: string | number | boolean | null }`.
  Compiles to `#>>`-style text extraction with a typed cast chosen by
  the value's JS type (number → numeric compare, boolean → boolean,
  string → text; null → `IS NULL` on extraction, i.e. absent-or-null,
  and the doc says so). `matches` walks the decoded value by path and
  applies the matcher's own scalar semantics — UNKNOWN (`undefined`)
  when the path is absent or hits a non-scalar, mirroring SQL's NULL
  propagation.
- **`orm.json.contains`** — jsonb `@>`. The `matches` implementation
  must mirror Postgres exactly, quirks included: object containment is
  recursive subset; array containment is "every element of the needle
  is contained in SOME element of the haystack" (order-free, duplicates
  collapse); and the top-level special case — a scalar needle is
  contained in a top-level ARRAY that includes it (`[1,2] @> 1` is
  true) — exists at the top level only, not in nested positions. This
  quirk table IS the test matrix, run against real Postgres (the PGlite
  integration suite) and the matcher side by side.
- **`orm.json.hasKey`** — jsonb `?` (key present on an object /
  element present in a text array). Included because `at` cannot
  distinguish absent from null and `contains` cannot ask about keys
  with unknown values; those three cover the questions the field
  actually asks (Prisma's `path/equals/string_contains...` set, AR's
  store accessors, Drizzle's raw `@>` usage all reduce to them).

**Builder sugar** rides the Json column ref and just constructs the
conditions — `SomeModel.cols.data.at("tags", 0).eq("a")`,
`.contains({ weight: 3 })`, `.hasKey("tags")` — so scopes read as
first-class predicates while the wire stays the custom-condition JSON.
Path elements are untyped `string | number` in this grain: deriving path
unions and value types from `T` is template-literal recursion over an
arbitrary user type — the serves-phantom lessons say budget that
carefully or not at all; it layers on later without changing anything
below it, and `value` staying scalar-typed catches the worst misuse
(comparing a subtree with `at` instead of `contains`).

Not in the set: `->`-style whole-subtree extraction into results
(that's output territory — a [projection](../implemented/projection.md) entry or an
[annotation](annotations.md)), json aggregation, path wildcards
(`jsonpath`/`@?` — a different, dialect-thin feature; a future custom
condition if wanted), and index/DDL advice (tooling's problem, not the
predicate's).

## Grain 3: `toJSON` — serialize what is loaded

The protocol method (`JSON.stringify` picks it up; explicit calls get
the same object):

```ts
const rows = await SomeModel.includes({ things: {} }).all();
JSON.stringify(rows);
// [{ id: 1, data: {...}, things: [{ ... }] }, ...]
```

- **The rule: serialize exactly what synchronous access would give
  you.** Own columns always; an association branch if and only if its
  BARE access is served (a full-set record load) — recursively, each
  level under the same rule. A scoped-only load (`{ things:
  Thing.scope1() }`) serializes NOTHING under `things`: the bare access
  is lazy there, and `toJSON` must never trigger a query or expose a
  subset as if it were the set. hasOne/belongsTo serialize their record
  or `null`; a served-but-empty hasMany serializes `[]` — absence of
  the KEY always means "not loaded", never "empty".
- **No cycles by construction.** Records materialize per include-tree
  node — a two-way include (`{ things: { parent: {} } }`) produces
  distinct record objects down a finite tree, and nothing auto-installs
  back-references. The walk needs no visited-set; the type-level twin
  recurses over `I` the same way.
- **Typed output.** The record's own type already carries the include
  tree (`RecordType<Inst, I>`); `toJSON` returns the mapped
  `Serialized<Inst, I>` — column values with Temporal properties typed
  as what they stringify TO (ISO `string`), loaded branch keys
  recursively serialized, everything else absent. This is the payoff
  gaps.md anticipated: serializer output that can't mention an unloaded
  branch, checked.
- **Aggregate preloads are NOT serialized** in this grain: served
  aggregates are verb calls (`record.things.count()`), not properties —
  there is no key for them to appear under without inventing one.
  Revisit alongside an options tree if real payloads want counts
  embedded (the AR `methods:` analogue), not before.
- **No options tree yet** (`only`/`except`/`methods`). The loaded-only
  rule plus include-tree control at QUERY time already expresses most
  shaping ("serialize less" = "load less"); per-column redaction is the
  real residual and should arrive as a Column annotation
  (`Column.redacted`? `"orm/serialize": false`) so it composes with
  `Column.meta` tooling — recorded as the follow-up, deliberately not
  designed here. (Cross-ref: the over-exposure concern in
  [annotation-preloads](../exploration/annotation-preloads.md) — if
  annotations ever land, they'd serialize under the same loaded-only
  rule.)

## Deliberately not doing

- **No Postgres-array column type** — its own gap; noted interlock with
  grain 1's array-equality fiat.
- **No partial-update / json-patch write ops** — `updateAll` sets whole
  column values; JSON-path writes are a different feature with a
  two-phase-parity problem, and writes broadly are gaps.md §1 anyway.
  In-place mutation dirty-tracking of json values is likewise the
  writes design's problem (records carry no dirty state yet).
- **No validation by default** on bare/phantom `Column.Json` — the
  validated form is one argument away and the cost stays visible.
- **No typed json paths** in grain 2 v1 (recursion budget; layers on).
- **No `Column.Store`-style accessor generation** (AR `store`) — column
  properties are already typed; sugar over sugar.

## Sequencing & testing obligations

Order: grain 1 (the type + the two binding fixes) → grain 2 (conditions,
then builder sugar on 1's refs) → grain 3 (independent — could land
first, but its typed output is worth more once json columns are typed).

- **Parity matrix, pg (PGlite) vs matcher, per predicate**: object/array
  equality both directions (closing the array hole), nested mixes,
  jsonb number-by-value; the `@>` quirk table verbatim (scalar-in-array
  at top level true, nested false; duplicate collapse; empty
  object/array needles); `at` with absent path / non-scalar hit /
  null-vs-absent vs `hasKey`.
- **Boundary refusals**: Temporal/Date inside a condition value (named
  path in the error); `json`-dbType equality failing with the database's
  own error, documented as expected.
- **Decode tolerance**: parsed-object and text inputs; validated-form
  failure surfacing as a column decode error.
- **Custom-condition plumbing pins**: registry-free typing
  (tests/registry pattern), unmounted-binding refusal on a bindings-less
  adapter, kysely DEFAULT-set mounting (and the function-form drop
  losing predicates — stated responsibility, pinned).
- **`toJSON` pins**: loaded-only with adapter call-count assertions
  (lazy branches untouched), scoped-vs-bare-vs-full matrix mirroring the
  serving rules, key-absent-vs-empty-array, Temporal ISO round-trip,
  type-level `Serialized` assertions (unloaded branch key absent —
  @ts-expect-error on access).
