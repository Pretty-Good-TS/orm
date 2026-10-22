# Polymorphic tags: the union id column, the subset rule, the ref reader, the widened stamp, "both" refused everywhere, and the deferred minors

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (inline, one context) with superpowers:test-driven-development. Steps use checkbox (`- [ ]`) syntax. Run `/code-review` over the diff after Task 6 and over the whole diff after Task 8, and fold in what it finds, each fix RED then GREEN. Never commit.

**Goal:** Close the polymorphic reference gaps the has-side inverses build left: a polymorphic id column is typed as the union of its targets' ids (so `user.id` passes in and `note.subjectId` does not pass into `User.find`), the picked columns of a polymorphic member carry their names at the type level, a reader on the handle exposes the stored reference without a load, and "both the member and its key" is refused on every write door regardless of nullability. Then the small cleanups two reviews deferred.

**Design (settled with the user 2026-10-23; do not reopen):**

1. **The id column is a `Schema.Union` of single-target foreign keys.** `Column.foreignKey` stays one target (Effect's stacked brands mean "and", so two identity brands on one column would mean "both", never "either"). `subjectId: Schema.Union([Column.Int32.pipe(Column.foreignKey(() => User)), Column.Int32.pipe(Column.foreignKey(() => Team))])`. The spread `Column.PolymorphicRef.columns("subject", () => [User, Team])` emits exactly this for its id column (with `Column.foreignKey(Model.self)` for a `Model.self` target); `columns.id(base)` picks the base every member is built from. A `Column.oneOf(...)` sugar may come later and must build this same union; it is not in this plan.
2. **`Column.info` folds a same-kind union**: when every member is a column of one kind, the folded info has that kind, the members' tag targets merged, and the members' metadata (`primaryKey`, `generated`, `default`, `immutable`, `lockVersion`, `generate`, `int64Mode`, `numeric`, `dbType`, `literals`, `order`, `sortKey`, `jsonNull`, `meta`) taken from the members; disagreement between members on the kind or on any of those flags is refused by name at `info` time (a column cannot be both generated and not). This is the ONE runtime change the union needs: the type readers (`TagOf`, `KindOf`, `Untagged`, `Unkinded`, `Named`, `NameOf`, `IsDiscriminator`, `Nullable`) are distributive conditionals or map over `Schema.NullOr`, which Task 1 probes.
3. **The subset rule in `TagsAgree`** (Relation.ts ~369): a value passes a tagged column when every tag the value carries is one the column carries, `[Exclude<TagOf<Value>, TagOf<Column>>] extends [never]`; it was `Extract` (any overlap). `user.id` (tag `User.id`) into `subjectId` (tags `User.id | Team.id`) passes; `note.subjectId` (both) into `User.find` (`User.id`) is refused; a single-tag column against a single-tag value behaves as before.
4. **The stored reference is a reader on the polymorphic HANDLE**: `note.subject.ref` is `{ readonly type: "User"; readonly id: User["id"] } | { readonly type: "Team"; readonly id: Team["id"] } | undefined` (undefined when the reference is null), read off the row with no load, typed per target so `ref.type === "User"` narrows `ref.id`. It lives on the unloaded handle (exact and accepting forms' lazy arm); a loaded member is the record union itself and has no `ref` (narrow with `Model.is` or `instanceof`). Record-level correlation (`if (note.subjectType === "User")` narrowing `note.subjectId`) is impossible and is not attempted: a record is one mapped type.
5. **The stamp widened.** `Define.Owned` stamps a column when it carries an identity tag OR the `orm/discriminator` brand OR the `orm/polymorphicRef` brand (`Column.Named`'s condition widens). The single-column presets take the targets thunk like the spread: `Column.PolymorphicRef.delimited(() => [User, Team])`, `Column.PolymorphicRef.delimited.delimiter("|")(() => [User, Team])`, `Column.PolymorphicRef.json(() => [User, Team])` (the annotation `orm/polymorphicTargets`, as `discriminator` already carries; the babel transform rewrites the classes inside that thunk like `discriminator`'s). `PolymorphicBelongsTo<Ts, Key, TypeKey = never>` carries the picked type column's value type beside the id's (the `{ type, id }` overload fills both; `{ ref }` fills `Key` only). `Payload.ReferenceKeyColumns` and `RoutedMembers` for a polymorphic member read the stamped names (`NameOf<TypeKey> | NameOf<Key>` for the columns layout, `NameOf<Key>` for a ref) before the convention names `<member>Type | <member>Id | <member>Ref`.
6. **"Both" is refused on every door.** A new `Payload.NoDoubleReference<Inst, C>`: for every belongsTo and polymorphic member, required or optional, supplying the member AND any of its key columns in one payload is refused by name (two sources of truth), on `create` (statics, relation, `Target.values`, handle `create` for the child's OWN references, `ChildValues`), on `record.update` and `Target.changes`. `RequiredReferences` keeps only the "neither" half, for required members on create. The runtime disagreement refusal (`Write.disagreement`) stays for nested slot ELEMENTS, the one position the type does not fold.
7. **Probe before building** (Task 1): `Column.info` over the union and over `Column.Nullable(union)`; `Column.Named` over the union; `Column.Nullable` over the union; the babel transform on a hand-written union (`Column.foreignKey` is already recognized per call, confirm inside `Schema.Union([...])`) and on the presets' new thunk argument.

**Minors folded in (Task 7), from the two ledgers, each judged worth doing:**
- `Write.serveParent` computes the routing and materializes the parent once per branch, not once per child.
- The dead `{ kind: "ref" }` arm of a has-side item in `resolveChildren`/`materializeNode` is deleted.
- `Reflect_.inverseMember` memoizes the resolved member per descriptor once the inverse's target is settled, so `polymorphicRouting` and `hasForeignKey` do not re-run its checks per call.
- `RoutedMembers` tests the stamped picked key before the convention `${M}Id`; the `SameTypeAs` fallback (unreachable since `OwnForeignKey` refuses an untagged pick) and `InjectedOf`'s unused `Owner` parameter are deleted.
- `Write.injectedDisagreement` and `Write.disagreement` become one helper taking the message.
- The column-level `onUpdate` flag rides the `orm/generate` phantom beside `row` (`Column.Generate<S, E, R, Row, OnUpdate>`, `Column.generate(make, { onUpdate: true })` sets it, `Column.updatedAt` carries it; reader `Column.IsUpdateGenerated<V>`), so `Payload.DefaultUpdateSet` counts a supplied `updatedAt` as written and an upsert narrows it.
- `Write.transactional`'s what/why text moves into `Orm.transactionOver(base, use, naming?)` as an optional third argument `{ what: string; why: string }`, so one refusal text serves both paths; `transactional` becomes a thin call.

**Not in this plan (deferred, on record):** the exactly-one-of fold over nested slot elements (design point 6 keeps the runtime refusal there); `Column.encode`'s full encode on read-side callers (no measured cost); association `dependent` on delete; the `hook-this-is-draft` lint rule.

**Spec and records to read first:** this plan; docs/implemented/renamable-references.md (`Column.PolymorphicRef`, the stamp as amended 2026-10-22); docs/implemented/writes.md §3 and §15; docs/implemented/has-side-inverses in inverse-associations.md's addendum; `.superpowers/sdd/2026-10-22-has-side-inverses/progress.md` for the minors' context.

## Global constraints

- Never commit. The user commits.
- Writing style (memory `writing-style.md`): no em dashes, no all-caps emphasis, plain educated voice, in comments, docs and test names.
- Only properly formed tests live in the repo; probes are deleted once they answer, findings go in the ledger and the doc.
- Declared over inferred; the schema is the authority; refusals by name.
- Homomorphic mapped types; every key a user writes is a property key. The rename rig (`tests/rename`) must pass; Task 8 extends it.
- Baseline 2026-10-23: 1430 tests, `mise exec -- pnpm typecheck` (slow: long timeout, redirect to a file, read the tail) and `mise exec -- pnpm lint` clean. Keep all three green at every task end. Quick loop: `mise exec -- pnpm vitest run <files> --typecheck=false`.
- Re-read a region before editing it; the user edits between tasks and their edits are intentional.
- Ledger: `.superpowers/sdd/2026-10-23-polymorphic-tags/progress.md`, first line `# SDD ledger — plan: docs/superpowers/plans/2026-10-23-polymorphic-tags.md`. Every deviation as `Task N: Ruling: <what> — <why> — <cost if wrong>`; every task's completion line with the test command and result.

## Task 1: probes

**Files:** a throwaway `sandbox/_probe.ts` (and a throwaway babel fixture if needed), deleted at the end of the task; findings in the ledger.

- [ ] Type probe, against the real `Model.define`: a model with `subjectId: Schema.Union([Column.Int32.pipe(Column.foreignKey(() => User)), Column.Int32.pipe(Column.foreignKey(() => Team))])`, nullable and not. Pin that `Column.TagOf<Inst["subjectId"]>` is `"User.id" | "Team.id"`, `Column.KindOf` is `"int32"`, `Column.Untagged` is `number`, `Column.Named` (through `Owned`) stamps it and `NameOf` reads `"subjectId"`, `Column.Nullable` around the union keeps all of that under `| null`, and `Association.IdColumn` accepts it as the `id` picker's value. Record which readers needed a change (expected: none).
- [ ] Runtime probe: `Column.info(union)` today (expected: no kind, no tags, since `info` reads the top node's annotations; this is what Task 2 fixes), and `Column.info(Column.Nullable(union))` (the `nullableMember` reader sees a three-member union).
- [ ] Babel probe: the transform on `Schema.Union([Column.Int32.pipe(Column.foreignKey(() => User)), ...])` rewrites both thunks (expected: yes, each `foreignKey(...)` call is matched on its own); on `Column.PolymorphicRef.delimited(() => [User])` and `.json(() => [User])` (expected: NOT rewritten until Task 5 adds the recognizers).
- [ ] Delete the probe files; ledger the findings as `Task 1: Finding: ...` lines.

## Task 2: the union id column

**Files:** src/model/Column.ts (`info` ~1789: the fold; `PolymorphicRef.columns` ~660: the id column becomes the union; `PolymorphicRef.Spread`'s `Id` type becomes the union type), tests/runtime/polymorphic-ref-columns.test.ts, tests/types/polymorphic-ref-columns.test-d.ts, tests/runtime/columns.test.ts.

- [ ] Pins RED: runtime: `Column.info` of a same-kind union reports the kind and the merged tags (`["User.id", "Team.id"]`, thunks resolved lazily as today), of `Column.Nullable(union)` likewise, and of a union whose members disagree on kind (`Int32 | String`) or on `generated` refuses by name; the spread's id column folds the same way; `Model.columns(Note)` shows it. Type: the spread's `subjectId` is tagged with every target's id (`Model.self` included as the model's own tag after `Owned`), kind `int32`, and `columns.id(Column.Int64.bigint)(...)` builds the union over that base.
- [ ] `Column.info`: when the (non-null) node is a `Union` whose members each have an `orm/kind`, fold as the design says; `nullableMember` keeps handling `NullOr(union)` (a `Union` of a `Union`? check how effect 4 nests `NullOr` over `Union`; the probe tells). The spread builds the union from the targets thunk: one member per target, `base.pipe(Column.foreignKey(() => target))` (a `Model.self` target becomes `Column.foreignKey(Model.self)`); the targets thunk is read at define time, which is exactly when `discriminator` reads it today.
- [ ] Suite, typecheck, lint green.

## Task 3: the subset rule

**Files:** src/model/Relation.ts (`TagsAgree` ~369), tests/types/foreign-keys.test-d.ts, tests/types/polymorphic-ref-columns.test-d.ts.

- [ ] Pins RED: `Note.where({ subjectId: user.id })` and `Note.create({ ..., subjectType: "User", subjectId: user.id })` typecheck; `User.find(note.subjectId)`, `User.where({ id: note.subjectId })` and `PaymentMethod.create({ userId: note.subjectId, ... })` are refused by the tag message; a single-tag column against a value of another model's tag is still refused; an untagged value into a tagged column is still accepted (the rule is about tags the value carries).
- [ ] `TagsAgree` with `Exclude`. Suite, typecheck, lint green.

## Task 4: the `ref` reader

**Files:** src/model/Record.ts (`PolymorphicHandle` ~862: the lazy arm gains `readonly ref: ...`; the runtime polymorphic lazy handle: `ref` read through `Polymorphic.read` off the row, converted through `Polymorphic.targetId` with the target's id kind, `undefined` for a null reference), src/model/Payload.ts or Association.ts for the per-target `Ref<Ts>` type, tests/types/polymorphic.test-d.ts, tests/runtime/polymorphic.test.ts, tests/runtime/polymorphic-layouts.test.ts (all three layouts).

- [ ] Pins RED: type: `note.subject.ref` is the discriminated union above, `ref.type === "User"` narrows `ref.id` to `User["id"]`, the loaded member has no `ref`; runtime: the pair, delimited and json layouts each yield the `{ type, id }` with the id as the target's id column holds it (number, bigint, text), null yields `undefined`, no statement runs (`adapter.calls` empty), a malformed stored ref fails as the same `DecodeFailed` the load would raise.
- [ ] Implement. Suite, typecheck, lint green.

## Task 5: the stamp widened, the presets take targets, the polymorphic key names

**Files:** src/model/Column.ts (`Named` ~1370 condition; `PolymorphicRef.delimited`/`json` ~585-615 take `targets: () => readonly Target[]` and annotate `orm/polymorphicTargets`), src/babel.ts (~240: recognizers for `PolymorphicRef.delimited`, `PolymorphicRef.delimited.delimiter(...)(thunk)`, `PolymorphicRef.json`), tests/babel/transform.test.ts, src/model/Association.ts (`PolymorphicBelongsTo<Ts, Key, TypeKey>` ~228; the `{ type, id }` overload ~511 returns `PolymorphicBelongsTo<[...Ts], I, T>`), src/model/Payload.ts (`ReferenceKeyColumns` ~801 polymorphic arm; `RoutedMembers` ~408 polymorphic arm), src/model/Reflect.ts (`bindPolymorphic` ~347: a preset column's targets are checked against the member's targets the way `discriminator`'s are), every `delimited()`/`json()` site in tests/sandbox/docs (`grep -rn "PolymorphicRef\.\(delimited\|json\)"`), tests/types/writes.test-d.ts, tests/types/polymorphic-ref-columns.test-d.ts.

- [ ] Pins RED: type: a model with picked polymorphic columns under non-convention names (`kindCol: Column.PolymorphicRef.discriminator(() => [A, B])`, `refCol: union id`, member `thing = belongsTo.polymorphic([A, B], { type: () => this.kindCol, id: () => this.refCol })`) gets the exactly-one-of rule (`create({ thing: a })` ok, `create({ kindCol: "A", refCol: 1 })` ok, neither refused when required, both refused); the same with `{ ref: () => this.refText }` over `delimited(() => [A, B])`; `RoutedMembers` drops `thing` on `update({ kindCol: "B" })`; `Column.NameOf<Inst["kindCol"]>` is `"kindCol"`. Babel: the preset thunks rewrite. Runtime: a preset whose targets disagree with the member's targets is refused by name at reflection.
- [ ] Implement. Suite, typecheck, lint green.

## Task 6: "both" refused on every door

**Files:** src/model/Payload.ts (`NoDoubleReference<Inst, C>` beside `RequiredReferences` ~784; `RequiredReferences` reduced to "neither"; `HandleCreate`'s door; `ChildValues`), src/model/Define.ts (`create` ~252-276, `values`, and `update`-side doors if statics exist), src/model/Relation.ts (`create` ~1581-1597), src/model/Record.ts (`update` ~925), tests/types/writes.test-d.ts.

- [ ] Pins RED: optional belongsTo (`Note.subject` nullable, or a nullable-key belongsTo): `create({ subject: user, subjectId: 1 })` refused, `create({ subject: user, subjectType: "User" })` refused; `record.update({ paymentMethod: pm, paymentMethodId: 2 })` refused; `PaymentMethod.changes({ ... })` beside its key refused; `user.paymentMethods.create({ ...own reference member and key... })` refused for the child's own reference; `Target.values({ member, key })` refused; `update({ paymentMethodId: 2 })` alone and `update({ paymentMethod: pm })` alone pass; the "neither" refusal still only fires for a required member on create.
- [ ] Implement. **Stop: `/code-review` over the diff of Tasks 1 to 6; fold in (RED then GREEN); ledger the rest.**

## Task 7: the minors

**Files:** src/model/Write.ts (`serveParent` ~292, `resolveChildren`/`materializeNode` ref arm, `disagreement`/`injectedDisagreement` ~433-470, `transactional` ~832), src/model/Reflect.ts (`inverseMember` ~611 memo), src/model/Payload.ts (`RoutedMembers` ~395, `InjectedOf`, `DefaultUpdateSet` ~557), src/model/Column.ts (`Generate`/`Generated` ~1613-1653, `generate` ~1649, `updatedAt` ~1674, a reader `IsUpdateGenerated`), src/Orm.ts (`transactionOver` ~265, `noTransactions` ~237), tests/types/writes.test-d.ts (upsert narrowing of a supplied `updatedAt`), tests/runtime/nested-writes.test.ts (serveParent call-count pin through `adapter.calls`? no statements run; pin instead that two children of one branch share ONE parent record object), tests/runtime/hooks.test.ts or writes.test.ts (the no-begin refusal text names the write).

- [ ] Each minor with its own RED pin where behavior is observable (the upsert `updatedAt` narrowing; the shared parent record across a branch's children; the single refusal text; `RoutedMembers` with an unrelated `<member>Id` column beside a picked key not dropping the member); pure deletions (dead arm, unused parameter, duplicate helper) need none beyond the suite staying green.
- [ ] Suite, typecheck, lint green.

## Task 8: rename rig, docs, ledger

**Files:** tests/rename (a union id column's member tags rename with their classes; a preset's targets thunk renames; `.ref` reads rename nothing new), docs/implemented/renamable-references.md (`Column.PolymorphicRef`: the id column is a union of single-target foreign keys, the presets take targets, the stamp covers the three brands), docs/implemented/writes.md §3 and §15 ("both" refused on every door; the polymorphic key names from the stamp; the `ref` reader), README.md (the polymorphic section: the spread's id column type, `note.subject.ref`), docs/implementation-plan.md (a dated ledger entry listing the seven points and the minors), docs/implemented/effect.md §11 if a follow-up listed there was closed.

- [ ] Rig RED then GREEN; docs; ledger entry.
- [ ] Suite, typecheck, lint green. **Final `/code-review` over the whole diff; fold in; ledger.**

## Review focus (what the tests above do not exercise)

- `Column.info` on a union whose members are `Column.decodeTo` custom columns or temporal columns of one kind: the fold must carry the codec annotations the members share and refuse ones they do not.
- The subset rule against `Model.self`: a self-tagged union member becomes the model's own tag after `Owned`; `TagsAgree` must see the rewritten tag, not `orm/self`.
- `.ref` under the accepting form (`Model.RecordType<Note>["subject"]`): the loaded arm is the record union; the lazy arm carries `ref`; a parameter typed accepting must not read `ref` without narrowing.
- `NoDoubleReference` on a nested `Target.values({...})` element: the design keeps that to the runtime; confirm no type-level fold was accidentally added that walks the slot union (the non-distributive rule from writes.md §15).
- The `onUpdate` flag on the phantom under `Column.Nullable(Column.generate(...))`.
