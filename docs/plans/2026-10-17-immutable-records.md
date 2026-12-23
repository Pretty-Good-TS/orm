# Immutable Records Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Execution note (this repo's standing preference, CLAUDE.md):** execute inline, one accumulating context, with an authorship-blind `/code-review` over the diff after Task 2 (the type-level work is complete: `RecordType` carries N, the two surfaces exist, the discriminator phantom is in) and a final full-diff review after Task 5. Five coupled tasks over one module do not rot a context; subagent-driven execution is reserved for work that would.

**Goal:** `record.include(spec)` and `record.include.keepColumns(spec)` return a new record and never touch the receiver; within one load, one adapter row object materializes as one record instance under every parent that references it.

**Architecture:** `RecordType<Inst, I, N>` carries the query narrowing itself (the `Overlay` alias goes away), so the `include` member can return `N = {}` on the plain surface and `KeptNarrowing<Inst, N>` on `keepColumns`, which drops the keys whose column carries the new `orm/discriminator` brand. `includeInto` materializes a fresh record from the fetched row with the merged tree and, under `keepColumns`, copies the receiver's column properties over it except the association-routing columns (`Reflect_.routingColumns`); a model with a hand-written discriminator is refused by name before the round trip. `materialize` takes a per-load `WeakMap` memo from row object to record, created once in `runAll` and once per `includeInto`; FakeAdapter shares one attached object per (include node, matched table row) across a select so the oracle observes the sharing kysely already produces.

**Tech Stack:** TypeScript 6, effect v4 (`Schema.brand`, `Effect.fn`), vitest (runtime and `test-d` type tests), PGlite for the kysely integration pin.

**Spec:** `docs/designing/immutable-records.md`, every section. "For the user" holds the rulings; "Left to the builder" lists what this plan decides (recorded under "Builder decisions" below).

## Global Constraints

- Never commit. The user commits; every task ends with a "stop for the user to commit" step. The one staging action is the `git mv` of the design doc in Task 5.
- Writing style (memory `writing-style.md`): no em dashes, no all-caps emphasis, plain voice, in code comments, docs, and test names alike.
- Only properly formed tests live in the repo (memory `scratch-tests-not-in-codebase.md`); probes are deleted once they answer.
- Declared over inferred: which columns are association-routing columns at the type level comes from the declared discriminator brand, never a naming convention. Constructors on public surfaces, kind strings inside: the brand rides the `Column.PolymorphicRef` constructors.
- Record types stay homomorphic mapped types over the model's fields: `RecordType` maps `keyof Inst` and nothing else; `KeptNarrowing` maps over N (a derived type, not an authored position). The rename rig in `tests/rename` must pass unchanged.
- Baseline: 1187 tests pass, `pnpm typecheck` clean. `pnpm lint` cannot run (no eslint config, pre-existing). Run `pnpm test` (vitest, includes the type tests) and `pnpm typecheck`.
- `noUncheckedIndexedAccess` is on: index reads need `!` or a guard.
- Line numbers below are from the working tree on 2026-10-17. Re-read a region before editing it; the user edits between tasks.
- `src/adapters/kysely.ts` and `src/plugins/*` are not touched (the sibling lower-includes plan owns them); the kysely integration suite only gains one test.

## Builder decisions

The spec's "Left to the builder" items, settled here so every task reads the same names:

- The memo is an explicit required parameter: `materialize(cls, row, adapter, tree, memo: MaterializeMemo)` with `export type MaterializeMemo = WeakMap<Adapter.Row, unknown>` in Record.ts. Required, not defaulted, so a new call site cannot forget it and silently split a load; never module state.
- `storePreload` and `storeAnnotations` stay separate functions but become construction-only: they take the memo (the former) and no longer delete caches ("refresh" lines go, a new record starts empty). `RecordState.rawAnnotations` becomes `readonly`, set in the state literal.
- FakeAdapter threads `shared: Map<Query.IncludeNode, Map<Row, Row>>` from `select` through `attach`.
- N rides `RecordType<Inst, I = {}, N = {}>` as a third parameter, applied in the mapped type's leaf arm (`K extends keyof N ? Inst[K] & N[K] : Inst[K]`). `Overlay` is deleted; `Result`, `findBy`, and the six branch arms become `RecordType<..., Children, NAcc>`. `include` becomes a property typed `IncludeDoor<Inst, I, N>` (two call signatures plus `readonly keepColumns` with the same two), so no `this` parameter is needed: N is in scope. `KeptNarrowing<Inst, N>` lives in Record.ts beside `RecordType`.
- The brand is `orm/discriminator`; the reader is `Column.IsDiscriminator<V>` in Column.ts beside `TagOf`.
- The runtime readers live in Reflect.ts: `Reflect_.routingColumns(cls)` and `Reflect_.handWrittenDiscriminators(cls)`.
- Test files: `tests/runtime/immutable-records.test.ts` (one describe per spec bullet group), `tests/types/immutable-records.test-d.ts`, additions to `tests/types/polymorphic-ref-columns.test-d.ts` and `tests/integration/kysely.test.ts`.

## Review Focus

1. A belongsTo whose foreign key is a picked column (`foreignKey: () => this.parentCharge`) is still a routing column under `keepColumns`: the picked column follows the database, not the receiver. Pinned in Task 3 (the `Reply` fixture).
2. A nullable discriminator pair whose receiver row is null (`Note` 5) under `keepColumns` stays null on the new record and its `subject` stays absent, and no narrowing is involved (a nullable literal union never narrows). Pinned in Task 3.
3. The new record runs on the receiver's adapter: a lazy load from the record `include` returns goes through the same adapter instance the receiver was loaded on (a transaction-loaded record keeps anchoring on the transaction). Pinned in Task 3.
4. The hand-written discriminator refusal is model-level: it fires for `include.keepColumns` with a spec that never names the polymorphic member (an annotation-only spec), because the discriminator column is refetched whatever the spec. Pinned in Task 3.
5. `toJSON` over a result whose belongsTo child is shared serializes the child under every parent (sharing is a DAG, not a cycle; the walk needs no visited set). Pinned in Task 4.

