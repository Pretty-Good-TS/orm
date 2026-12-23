# An ordered `hasMany`: a relation as the target

Status: DESIGN, not built. Date: 2026-12-22. Patrick wants it. It
reverses a recorded decision: "Preloads carry no ordering guarantee"
(README, "Preloads"), and `Query.IncludeNode` deliberately has no order
("ordering is not a preload concept; consumers sort in memory"). Follows
[has-one-relation-target.md](../implemented/has-one-relation-target.md),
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

The order as the member uses it is the `hasOne` rule: an entry with no
stated NULL placement puts NULLs last, in both directions, and `id`
ascending is appended as the tie-break. So the array is the same on every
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
  array in this order. The field is optional, so an adapter that ignores
  it returns unordered arrays silently. See "The IR question".

## What order means for nested writes

- **Nothing is written from the order.** `Organization.create({ branches:
  [a, b] })` and `organization.branches.create(...)` insert rows; where a
  new row sits in the array is decided by its column values, never by its
  position in the payload. There is no position column and no
  `acts_as_list` behaviour.
- **The record a write returns** carries the member as built from the
  payload. Rule: the returned array is in the member's order (sorted in
  memory by the rule below), not in payload order, so the record a write
  returns and the record a later load returns agree.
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
`Matcher.Instance.sorted`. The text rule of the `hasOne` record applies:
a database orders text by its collation and the matcher by code point.
So for a member ordered by a text column, the record a write returns
cannot be sorted faithfully in memory. Options under "Choices".

Aggregates over the member (`count`, `sum`, …) ignore the order.

## The IR question

`IncludeNode.order` is an optional field that changes what an adapter
must return. The `hasOne` record met the same problem and gated its field
with a capability. Three shapes:

- **A. An optional field, no flag.** Smallest. An adapter that nests
  includes itself and predates the field returns unordered arrays with no
  error. Every adapter in this repo goes through `lower-includes`, which
  would handle it.
- **B. An optional field and a capability flag** (`orderedIncludes`),
  refused before any round trip when absent. `lower-includes` declares
  it, since it implements it. Consistent with `firstRowPerGroup`.
- **C. A required field** (`order: []` on every record node). Every
  hand-built node and every adapter fails to compile until it says
  something. Largest change, and the only one a compiler enforces.

## Not in this design

- An ordered `hasMany` through a path (`Association.via`): the through
  preload loads join rows with the target nested inside, so the order
  would have to be applied after the targets are extracted, in memory.
- `limit` in the target ("the latest three"): the first N rows per
  parent. It is `Select.first` with a count, and belongs with that IR.
- A position column maintained by writes.

## Choices for Patrick

1. **The array a write returns.**
   - A: sorted in memory into the member's order (proposed). For
     `Organization.create({ branches: [{ opened: 2005 }, { opened: 2001 }] })`
     the returned `branches` is `[2001, 2005]`.
   - B: payload order, as today. The same call returns `[2005, 2001]`,
     and a reload returns `[2001, 2005]`.
2. **A member ordered by a text column, in the record a write returns.**
   The database would order `"Åre"` and `"Bergen"` by its collation; the
   matcher orders by code point.
   - A: sort by code point anyway and document it.
   - B: return that member unloaded (lazy) from the write, so the first
     read runs the ordered query.
   - C: refuse a text order in a `hasMany` target.
3. **The IR shape**: A, B or C under "The IR question". I would take B:
   it is the rule the `hasOne` fields follow, and it costs one flag.
4. **Whether the README's statement is replaced or narrowed.** "Preloads
   carry no ordering guarantee" would become: a member declared with an
   order is loaded in that order; a member declared without one, and a
   scope's own `order`, still carry none.
5. **A scope's `order` clause.** Scope bodies are conditions only, so
   this does not arise today. Stated so that it stays decided: an order
   comes from the member's declaration and nowhere else.
