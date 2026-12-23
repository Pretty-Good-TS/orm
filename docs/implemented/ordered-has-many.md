# An ordered `hasMany`: a relation as the target

Status: IMPLEMENTED. Designed 2026-12-22, built 2026-12-23 with the
choices ruled that day (the end of this record lists them). It reverses
a recorded decision: "Preloads carry no ordering guarantee"
(README, "Preloads"), and `Query.IncludeNode` deliberately has no order
("ordering is not a preload concept; consumers sort in memory"). Follows
[has-one-relation-target.md](has-one-relation-target.md),
whose words and machinery it reuses.

Examples: `Organization` has many `Branch` rows (`opened`, `city`);
`Template` has many `Version` rows (`createdAt`, nullable `rank`, scope
`drafts`).

## What it is

```ts
branches = Association.hasMany(Branch.order((b) => b.opened), {
  inverse: (b) => b.organization,
});
drafts = Association.hasMany(Version.drafts().order((v) => v.createdAt, "desc"), {
  inverse: (v) => v.template,
});
```

`Association.hasMany` takes a model class or a relation on it, as
`hasOne` does. The relation's conditions say which of the parent's rows
belong to the member. Its order is the order of the member's array,
wherever the array comes from: an include, a lazy load, or rows served
from memory.

The order as the member uses it is the `hasOne` rule: an entry over a
nullable column with no stated NULL placement puts NULLs last, in both
directions; an entry over a non-nullable column carries no placement;
and `id` ascending is appended as the tie-break. So the array is the same on every
dialect and in memory.

What is reused unchanged from the `hasOne` record: the relation is
recorded in the step and built at each use; the target takes scope calls,
`where` and `order` over its own columns, and nothing else;
`Reflect_.relationTarget` returns the conditions and the order; the
transform's `{ target, relation }` wrapper.

## The include node's order

One optional field on the record node of kind `hasMany`:

```ts
readonly order?: readonly OrderEntry<LocalOperand>[];
```

- **The reference plan** (`lower-includes`) puts it on the child
  statement as that statement's `order`. The child statement is
  `select * from branches where organization_id in (…) order by opened
  asc nulls last, id asc nulls last`: one ordered list for all parents.
  The plan groups the rows by parent in the order they arrive, which
  keeps each parent's rows in order. No new SQL and no capability: every
  adapter already orders a select.
- **Children of the node** load beneath it as today and are not affected.
- **An adapter that nests includes itself** must attach each parent's
  array in this order, and says so with the capability `orderedIncludes`.
  Without the capability on the adapter or a mounted plugin, core
  refuses the include before any round trip. `lower-includes` declares
  it.

## What order means for nested writes

- **Nothing is written from the order.** `Organization.create({ branches:
  [a, b] })` and `organization.branches.create(...)` insert rows; where a
  new row sits in the array is decided by its column values, never by its
  position in the payload. There is no position column and no
  `acts_as_list` behaviour.
- **The record a write returns** carries the member as built from the
  payload, in the member's order (sorted in memory, see below), not in
  payload order, so the record a write returns and the record a later
  load returns agree.
- **The relation's plain-value conditions fill new rows**, as ruled for
  `hasOne` on 2026-12-22 (`drafts.create({...})` fills `savedAt: null`).
- **`updateAll` / `deleteAll` / `insertAll` on the handle** ignore the
  order; the conditions apply.

## What order means for in-memory serving

A loaded array is served in three ways today, and each must keep the
order:

1. **The plain member** (`organization.branches`): the array as loaded.
   Ordered by the database.
2. **A scope call served from the loaded rows**
   (`organization.branches.inCity("Oslo")`): a filter of the loaded
   array. A filter keeps order, so nothing changes.
3. **A scoped include** (`Model.scoped(Branch.scopes.inCity, {})`): the
   child statement carries the scope's conditions and the same order.

Sorting in memory happens in two places only: the record a write returns
(above), and the in-memory test adapter. Both use
`Matcher.Instance.sorted`, which compares text by the adapter's
collation or the column's own ([text-ordering.md](text-ordering.md)). So
a member ordered by a text column is returned from a write loaded and
sorted, like any other.

Aggregates over the member (`count`, `sum`, …) ignore the order.

## The IR