---

### Task 1: The discriminator phantom

**Files:**
- Modify: `src/model/Column.ts:620-633` (`Discriminator`, `discriminator`), and the reader beside `TagOf` near line 1349
- Test: `tests/types/polymorphic-ref-columns.test-d.ts` (additions to the first test)

**Interfaces:**
- Consumes: `Schema.brand` (already used by `kinded` and the single-column presets), `Brand.Brand`.
- Produces: `Column.PolymorphicRef.Discriminator<Names> = Schema.brand<Schema.brand<Schema.Literals<readonly Names[]>, "orm/text">, "orm/discriminator">`; `Column.IsDiscriminator<V>`: `true` when `NonNullable<V>` carries the `orm/discriminator` brand, else `false`, never distributing (wrap in a tuple). The runtime `discriminator(targets)` pipes `Schema.brand("orm/discriminator")` after the annotation, the single-column presets' shape. Both producers (`columns` spread, `discriminator(...)`) go through this one function, so both carry it.

- [ ] **Step 1: Write the failing type assertions**

In `tests/types/polymorphic-ref-columns.test-d.ts`, inside the first test after the `targetType` assertions:

```ts
    // the discriminator phantom (immutable-records.md): a second orm/ brand
    // the kind, tag, and serializer readers all ignore
    expectTypeOf(note.targetType).toEqualTypeOf<
      ("User" | "Team") & Brand.Brand<"orm/text"> & Brand.Brand<"orm/discriminator">
    >();
    expectTypeOf<Column.IsDiscriminator<typeof note.targetType>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsDiscriminator<typeof note.parentType>>().toEqualTypeOf<true>();
    expectTypeOf<Column.IsDiscriminator<typeof note.targetId>>().toEqualTypeOf<false>();
    expectTypeOf<Column.TagOf<typeof note.targetType>>().toEqualTypeOf<never>();
    expectTypeOf<keyof Model.Serialized<Note>>().toEqualTypeOf<
      "id" | "subjectRef" | "ownerRef" | "targetType" | "targetId" | "parentType" | "parentId"
    >();
```

Add a second local fixture in the same test for the hand-written case:

```ts
    class Plain extends Model.define("Plain", "plains", {
      id: Column.Int32,
      kind: Column.Literal("User", "Team"),
    }).base() {}
    expectTypeOf<Column.IsDiscriminator<Model.RecordType<Plain>["kind"]>>().toEqualTypeOf<false>();
```

The existing `KindOf` (`"text"`) and `Untagged` (`"User" | "Team"`) pins on `targetType` stay as they are; they are the "does not leak" check.

- [ ] **Step 2: Run the file to verify it fails**

Run: `pnpm vitest run tests/types/polymorphic-ref-columns.test-d.ts`
Expected: FAIL, `IsDiscriminator` is not a member of `Column`, and the `targetType` equality fails on the missing brand.

- [ ] **Step 3: Add the brand and the reader**

In `src/model/Column.ts`:
- `Discriminator<Names extends string>` becomes the nested brand type above; its doc comment says it is text-kinded, typed as the names union, and carries the `orm/discriminator` phantom so `KeptNarrowing` (Record.ts) can tell it from any other literal union, under the `orm/` rule `TagOf` already applies.
- `discriminator(targets)` becomes `String.annotate({ "orm/polymorphicTargets": targets }).pipe(Schema.brand("orm/discriminator")) as unknown as Discriminator<...>`.
- Beside `TagOf`: `export type IsDiscriminator<V> = [NonNullable<V>] extends [Brand.Brand<infer K>] ? ("orm/discriminator" extends K ? true : false) : false;` with a one-sentence comment (the brand is not a `Kind`, so `KindOf` reads past it; it is `orm/`-prefixed, so `TagOf` excludes it).

- [ ] **Step 4: Run the type test, the serializer and columns type tests, and typecheck**

Run: `pnpm vitest run tests/types/polymorphic-ref-columns.test-d.ts tests/types/polymorphic.test-d.ts tests/types/columns.test-d.ts tests/types/serialize.test-d.ts && pnpm typecheck`
Expected: PASS, typecheck clean.

- [ ] **Step 5: Stop for the user to commit**

---

### Task 2: `RecordType` carries N and the two surfaces

**Files:**
- Modify: `src/model/Record.ts:82-86` (delete `Overlay`), `:431-478` (the six branch arms), `:796-861` (`RecordType`, the include door), `:1268-1271` (the runtime `include` member), `:2064` (`includeInto` gains the flag)
- Modify: `src/model/Relation.ts:33` (drop the `Overlay` import), `:1003` (`Result`)
- Modify: `src/model/Define.ts:9`, `:186-190` (`findBy`)
- Modify: `src/Model.ts:160` (`RecordType<Inst, I = {}, N = {}>`)
- Test: `tests/types/immutable-records.test-d.ts` (new)

