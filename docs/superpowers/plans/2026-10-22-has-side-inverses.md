# Has-side inverses, Column.foreignKey, the key-name stamp

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans (inline, one context). Steps use checkbox (`- [ ]`) syntax. Run `/code-review` over the diff after Task 3 and over the whole diff after Task 4, and fold in what it finds, each fix RED then GREEN. Never commit.

**Goal:** Associations bind the way the user settled on 2026-10-22: a belongsTo binds to its `<member>Id` column by name (same file, local) or to a picked column; a has side always NAMES the belongsTo or polymorphic member on the child that points back (`inverse`, required, cross-file, never guessed); the key has one home, the belongsTo. `Column.tag` is renamed `Column.foreignKey`. A define-time stamp gives a picked key its NAME at the type level, so the exactly-one-of rule and the injected-key rule never guess from column types.

**Why (the first-principles pass, 2026-10-22):** name binding across files is not rename-safe and a stale name is caught non-locally; binding by "the unique column tagged with the target" breaks an existing declaration when a second foreign key is ADDED beside it; explicit on the has side is one identifier the editor renames. Inverses on the has side are the cycle-free direction too: a has-side selector lands on a bare `belongsTo(...)` (or a polymorphic member), which has no selector of its own, so resolution terminates in one hop (the mirror of inverse-associations.md's argument). All of this was PROBED 2026-10-22 against the real `Model.define` and `Association` before this plan was written; see "Probe findings" below. Do not re-probe; build.

**Spec:** this plan, plus docs/implemented/inverse-associations.md (the cycle argument, invariants 1 through 5; invariant 5 is MIRRORED by this plan, not dropped), docs/implemented/renamable-references.md (`Column.tag`, the picker door, the convention list), docs/implemented/writes.md §3 and §15 (the injected-key and reference-key rulings this plan replaces).

## Global constraints

- Never commit. The user commits.
- Writing style (memory `writing-style.md`): no em dashes, no all-caps emphasis, plain voice, in comments, docs and test names.
- Only properly formed tests live in the repo; probes are deleted once they answer.
- Declared over inferred: nothing is bound by scanning or by counting. A has side with no `inverse` is a compile error and a reflection error. No `<ownerModel>_id` convention anywhere after this plan.
- Homomorphic mapped types over the model's fields; every key a user writes is a property key. The rename rig (`tests/rename`) must pass, extended as Task 4 says.
- Baseline 2026-10-22: 1424 tests, `mise exec -- pnpm typecheck` (tsc, slow: use a long timeout, redirect to a file and read the tail) and `mise exec -- pnpm lint` clean. Keep all three green at every task end. Run tests with `mise exec -- pnpm test` (or `mise exec -- pnpm vitest run <files> --typecheck=false` for a quick runtime loop).
- Re-read a region before editing it; the user edits between tasks and their edits are intentional.
- Record every deviation from this plan in the ledger `.superpowers/sdd/2026-10-22-has-side-inverses/progress.md` as `Task N: Ruling: <what> — <why> — <cost if wrong>` (create the ledger with the first line `# SDD ledger — plan: docs/superpowers/plans/2026-10-22-has-side-inverses.md`).

## Probe findings (2026-10-22, against the real define; nothing here is open)

1. A has-side `inverse` selector typed as `(c: Association.InverseNames<InstanceType<T>, "belongsTo" | "polymorphicBelongsTo">) => InverseTag<Inv>` compiles with NO self-reference loop in every topology: the mutual pair (`Writer.docs` naming `Doc.author`, `Doc.author = belongsTo(Writer)` bare); two has sides to one model naming two belongsTo members; hasOne naming a belongsTo with a picked key; a self reference (`Book.sequels` naming `Book.sequelOf`, whose picker reads `this.sequelOfId`); a code-split target on both sides; a polymorphic member through the same option. A wrong-kind pick (naming a hasMany) errors at the definition with `invalidInverse`, not as a loop. The descriptor carries the member name as `Inv`.
2. The has side's key is derivable from `InstanceType<T>[Inv]` alone: the belongsTo's convention name `${Inv}Id` when it has no picker, the polymorphic pair/ref columns for a polymorphic member, and the stamped name (3) for a picked key.
3. The stamp: re-branding each tagged column with `orm/prop:<propertyName>` inside `Define.Owned` (the same mapped type that brands `id`, so rename-linked), applied through `Nullable`, gives `this.writerRef` a value type whose name reads back as `"writerRef"`; `Column.Untagged` strips it with every other `orm/` brand; `Column.TagOf` still reads `"Writer.id"`; an untagged column gets no stamp; and the FULL project typechecks with zero errors under it (no existing pin spells a foreign key's brands by hand in a way the stamp disturbs). The probe's exact shape:

```ts
// Column.ts, beside TagOf
export type Named<C, P extends string> = C extends Schema.Top
  ? [TagOf<NonNullable<C["Type"]>>] extends [never]
    ? C
    : C extends Schema.NullOr<infer I extends Schema.Top>
      ? Schema.NullOr<Schema.brand<I["Rebuild"], `orm/prop:${P}`>>
      : Schema.brand<C["Rebuild"], `orm/prop:${P}`>
  : C;
export type NameOf<V> = NonNullable<V> extends Brand.Brand<infer K> ? (K extends `orm/prop:${infer P}` ? P : never) : never;
// Define.ts, Owned: the non-id arm becomes
//   : Column.Named<OwnSelf<Name, Columns[K]>, K & string>;
```

## Builder decisions

- **`Column.foreignKey(() => Target)` and `Column.foreignKey(Model.self)`** replace `Column.tag(...)`. The brand it applies is unchanged (`"<Model>.id"`, `"orm/self"`); the type-level readers keep their names (`Column.TagOf`, `Column.Untagged`, `Column.Unkinded`, `ValidTags`, the `IdTagged` auto-tag on `id`): they read the identity tag the brand carries, and "tag" is the right word for that at the type level. Only the public combinator, its error text, the babel transform's recognizer (`src/babel.ts` line ~239 matches the member name `tag`; it becomes `foreignKey`, and the transform test at tests/babel/transform.test.ts ~240 follows), docs and fixtures rename. Note for the record: the belongsTo OPTION is also spelled `foreignKey` (`{ foreignKey: () => this.col }`); that one picks the column, the combinator marks it. Both stay; the user chose the name.
- **The stamp** lands in Task 2 exactly as probed. `Payload.ReferenceKeyColumns` for a belongsTo becomes: the stamped name of the picked key when the descriptor's `key` phantom carries one (`Column.NameOf<Exclude<Key, undefined>>`), else `${M}Id & ColumnKey<Inst>`. The unique-tag heuristic (`UniqueTargetTagged`, `OwnerTagged` used as a fallback) is deleted.
- **A disagreeing pair is refused at runtime.** In `Write.resolveReferences`, a payload that supplies both a reference member (record, values, or `Target.values`) and that member's key column with a different value fails with `Orm.ValidationFailed` (one issue, path the key column, message naming both). The type already refuses "both" where it can see the key; this closes the typed-around case. Nested payloads: the same check per node.
- **Has-side options become `{ inverse: (c) => c.member }`, required**, on `hasMany`, `hasOne` and `hasOne.required`, landing on a belongsTo OR a polymorphic belongsTo on the target (`InverseNames<InstanceType<T>, "belongsTo" | "polymorphicBelongsTo">`; `PolymorphicNames` is deleted). The `as` option is deleted (it was this selector under another name). The has-side `foreignKey` picker and `HasOptions` are deleted (the key has one home). Through forms (`{ through }`) are untouched and take no inverse.
- **Descriptor types.** `HasMany<T, Inv>` and `HasOne<T, Inv, Required>` carry `inverse: Inv` (required, never `never` for a non-through member); the `As` and `FK` phantoms added 2026-10-22 are deleted. `BelongsTo<T, Key>` loses `Inv` and the `inverse` field; `belongsTo`'s options lose `inverse`. `HasManyThrough`/`HasOneThrough` unchanged.
- **Reflection.** `Reflect_.inverseMember(ownerCls, key, association, targetCls)` returns the named member and its descriptor on the (resolved) target, refusing by name when the member is missing, not a belongsTo or polymorphic belongsTo, or (belongsTo) targets another class / (polymorphic) does not list the owner among its targets when the targets are known (`peekPolymorphicTargets`, the `asMember` precedent). `hasForeignKey` becomes: `inverseMember` then `belongsToForeignKey(targetCls, memberKey, member)`; the inverse scan, the one-candidate guess for an in-flight split target, and the `<ownerModel>_id` fallback are deleted. `asRouting` becomes `polymorphicRouting`: defined when the named member is polymorphic, reading the ref off it exactly as today minus the has-side picker branch. Every caller (`handleConditions`, the include resolution in Relation.ts, `Write.injectedColumns`, `Write.serveParent`, FakeAdapter if it reads routing) follows; signatures may keep their shape.
- **`Payload.InjectedKeys<CI, Owner, A>`** becomes a lookup: `A["inverse"]` names the member `M` on the child; the injected keys are `ReferenceKeyColumns<CI, M>` (the belongsTo's convention or stamped key, or the polymorphic member's convention columns). `AsColumns`, `PickedKey`, `DefaultKey`, `OwnerTagged`, `ConventionKey` are deleted. `RoutedMembers` keeps working off those keys.
- **A child with only a column and no member** must declare the belongsTo the has side names (`user = Association.belongsTo(User)`); fixtures that relied on the owner-name convention gain that line.
- **Polymorphic belongsTo** is unchanged on its side (columns by `Column.PolymorphicRef`, pickers or convention), as is `Column.PolymorphicRef.columns("subject", ...)`.

## Task 1: `Column.foreignKey`

**Files:** src/model/Column.ts (the `tag` combinator ~1236, its error text, the doc comment), src/babel.ts (~27, ~107, ~121, ~205, ~239), tests/babel/transform.test.ts (~240), every `Column.tag(` site (143 across 35 files: `grep -rln "Column\.tag(" src tests sandbox docs README.md`), docs/implemented/renamable-references.md (`## Column.tag` section and the 14 mentions), docs/implemented/writes.md and custom-columns.md and driver-dates.md mentions.

- [ ] Rename the combinator to `foreignKey` (keep a one-line `/** @deprecated use foreignKey */`? NO: pre-release, one actor; delete `tag`). Update the error text ("Column.foreignKey takes a thunk of the model class (() => User) or Model.self").
- [ ] Update the babel recognizer and its comments; update the transform test's expectations (RED first: change the test, watch it fail on the old name, then the recognizer).
- [ ] Mechanical rename of every site; `mise exec -- pnpm test`, typecheck, lint green.
- [ ] Docs: every `Column.tag` mention reads `Column.foreignKey`; renamable-references.md's section heading and body.

## Task 2: the key-name stamp and the exact belongsTo key

**Files:** src/model/Column.ts (`Named`, `NameOf` beside `TagOf` ~1358), src/model/Define.ts (`Owned` ~771), src/model/Payload.ts (`ReferenceKeyColumns` ~760 and the deleted heuristics), src/model/Write.ts (`resolveReferences` ~400: the disagreeing-pair refusal), tests/types/writes.test-d.ts ("a belongsTo with a picked key" test, ~700), tests/runtime/nested-writes.test.ts.

- [ ] Type pins first (RED): on a model with `pay = belongsTo(Pay, { foreignKey: () => this.payRef })` AND a second column tagged with Pay (`otherPayId: Column.Int32.pipe(Column.foreignKey(() => Pay))`, no member), `Bill.create({ amount, pay })` typechecks (the stamp names `payRef`; the second tag no longer confuses it), `{ amount, payRef: 1 }` typechecks, neither and both are refused. A `Column.Nullable(...)` picked key stamps too. `Column.Untagged<Bill["payRef"]>` is `number`; `Column.TagOf` is `"Pay.id"`.
- [ ] Runtime pin (RED): `Charge.create({ amount: 1, paymentMethodId: 2, paymentMethod: pmWithId1 })` fails with `ValidationFailed` (issue path `["paymentMethodId"]`), no statement; the same on a nested node (issue path prefixed with the slot key); a pair that AGREES passes.
- [ ] `Named`/`NameOf` in Column.ts, the `Owned` arm in Define.ts, `ReferenceKeyColumns` reading `NameOf`, the heuristics deleted, the runtime refusal.
- [ ] Suite, typecheck, lint green. Ledger any ruling.

## Task 3: `inverse` on the has side; `as` and the has-side picker removed; reflection reads the named member

**Files:** src/model/Association.ts (`InverseNames` ~44 kind widened; `PolymorphicNames` ~55 deleted; `HasOptions` ~187 deleted; `HasMany`/`HasOne` ~190-230 (`inverse: Inv` required, `As`/`FK` dropped, `foreignKey`/`as` fields dropped); `hasMany`/`hasOne`/`hasOne.required` overloads ~390-470 (options `{ inverse }` required for the plain forms; `resolveAs`, `HasOptions` gone); `belongsTo` ~482 (no `inverse`, `BelongsTo<T, Key>`)); src/model/Reflect.ts (`asMember` ~605 → `inverseMember`; `asRouting` ~646 → `polymorphicRouting`; `hasForeignKey` ~698 reduced; `routedMembers`, `required` unchanged); src/model/Relation.ts (6 call sites), src/model/Record.ts (2), src/model/Write.ts (2), src/model/Payload.ts (`InjectedKeys` ~660 and the deleted helpers; `HasManyHandle`/`SingularHandle` `Assoc` threading unchanged); tests/helpers/models.ts and EVERY inline model in tests (62 belongsTo `inverse:` sites, 33 `as:` sites, 89 has-side picker sites across tests/, sandbox/, README and docs: `grep -rn "inverse: (\|{ as: (\|foreignKey: ([a-z]*) =>"`), tests/helpers/FakeAdapter.ts if it reads `as`/routing.

- [ ] Type pins first (RED), in tests/types/inverse-associations.test-d.ts or the existing association type test: every topology from probe finding 1 compiles; `hasMany(Doc)` with no options is refused; `inverse: (d) => d.docs` (a hasMany) is refused with `invalidInverse`; `belongsTo(Writer, { inverse: ... })` is refused (no such option); `hasMany(Note, { as: ... })` is refused; `hasMany(Doc, { foreignKey: ... })` is refused; `Writer["docs"]["inverse"]` is `"author"`; the injected keys of `Writer.docs` are `"authorId"` and of `Writer.notes` the `subjectType | subjectId` pair; `writer.docs.create({ title })` needs no `authorId`; `User.create({ paymentMethods: [{ kind, status, chargesCount }] })` still typechecks.
- [ ] Runtime pins first (RED), tests/runtime/foreign-keys.test.ts and polymorphic tests: a has side naming a member that does not exist, is a hasMany, or (belongsTo) targets another class, or (polymorphic) does not list the owner, is refused by name at reflection; lazy loads, includes, `handle.create`, nested writes, `serveParent` route by the named member for a convention key, a picked key, a polymorphic pair, a polymorphic single-column ref, a self reference, and a code-split target (the existing tests cover these behaviors; they must keep passing with the fixtures moved, plus one new refusal test per case above).
- [ ] Association.ts types and constructors; Reflect.ts; the callers; Payload.ts `InjectedKeys`.
- [ ] Move every fixture's inverse to the has side; delete every `as:` (→ `inverse:`) and every has-side picker; add the one-line belongsTo where a child had only a column (case 4). `sandbox/` models and README examples included.
- [ ] Suite, typecheck, lint green. **Stop: run `/code-review` over the diff of Tasks 1 to 3, fold in the findings (RED then GREEN each), ledger the rest.**

## Task 4: rename rig, docs, ledger

**Files:** tests/rename/rename.test.ts (the "inverse selector" tests ~98 and ~133 flip sides: the has-side selector `(d) => d.author` co-renames with `author = Association.belongsTo` and back; the polymorphic `as` test becomes an `inverse` test; the has-side picker assertion in "foreign-key column ↔ foreignKey pickers on both sides" drops the has side; `Column.tag` → `Column.foreignKey` in the model-class test), tests/rename/fixtures/*.ts, docs/implemented/inverse-associations.md (invariant 5 and the "belongsTo side only" passages become their mirror: inverses on the HAS side only, landing on a selector-free belongsTo or polymorphic member; an "Amended 2026-10-22" note with the reason), docs/implemented/renamable-references.md (`Column.foreignKey`; the has-side picker door removed from "foreignKey is a picker on the three plain doors"; the conventions list: `<ownerModel>_id` gone, `<member>Id` stays as the belongsTo's local convention), docs/implemented/writes.md §15 (the injected-key and reference-key bullets replaced: injected keys are the named inverse's key; a picked key's name comes from the stamp; the disagreeing-pair refusal), README.md (status table row for polymorphic: `belongsTo.polymorphic([...])` + `inverse`; the associations section: inverses on the has side, required; the polymorphic section's `as` example; the through section's `inverse:` on Membership's belongsTo members moves or goes), docs/implementation-plan.md (a dated ledger entry), memory is the user's.

- [ ] Rename rig RED then GREEN; docs; ledger entry.
- [ ] Suite, typecheck, lint green. **Final `/code-review` over the whole diff; fold in; ledger.**

## Review focus (what the tests above do not exercise)

- A has side whose target is a code-split thunk still in flight at the time of the first lazy load: `inverseMember` must resolve the target first (await `resolveTarget`) and never read a `.inverse` name off an unresolved class.
- `serveParent` (Write.ts) and `routedMembers` under the new `InjectedKeys`: the inverse served on a has-side child is the member the has side NAMED, never a scan.
- The stamp under `Column.Nullable`, `Column.decodeTo` (custom columns over a tagged base) and `Column.PolymorphicRef.columns` (the id column of the pair is tagged? check `Column.info(...).tags` on it): the stamp must not break `Untagged`, `toJSON` keys, group keys, or the kysely `Naming.ColumnCompatible` check.
- The babel transform on `Column.foreignKey(() => User)` inside `Column.Nullable(...)` and inside a `.pipe(...)` chain.
