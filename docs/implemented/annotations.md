# Annotations: records with computed members

Status: BUILT 2026-10-14 (1080 tests; the plan was
docs/superpowers/plans/2026-10-14-annotations.md, executed the same day;
"As built" at the end records the names and the deviations). Design
decided 2026-10-14. (1) The
**annotation arm** (a list of computed entries on each level's fetch,
each coming back under a positional alias beside the row's columns) is
decided: core's own buckets form needs it, and it is the shared
execution of every face. (2) The **face** is decided as the spec
primitive, `Preload.annotate`, with the relation verb as sugar over it
(contender 2 below), which settled the 2026-07-11 fork. (3) The member's
visibility to plain JavaScript (spread, keys, snapshots) is a declared
`enumerable` setting, per spec over a program-wide default. History:
split out of
[projection.md](projection.md) during its 2026-07-11
review, because an annotation EXTENDS the record world (each record
gains a named computed member) where projection LEAVES it. Revisited
2026-10-11 when [derived values](derived-values.md) made
the arm necessary; rewritten 2026-10-14 to fold that revisit into the
decisions it changed and to retire three assumptions the July
exploration left behind (own enumerable members, the writes footgun,
include-node execution at the root). This doc owns
[aggregation.md](../partially-implemented/aggregation.md)'s grain 2
("per record" aggregates) and the `annotate` verb projection.md
originally carried. The spec-composable face was explored in
[annotation-preloads.md](../exploration/annotation-preloads.md)
(2026-07-10: the cost finding and the alias-collision risk); this doc
consumes those findings and does not restate them.

Examples reuse the generic cast: `SomeModel` with `things =
hasMany(Thing)`, `parent = belongsTo(Parent)` where
`Parent.owner = belongsTo(Owner)` (`owners.name`).

## What it would be

Records plus named, sync computed members, grain 2, in whichever
authoring face wins:

```ts
// Verb face (sugar over the spec below):
const recs = await SomeModel.annotate((m) => ({
  n: m.things.count(),
  ownerName: m.parent.owner.name,     // singular-path scalar
  doubled: twice(m.amount, { by: 2 }), // derivation over an own column
})).all();
// ((SomeModel record) & { readonly n: number;
//                         readonly ownerName: string | null;
//                         readonly doubled: number })[]

// Spec face, the primitive. ONE callback returning an object, projection's
// pick shape, for both faces (decided 2026-10-14):
const withCount = Preload.annotate(SomeModel, (m) => ({ n: m.things.count() }));
// Visibility to plain JavaScript, per spec (program default in configure):
Preload.annotate(SomeModel, (m) => ({ rank: score(m.data) }), { enumerable: false })

// Specs compose at the include door: one tree, or one array of trees:
SomeModel.includes([withCount, withOwner]).all();
SomeModel.includes([withCount, { things: {} }, withOwner]).all();
SomeModel.includes({ things: [withThingCount, { subthings: {} }] }).all(); // nested
```

The pick surface is exactly projection's (decided 2026-10-14): own
columns, singular-path columns, association aggregates, and derivations
over any of them, through the same refs proxy and the same entry-codec
table. Nothing new is typed or decoded.

## History: why the face was deferred (2026-07-11 to 2026-10-14)

When projection.md was drafted (2026-07-08), `annotate` was the only
route to "record plus computed value". The machinery that shipped
afterwards changed the landscape:

- **[Aggregate preloads](aggregate-preloads.md)** (BUILT
  2026-07-10) serve per-record association aggregates as verb demands:
  `record.things.count().value` is sync, typed, spec-composable, and
  works at the root. The headline use case is covered.
- **The [exploration](../exploration/annotation-preloads.md)** priced
  the spec face at roughly half the aggregate-preloads build on the
  include-node machinery, and surfaced the structural risk: chosen
  aliases are the only spec element whose composition can CONFLICT
  rather than union. (The arm below makes the root cheaper still: the
  exploration's root-slot generalization is only needed by the spec
  face, not by the arm or the verb.)
- **[json.md](json.md) grain 3** (BUILT 2026-10-12) rules
  that verb-served aggregates do NOT serialize (no key to appear under),
  which leaves the one residual nothing else fills: computed values in
  `toJSON` output.

So the face was not load-bearing; it was an ergonomics-and-serialization
layer whose value depended on neighbors (writes, real serializer code,
enumeration-driven tooling) that did not exist. The exploration's
verdict was to decide when the neighbors existed. The arm changed the
cost side enough to decide the face without them (2026-10-14): the
mechanism exists for core's own sake, and the spec face is the only one
that reaches every level of it.

## The arm: why core needs it (revisit 2026-10-11)

[derived-values.md](../implemented/derived-values.md) (built 2026-10-10
and 2026-10-11) made every value position in the IR a uniform operand
(`Query.StatementOperand`: a column or scalar leaf under zero or more
derivations). A derivation over an OWN column (`twice(r.amount, { by: 2
})`, `r.data.at("weight")`) is a first-class value the database
computes, and that created a need the 2026-07-11 decisions did not
foresee.

**The need.** The buckets form, `groupBy(key).all()`, loads records
through the ordinary select and partitions them client-side by the
key's value. For a column key the value is the record's own property.
For a derived key there is no property: the value exists only if
something computes it. Today it is computed client-side, evaluating the
key operand over each loaded record's wire row through the matcher
(`Lower.operandOver` over `Reflect.rowOf(record)`), the path derived
preload serving takes. That works for every derivation that carries an
evaluator and refuses, by name, an OPAQUE one (a definition with no
`evaluate`, say a plugin's `ts_rank`), because nothing in process can
compute it. The database could, if the select asked it to. This is a
present gap with a decided cure, not a trigger.

**Why aggregate include nodes do not cover it.** The 2026-07-11
execution decision ("annotations lower to aggregate include nodes, no
Select field") assumed every annotation is a correlated `Query.Scalar`
over an ASSOCIATION. A derivation over an own column is not: expressing
it as a scalar would need a self-correlated singular subquery (`SELECT
f(c2.amount) FROM charges c2 WHERE c2.id = charges.id`), which the IR
cannot spell (it carries no aliases, and the builder refuses a
correlated reference to a table that reappears inside the chain for
exactly that reason). The same holds one level down: a derivation over
an INCLUDED model's own column cannot be a scalar over that model's
associations either. So the only honest home for "this value, computed
by the database, beside the row" is an entries list on the fetch that
loads the row, at every level.

## Decided (hold under every contender)

Dated where a line changed; undated lines are the 2026-07-11 decisions,
still standing.

- **Execution: the annotation arm, on every level's fetch**
  (2026-10-14; replaces "aggregate include nodes, `Select.computed` will
  NOT exist"). `annotations: { entries: readonly StatementOperand[] }`
  on `Select`, and the same list on the plain `IncludeNode` (hasMany,
  hasOne, belongsTo), since each node's fetch is a select over its own
  table. Each entry comes back under a positional alias (`$a:<index>`,
  the `$p:<index>` and `$g:<index>` rule), decoded through the entry's
  operand (the output column on a derived node's annex, a column's own
  codec, an aggregate's declared kind). An aggregate scalar is a
  `StatementOperand`, so the arm subsumes the aggregate-include-node form
  for annotations rather than competing with it: aggregate PRELOADS keep
  their node, because they carry a serving identity; annotations never
  borrow it. The arm is also the IR of every surface contender below
  (contender 3 is the arm with the record kept), so building it
  prejudges nothing about the face. Root annotations ride in the main
  select, one statement, which closes the two-query snapshot skew at the
  root outright; [include-collapse-ladder.md](../exploration/include-collapse-ladder.md)'s rung 2
  now matters only for aggregate preloads.
- **Adapters and plugins** (2026-10-14). Kysely adds the expressions to
  the select list; FakeAdapter evaluates them through the matcher, which
  it is. The contract is projection's: an adapter that does not
  understand the field must THROW, never return rows without the
  aliases, because a silently absent alias decodes as a wrong value. An
  adapter that cannot project natively lowers the arm the way
  `lower-projection` lowers projection (column-rooted entries evaluated
  client-side through the matcher, scalar entries refused); that plugin
  learns the arm. `Lower`'s gate walkers include the entries (a scalar
  leaf gates on `scalarSubqueries` like every scalar position); the
  rewriting plugins pass the entries through or map their scalar leaves,
  as they do projection entries (`lower-scalar-aggregates` learns `$a:`
  as it learned `$p:`); `translate-driver-dates` learns the alias the way
  it learned `$g:<index>`.
- **Core decode** (2026-10-14; replaces "stripped from the row"). The
  column decode ignores excess keys and the raw row stays in record
  state, exactly how `$agg:` aliases ride parent rows today; entries are
  read from the raw row by alias. Nothing is stripped.
- **The buckets form moves onto the arm** (2026-10-14), ALL derived keys,
  not only opaque ones. This is a behavior change for evaluable
  derivations: the key is computed by the database instead of the
  matcher. It is the right one, because the group statement already
  evaluates keys in the database and the two forms must agree; the
  parity divergences derived-values.md documents (a `timestamptz` cast
  reading the session zone, say) then fall on the same side in both
  forms. The opaque refusal in `Lower.assertEvaluable` survives only for
  derived preload serving, where no statement runs.
- **Aliases never touch SQL.** `$a:<index>` is synthesized (Postgres
  silently truncates identifiers at 63 bytes); the caller's chosen name
  is a TS property only. The surface's remaining obligation is
  type-level: refuse an alias that collides with a column (or another
  annotation) as a record member, since width subtyping alone will not
  catch it (`Inst & { n: number }` where `n` is a column silently
  intersects).
- **Decode codecs: the entry-codec table as built** (`decodeAggregate`:
  count fixed-integer, sum/avg fixed-numeric, min/max and singular-path
  columns through the column's own codec, derivations through the
  output column). The singular-path wrinkle (the IR carries only the
  model NAME; `modelByName` walks the association steps to recover the
  class) is already built for projection and is inherited, not a new
  obligation.
- **Typing: an intersection member, never a column.** No rename
  obligation (the member name is the author's own key; the value picks
  rename through their refs), not settable, no dirty-state interaction.
  Annotated records serve preloads exactly as their un-annotated selves
  do: the member is outside the column set, so subset-identity is
  untouched.
- **Storage: the value lives in record state, beside aggregate preloads,
  and serializes through one serializer rule under the loaded-only rule
  json.md already promises** (2026-10-14). The exploration assumed own
  enumerable members and nothing else. Since then json grain 3 settled
  the record world on state-backed, non-enumerable getters, and the
  serializer emits columns by name plus served branches from record
  state; it never walks own properties. So state bookkeeping is needed
  under any option, or the strongest residual (computed values in
  payloads) does not happen. Whether the value is ALSO visible to plain
  JavaScript is the `enumerable` setting, next.
- **Visibility: a declared `enumerable` setting, per spec over a
  program default, built-in default `true`** (2026-10-14). TypeScript
  cannot see enumerability: the record type is `Inst & { readonly n: T }`
  either way, so under a hidden member `({ ...rec }).n` is typed `T` and
  undefined at runtime, the lie association handles already carry. The
  setting is therefore runtime-only and lives with the plain
  configuration (`Orm.configure({ annotations: { enumerable } })`, the
  `polymorphic.delimiter` precedent), never in the type-affecting
  registry settings. Per spec it is the second argument,
  `Preload.annotate(model, pick, { enumerable })`, a CLOSED bag on the
  `Scope.Options` precedent; the verb sugar passes the same bag through.
  Granularity is per spec, not per entry: one visible and one hidden
  member are two specs, which composition merges anyway. The word is
  `enumerable` because it is the exact JavaScript mechanism and promises
  precisely what it delivers (`Object.keys`, spread, `structuredClone`,
  snapshot output, `console.log`); any other word would be explained in
  terms of it. `true` defines a read-only own DATA property (a data
  property so snapshot tools print the value, not a getter marker; an
  assignment throws in strict mode, which keeps "not settable" honest).
  `false` defines a non-enumerable getter reading state, the association
  handle shape. The built-in default is `true`: it is the one setting
  where the type and the runtime agree on spreads, so the default adds
  no second instance of the association lie, and it is the setting that
  makes the denormalization path fully invisible. A team that wants
  association-like behavior flips it once; one internal value opts out
  per spec. The setting is part of a definition's identity (see
  "Conflicts"). It never reaches the serializer: `toJSON` emits every
  annotation under the loaded-only rule regardless, and keeping a value
  out of a payload is redaction, json.md's serializer options-tree
  follow-up, which applies to columns equally.
- **The face: `Preload.annotate` is the primitive; the relation verb is
  sugar** (2026-10-14, contender 2). `SomeModel.annotate(pick)` is
  `SomeModel.includes(Preload.annotate(SomeModel, pick))`, one
  mechanism. A spec sits anywhere a preload spec does, root or nested,
  which is why the arm rides every level. **The pick runs at include
  time, never at spec creation** (2026-10-14): a spec stores the pick
  unrun, and `resolveIncludes` runs it against the resolving position's
  model, folding keys last-wins in composition order. Specs live at
  module scope beside their class, and a pick that walks an association
  reflects its target; run eagerly, that is the TDZ crash under a
  circular import that lower-scopes refuses mount-time reflection for
  and that `Preload.aggregate` avoids by resolving at include time. The
  cost is that an empty pick or a runtime member collision surfaces at
  the first query instead of at import, which the type level already
  catches for the common case. Conflicts are the next section. The root-slot generalization the exploration sized (root
  annotations under an internal symbol key in the merged include tree,
  the `recordsKey` pattern) is the spec face's root position.
- **Gating and parity are inherited**: `nodeHasScalar` already gates
  aggregate nodes on `scalarSubqueries`; matcher evaluation is the shared
  scalar fold; a serving matcher without table access degrades to a
  lazy query, like every scalar position.

## Conflicts (decided 2026-10-14)

Four classes, two rules: a key may never shadow something the record
already has, and between annotations the last definition wins.

- **An annotation key against an existing member of the record:
  REFUSED.** "Existing member" is wider than column names: columns,
  association members, user methods and getters on the class (a
  `fullName` getter), and the record surface core adds (`include`,
  `toJSON`). All of these collide at runtime too, since defining an own
  property shadows a prototype getter or method. Type level, at the
  declaration site: a pick key in `keyof RecordType<Inst>` maps to the
  existing refusal channel, `Orm.TypeError<...>`, a readable message
  instead of the silent intersection (`Inst & { amount: number }`
  compiles, and `{ name: number }` over a text column becomes `never`
  without a word). Runtime backstop at resolve, before any row loads:
  the key is checked against the model's columns, associations and
  prototype, for specs built through `any`. Database names are not
  members: a key `parent_id` beside a property `parentId` is no
  conflict, and row aliases are positional so nothing meets in SQL. This
  refusal is what makes the denormalization path safe: when `n` becomes
  a real column, the spec defining `n` fails to compile at its
  definition site; delete it, and every `rec.n` access site keeps
  working unchanged. The collision is the migration signal.
- **Two keys inside one pick.** TypeScript already refuses a duplicate
  key in an object literal. Nothing to build; the verb sugar's pick is
  one literal.
- **The same key across annotations at one level: LAST WINS, runtime
  and type alike.** The merged member's type is the type of the last
  definition, not a union or intersection, and its `enumerable` setting
  is the last definition's too. "Last" is composition order: array
  order inside `includes([a, b])`, then chain order (`.includes(a)
  .includes(b)`, `.annotate(x).annotate(y)`, the verb normalizing to a
  spec like any other), the same order the record-branch merge already
  folds. Type level this is object-spread semantics over the annotation
  map (`Omit<A, keyof B> & B`), runtime a map assignment; the two cannot
  disagree because both read one order. Identical definitions need no
  dedupe rule: the later one simply replaces the earlier, and the
  statement carries one entry per key. The trade-off, recorded: a
  same-key collision between separately authored specs is silent, which
  is the rule every JavaScript author already knows from `{ ...a, ...b
  }`, and the alternative (refusal) would have had to be runtime-only
  for most cases, since the type level sees value TYPES, not definitions
  (`things.count()` and `things.active().count()` are both `number`).
  Rejected with it: a structural identity phantom per annotation (verb,
  column, scope set, the served-aggregate encoding) to make refusal
  type-level; heavy, and still blind to derivation arguments.
- **Across levels: no conflict.** A key on the root and the same key on
  `things` name members of different records. SQL never conflicts
  anywhere: `$a:<index>` is positional per fetch, and aggregate preloads
  keep their own `$agg:` namespace on the same rows.

**The member refusal is a refused ARGUMENT on the `includes` overload,
not the member's type at the use site** (probed 2026-10-14, probe
deleted). The shape is `where`'s `ValidTags` pattern: a third
intersected constraint, `RefuseMemberCollisions<Inst, I2>`, maps every
annotation key in the literal to `unknown` and a colliding key to
`Orm.TypeError<...>`, so the literal fails to satisfy its own
constraint at the offending key. Findings, against the real `User`
fixture, `RecordType` and `MergeIncludes`:

- The error lands on the colliding key's value inside the argument and
  reads `Entry<number>` is not assignable to `Entry<number> &
  TypeError<"annotation \"email\" collides with an existing member of
  the record">`. Columns, association members, and `toJSON`/`include`
  are all refused; a database name (`payment_methods`) passes.
- Last-wins folds at the type level as object-spread over the
  annotation map (`Omit<A, keyof B> & B` under the symbol key), beside
  `MergeIncludes` for the association branches: `n: number` then `n:
  boolean` across two calls yields `boolean`, with the earlier type
  gone, and a real `paymentMethods` branch in the same literal still
  merges and serves.
- An `any` tree degrades silently, with no refusal and no blow-up.
- Cost: about 700 extra instantiations over ten calls, under one percent
  of the program; the recursion limiter never engaged. The use-site form
  was not probed because it cannot error until the member is read, so
  the argument form wins on both counts.

Build obligation the probe surfaced: `MergeIncludes` folds every key of
both trees, symbol keys included, so the annotation slot needs its own
arm there (object-spread, not the branch merge) or the map would be
folded as if it were a child tree.

**Second probe round, 2026-10-14 (probes deleted): nested refusal, the
door, the verb, the typed spec.** Against the real fixtures with the
slot added to `Includes` and the members added to `RecordType`, the
planned edits:

- **Nested refusal is type-level, lazily, with the path in the
  message.** The walk is a mapped object over the literal's association
  keys (evaluated only when compared, never eagerly): at each level a
  SHALLOW check of that level's slot keys against the target's members
  yields `Orm.TypeError<"annotation \"paymentMethods.status\" collides
  with an existing member of the record">` intersected at that branch,
  then the walk recurses into the branch value (an array branch maps
  element-wise). Two levels down and inside an array branch value both
  refuse with the full path; a key that is a member of the ROOT but not
  the target passes nested. Cost about 2k instantiations per distinct
  call shape, identical calls cached. One elaboration gap, recorded: for
  a bare spec directly under an association key (no array, no sibling
  children) tsc's console elaboration picks the branch union's array arm
  and prints "not assignable to readonly [SingleIncludeValue, ...]",
  with the path-carrying `TypeError<...>` present only in the summary
  line of the target type (editors show it in full; tsc elides it). The
  array-branch and deeper forms elaborate the message directly.
  REJECTED: an eager variant that folds every collision into one
  `TypeError` on the whole argument. It gives the ideal message in every
  form but costs about 12k instantiations per distinct call shape (six
  times the lazy walk) because the walk runs per overload candidate, and
  it tripped the recursion limiter until two guards were added (an
  `any` short-circuit, and descending only into REQUIRED keys so the
  all-optional constraint never cycles the association graph). Both
  guards carry over to the lazy walk.
- **The door is two overloads, not a union** (see "The include door").
  The rename rig settled it: renaming an association reaches the literal
  through a plain array parameter's elements (first and second) and
  through a variadic form, and does NOT reach an array element whose
  contextual type is the union `Tree | readonly Tree[]`, in either
  argument position. (The variadic form was then dropped: it cannot
  take an array per argument without that union, and a door where
  arrays work in one position and not another is not worth it.) A column rename reaches an annotation pick's ref
  (`(a) => ({ f: a.fullName })`) through the typed spec.
- **The verb refuses on the pick's return type** (`R &
  RefusePick<Inst, R>`): the error lands on the colliding entry's ref,
  "ScalarRef<number> is not assignable to ... TypeError<...>".
- **The typed spec through the real `WhereRefs`/`ProjectionPick`/
  `ProjectedValue`** types members as projection types them: `count` is
  `number`, `sum` is `number | null`, a singular path is `T | null`, a
  column keeps its literal union. Last wins types across the array
  overload and across chained calls.
- **`any` degrades** at every door, nested, and on the verb's pick.

## The contenders (decided 2026-10-14: contender 2, with 1 as its sugar)

1. **Relation verb only** (`SomeModel.annotate(pick)`): ad-hoc,
   per-query. No spec composition means no cross-spec collisions (one
   author, one object literal; TS refuses duplicate keys) but also no
   reuse: the definition re-spells at each query. With the arm built,
   this face is a thin layer: a pick resolver, the intersection type,
   the member-collision check.
2. **`Preload.annotate` as the primitive, the verb as sugar**: the
   exploration's framing ("one mechanism, designed once"). Buys spec
   reuse and root-capable composition (the root-slot generalization);
   the exploration's alias-collision risk is answered by last-wins
   ("Conflicts"), not by its three mitigations.
3. **The whole-record pick entry**, projection.md's former open
   question: `select((m) => ({ rec: m, n: m.things.count() }))`
   subsumes annotations from the VALUE side. A different animal on
   inspection: the result is a projected row CONTAINING a record, not an
   extended record; spreads and serialization see `{ rec, n }`, not a
   record with a member, and whether handles and preload serving survive
   inside a projection row is its own question. Recorded because it
   needs no record-world type dimension at all.
4. **Don't build**: aggregate-preload verbs plus ordinary named
   functions (the exploration's null alternative) cover everything
   except the residuals below.

**Decision (2026-10-14):** contender 2, with contender 1 offered as
sugar over it (the verb normalizes to a root spec). Contender 3 is not
an annotation route; if it is ever wanted it is a projection feature.
Contender 4 is superseded: the arm exists for core regardless, so the
face costs its type dimension and the member-collision check, nothing
more.

## The residuals (what only annotations deliver)

- **Serialization**, the strongest concrete want: json.md's `toJSON`
  serializes columns and served branches, never verb demands; an
  annotation is the only shape that embeds a computed value in a payload.
- **The denormalization path**: an annotation can become a REAL column
  (counter cache) without touching any access site.
- **Singular-path columns on records** without loading the associated
  record: saves bytes, not queries.
- **Order-by-X-and-show-X** in one definition (ordering by a scalar or a
  derived value exists; the sorted-by value is invisible on results
  without re-demanding it).
- **Enumerability for reflection and data-driven tooling**: under
  `enumerable: true` only. A hidden member is as invisible to iteration
  as an association handle, and discovery for tooling belongs to
  metadata, the `Model.columns`/`Model.scopes` precedent.

## The risks

Silent same-key override under composition (last wins, by decision;
contender 2 only); stale-value
trust at column-grade credibility (closed at the root by the arm, since
the value rides the row's own statement; nested values still ride the
node's fetch, which is as fresh as the included rows themselves);
record-shape non-uniformity (forecloses a future identity map;
`Model.is` narrowing drops members); per-spec type instantiation cost.
The writes footgun the exploration listed (enumerable members riding
`create({ ...record })` spreads) exists only under `enumerable: true`,
and is weaker than first stated: spreading a record into a
write already carries `id` and timestamps, so a create door must refuse
unknown keys at runtime regardless, and that rule refuses an annotation
key for free.

## Triggers (build when one fires)

- **Real payloads wanting computed values embedded**: json.md grain 3's
  own revisit note (the AR `methods:` analogue) and this doc are the
  same conversation.
- **Serializer or UI code in anger**: long access chains or root-level
  computed values being hand-assembled.
- **Writes/counter-cache work**: the denormalization pro depends on that
  neighbor existing.
- **A wire-thin client adapter** where trimming records to path scalars
  matters on the wire.

The exploration's remaining trigger, "starting projection.md's
`annotate` work", is retired: projection ships the value world without
annotations, by decision (2026-07-11). The derived group key is not a
trigger either: it is the arm's first user and is decided above.

## Naming (decided 2026-10-14)

`annotate`, for the spec (`Preload.annotate`) and the verb alike, over
`with`/`compute` (projection.md's open list). "Annotation" is the concept
word (the exploration established it; Django's term for exactly this
semantic), and the two faces must share one name since the verb is
sugar over the spec. The `select` allocation is unaffected: projection
keeps `select`, the meaning SQL, Kysely, and Prisma users expect, which
is what pushed this feature to a distinct name in the first place.

## The include door (decided 2026-10-14, revised twice the same day after the probes)

`includes` takes one argument: a tree, `includes(a)`, or an array of
trees, `includes([a, b, c])`, as two overloads. The array folds left to
right exactly as chained calls fold (the `NormalizeValue` fold, now at
the root too), one level deep, the same grammar an association key's
value already speaks. A spec is a tree carrying the annotation slot
under an internal symbol key, so a bare spec and a child tree pass
through either overload. Why two overloads and not one parameter typed
`Tree | readonly Tree[]`: rename linking rides the contextual type, and
the rename rig showed an array element loses it under the union while
keeping it under a plain array parameter. Why no variadic overload: it
probed green on its own, but it cannot take an array per argument
without that same union, and a door where an array works as the sole
argument but not beside another is a rule a developer would have to
learn; one tree or one array is the whole rule. The verb
`annotate(pick, options?)` is `includes(Preload.annotate(Self, pick,
options))`.

**Third probe round, 2026-10-14 (probes deleted): the array form at
every level.** Root array overload: a rename reaches the second element
too, not only the first. Nested array branch values, `{ books: [a, b]
}`, the form the association positions have accepted since aggregate
preloads: a rename reaches the FIRST element and does NOT reach the
second, a pre-existing gap independent of annotations, never pinned
because the rig only covered single nested trees. Cause: the branch
value type is a fixed union of one demand and a tuple of demands,
`Single | readonly [Single, ...Single[]]`, so the second element's
contextual type comes through the rest arm of a union, where linking
is lost, while the root overload maps the inferred tuple element-wise
(`Trees[K] & Tree`) and keeps it. The fix, probed green for the first
element, the second element, and the branch key: the same per-element
mapping applied to array branch values through one more intersected
constraint on the argument, a lazy walk over the literal that maps each
array element onto the target's single-demand type and recurses. It is
the same walk shape as the nested collision refusal, so the build folds
both into ONE walk (`LinkIncludes<Inst, Tree>`: per level, refuse
collisions and link array elements). The rig gains a pin for the second
element of a nested array. A fourth round closed the remaining
uncertainty: with the REAL per-element type (the single-demand union:
scope expression, scoped value, aggregate marker, child tree) rather
than the plain tree the first fix used, renames reach the second
element at depth one, the second element of an array nested inside an
array element at depth two, the inner branch key, a plain tree sitting
third beside a scoped and an aggregate element, and the children of a
scoped element at index one. The array form has no known rename gap at
any level once the walk is built.

## As built (2026-10-14)

Everything above was built as decided; this section is the record of
names and of the deviations the build took.

**The arm.** `Query.Annotations = { entries: readonly StatementOperand[] }`,
carried as `Select.annotations` and as `annotations` on the plain
`IncludeNode` arm (hasMany, hasOne, belongsTo); each entry comes back
under `$a:<index>`. `Lower` gates scalar entries at every level through
one `pseudoConditions` walk shared with order and projection entries.
The kysely adapter appends the entries to the row-loading select of each
level (`selectRows`); FakeAdapter evaluates them per attached row through
the matcher. `Query.Annotations.mapScalarConditions` is the per-position
walk the four synchronous rewriting plugins (flatten-scopes,
forward-scopes, lower-scopes, lower-composite-comparisons) call;
lower-uncorrelated-subqueries has its async twin, and both detector-bearing
plugins see annotation scalars root and nested. lower-projection strips
the field at every level, evaluates column-rooted entries client-side,
and refuses scalar entries by name; lower-scalar-aggregates decorrelates
ROOT scalar entries through one group round trip per entry (the inner
residue's aliases are renumbered onto the full list) and refuses nested
annotation scalars with its include-node refusal (v1); translate-driver-dates
converts `$a:<index>` by the entry's kind at every level, a derived
select by its declared kind. An adapter that drops the field is caught
on the decode side too:
`Relation.annotationValue` refuses a missing alias by name.

**The buckets form.** `groupBy(...).all()` sends every derived key as an
annotation entry and reads it back by position; an opaque derivation is
no longer refused by core (the database, or an in-memory adapter's
matcher, is the executor). A relation's own annotations come first in
the statement's list and the derived keys follow, so the two never share
an alias.

**The face.** `Preload.annotate(Model, pick, { enumerable? })` returns
`{ [annotationsKey]: [{ pick, options }] }`; the pick runs at include
time in `Relation.resolveAnnotationSpecs`, which classifies entries
through `resolveProjectionEntry` (now carrying `schema`), folds keys
last-wins, refuses an empty pick, a non-object pick (bare column,
scalar, or derived ref), and a member collision (`assertNoMemberCollision`:
columns, associations, `include`/`toJSON`, and anything `in` a fresh
instance, so getters, methods, and own class fields). The resolved tree
carries the entries under `annotationsKey` and the specs under
`specsKey`; `buildSelect` and the plain and through nodes emit them.
`Record.storeAnnotations` decodes by position into
`RecordState.annotations` and defines the member: an own read-only data
property when enumerable (per spec, else `Orm.config.annotations.enumerable`,
else true), a hidden getter otherwise. `record.include` re-runs the
stored specs merged with the new demand. `relation.annotate(pick,
options)` and the static are `includes(Preload.annotate(Self, pick,
options))`. `toJSON` emits every annotation through its entry's schema.

**Types.** `AnnotationEntry<T>`, `AnnotationsOf<I>`, `AnnotationMembers<I>`
(intersected onto `RecordType`), `AnnotationTree<R>` (the slot a pick
contributes, shared by the spec and the verb), `RefusePick<Inst, R>` (the
verb's refusal on the pick's return type), `LinkIncludes<Inst, Tree>`
(the door's third intersected constraint: the nested collision refusal
with the path in the message, plus element-wise linking of array branch
values), `FoldIncludes<Trees>` and `IncludeTrees<Inst, Trees>` (the
array overload). `MergeIncludes` folds the slot by object spread.
`Serialize.Record` carries the members through `Value`.

**The include door.** Two overloads on `includes`, `record.include`, and
the static: one tree, or one array of trees. `Includes<Inst>` now says a
tree is never an array (`[Symbol.iterator]?: never`) and names its model
through the `specKey` phantom, because the single-tree parameter
intersects the link walk, which is not a weak type, so the weak-type
check alone no longer rejected a tuple or a foreign spec.

**Deviations from the plan, each pinned by a test:**

- The door's link walk refuses but does not descend a scoped value
  (`Model.scoped(expr, children)`, a bare expression): descending from
  the door resolved the `Model.scoped` call before its target was
  inferred and broke a pre-existing rename pin. The bisect: a
  conditional on the branch value type inside the mapped type's KEY
  clause defers the whole key set; in the value position it is fine. The
  walk for scoped children rides `Model.scoped`'s own `children`
  parameter instead, the call that owns their contextual type (probed
  2026-10-15): a collision inside scoped children is refused with the
  path, and a nested array inside them links every element. The rig pins
  both.
- `Preload.spec` carries the walk too (probed 2026-10-15). The first
  attempt lost the spec-model mismatch refusal, because that refusal
  was never explicit: it rode TypeScript's weak-type rule, which the
  walk's non-weak `{}` defeats, and the constraint's fallback hides the
  real argument. The refusal now lives in `Includes<Inst>` as a
  `specKey` phantom (`{ prototype: Inst }`), which a foreign model's
  class cannot satisfy, so every door and `Preload.spec` refuse it by
  the same line. The same mechanism explains the non-iterable marker
  below.
- An entry typed `unknown` (a pick written over `any` refs) skips the
  type-level collision check; the runtime twin still refuses.
- Record columns are brand-carrying on bare records too, so an
  annotation over a column types as projection types it (the column's
  own type), not as a bare literal union.
- Follow-ups closed 2026-10-15: translate-driver-dates converts a
  derived singular select by the derivation's declared kind and walks
  each include level once per statement (children gathered across
  parents, a shared belongsTo object converted once);
  lower-scalar-aggregates classifies value-position entries once, in
  dispatch (`classifyEntries`), and hands the shapes to both plans;
  lower-projection annotates a belongsTo child shared by several
  parents once (a visited set, pinned against the kysely adapter's by-id
  attach); `Preload.Resolved` and `Preload.fn` over an annotation spec
  work (the `SpecArgsLiteral` gate skips the slot like the model
  phantom, where it previously walked into the entries and cycled).