**Interfaces:**
- Consumes: `Column.IsDiscriminator` (Task 1).
- Produces:
  - `export type RecordType<Inst, I = {}, N = {}>`: the mapped type unchanged except the leaf arm, `K extends keyof N ? Inst[K] & N[K] : Inst[K]`, and the second block carrying `readonly include: IncludeDoor<Inst, I, N>` in place of the two method overloads.
  - `export type KeptNarrowing<Inst, N> = { [K in keyof N as K extends keyof Inst ? (Column.IsDiscriminator<Inst[K]> extends true ? never : K) : K]: N[K] }`.
  - `type IncludeSurface<Inst, I, N2>`: the two call signatures of today's overloads (tree, tuple of trees) returning `Orm.EffectPromise<RecordType<Inst, MergeIncludes<I, I2>, N2>, Orm.ReadError, never>` and the `FoldIncludes<Trees>` twin.
  - `type IncludeDoor<Inst, I, N> = IncludeSurface<Inst, I, {}> & { readonly keepColumns: IncludeSurface<Inst, I, KeptNarrowing<Inst, N>> }`.
  - `includeInto(record, includes, keepColumns: boolean)`: the flag is accepted and threaded in this task; its behavior lands in Task 3. The runtime member is `Object.assign((includes) => EffectPromise.make(() => includeInto(record, includes, false)), { keepColumns: (includes) => EffectPromise.make(() => includeInto(record, includes, true)) })`.
  - `Relation.ts`: `type Result<Inst, I, N> = RecordType<Inst, I, N>`. `Define.ts` `findBy` returns `RecordType<InstanceType<This>, {}, CriteriaNarrow<InstanceType<This>, C>> | undefined`. The six branch arms in `ManySubHandle` and `OneSubHandle` become `RecordType<InstanceType<T>, Children, NAcc>` and `RecordType<InstanceType<T>, {}, NAcc>`.

- [ ] **Step 1: Write the failing type tests**

Create `tests/types/immutable-records.test-d.ts`:

```ts
import { describe, expectTypeOf, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import { PaymentMethod, User } from "../helpers/models.js";

// The two include surfaces and the narrowing rule (immutable-records.md
// "Narrowing follows the columns"): the plain surface refetches, so it
// drops query narrowing; keepColumns keeps the receiver's columns, so it
// keeps their narrowing, except a polymorphic discriminator, which is
// always refetched and is told apart by its phantom.

class Tagged extends Model.define("Tagged", "tagged", {
  id: Column.Int32,
  ...Column.PolymorphicRef.columns("subject", () => [User, PaymentMethod]),
  visibility: Column.Literal("public", "private"),
}).base() {
  subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
}

describe("the two surfaces", () => {
  test("both accept a tree and a tuple of trees; keepColumns is a property of include", async () => {
    const user = (await User.first())!;
    const tree = await user.include({ paymentMethods: {} });
    void tree.paymentMethods[0];
    const tuple = await user.include([{ paymentMethods: {} }, { profile: {} }]);
    void tuple.paymentMethods[0];
    void tuple.profile?.bio;
    const kept = await user.include.keepColumns({ paymentMethods: {} });
    void kept.paymentMethods[0];
    const keptTuple = await user.include.keepColumns([{ paymentMethods: {} }, { profile: {} }]);
    void keptTuple.profile?.bio;
    // @ts-expect-error keepColumns is not a method on the record
    void user.keepColumns;
    // @ts-expect-error the receiver's type is untouched
    void user.paymentMethods[0];
  });

  test("annotations ride both surfaces", async () => {
    const user = (await User.first())!;
    const spec = Preload.annotate(User, (u) => ({ n: u.paymentMethods.count() }));
    expectTypeOf((await user.include(spec)).n).toEqualTypeOf<number>();
    expectTypeOf((await user.include.keepColumns(spec)).n).toEqualTypeOf<number>();
  });
});

describe("narrowing follows the columns", () => {
  test("the plain surface drops narrowing, keepColumns keeps it", async () => {
    const admin = (await User.admins().first())!;
    expectTypeOf(admin.role).toEqualTypeOf<Column.Branded<"admin", "text">>();
    const refetched = await admin.include({ paymentMethods: {} });
    expectTypeOf(refetched.role).toEqualTypeOf<Column.Branded<"admin" | "member", "text">>();
    void refetched.paymentMethods[0];
    const kept = await admin.include.keepColumns({ paymentMethods: {} });
    expectTypeOf(kept.role).toEqualTypeOf<Column.Branded<"admin", "text">>();
    void kept.paymentMethods[0];
    // criteria narrowing is the same channel
    const card = (await PaymentMethod.findBy({ kind: "card" }))!;
    expectTypeOf((await card.include.keepColumns({ charges: {} })).kind).toEqualTypeOf<
      Column.Branded<"card", "text">
    >();
    expectTypeOf((await card.include({ charges: {} })).kind).toEqualTypeOf<
      Column.Branded<"card" | "bank", "text">
    >();
  });

  test("a discriminator narrowing is dropped by keepColumns while a sibling survives", async () => {
    const tagged = (await Tagged.where({ subjectType: "User", visibility: "public" }).first())!;
    expectTypeOf<Column.Untagged<typeof tagged.subjectType>>().toEqualTypeOf<"User">();
    expectTypeOf<Column.Untagged<typeof tagged.visibility>>().toEqualTypeOf<"public">();
    const kept = await tagged.include.keepColumns({ subject: {} });
    expectTypeOf<Column.Untagged<typeof kept.subjectType>>().toEqualTypeOf<"User" | "PaymentMethod">();
    expectTypeOf<Column.Untagged<typeof kept.visibility>>().toEqualTypeOf<"public">();
    void kept.subject.id;
  });

  test("a narrowed record is still a plain record", async () => {
    const wantsUser = (user: Model.RecordType<User>) => user;
    const admin = (await User.admins().first())!;
    wantsUser(admin);
    wantsUser(await admin.include.keepColumns({ profile: {} }));
    wantsUser(await admin.include({ profile: {} }));
  });

  test("a branch record keeps its narrowing shape", async () => {
    const user = (await User.includes({ paymentMethods: PaymentMethod.scopes.ok }).first())!;
    expectTypeOf(user.paymentMethods.ok()[0]!.status).toEqualTypeOf<Column.Branded<"ok", "text">>();
  });
});
```