One optional field, `IncludeNode.order` on a record node, behind the
capability `orderedIncludes` when the node is a `hasMany`. It is the shape the
`hasOne` fields have (`first` behind `firstRowPerGroup`): an optional
field that changes what an adapter must return needs a flag, or an
adapter that predates it returns unordered arrays with no error.

## Not built

- **An ordered `hasMany` through a path** (`Association.via`). Refused at
  compile time and at the declaration. The through preload loads join
  rows with the target nested inside, so the order would have to be
  applied in memory after the targets are extracted. With text ordering
  owned by the adapter that is now possible; it is not built here.
- **`limit` in the target** ("the latest three"): the first N rows per
  parent. Refused at first reflection. It is `Select.first` with a count.
- **A position column maintained by writes.**
- **The order in the type.** `HasMany` does not record whether the
  member is ordered; nothing in the types depends on it.

## As built

Built 2026-12-23, after text ordering, on the same branch.

1. **Reused from the `hasOne` build, unchanged:** the recording of the
   target in the step and its replay at each use, `Reflect_.relationTarget`
   (it now answers for a `hasMany` too, with `order` in place of
   `first`), the transform's `{ target, relation }` wrapper.
2. **Filters and aggregates through the member** (`w.published.some()`,
   `w.published.count()`, `writer.published.count()`) use the relation's
   conditions. They needed no code: the sites that add a `hasOne`
   relation's conditions ask `relationTarget`, which now answers.
3. **Writes fill the relation's plain-value conditions** in `create` and
   `insertAll` on the handle and in a nested slot, as ruled for `hasOne`.
   The payload types make those columns optional
   (`Association.NarrowsOf`).
4. **The array a write returns is sorted** by `Matcher.sorted` over the
   rows the write got back, with the adapter's comparison
   (`inMemberOrder` in `src/model/Write.ts`).
5. **The in-memory test adapter** sorts each parent's array itself and
   declares `orderedIncludes`.
6. **README**: "Preloads carry no ordering guarantee" is narrowed to
   members declared without an order.
7. **An order the matcher cannot evaluate** (a derivation with no
   in-memory `evaluate`): a nested write of two or more rows into such a
   member is refused by name before any child row is written, because
   the returned array could not be sorted. Found by the review; the first
   build failed after the rows were committed.

Tests: `tests/runtime/ordered-has-many.test.ts`,
`tests/integration/ordered-has-many.test.ts` (PGlite and the in-memory
adapter compared, the child statement's SQL pinned),
`tests/types/ordered-has-many.test-d.ts`, "a hasMany target written as a
relation" in `tests/babel/transform.test.ts`, "rename propagation through
an ordered hasMany" in `tests/rename/rename.test.ts`.

## The choices, as ruled 2026-12-23

1. The array a write returns is in the member's order.
2. A member ordered by text is returned loaded and sorted, by the
   adapter's comparison.
3. The IR is an optional `order` field behind a capability flag.
4. The README sentence is narrowed.
5. An order comes only from the member's declaration.

## IR, decided 2026-12-23

- The capability name `orderedIncludes` is accepted.
- **One `order` field on a record node.** The first build gave a
  `hasMany` node `order` and kept a `hasOne` node's order inside
  `first` (`first: { order, filter? }`). They are unified: `order` is
  the node's one order. On a `hasMany` node it is the order of each
  parent's array. On a `hasOne` node it is the order the first row is
  taken under, and `first` marks that (`first: {}`, or
  `first: { filter }` for a scoped include).
- The gates still name each form: a node with `order` and no `first`
  needs `orderedIncludes`; a node with `first` needs
  `firstRowPerGroup` and not `orderedIncludes`.
- **The two fields go together, and core checks it** on every include
  tree before any round trip: `first` only on a `hasOne` node and only
  with a non-empty `order`; an `order` with no `first` only on a
  `hasMany` node. A hand-built node that pairs them otherwise is
  refused by name. (The type cannot say it: before the change
  `first.order` was a required field.)
- **`Scalar.first` and `Select.first` keep their own `order`.** There
  is no duplication there. A scalar has no other order. On a select,
  `order` is the statement's `ORDER BY`, applied to the rows that are
  kept, and `first.order` is the order inside each group that decides
  which row is kept; a statement can carry both, and they mean
  different things.