The discriminator test reads the narrowed value through `Column.Untagged` so the assertion never spells the brand stack (`Brand.Unbranded` strips every brand of the intersection; if it does not reduce the narrowed intersection to the literal, assert `toMatchTypeOf<"User">()` on the untagged form and `toEqualTypeOf<"User" | "PaymentMethod">()` after `keepColumns`, which is the claim that matters).

- [ ] **Step 2: Run the file to verify it fails**

Run: `pnpm vitest run tests/types/immutable-records.test-d.ts`
Expected: FAIL, `keepColumns` does not exist on `include`, and `kept.role` is the full union.

- [ ] **Step 3: Thread N through the record types**

In `src/model/Record.ts`:
- Delete `Overlay` (lines 82 to 86).
- Add `KeptNarrowing` and the `IncludeSurface` / `IncludeDoor` aliases above `RecordType`, with the doc comment the spec names (receiver untouched; plain refetches and drops N; `keepColumns` keeps the receiver's columns and their narrowing except the association-routing columns, the discriminator being the only one that can be narrowed, hence the phantom drop; both merge additively, `I & I2`).
- `RecordType<Inst, I = {}, N = {}>`: leaf arm and the `include` property as in Interfaces. Keep the comment about `I2 & Includes<Inst>` carrying the contextual type.
- Branch arms (lines 431 to 478): replace each `Overlay<RecordType<X, Y>, NAcc>` with `RecordType<X, Y, NAcc>`.
- `materialize` (line 1268): the `Object.assign` member from Interfaces; `includeInto` signature gains `keepColumns: boolean` (unused until Task 3; name it `_keepColumns` is not wanted, just thread it and let Task 3 read it).

In `src/model/Relation.ts`: drop `Overlay` from the import list; `type Result<Inst, I, N> = RecordType<Inst, I, N>;`.
In `src/model/Define.ts`: drop `Overlay` from the import; `findBy` returns `RecordType<InstanceType<This>, {}, CriteriaNarrow<InstanceType<This>, C>> | undefined`.
In `src/Model.ts`: `export type RecordType<Inst, I = {}, N = {}> = Record_.RecordType<Inst, I, N>;`.

- [ ] **Step 4: Run the type suites, the rename rig, and typecheck**

Run: `pnpm vitest run tests/types tests/rename && pnpm typecheck`
Expected: PASS (every existing type test unchanged, `narrowing.test-d.ts` and `scoped-preloads.test-d.ts` included), typecheck clean.

- [ ] **Step 5: Run the full suite**

Run: `pnpm test`
Expected: 1187 tests pass (the runtime `keepColumns` exists but still behaves like `include`; nothing pins it yet).

- [ ] **Step 6: Review gate**

Run `/code-review` over the diff of `src/model/Column.ts`, `src/model/Record.ts`, `src/model/Relation.ts`, `src/model/Define.ts`, `src/Model.ts`, and the two type test files. Fix confirmed findings; re-run Step 4.

- [ ] **Step 7: Stop for the user to commit**

---

### Task 3: `include` returns a new record

**Files:**
- Modify: `src/model/Record.ts` (`RecordState.rawAnnotations` at 1183, `materialize` 1225-1274, `storeAnnotations` 1282-1307, `storePreload` 1367-1425, `includeInto` 2057-2102)
- Modify: `src/model/Reflect.ts` (two new exports after `polymorphicTargets`, near line 435)
- Modify: `tests/runtime/preloads.test.ts:151-162`, `tests/runtime/annotations.test.ts:126-142`, `tests/runtime/polymorphic.test.ts:100-106`
- Test: `tests/runtime/immutable-records.test.ts` (new; Task 4 appends to it)

**Interfaces:**
- Consumes: `includeInto(record, includes, keepColumns)` (Task 2), `Reflect_.belongsToForeignKey`, `Reflect_.polymorphicRef`, `Column.info`.
- Produces:
  - `Reflect_.routingColumns(cls: any): ReadonlySet<string>`: the owner's association-routing columns by database name: every plain `belongsTo` foreign key and every column a `polymorphicBelongsTo` reads (`typeColumn` and `idColumn` for the columns layout, `column` otherwise). Memoized per class in a `WeakMap`.
  - `Reflect_.handWrittenDiscriminators(cls: any): readonly { readonly key: string; readonly prop: string }[]`: the columns-layout polymorphic members whose type column's `Column.info(...).polymorphicTargets` is undefined, with the member key and the type column's property name.
  - `includeInto` tail: `const memo: MaterializeMemo = new WeakMap()` is Task 4's; in this task materialize the new record with the existing signature, then under `keepColumns` copy `record[prop]` onto the new record for every `[prop, column]` of `meta.columnNames` whose `column` is not in `routingColumns`. Return the new record. The refusal runs right after the id check: `Cannot include.keepColumns(...) on <Model>: the discriminator column "<prop>" of "<key>" is a hand-written column, which the type level cannot tell from any other narrowed column; declare it with Column.PolymorphicRef.discriminator (or the columns spread), or use include(...).`
  - `storePreload(record, key, entry, row)` and `storeAnnotations(record, entries, row)` are construction-only: the three `state.*.delete(key)` lines in `storePreload` (both sites) go, and `storeAnnotations` loses its `specs` parameter and no longer assigns `rawAnnotations` (the state literal sets it from `tree[specsKey] ?? []`; the field is `readonly`).

- [ ] **Step 1: Move the three existing tests to the returned reference**

`tests/runtime/preloads.test.ts` "record.include preloads after the fact in one round trip": replace the last two lines with

```ts
    // a new record; the receiver keeps exactly what its type says
    expect(loaded).not.toBe(user);
    adapter.calls = [];
    await user!.paymentMethods;
    expect(adapter.selects()).toHaveLength(1);
```

`tests/runtime/annotations.test.ts` "record.include(spec) adds and refreshes annotation members":

```ts
    const pm = (await PaymentMethod.on(adapter).find(1))!;
    expect("n" in pm).toBe(false);
    const withN = await pm.include(
      Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })),
    );
    expect(withN).not.toBe(pm);
    expect("n" in pm).toBe(false);
    expect(withN.n).toBe(2);
    adapter.tables["charges"]!.push({ id: 9, payment_method_id: 1, amount: 1 });
    const again = await pm.include(Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() })));
    expect(again.n).toBe(3);
    expect(withN.n).toBe(2);
    // A later include with a different spec keeps the earlier member
    // (the merged demand refetches annotations) and refreshes it.
    const withK = await withN.include(Preload.annotate(PaymentMethod, (pm) => ({ k: pm.kind })));
    expect(withK.n).toBe(3);
    expect(withK.k).toBe("card");
```

`tests/runtime/polymorphic.test.ts` "record.include({subject: {}}) loads after the fact":

```ts
      const note = await Note.on(adapter).find(1);
      const loaded = await note!.include({ subject: {} });
      adapter.calls = [];
      expect(loaded.subject).toBeInstanceOf(User);
      expect(adapter.calls).toHaveLength(0);
```

- [ ] **Step 2: Write the failing runtime tests**

Create `tests/runtime/immutable-records.test.ts`:

```ts
import { beforeEach, describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Preload from "../../src/model/Preload.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { Charge, Note, PaymentMethod, User, seed } from "../helpers/models.js";

// Records are immutable with respect to loadedness (immutable-records.md):
// both include surfaces return a new record and leave the receiver as its
// type says. The plain surface refetches the receiver's columns; the
// keepColumns surface keeps the receiver's property values except the
// association-routing columns, which always follow the fetched row so the
// visible key, the served branch, and a lazy load agree on the target.

// A discriminator written as a plain literal column: the type level cannot
// tell it from any other narrowed column, so keepColumns is refused.
class Bookmark extends Model.define("Bookmark", "bookmarks", {
  id: Column.Int32,
  subjectType: Column.Literal("User", "PaymentMethod"),
  subjectId: Column.Int32,
  label: Column.String,
}).base() {
  subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
}

// A picked foreign key is a routing column like a conventional one.
class Reply extends Model.define("Reply", "replies", {
  id: Column.Int32,
  parentCharge: Column.Int32.pipe(Column.tag(() => Charge)),
  text: Column.String,
}).base() {
  charge = Association.belongsTo(Charge, { foreignKey: () => this.parentCharge });
}

const fixture = () => ({
  ...seed(),
  bookmarks: [{ id: 1, subject_type: "User", subject_id: 1, label: "home" }],
  replies: [{ id: 1, parent_charge: 1, text: "thanks" }],
});

let adapter: FakeAdapter;
beforeEach(() => {
  adapter = new FakeAdapter(fixture());
});

describe("the receiver is untouched", () => {
  test("after either surface the receiver is still lazy, has no branch in toJSON, and no annotation member", async () => {
    const user = (await User.on(adapter).find(1))!;
    const spec = Preload.annotate(User, (u) => ({ n: u.paymentMethods.count() }));
    const plain = await user.include([{ paymentMethods: {} }, spec]);
    const kept = await user.include.keepColumns([{ paymentMethods: {} }, spec]);
    expect(plain).not.toBe(user);
    expect(kept).not.toBe(user);
    expect(plain.paymentMethods).toHaveLength(3);
    expect(kept.paymentMethods).toHaveLength(3);
    expect(plain.n).toBe(3);
    expect(kept.n).toBe(3);
    expect("paymentMethods" in user.toJSON()).toBe(false);
    expect("n" in user).toBe(false);
    adapter.calls = [];
    await user.paymentMethods;
    expect(adapter.selects()).toHaveLength(1);
  });
});

describe("columns", () => {
  test("the plain surface refetches: the new record has the database value, the receiver its write", async () => {
    const user = (await User.on(adapter).find(1))!;
    user.email = "changed";
    adapter.tables["users"]![0]!["email"] = "third";
    const next = await user.include({ profile: {} });
    expect(next.email).toBe("third");
    expect(user.email).toBe("changed");
  });

  test("keepColumns keeps the receiver's property values, runtime writes included", async () => {
    const user = (await User.on(adapter).find(1))!;
    user.email = "changed";
    adapter.tables["users"]![0]!["email"] = "third";
    const next = await user.include.keepColumns({ profile: {} });
    expect(next.email).toBe("changed");
    expect(next.profile!.bio).toBe("hi");
  });

  test("the new record runs on the receiver's adapter", async () => {
    const user = (await User.on(adapter).find(1))!;
    const next = await user.include({ paymentMethods: {} });
    adapter.calls = [];
    await next.profile;
    expect(adapter.selects().map((q) => q.table)).toEqual(["profiles"]);
  });
});

describe("the association exception", () => {
  test("a belongsTo foreign key follows the database under keepColumns; the served branch and a lazy load agree", async () => {
    const charge = (await Charge.on(adapter).find(1))!;
    charge.amount = 999;
    adapter.tables["charges"]![0]!["payment_method_id"] = 3;
    const served = await charge.include.keepColumns({ paymentMethod: {} });
    expect(served.paymentMethodId).toBe(3);
    expect(served.paymentMethod.id).toBe(3);
    expect(served.amount).toBe(999);
    expect(charge.paymentMethodId).toBe(1);
    // an annotation-only spec leaves the branch lazy: the stored row the
    // lazy load reads is the fetched one
    const lazy = await charge.include.keepColumns(
      Preload.annotate(Charge, (c) => ({ doubled: c.amount })),
    );
    expect(lazy.paymentMethodId).toBe(3);
    expect((await lazy.paymentMethod).id).toBe(3);
  });

  test("a picked foreign key is a routing column too", async () => {
    const reply = (await Reply.on(adapter).find(1))!;
    reply.text = "edited";
    adapter.tables["replies"]![0]!["parent_charge"] = 3;
    const next = await reply.include.keepColumns({ charge: {} });
    expect(next.parentCharge).toBe(3);
    expect(next.charge.id).toBe(3);
    expect(next.text).toBe("edited");
  });

  test("a polymorphic pair follows the database under keepColumns, and the served class with it", async () => {
    const note = (await Note.on(adapter).find(2))!;
    note.body = "edited";
    const row = adapter.tables["notes"]!.find((n) => n["id"] === 2)!;
    row["subject_type"] = "User";
    row["subject_id"] = 2;
    const next = await note.include.keepColumns({ subject: {} });
    expect(next.subjectType).toBe("User");
    expect(next.subjectId).toBe(2);
    expect(next.subject).toBeInstanceOf(User);
    expect(next.subject.id).toBe(2);
    expect(next.body).toBe("edited");
    expect(note.subjectType).toBe("PaymentMethod");
  });

  test("a null polymorphic pair stays null and the branch stays absent", async () => {
    const orphan = (await Note.on(adapter).find(5))!;
    const next = await orphan.include.keepColumns({ subject: {} });
    expect(next.subjectType).toBeNull();
    expect(next.subjectId).toBeNull();
    expect(next.subject).toBeUndefined();
  });
});

describe("the hand-written discriminator refusal", () => {
  test("keepColumns is refused by name before any statement; the plain surface works", async () => {
    const bookmark = (await Bookmark.on(adapter).find(1))!;
    adapter.calls = [];
    await expect(bookmark.include.keepColumns({ subject: {} })).rejects.toThrow(
      /Cannot include\.keepColumns\(\.\.\.\) on Bookmark: the discriminator column "subjectType" of "subject" is a hand-written column.*Column\.PolymorphicRef\.discriminator/,
    );
    expect(adapter.calls).toHaveLength(0);
    const loaded = await bookmark.include({ subject: {} });
    expect(loaded.subject).toBeInstanceOf(User);
  });

  test("the refusal is model-level: a spec that never names the member is refused too", async () => {
    const bookmark = (await Bookmark.on(adapter).find(1))!;
    adapter.calls = [];
    await expect(
      bookmark.include.keepColumns(Preload.annotate(Bookmark, (b) => ({ l: b.label }))),
    ).rejects.toThrow(/hand-written column/);
    expect(adapter.calls).toHaveLength(0);
  });
});

describe("annotations and aggregates refresh on both surfaces", () => {
  test("an annotation is recomputed on the new record", async () => {
    const spec = Preload.annotate(PaymentMethod, (pm) => ({ n: pm.charges.count() }));
    const pm = (await PaymentMethod.on(adapter).includes(spec).find(1))!;
    expect(pm.n).toBe(2);
    adapter.tables["charges"]!.push({ id: 9, payment_method_id: 1, amount: 1 });
    expect((await pm.include({ user: {} })).n).toBe(3);
    expect((await pm.include.keepColumns({ user: {} })).n).toBe(3);
    expect(pm.n).toBe(2);
  });

  test("an aggregate preload is recomputed on the new record", async () => {
    const demand = { paymentMethods: Preload.aggregate(PaymentMethod, (p) => p.count()) };
    const user = (await User.on(adapter).includes(demand).find(1))!;
    expect(user.paymentMethods.count()).toBe(3);
    adapter.tables["payment_methods"]!.push({
      id: 9,
      user_id: 1,
      kind: "card",
      status: "ok",
      charges_count: 0,
    });
    expect((await user.include({ profile: {} })).paymentMethods.count()).toBe(4);
    expect((await user.include.keepColumns({ profile: {} })).paymentMethods.count()).toBe(4);
    expect(user.paymentMethods.count()).toBe(3);
  });
});
```

- [ ] **Step 3: Run the files to verify they fail**

Run: `pnpm vitest run tests/runtime/immutable-records.test.ts tests/runtime/preloads.test.ts tests/runtime/annotations.test.ts tests/runtime/polymorphic.test.ts`
Expected: FAIL on identity (`toBe` where `not.toBe` is asserted), on `"n" in user`, and on the refusal (no error thrown).

- [ ] **Step 4: Add the two reflection readers**

In `src/model/Reflect.ts`, after `polymorphicTargets`: `routingColumns` and `handWrittenDiscriminators` per Interfaces. `routingColumns` walks `of(cls).associations`: `belongsTo` adds `belongsToForeignKey(cls, key, association)`; `polymorphicBelongsTo` adds the columns of `polymorphicRef(cls, key, association)`; other kinds add nothing. `handWrittenDiscriminators` walks the polymorphic members, keeps those whose ref layout is `columns`, maps `typeColumn` back to its property through `columnNames`, and keeps the ones whose `Column.info(meta.columns[prop]!).polymorphicTargets` is undefined.

- [ ] **Step 5: Make `includeInto` build a new record and the stores construction-only**

In `src/model/Record.ts`:
- `RecordState.rawAnnotations: readonly AnnotationSpec[]`; `materialize` sets it from `tree[specsKey] ?? []` in the literal; `storeAnnotations` drops its `specs` parameter and the assignment.
- `storePreload`: delete the three cache deletes at both sites and the "refresh" comments; the aggregate-only early return stays.
- `includeInto(record, includes, keepColumns)`: after the id check, `if (keepColumns)` refuse on the first entry of `Reflect_.handWrittenDiscriminators(state.cls)` with the message in Interfaces. Replace the tail (`yield* Failure.decoding(... storePreload/storeAnnotations ...); return record;`) with: materialize the new record from `row` over `tree` under `Failure.decoding(meta.name, ...)`; if `keepColumns`, copy non-routing properties from `record`; return the new record. Rewrite the doc comment per the spec's "Docs to touch on build" (receiver untouched, merge still additive, `keepColumns`, the association exception, narrowing).

- [ ] **Step 6: Run the runtime suites and typecheck**

Run: `pnpm vitest run tests/runtime && pnpm typecheck`
Expected: PASS; the monotonic-merge test in preloads.test.ts and the aggregate-merge test in aggregate-preloads.test.ts pass unchanged.

- [ ] **Step 7: Run the full suite**

Run: `pnpm test`
Expected: PASS, 1187 plus the new tests (count them in the report).

- [ ] **Step 8: Stop for the user to commit**

---

### Task 4: Record sharing per row object

**Files:**
- Modify: `src/model/Record.ts` (`materialize`, `storePreload`, `loadStatement` near 2051, `includeInto`)
- Modify: `src/model/Relation.ts:4262-4267` (`runAll`)
- Modify: `tests/helpers/FakeAdapter.ts:217-285` (`attach`), `:288-295` (`select`)
- Test: `tests/runtime/immutable-records.test.ts` (append), `tests/integration/kysely.test.ts` (one test after "lazy loads route through the record's adapter", line 216)

**Interfaces:**
- Consumes: `materialize`, `includeInto` (Task 3).
- Produces:
  - `export type MaterializeMemo = WeakMap<Adapter.Row, unknown>` in Record.ts; `materialize(cls, row, adapter, tree, memo: MaterializeMemo)` returns `memo.get(row)` when present, else builds, sets, returns. `storePreload(record, key, entry, row, memo)` passes the memo to every nested `materialize`.
  - `runAll`: one `new WeakMap()` for the whole `rows.map(...)`. `loadStatement`: one per statement. `includeInto`: one per call.
  - FakeAdapter: `private attach(rows, nodes, shared: Map<Query.IncludeNode, Map<Row, Row>>)`; `select` passes `new Map()`. A belongsTo or polymorphic match resolves through `sharedChild(shared, node, match, build)`: the memo for `node`, keyed by the matched table row object, holding the annotated-and-attached object the first parent built. hasMany and hasOne attachment unchanged.

- [ ] **Step 1: Write the failing runtime tests**

Append to `tests/runtime/immutable-records.test.ts` (add `Membership`, `Organization` to the models import):

```ts
describe("record sharing per row object", () => {
  test("a belongsTo child row shared by two parents is one record", async () => {
    const charges = await Charge.on(adapter)
      .includes({ paymentMethod: {} })
      .order((c) => c.id)
      .all();
    expect(charges[0]!.paymentMethod).toBe(charges[1]!.paymentMethod);
    expect(charges[2]!.paymentMethod).not.toBe(charges[0]!.paymentMethod);
    expect(charges[2]!.paymentMethod.id).toBe(3);
    // one record: a column write through one parent is visible through the other
    charges[0]!.paymentMethod.chargesCount = 42;
    expect(charges[1]!.paymentMethod.chargesCount).toBe(42);
    // include on the shared child returns a record neither parent holds
    const more = await charges[0]!.paymentMethod.include({ user: {} });
    expect(more).not.toBe(charges[0]!.paymentMethod);
    expect(more).not.toBe(charges[1]!.paymentMethod);
    expect(more.user.id).toBe(1);
    // and toJSON walks the shared child under every parent
    const json = JSON.parse(JSON.stringify(charges)) as { paymentMethod: { id: number } }[];
    expect(json.map((c) => c.paymentMethod.id)).toEqual([1, 1, 3]);
  });

  test("sharing with nested children: the shared child's own child is one record", async () => {
    const charges = await Charge.on(adapter)
      .includes({ paymentMethod: { user: {} } })
      .order((c) => c.id)
      .all();
    expect(charges[0]!.paymentMethod).toBe(charges[1]!.paymentMethod);
    expect(charges[0]!.paymentMethod.user).toBe(charges[1]!.paymentMethod.user);
  });

  test("sharing across levels: one user under memberships of two organizations", async () => {
    const organizations = await Organization.on(adapter)
      .includes({ memberships: { user: {} } })
      .order((o) => o.id)
      .all();
    const userIn = (index: number) =>
      organizations[index]!.memberships.find((m) => m.userId === 1)!.user;
    expect(userIn(0)).toBe(userIn(1));
    expect(userIn(0).id).toBe(1);
  });

  test("polymorphic sharing: one user under two notes", async () => {
    const notes = await Note.on(adapter)
      .includes({ subject: {} })
      .order((n) => n.id)
      .all();
    expect(notes[0]!.subject).toBe(notes[2]!.subject);
    expect(notes[0]!.subject).toBeInstanceOf(User);
    expect(notes[1]!.subject).toBeInstanceOf(PaymentMethod);
  });

  test("sharing under join rows: one organization under a user's two memberships", async () => {
    const user = (await User.on(adapter).includes({ memberships: { organization: {} } }).find(1))!;
    const toAcme = user.memberships.filter((m) => m.organizationId === 1);
    expect(toAcme).toHaveLength(2);
    expect(toAcme[0]!.organization).toBe(toAcme[1]!.organization);
  });

  test("two nodes on one table stay two records, each with its own node's children", async () => {
    const pm = (await PaymentMethod.on(adapter)
      .includes({ user: { profile: {} }, charges: { paymentMethod: { user: {} } } })
      .find(1))!;
    const viaCharge = pm.charges[0]!.paymentMethod;
    expect(viaCharge).not.toBe(pm);
    expect(viaCharge.id).toBe(pm.id);
    expect(viaCharge.user).not.toBe(pm.user);
    expect(viaCharge.user.id).toBe(pm.user.id);
    expect("profile" in pm.user.toJSON()).toBe(true);
    expect("profile" in viaCharge.user.toJSON()).toBe(false);
  });

  test("not shared across statements", async () => {
    const first = (await Charge.on(adapter).includes({ paymentMethod: {} }).find(1))!;
    const second = (await Charge.on(adapter).includes({ paymentMethod: {} }).find(1))!;
    expect(first).not.toBe(second);
    expect(first.paymentMethod).not.toBe(second.paymentMethod);
  });
});
```

And in `tests/integration/kysely.test.ts`, after "lazy loads route through the record's adapter":

```ts
  test("a belongsTo child shared by two parents is one record on real SQL", async () => {
    const charges = await Charge.on(adapter)
      .includes({ paymentMethod: {} })
      .order((c) => c.id)
      .all();
    expect(charges[0]!.paymentMethod).toBe(charges[1]!.paymentMethod);
    expect(charges[2]!.paymentMethod).not.toBe(charges[0]!.paymentMethod);
  });
```

- [ ] **Step 2: Run the files to verify they fail**

Run: `pnpm vitest run tests/runtime/immutable-records.test.ts tests/integration/kysely.test.ts`
Expected: FAIL on the `toBe` identity assertions (two wrappers per shared row today).

- [ ] **Step 3: Thread the memo through materialization**

In `src/model/Record.ts`: `MaterializeMemo`, the lookup at the top of `materialize` (before `new cls()`), `memo.set(row, record)` right after the state is attached (before children materialize, so a cycle through a self-referencing tree cannot recurse; rows never cycle today, the order is still the safe one), the extra parameter on `storePreload` and its four `materialize` calls, one memo per statement in `loadStatement` and per call in `includeInto`. A doc comment on `MaterializeMemo` says the key is the row object and never the id, and why (one statement, one include node, one loadedness per row object).

In `src/model/Relation.ts` `runAll`: `const memo: MaterializeMemo = new WeakMap(); ... materialize(state.model, row, adapter, tree, memo)` (import the type from Record.js).

- [ ] **Step 4: Make FakeAdapter share belongsTo children per (node, row)**

In `tests/helpers/FakeAdapter.ts`: the `shared` parameter and `sharedChild` helper per Interfaces; the belongsTo arm becomes `out[node.key] = match ? sharedChild(shared, node, match, () => this.attach(annotated([match]), node.children, shared)[0]!) : null;`, the polymorphic arm `out[node.key] = match ? sharedChild(shared, node, match, () => ({ ...match })) : null;`, the hasMany and hasOne recursions pass `shared` through. A comment on `attach` names the spec section and says the map is keyed by node and table row, never by row alone, and why (two nodes on one table carry different subtrees).

- [ ] **Step 5: Run the runtime, integration, and rename suites, and typecheck**

Run: `pnpm vitest run tests/runtime tests/integration tests/rename && pnpm typecheck`
Expected: PASS (every FakeAdapter-backed suite unchanged in outcome), typecheck clean.

- [ ] **Step 6: Run the full suite**

Run: `pnpm test`
Expected: PASS; record the count.

- [ ] **Step 7: Stop for the user to commit**

---

### Task 5: Docs and the design record

**Files:**
- Move: `docs/designing/immutable-records.md` to `docs/implemented/immutable-records.md` (`git mv`, the one staging action), then add an "As built" section
- Modify: `docs/README.md` (implemented list gains it; the designing list's "include execution" stays, this doc was never listed there by name, so only add)
- Modify: `docs/implemented/effect.md:78` (the surface list) and `:687` (the defect ruling)
- Modify: `docs/implemented/renamable-references.md` (the `Column.PolymorphicRef` section, the bullet on the emitted type column)
- Modify: `src/model/Record.ts` (the `include` door and `includeInto` comments, if Task 3 left anything unsaid)

**Interfaces:** none; prose only.

- [ ] **Step 1: Move the design doc and write "As built"**

`git mv docs/designing/immutable-records.md docs/implemented/immutable-records.md`. Flip the status line to "IMPLEMENTED, built 2026-10-17". Append an "As built" section recording: `RecordType<Inst, I, N>` and the deleted `Overlay`; `IncludeDoor`, `IncludeSurface`, `KeptNarrowing`; the `orm/discriminator` brand and `Column.IsDiscriminator`; `Reflect_.routingColumns` and `Reflect_.handWrittenDiscriminators`; `MaterializeMemo` as a required parameter, created in `runAll`, `loadStatement`, and `includeInto`; the construction-only stores (what was deleted); FakeAdapter's `(node, row)` map; the test counts; and any deviation the build found (none expected).

- [ ] **Step 2: Touch the three docs**

- `docs/README.md`: add to the implemented list, one clause: "immutable-records (`include` returns a new record, `include.keepColumns` keeps the receiver's columns and narrowing, records shared per row object within one load)".
- `docs/implemented/effect.md` line 78: after `record.include(...)`, add "(and its `include.keepColumns` variant; both return a new record and leave the receiver untouched, immutable-records.md)". Line 687: the ruling stays; add "The row check runs before the new record is built, so a vanished row leaves the receiver as it was."
- `docs/implemented/renamable-references.md`, the emitted type column bullet: add one sentence that the discriminator also carries the `orm/discriminator` phantom brand, which `include.keepColumns` reads to drop its narrowing (immutable-records.md).

- [ ] **Step 3: Re-read the two Record.ts comments against the spec's list**

The `include` door comment (above `IncludeDoor`) and the `includeInto` comment must say: the receiver is untouched; `keepColumns` and what it keeps; the association exception; the narrowing rule. Edit if Task 3 left any of the four out.

- [ ] **Step 4: Full verification**

Run: `pnpm test && pnpm typecheck`
Expected: PASS, typecheck clean; record the counts.

- [ ] **Step 5: Final review gate**

Run `/code-review` over the working-tree diff of every file this plan names (Tasks 1 to 5). Fix confirmed findings; re-run Step 4.

- [ ] **Step 6: Stop for the user to commit**
