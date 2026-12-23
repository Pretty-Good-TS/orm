# Renamable References Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** executed inline 2026-10-13 (the user's standing instruction: inline execution with one independent review at the end). Ledger: `.superpowers/sdd/2026-10-13-renamable-references/progress.md`.

**Goal:** Remove every string that names a model, a column, or a json path from the authoring surface, so each reference is a typed property access or class reference the editor renames: `Column.tag(() => User)` and `Column.tag(Model.self)`, `foreignKey` pickers, `Column.PolymorphicRef` presets with `Association.belongsTo.polymorphic`, and a keys-only proxy for json paths in `at` and `Column.sortKey`.

**Architecture:** Class references inside `Model.define`'s columns object are thunks (the TDZ) that the babel transform splits like association targets; a class naming itself uses `Model.self`, a token `define` rewrites at the type level (the `Owned` mapped type, which also brands `id`) and at runtime. Foreign keys are pickers resolved at reflection: the has side picks over the target's keys-echo proxy, the own side reads `this.<column>` on the reflection instance, whose column properties echo their names. Polymorphic storage is declared by columns (`Column.PolymorphicRef.delimited()`, `.json()`, or the `columns` spread with a lazily resolved discriminator), bound by convention or pickers at reflection, with the discriminator's target list checked against the association's when targets resolve. Json paths are walked on a `Proxy` that records steps and is typed by the existing `JsonShape` walk; `at` and `sortKey` validate the recorded path through the unchanged `jsonFieldAt` and emit the unchanged IR.

**Tech Stack:** TypeScript 6, effect v4 Schema (`brand`, `NullOr`, annotations), `@babel/core` for the transform, vitest (runtime and `test-d` type tests), PGlite for the integration suite, `src/utils/Chainable.mts` for the two chainable presets.

**Spec:** `docs/implemented/renamable-references.md` (moved from `docs/designing/` at the end of Task 8; binding; every ruling below is either from it or ledgered). Context: `docs/implemented/custom-columns.md` (sort keys), `docs/implemented/json.md` (grain 2 `at`), `docs/implemented/inverse-associations.md` (selector invariants).

## Global Constraints

- Never `git commit`, `git stash`, or rewrite history. The tree holds uncommitted work (959 tests, typecheck clean). The one git action is `git mv` of the design doc in Task 8.
- Writing style in everything new: no em dashes, no all-caps emphasis, plain voice. Pre-existing text is left alone.
- Only properly formed tests live in the repo; probes are deleted once they answer, findings go in the doc or ledger.
- Public surfaces take Column constructors, never kind strings (`columns.id(Column.Int64.number)`).
- Declared over inferred: an undeclared default foreign key, an undeclared polymorphic convention, or a discriminator disagreeing with the targets is refused by name; nothing sniffs a stored value.
- Breaking changes are fine and one spelling per thing: removing the string `at`, string `Column.tag`, `belongsTo([...])`, the `layout`/`typeColumn`/`column` options, string `foreignKey`, and `Orm.configure({ polymorphic: { layout } })`.
- `noUncheckedIndexedAccess` is on: index reads need `!` or a guard, in source and in test code.
- `pnpm lint` cannot run (no eslint config, pre-existing). Verification is `pnpm test` and `pnpm typecheck`. A new isolated registry program would go in the root `tsconfig.json` exclude list; this plan adds none.
- Re-read a file region before editing it. Line numbers below are from the tree at planning time.
- Homomorphic mapped types everywhere a key renames (`[K in keyof X]`, no `as` remap except filtering); the picker projections follow `Association.InverseNames`.

## Review Focus

1. A `Column.tag(() => Target)` whose thunk is a babel split import that has not settled: `Column.info(column).tags` omits it and `verifyAssociationTags` passes (never guesses, never refuses); once settled it reports. Pinned in Task 1 with `codeSplit`.
2. `foreignKey: () => this.member` where `member` is an association or a method, or a has-side pick of a non-column, or a default `<member>Id` / `<owner>_id` that is not declared: refused at reflection by name, naming the holder. Pinned in Task 2.
3. A polymorphic member whose model declares both `subjectType`/`subjectId` and `subjectRef`, or neither: refused by name with the pickers named as the cure. Pinned in Task 4.
4. A discriminator preset whose target list disagrees with the association's targets (including through `Model.self`), and a stored type value no target claims: refused at resolution naming both lists. Pinned in Task 4.
5. A json path picker that returns the root, a subtree, a non-token, or nothing: refused by name at `at` and at `Column.sortKey`; and an index step under `noUncheckedIndexedAccess` reads as `| undefined` so a one-step pick still compiles without `!`. Pinned in Task 6.

---

### Task 1: `Model.self`, `Column.tag` thunks, lazy tags, and the `Owned` rewrite

**Files:**
- Create: `src/model/Self.ts`
- Modify: `src/Model.ts` (add `self` beside `define`)
- Modify: `src/model/Column.ts` (identity tags section 1004-1030; `info` 1247-1300; import `Self`)
- Modify: `src/model/Define.ts:438-491` (`IdTagged` to `Owned`, the runtime rewrite)
- Modify: fixtures and tests that use `Column.tag("…")`: `tests/helpers/models.ts:48,64,86,126,127,155,156`, `tests/runtime/columns.test.ts:192-269`, `tests/runtime/serialize.test.ts:160`, `tests/runtime/translate-driver-dates.test.ts:136`, `tests/runtime/declaration-order.test.ts:39`, `tests/runtime/derived-positions.test.ts:259`, `tests/runtime/json.test.ts:234`, `tests/types/custom-columns.test-d.ts:153`
- Test: `tests/runtime/columns.test.ts` (identity tags describe), `tests/types/columns.test-d.ts` (new describe)

**Interfaces:**
- Consumes: `Column.info`, `nodeAnnotations`, `nullableMember` (Column.ts), effect's `brands` annotation (`AST.brand` appends to `annotations.brands`).
- Produces: `Self` type and `Model.self` value (`src/model/Self.ts`: `export type Self`, `export const self`, `export const isSelf`); `Column.tag` with two overloads (thunk, self); the `orm/tagTargets` annotation (array of thunks); `Column.info(column).tags` as a lazy getter; `Column.ownSelf(column, name)` (runtime rewrite of the `orm/self` brand to `${name}.id`, through `Nullable`); `Owned<Name, Columns>` in Define.ts (replaces `IdTagged`), whose `OwnSelf<Name, C>` arm Task 3 extends with the discriminator-literal rewrite.

- [ ] **Step 1: Write the failing runtime tests**

Replace the `describe("identity tags", ...)` block in `tests/runtime/columns.test.ts` (lines 192-269) with:

```ts
describe("identity tags", () => {
  class User extends Model.define("User", "users", { id: Column.Int32 }).base() {}
  class Legacy extends Model.define("Legacy", "legacies", { id: Column.Int32 }).base() {}

  test("Column.tag takes a thunk of the class, reads back through info, and stacks", () => {
    const fk = Column.Int32.pipe(Column.tag(() => User));
    expect(Column.info(fk).tags).toEqual(["User.id"]);
    const double = fk.pipe(Column.tag(() => Legacy));
    expect(Column.info(double).tags).toEqual(["User.id", "Legacy.id"]);
    // nullable fks tag the inner schema; info reads through the wrapper
    const nullable = Column.Nullable(Column.Int32.pipe(Column.tag(() => User)));
    expect(Column.info(nullable).tags).toEqual(["User.id"]);
    // a plain brand is not a tag surface: Schema.brand is the escape
    expect(() => (Column.tag as any)("User.id")).toThrow(/Column\.tag takes a thunk of the model class/);
  });

  test("the thunk is read lazily: a class declared later in the module still tags", () => {
    class Early extends Model.define("Early", "earlies", {
      id: Column.Int32,
      lateId: Column.Int32.pipe(Column.tag(() => Late)),
    }).base() {}
    class Late extends Model.define("Late", "lates", { id: Column.Int32 }).base() {}
    expect(Model.columns(Early).find((c) => c.name === "lateId")?.tags).toEqual(["Late.id"]);
  });

  test("a code-split thunk is omitted until it settles, and the fk check skips it rather than guessing", async () => {
    let settle: (cls: unknown) => void = () => {};
    const pending = new Promise<unknown>((resolve) => (settle = resolve));
    class Split extends Model.define("Split", "splits", {
      id: Column.Int32,
      userId: Column.Int32.pipe(Column.tag((() => pending) as unknown as () => typeof User)),
    }).base() {
      user = Association.belongsTo(User);
    }
    expect(Model.columns(Split).find((c) => c.name === "userId")?.tags).toBeUndefined();
    settle(Legacy);
    await pending;
    expect(Model.columns(Split).find((c) => c.name === "userId")?.tags).toEqual(["Legacy.id"]);
  });

  test("Model.self tags with the model's own id tag, inside Nullable too", () => {
    class Node extends Model.define("Node", "nodes", {
      id: Column.Int32,
      parentId: Column.Nullable(Column.Int32.pipe(Column.tag(Model.self))),
      rootId: Column.Int32.pipe(Column.tag(Model.self)),
    }).base() {
      parent = Association.belongsTo(Node, { foreignKey: () => this.parentId });
    }
    const columns = Model.columns(Node);
    expect(columns.find((c) => c.name === "parentId")?.tags).toEqual(["Node.id"]);
    expect(columns.find((c) => c.name === "rootId")?.tags).toEqual(["Node.id"]);
    expect(columns.find((c) => c.name === "parentId")?.kind).toBe("int32");
  });

  test("define tags the id column automatically", () => {
    class Widget extends Model.define("Widget", "widgets", {
      id: Column.Int32.pipe(Column.primaryKey),
    }).base() {}
    expect(Model.columns(Widget).find((c) => c.name === "id")?.tags).toEqual(["Widget.id"]);
    // a redundant self tag on id is not doubled
    class Gizmo extends Model.define("Gizmo", "gizmos", {
      id: Column.Int32.pipe(Column.tag(Model.self)),
    }).base() {}
    expect(Model.columns(Gizmo).find((c) => c.name === "id")?.tags).toEqual(["Gizmo.id"]);
    // a different manual tag intersects with the automatic one
    class Import extends Model.define("Import", "imports", { id: Column.Int32 }).base() {}
    class LegacyId extends Model.define("LegacyId", "legacy_ids", {
      id: Column.Int32.pipe(Column.tag(() => Import)),
    }).base() {}
    expect(Model.columns(LegacyId).find((c) => c.name === "id")?.tags).toEqual(["Import.id", "LegacyId.id"]);
  });

  test("a wrong or stale fk tag is refused at first reflection", () => {
    class Team extends Model.define("Team", "teams", { id: Column.Int32 }).base() {}
    class Player extends Model.define("Player", "players", {
      id: Column.Int32,
      teamId: Column.Int32.pipe(Column.tag(() => User)),
    }).base() {
      team = Association.belongsTo(Team);
    }
    expect(() => Model.columns(Player)).toThrow(
      /"team" on Player: foreign-key column "team_id" on Player is tagged \[User\.id\].*\[Team\.id\]/s,
    );
    class Kennel extends Model.define("Kennel", "kennels", { id: Column.Int32 }).base() {
      dogs = Association.hasMany(Dog);
    }
    class Dog extends Model.define("Dog", "dogs", {
      id: Column.Int32,
      kennelId: Column.Int32.pipe(Column.tag(() => Team)),
    }).base() {}
    expect(() => Model.columns(Kennel)).toThrow(
      /"dogs" on Kennel: foreign-key column "kennel_id" on Dog is tagged \[Team\.id\].*\[Kennel\.id\]/s,
    );
    class Owner extends Model.define("Owner", "owners", { id: Column.Int32 }).base() {
      pets = Association.hasMany(Pet);
    }
    class Pet extends Model.define("Pet", "pets", {
      id: Column.Int32,
      ownerId: Column.Int32.pipe(Column.tag(() => Owner)),
      breederId: Column.Int32,
    }).base() {
      owner = Association.belongsTo(Owner);
    }
    expect(() => Model.columns(Pet)).not.toThrow();
    expect(() => Model.columns(Owner)).not.toThrow();
  });
});
```

The `Node` test's `foreignKey: () => this.parentId` is Task 2's surface; until Task 2 lands it is a compile error in the test-d run only (vitest runtime does not typecheck runtime files), and the plain `belongsTo(Node)` default `parentId` is declared, so the runtime passes either way. Keep it: Task 2 makes it compile.

- [ ] **Step 2: Write the failing type pins**

Append to `tests/types/columns.test-d.ts`:

```ts
describe("Column.tag thunks and Model.self", () => {
  class User extends Model.define("User", "users", { id: Column.Int32 }).base() {}
  class Node extends Model.define("Node", "nodes", {
    id: Column.Int32,
    userId: Column.Int32.pipe(Column.tag(() => User)),
    parentId: Column.Nullable(Column.Int32.pipe(Column.tag(Model.self))),
    rootId: Column.Int32.pipe(Column.tag(Model.self)),
  }).base() {}

  test("a thunk brands with the target's id tag; Model.self with the owner's", async () => {
    const node = (await Node.first())!;
    expectTypeOf<Column.TagOf<typeof node.userId>>().toEqualTypeOf<"User.id">();
    expectTypeOf<Column.TagOf<NonNullable<typeof node.parentId>>>().toEqualTypeOf<"Node.id">();
    expectTypeOf<Column.TagOf<typeof node.rootId>>().toEqualTypeOf<"Node.id">();
    expectTypeOf<Column.KindOf<typeof node.rootId>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.Untagged<typeof node.parentId>>().toEqualTypeOf<number | null>();
    // the sentinel is excluded from TagOf like every orm/ brand
    const raw = Column.Int32.pipe(Column.tag(Model.self));
    expectTypeOf<Column.TagOf<(typeof raw)["Type"]>>().toEqualTypeOf<never>();
  });

  test("tagged values stay nominal across models", () => {
    void Node.where({ parentId: 1 });
    void Node.where((n) => n.parentId.eq(n.rootId));
    // @ts-expect-error a User id does not fill a Node id
    void Node.where((n) => n.parentId.eq(n.userId));
    // @ts-expect-error the string form is gone
    void Column.Int32.pipe(Column.tag("User.id"));
  });
});
```

Add `import Model from "../../src/Model.js";` if the file lacks it (read its imports first).

- [ ] **Step 3: Run both to verify they fail**

Run: `pnpm vitest run tests/runtime/columns.test.ts tests/types/columns.test-d.ts`
Expected: FAIL. Runtime: `Column.tag` with a function argument throws inside effect (`brand` expects a string) or reports no tags; `Model.self` is `undefined`. Types: `Property 'self' does not exist`, and the thunk overload is missing.

- [ ] **Step 4: Create `src/model/Self.ts` and `Model.self`**

```ts
// The token `Model.self` is: "the model being defined", for the two column
// sites that may name a model by class thunk but cannot name their own
// class (a class in its own base expression is TS2506 under any spelling):
// `Column.tag(Model.self)` and the targets of
// `Column.PolymorphicRef.columns(name, () => [Model.self, Other])`.
// `define` rewrites the tag sentinel to the model's own id tag; the
// association substitutes the owner class when it resolves targets.
declare const selfKey: unique symbol;
export type Self = { readonly [selfKey]: "orm/self" };

export const self: Self = Object.freeze({ "~orm.self": true }) as unknown as Self;

export const isSelf = (value: unknown): value is Self => value === self;
```

In `src/Model.ts`, after the `define` re-export add:

```ts
  /** The model being defined, for column sites that name a model by class
   * thunk when the class is its own target: `Column.tag(Model.self)`, and
   * `Column.PolymorphicRef.columns("subject", () => [Model.self, User])`.
   * One token, no per-site sugar. */
  export const self: Self_.Self = Self_.self;
```

with `import * as Self_ from "./model/Self.js";` at the top.

- [ ] **Step 5: `Column.tag` overloads, the thunk annotation, lazy tags, `ownSelf`**

In `src/model/Column.ts`, add the imports `import { isSelf, type Self } from "./Self.js";`. Replace the identity-tags section (the comment block from `// ----------------------------- identity tags` through `export const tag: typeof Schema.brand = Schema.brand;`) with:

```ts
  // ----------------------------- identity tags ---------------------------
  // Ids should not be assignable across models. `define` tags the id
  // column's type with `${modelName}.id` automatically, and foreign keys
  // tag with a THUNK of the target class (`Column.tag(() => User)`) or
  // `Model.self`. The substrate is effect's own `Schema.brand`: the tag
  // intersects the column's decoded Type with a nominal brand and rides
  // the AST annotations (introspectable as `Column.info(...).tags`), so
  // everything downstream inherits it through `Column.Props`.
  //
  // The thunk is the code-splitting constraint (renamable-references.md):
  // the class is read after module load, never in the TDZ, and the babel
  // transform rewrites it into a dynamic import exactly as it does an
  // association target. So the runtime tag resolves LAZILY: a static thunk
  // resolves on the first read of `tags`, a settled split import resolves,
  // an unsettled one is omitted (and the fk check skips it), never guessed.
  // The self token brands with the reserved sentinel `orm/self`, which
  // `define` rewrites to the model's own id tag (type and runtime).
  //
  // Tags are assignability guards only: no runtime validation, no wire
  // effect, no bearing on dbType. An untagged value (a literal, a plain
  // number) still flows into tagged positions.

  /** Tags a column with the identity it stores:
   * `userId: Column.Int64.number.pipe(Column.tag(() => User))`, or
   * `Column.tag(Model.self)` for the model's own id. For a nullable
   * foreign key, tag the inner schema,
   * `Column.Nullable(Column.Int32.pipe(Column.tag(() => User)))`, so the
   * tag intersects the value type, not the union with null. A brand that
   * is not a model's id tag is `Schema.brand` directly. */
  export const tag: {
    <C extends { readonly modelName: string }>(
      target: () => C,
    ): <S extends Any>(column: S) => Schema.brand<S["Rebuild"], `${C["modelName"]}.id`>;
    (self: Self): <S extends Any>(column: S) => Schema.brand<S["Rebuild"], "orm/self">;
  } = (target: unknown) => (column: Any): any => {
    if (isSelf(target)) return column.pipe(Schema.brand("orm/self"));
    if (typeof target !== "function")
      throw new Error(
        `Column.tag takes a thunk of the model class (() => User) or Model.self; ` +
          `a brand that is not a model's id tag is Schema.brand.`,
      );
    const existing = nodeAnnotations(column.ast as Parameters<typeof nodeAnnotations>[0])[
      "orm/tagTargets"
    ];
    return column.annotate({
      "orm/tagTargets": [...(Array.isArray(existing) ? existing : []), target],
    });
  };

  /** A thunk's model name, resolved once per thunk: a class answers at
   * once; a promise (the babel transform's dynamic import) answers when
   * it settles and is omitted until then; a thunk whose class is still in
   * its TDZ (read at define time) is retried on the next read. */
  const tagTargets = new WeakMap<() => unknown, { name?: string }>();
  const modelNameOf = (value: unknown): string | undefined =>
    typeof value === "function" &&
    typeof (value as { readonly modelName?: unknown }).modelName === "string"
      ? (value as { readonly modelName: string }).modelName
      : undefined;
  const resolvedTagNames = (thunks: readonly (() => unknown)[]): string[] => {
    const names: string[] = [];
    for (const thunk of thunks) {
      let entry = tagTargets.get(thunk);
      if (entry === undefined) {
        let value: unknown;
        try {
          value = thunk();
        } catch (error) {
          if (error instanceof ReferenceError) continue;
          throw error;
        }
        entry = { name: modelNameOf(value) };
        tagTargets.set(thunk, entry);
        if (entry.name === undefined && typeof (value as PromiseLike<unknown>)?.then === "function")
          void Promise.resolve(value).then((cls) => {
            entry!.name = modelNameOf(cls);
          });
      }
      if (entry.name !== undefined) names.push(`${entry.name}.id`);
    }
    return names;
  };

  /** `define`'s runtime half of `Model.self`: the reserved `orm/self`
   * brand becomes the model's own id tag, on the column or on its
   * `Nullable` member (rebuilt, the wrapper's own annotations kept). */
  export const ownSelf = (column: Any, name: string): Any => {
    const retag = (schema: Any): Any | undefined => {
      const brands = nodeAnnotations(schema.ast as Parameters<typeof nodeAnnotations>[0])["brands"];
      if (!Array.isArray(brands) || !brands.includes("orm/self")) return undefined;
      return schema.annotate({
        brands: (brands as readonly string[]).map((brand) => (brand === "orm/self" ? `${name}.id` : brand)),
      });
    };
    const own = retag(column);
    if (own !== undefined) return own;
    const members = (column as unknown as { readonly members?: readonly Any[] }).members;
    if (column.ast._tag === "Union" && members?.length === 2) {
      const member = members.find((candidate) => candidate.ast._tag !== "Null");
      const rebuilt = member === undefined ? undefined : retag(member);
      if (rebuilt !== undefined)
        return Schema.NullOr(rebuilt).annotate(
          nodeAnnotations(column.ast as Parameters<typeof nodeAnnotations>[0]),
        );
    }
    return column;
  };
```

`TagOf` stays as is (it already excludes `orm/${string}`). In `info`, replace the `// Reserved orm/ brands ...` block (the `if (Array.isArray(merged["brands"])) {...}`) with:

```ts
    // Reserved `orm/` brands (the json column's, the self sentinel, the
    // polymorphic ref's) are the ORM's, not tags. Thunk tags resolve on
    // read, so `tags` is a getter: a define-time read (the id dedupe) never
    // calls a thunk whose class is still in its TDZ.
    const brands = Array.isArray(merged["brands"])
      ? (merged["brands"] as readonly string[]).filter((brand) => !brand.startsWith("orm/"))
      : [];
    const thunks = Array.isArray(merged["orm/tagTargets"])
      ? (merged["orm/tagTargets"] as readonly (() => unknown)[])
      : [];
    if (brands.length > 0 || thunks.length > 0)
      Object.defineProperty(out, "tags", {
        enumerable: true,
        get: () => {
          const tags = [...brands, ...resolvedTagNames(thunks)];
          return tags.length > 0 ? tags : undefined;
        },
      });
```

Update the `Info` doc bullet for `tags` to say "resolved lazily from the thunks; an unsettled split import is omitted".

- [ ] **Step 6: `Owned` in Define.ts and the runtime rewrite**

Replace `IdTagged` (Define.ts 438-450) with:

```ts
/** define()'s ownership pass over the columns type, mirroring the runtime
 * pass in `define`: the `id` column's type carries `${Name}.id` (see
 * Column.tag), and a column tagged `Column.tag(Model.self)` carries it too
 * (the `orm/self` sentinel stays, excluded from `TagOf` like every `orm/`
 * brand). Applied on the columns type, so `Column.Props` and everything
 * mapped from it inherit the tags with no extra machinery; a redundant
 * manual tag on id intersects with the automatic one, harmless. A
 * `Nullable` column is rebuilt around its member so null survives. */
export type Owned<Name extends string, Columns> = {
  [K in keyof Columns]: K extends "id"
    ? Columns[K] extends Schema.Top
      ? Schema.brand<Columns[K]["Rebuild"], `${Name}.id`>
      : Columns[K]
    : OwnSelf<Name, Columns[K]>;
};

type OwnSelf<Name extends string, C> = C extends Schema.Top
  ? [NonNullable<C["Type"]>] extends [Brand.Brand<"orm/self">]
    ? C extends Schema.NullOr<infer I extends Schema.Top>
      ? Schema.NullOr<Schema.brand<I["Rebuild"], `${Name}.id`>>
      : Schema.brand<C["Rebuild"], `${Name}.id`>
    : C
  : C;
```

(`import type * as Brand from "effect/Brand";` at the top.) Change `define`'s return type to `Define<Name, Table, Owned<Name, Columns>, {}>` and its body's tagging to:

```ts
  // The ownership pass (Owned): the self sentinel becomes this model's id
  // tag, then the id schema carries the automatic tag, so introspection
  // (Column.info(...).tags) agrees with the type.
  const idTag = `${name}.id`;
  const owned: { [prop: string]: Column.Any } = Object.fromEntries(
    Object.entries(columns).map(([prop, column]) => [prop, Column.ownSelf(column, name)]),
  );
  const tagged =
    owned["id"] !== undefined && !(Column.info(owned["id"]).tags ?? []).includes(idTag)
      ? { ...owned, id: owned["id"].pipe(Column.tag(() => ({ modelName: name })) as never) }
      : owned;
```

Wait: the id auto-tag must stay a BRAND (synchronous, `${name}.id`), not a thunk. Keep it as `Schema.brand(idTag)`:

```ts
      ? { ...owned, id: owned["id"].pipe(Schema.brand(idTag)) }
```

(`Schema` is already imported in Define.ts.) Grep `IdTagged` (`docs/designing/driver-dates.md:281` mentions it; update that sentence to `Owned`).

- [ ] **Step 7: Migrate every `Column.tag("…")` site**

- `tests/helpers/models.ts`: `Column.tag("User.id")` becomes `Column.tag(() => User)` (lines 48, 64, 126), `Column.tag("PaymentMethod.id")` becomes `Column.tag(() => PaymentMethod)` (86), `Column.tag("Organization.id")` becomes `Column.tag(() => Organization)` (127, 155), `Column.tag("Feature.id")` becomes `Column.tag(() => Feature)` (156). Every target is declared earlier in the file except `Organization` at line 127 (Membership precedes Organization? read the file: Organization is at 108, Membership at 123, so it is earlier) and `Feature` at 156 (declared at 138, earlier). Fine either way: thunks read lazily.
- `tests/runtime/serialize.test.ts:160`: `Column.tag(() => Owner)`.
- `tests/runtime/translate-driver-dates.test.ts:136`: `Column.tag(() => Conference)` (read the surrounding class names).
- `tests/runtime/declaration-order.test.ts:39` and `tests/runtime/derived-positions.test.ts:259`: `Column.tag(() => OrderedPaymentMethod)`; if the class is declared after the use, the thunk still works.
- `tests/runtime/json.test.ts:234`: declare `class Thing extends Model.define("Thing", "things", { id: Column.Int32 }).base() {}` beside the test and use `Column.tag(() => Thing)`.
- `tests/types/custom-columns.test-d.ts:153`: `Cents.pipe(Schema.brand("Tagged.cents"))` (a non-id brand; the pin on line 158 still holds because `TagOf` reads any non-`orm/` brand).

- [ ] **Step 8: Run the two files, then the suite**

Run: `pnpm vitest run tests/runtime/columns.test.ts tests/types/columns.test-d.ts`
Expected: PASS (the `Node` test compiles only after Task 2; its runtime passes now).
Run: `pnpm test && pnpm typecheck`
Expected: PASS except `tests/types/columns.test-d.ts`'s `foreignKey: () => this.parentId` line (Task 2). If anything else is red, fix it before moving on. Ledger the test count.

---

### Task 2: `foreignKey` pickers and the declared-default refusal

**Files:**
- Modify: `src/model/Association.ts` (`Options`, the three plain doors, the `foreignKey` field type)
- Modify: `src/model/Reflect.ts` (`of` echo counter, `belongsToForeignKey`, `hasForeignKey`, `asRouting`, `throughHops`, `verifyAssociationTags`)
- Modify: `src/model/Define.ts` (`Base` constructor echo)
- Modify: callers: `src/model/Record.ts:1361,1862`, `src/model/Relation.ts:1562,1744,1823,3485` (pass the holder class)
- Modify: string `foreignKey` sites: `tests/integration/kysely.test.ts:446,953,2249`, `tests/runtime/sort-key.test.ts:148`, `tests/runtime/preloads.test.ts:330,369`, `tests/runtime/forwarded-scopes.test.ts:94,101,202,277,609`, `tests/runtime/declaration-order.test.ts:112`
- Test: `tests/runtime/foreign-keys.test.ts` (new), `tests/types/foreign-keys.test-d.ts` (new)

**Interfaces:**
- Consumes: Task 1's tags (the fk-tag check), `Reflect_.of`, `Reflect_.snakeCase`.
- Produces: `Association.ColumnTag<K>`, `Association.ColumnNames<O>` (has-side keys-echo projection), `Association.OwnForeignKey<FK, T>` (own-side check); descriptor field `foreignKey: ((refs: unknown) => unknown) | undefined` on `HasMany`/`HasOne`/`BelongsTo`; `Reflect_.echoing(): boolean`; `Reflect_.belongsToForeignKey(holderCls, key, association)` (signature change: holder first); `Reflect_.hasForeignKey(ownerCls, key, association, targetCls)` unchanged signature, declared-default refusal added; `Reflect_.keyEcho` (exported proxy).

- [ ] **Step 1: Write the failing runtime tests**

Create `tests/runtime/foreign-keys.test.ts`:

```ts
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// foreignKey is a picker over the refs of the model that HOLDS the key
// (renamable-references.md): the target for hasMany/hasOne, the own model
// for belongsTo, where the picker reads `this.<column>` on the reflection
// instance (its column properties echo their names). Defaults keep their
// shape but must be DECLARED columns of the holder.

class Account extends Model.define("Account", "accounts", {
  id: Column.Int32,
  label: Column.String,
}).base() {
  cards = Association.hasMany(Card, { foreignKey: (c) => c.holderId });
  primaryCard = Association.hasOne(Card, { foreignKey: (c) => c.holderId });
  notes = Association.hasMany(Memo);
}

class Card extends Model.define("Card", "cards", {
  id: Column.Int32,
  holderId: Column.Int32.pipe(Column.tag(() => Account)),
  number: Column.String,
}).base() {
  holder = Association.belongsTo(Account, { foreignKey: () => this.holderId });
}

class Memo extends Model.define("Memo", "memos", {
  id: Column.Int32,
  accountId: Column.Int32,
  text: Column.String,
}).base() {
  account = Association.belongsTo(Account);
}

const seeded = () =>
  new FakeAdapter({
    accounts: [{ id: 1, label: "a" }, { id: 2, label: "b" }],
    cards: [
      { id: 10, holder_id: 1, number: "x" },
      { id: 11, holder_id: 2, number: "y" },
    ],
    memos: [{ id: 5, account_id: 2, text: "m" }],
  });

describe("foreignKey pickers", () => {
  test("hasMany and hasOne pick over the target's columns", async () => {
    const a = seeded();
    const account = (await Account.on(a).find(1))!;
    expect((await account.cards).map((c) => c.id)).toEqual([10]);
    expect(a.lastSelect().conditions).toEqual([{ operand: { column: "holder_id" }, op: "eq", value: 1 }]);
    expect((await account.primaryCard)!.id).toBe(10);
    const preloaded = (await Account.on(a).includes({ cards: {} }).find(2))!;
    expect(preloaded.cards.map((c) => c.id)).toEqual([11]);
  });

  test("belongsTo picks over its own columns through this", async () => {
    const a = seeded();
    const card = (await Card.on(a).find(11))!;
    expect((await card.holder)!.id).toBe(2);
    expect(a.lastSelect().conditions).toEqual([{ operand: { column: "id" }, op: "eq", value: 2 }]);
  });

  test("defaults keep their shape when declared", async () => {
    const a = seeded();
    const memo = (await Memo.on(a).find(5))!;
    expect((await memo.account)!.id).toBe(2);
    const account = (await Account.on(a).find(2))!;
    expect((await account.notes).map((m) => m.id)).toEqual([5]);
    expect(a.lastSelect().conditions).toEqual([{ operand: { column: "account_id" }, op: "eq", value: 2 }]);
  });

  test("an undeclared default is refused by name, on both sides", () => {
    class Loose extends Model.define("Loose", "looses", { id: Column.Int32 }).base() {
      owner = Association.belongsTo(Account);
    }
    expect(() => Model.columns(Loose)).toThrow(
      /"owner" on Loose: the default foreign key "ownerId" is not a declared column of Loose; declare it, or pick the column with foreignKey: \(\) => this\.<column>/,
    );
    class Holder extends Model.define("Holder", "holders", { id: Column.Int32 }).base() {
      memos = Association.hasMany(Memo);
    }
    expect(() => Model.columns(Holder)).toThrow(
      /"memos" on Holder: the default foreign key "holder_id" is not a declared column of Memo; declare it, or pick the column with foreignKey: \(m\) => m\.<column>/,
    );
  });

  test("a picker that reaches a non-column is refused by name", () => {
    class Odd extends Model.define("Odd", "odds", { id: Column.Int32 }).base() {
      account = Association.belongsTo(Account, { foreignKey: (() => this.account) as never });
      memos = Association.hasMany(Memo, { foreignKey: ((m: any) => m.account) as never });
    }
    expect(() => Model.columns(Odd)).toThrow(
      /"account" on Odd: foreignKey picked something that is not a declared column of Odd/,
    );
    class Odd2 extends Model.define("Odd2", "odd2s", { id: Column.Int32 }).base() {
      memos = Association.hasMany(Memo, { foreignKey: ((m: any) => m.account) as never });
    }
    expect(() => Model.columns(Odd2)).toThrow(
      /"memos" on Odd2: foreignKey picked "account", which is not a declared column of Memo/,
    );
  });

  test("the fk-tag check applies to the picked column", () => {
    class Other extends Model.define("Other", "others", { id: Column.Int32 }).base() {}
    class Wrong extends Model.define("Wrong", "wrongs", {
      id: Column.Int32,
      otherId: Column.Int32.pipe(Column.tag(() => Other)),
    }).base() {
      account = Association.belongsTo(Account, { foreignKey: () => this.otherId as never });
    }
    expect(() => Model.columns(Wrong)).toThrow(/foreign-key column "other_id" on Wrong is tagged \[Other\.id\]/);
  });
});
```

The first refusal in "a picker that reaches a non-column": `this.account` on the reflection instance is the association descriptor (an object), so the message takes the "something that is not a declared column" form. In the `Odd` class the second member never reflects because the first throws first; `Odd2` pins the has-side message.

- [ ] **Step 2: Write the failing type pins**

Create `tests/types/foreign-keys.test-d.ts`:

```ts
import { describe, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

class Account extends Model.define("Account", "accounts", { id: Column.Int32 }).base() {
  cards = Association.hasMany(Card, { foreignKey: (c) => c.holderId });
  one = Association.hasOne(Card, { foreignKey: (c) => c.holderId });
  // @ts-expect-error an association member is not a column
  bad1 = Association.hasMany(Card, { foreignKey: (c) => c.holder });
  // @ts-expect-error a method is not a column
  bad2 = Association.hasMany(Card, { foreignKey: (c) => c.describe });
  // @ts-expect-error not a key of the target
  bad3 = Association.hasMany(Card, { foreignKey: (c) => c.nope });
  // @ts-expect-error the string form is gone
  bad4 = Association.hasMany(Card, { foreignKey: "holder_id" });
}

class Card extends Model.define("Card", "cards", {
  id: Column.Int32,
  holderId: Column.Int32.pipe(Column.tag(() => Account)),
  otherId: Column.Int32.pipe(Column.tag(() => Other)),
  plainId: Column.Nullable(Column.Int32),
}).base() {
  holder = Association.belongsTo(Account, { foreignKey: () => this.holderId });
  loose = Association.belongsTo(Account, { foreignKey: () => this.plainId });
  // @ts-expect-error the picked column carries another model's tag
  wrong = Association.belongsTo(Account, { foreignKey: () => this.otherId });
  // @ts-expect-error an association member is not a column
  bad1 = Association.belongsTo(Account, { foreignKey: () => this.holder });
  // @ts-expect-error the own-side picker reads this, it takes no parameter
  bad2 = Association.belongsTo(Account, { foreignKey: (c) => c.holderId });
  // @ts-expect-error the string form is gone
  bad3 = Association.belongsTo(Account, { foreignKey: "holder_id" });
  describe() {
    return this.id;
  }
}

class Other extends Model.define("Other", "others", { id: Column.Int32 }).base() {}

describe("foreignKey pickers", () => {
  test("compile", () => {
    void [Account, Card, Other];
  });
});
```

- [ ] **Step 3: Run both to verify they fail**

Run: `pnpm vitest run tests/runtime/foreign-keys.test.ts tests/types/foreign-keys.test-d.ts`
Expected: FAIL. Runtime: the picker function lands in the IR as a column name (or the reflection throws); types: the picker is not assignable to `string`.

- [ ] **Step 4: The descriptor types and the three doors**

In `src/model/Association.ts`, replace `export type Options = {...}` (the `foreignKey?: string` block) with:

```ts
  // The foreign-key picker (renamable-references.md "foreignKey is a picker
  // on the three plain doors"). Has side: a keys-echo projection of the
  // TARGET's instance, the same bind-time key resolution as InverseNames,
  // each value a conditional over that one member so a non-column pick
  // errors at the declaration. Own side (belongsTo): the holder is the
  // class being defined, which no parameter can be typed as from inside
  // its own field initializer; `this` can, so the picker reads
  // `() => this.userId`, and reflection runs it against an instance whose
  // column properties echo their names. The check there is on the picked
  // VALUE type: it must carry a kind brand (a column) and, when tagged,
  // the target's id tag.
  declare const columnKey: unique symbol;
  export type ColumnTag<K extends PropertyKey> = { readonly [columnKey]: K };
  export type ColumnNames<O> = {
    [P in keyof O]: O[P] extends { readonly [brand]: true }
      ? { notAColumn: P }
      : O[P] extends (...args: never[]) => unknown
        ? { notAColumn: P }
        : ColumnTag<P>;
  };
  type ModelName<T> = T extends { readonly modelName: infer N extends string } ? N : never;
  export type OwnForeignKey<FK, T> = [Column.KindOf<NonNullable<FK>>] extends [never]
    ? { "foreignKey must read one of this model's columns, () => this.someId": FK }
    : [Column.TagOf<NonNullable<FK>>] extends [never]
      ? unknown
      : [Extract<Column.TagOf<NonNullable<FK>>, `${ModelName<T>}.id`>] extends [never]
        ? {
            "the picked column carries another model's identity tag": {
              tag: Column.TagOf<NonNullable<FK>>;
              target: ModelName<T>;
            };
          }
        : unknown;

  /** The has-side options: the foreign key picked over the TARGET's
   * columns (`{ foreignKey: (c) => c.userId }`). Defaults: the inverse
   * belongsTo's key when declared, else `<ownerModel>_id`, which must be a
   * declared column of the target. */
  export type HasOptions<T extends Class> = {
    readonly foreignKey?: (target: ColumnNames<InstanceType<T>>) => ColumnTag<PropertyKey>;
  };
```

Add `import type Column from "./Column.js";`. In `HasMany`, `HasOne`, `BelongsTo` change `readonly foreignKey: string | undefined;` to `readonly foreignKey: ((refs: unknown) => unknown) | undefined;` (a picker; the has side receives the keys-echo proxy, the own side ignores its argument and reads `this`). Replace `Options &` in the `hasMany`/`hasOne` overloads and implementations with `HasOptions<T> &` (implementation signatures: `HasOptions<Class> &`). Replace the plain `belongsTo` overload and implementation with:

```ts
  export function belongsTo<T extends Class, Inv extends PropertyKey = never, FK = never>(
    target: T,
    options?: {
      /** The own column holding the key: `{ foreignKey: () => this.userId }`.
       * Default `<member>Id`, which must be a declared column. */
      readonly foreignKey?: () => FK & OwnForeignKey<FK, T>;
      readonly inverse?: (
        other: InverseNames<InstanceType<T>, "hasMany" | "hasOne">,
      ) => InverseTag<Inv>;
    },
  ): BelongsTo<T, Inv>;
```

(The polymorphic array overload stays until Task 4; its implementation's `foreignKey` field keeps its string for now, cast: `foreignKey: options?.foreignKey as never`.) The plain branch returns `foreignKey: options?.foreignKey as ((refs: unknown) => unknown) | undefined`.

- [ ] **Step 5: The echo instance and the resolvers in Reflect.ts**

In `Reflect_`, above `of`:

```ts
  // Reflection builds one throwaway instance to read its association
  // members. While it is being built, `Base`'s constructor (Define.ts)
  // gives the instance column properties that echo their own names, so an
  // own-model picker (`foreignKey: () => this.userId`) captured by a field
  // initializer reads a key, not a value, when reflection calls it.
  let echoDepth = 0;
  export const echoing = (): boolean => echoDepth > 0;
  /** The has-side picker's argument: every key echoes itself. */
  export const keyEcho: any = new Proxy({}, { get: (_target, key) => key });
```

In `of`, wrap the construction: `echoDepth += 1; try { instance = new cls(); } catch (error) { ... } finally { echoDepth -= 1; }`.

Replace the `// --- foreign keys ---` section's `belongsToForeignKey` with:

```ts
  /** A picked foreign key: the picker runs against the keys-echo proxy (a
   * has-side picker reads its argument, an own-side picker reads the
   * reflection instance it captured as `this`), yields a property name,
   * and the holder must declare it. */
  const pickedForeignKey = (
    holderCls: any,
    key: string,
    owner: string,
    pick: (refs: unknown) => unknown,
  ): string => {
    const picked = pick(keyEcho);
    const columns = of(holderCls).columnNames;
    const column = typeof picked === "string" ? columns.get(picked) : undefined;
    if (column === undefined)
      throw new Error(
        `"${key}" on ${owner}: foreignKey picked ` +
          (typeof picked === "string"
            ? `"${picked}", which is not a declared column of ${of(holderCls).name}.`
            : `something that is not a declared column of ${of(holderCls).name}.`),
      );
    return column;
  };

  const foreignKeys = new WeakMap<Association.Any, string>();

  /** The own-table foreign key of a plain belongsTo: the picked column, else
   * `<member>Id`, which must be a declared column of the holder (the owner
   * model, or a through hop's model). Memoized per descriptor. */
  export const belongsToForeignKey = (
    holderCls: any,
    key: string,
    association: Association.BelongsTo<any>,
  ): string => {
    const cached = foreignKeys.get(association);
    if (cached !== undefined) return cached;
    const holder = of(holderCls);
    const column =
      association.foreignKey !== undefined
        ? pickedForeignKey(holderCls, key, holder.name, association.foreignKey)
        : holder.columnNames.get(`${key}Id`);
    if (column === undefined)
      throw new Error(
        `"${key}" on ${holder.name}: the default foreign key "${key}Id" is not a ` +
          `declared column of ${holder.name}; declare it, or pick the column with ` +
          `foreignKey: () => this.<column>.`,
      );
    foreignKeys.set(association, column);
    return column;
  };
```

In `hasForeignKey`, replace the body's first line and last line:

```ts
    const cached = foreignKeys.get(association);
    if (cached !== undefined) return cached;
    const owner = of(ownerCls);
    const resolved = (column: string): string => {
      foreignKeys.set(association, column);
      return column;
    };
    if (association.foreignKey !== undefined)
      return resolved(pickedForeignKey(targetCls, key, owner.name, association.foreignKey));
    ... (the inverse search unchanged, each `return belongsToForeignKey(targetKey, targetAssoc)` becomes `return resolved(belongsToForeignKey(targetCls, targetKey, targetAssoc))`) ...
    const fallback = `${snakeCase(owner.name)}_id`;
    if (![...of(targetCls).columnNames.values()].includes(fallback))
      throw new Error(
        `"${key}" on ${owner.name}: the default foreign key "${fallback}" is not a ` +
          `declared column of ${of(targetCls).name}; declare it, or pick the column with ` +
          `foreignKey: (${of(targetCls).name.charAt(0).toLowerCase()}) => ${of(targetCls).name.charAt(0).toLowerCase()}.<column>.`,
      );
    return resolved(fallback);
```

Hmm, the message in the test expects `(m) => m.<column>` for `Memo`: the first letter lower-cased is `m`. Keep that spelling. In `asRouting`, `const foreignKey = association.foreignKey ?? ref.idColumn;` becomes `const foreignKey = association.foreignKey !== undefined ? pickedForeignKey(targetCls, key, of(ownerCls).name, association.foreignKey) : ref.idColumn;` (add a `key: string` parameter to `asRouting` and pass it at its callers: grep `Reflect_.asRouting(`). In `throughHops`, `belongsToForeignKey(via.in, inMember)` becomes `belongsToForeignKey(cls, via.in, inMember)` and likewise for `out`. In `verifyAssociationTags`, `belongsToForeignKey(key, association)` becomes `belongsToForeignKey(cls, key, association)`.

Callers: `src/model/Record.ts:1361` and `:1862` pass `state.cls`; `src/model/Relation.ts:1562`, `1744`, `3485` pass `model`; `1823` passes `source`. Read each site: the variable holding the owner class is named in its enclosing function.

- [ ] **Step 6: The echo in Define.ts**

In `defineChain`'s `base()`, give `Base` a constructor:

```ts
    class Base {
      constructor() {
        // The reflection instance's column properties echo their names, so
        // an own-model picker (`foreignKey: () => this.userId`) reads a key
        // when reflection calls it (Reflect_.echoing). Records never see
        // this: materialization constructs outside reflection.
        if (Reflect_.echoing())
          for (const prop of Object.keys(columns))
            Object.defineProperty(this, prop, { value: prop, configurable: true, writable: true });
      }
      toJSON(): { [key: string]: unknown } {
        return Serialize.record(this);
      }
    }
```

- [ ] **Step 7: Migrate the string `foreignKey` sites**

- `tests/integration/kysely.test.ts:446`: `{ foreignKey: (n) => n.userId }`; `:953`: `{ foreignKey: (pm) => pm.userId }`; `:2249`: `{ foreignKey: (c) => c.paymentMethodId }`.
- `tests/runtime/sort-key.test.ts:148`: `{ foreignKey: (d) => d.jobId }`.
- `tests/runtime/preloads.test.ts:330`: `{ foreignKey: (b) => b.crateId }`; `:369`: `{ foreignKey: (i) => i.bagId }` (read the target's column names first).
- `tests/runtime/forwarded-scopes.test.ts:94,101,202`: `{ foreignKey: (pm) => pm.userId }`; `:277,609`: `{ foreignKey: (c) => c.paymentMethodId }`.
- `tests/runtime/declaration-order.test.ts:112`: `{ foreignKey: (pm) => pm.userId }`.

If a target lacks the property (the string named a column the model never declared), add the column to the target: that is the declared-column rule at work.

- [ ] **Step 8: Run the two files, then the suite**

Run: `pnpm vitest run tests/runtime/foreign-keys.test.ts tests/types/foreign-keys.test-d.ts`
Expected: PASS.
Run: `pnpm test && pnpm typecheck`
Expected: PASS. A default that some test relied on without declaring the column now refuses by name: declare the column in that test's model (ledger each).

---

### Task 3: `Column.PolymorphicRef` presets, the `columns` spread, and the ref surface

**Files:**
- Modify: `src/model/Column.ts` (new section after the sort keys section; `Info` fields; `info` reads; `KindOf`/`TagOf` unchanged)
- Modify: `src/model/Define.ts` (`OwnSelf`'s literal arm)
- Modify: `src/model/Relation.ts` (`RefOperators` 532-553, `ScalarRef` 664-700, `IsColumnValue`/`Criteria`/`ColumnValues` 169-200, the `whereRefs` column branch 2420-2452, `scalarRef` 2001-2070, the two outer-ref classifiers 2029 and 2372, `criteriaConditions` 2776-2795)
- Test: `tests/runtime/polymorphic-ref-columns.test.ts` (new), `tests/types/polymorphic-ref-columns.test-d.ts` (new)

**Interfaces:**
- Consumes: `Chainable.create`/`wrapFactory` (`src/utils/Chainable.mts`), `kinded`, `Json`, `Self`/`isSelf`, Task 1's `Owned`.
- Produces: `Column.PolymorphicRef.delimited` (chainable, modifier `delimiter(text)`), `Column.PolymorphicRef.json()`, `Column.PolymorphicRef.discriminator(targets)`, `Column.PolymorphicRef.columns` (chainable, modifiers `nullable`, `id(constructor)`), types `Column.PolymorphicRef.Delimited`, `.Json`, `.Discriminator<Names>`, `.Columns<Id, Nullable>`, `.Spread<Name, Targets, Id, Nullable>`, `.TargetNames<Targets>`; `Info.polymorphicRef?: "delimited" | "json"`, `Info.delimiter?: string`, `Info.polymorphicTargets?: () => readonly unknown[]`; annotations `orm/polymorphicRef`, `orm/delimiter`, `orm/polymorphicTargets`; the `orm/polymorphicRef` brand; in Relation.ts the private `polymorphicRefSym` and the isNull-only ref in both positions.

- [ ] **Step 1: Write the failing runtime tests**

Create `tests/runtime/polymorphic-ref-columns.test.ts`:

```ts
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// The polymorphic reference presets (renamable-references.md
// "Column.PolymorphicRef"): single-column refs are text or json columns
// under a reserved brand whose ref surface is isNull/isNotNull only; the
// columns spread emits `${name}Type` (a text-kinded discriminator whose
// targets resolve lazily) and `${name}Id`.

class User extends Model.define("User", "users", { id: Column.Int32 }).base() {}
class Team extends Model.define("Team", "teams", { id: Column.Int32 }).base() {}

describe("Column.PolymorphicRef presets", () => {
  test("delimited is a text column under the brand; the delimiter is a modifier", () => {
    const plain = Column.PolymorphicRef.delimited();
    expect(Column.info(plain)).toMatchObject({ kind: "text", polymorphicRef: "delimited" });
    expect(Column.info(plain).delimiter).toBeUndefined();
    expect(Column.info(plain).tags).toBeUndefined();
    const piped = Column.PolymorphicRef.delimited.delimiter("|")();
    expect(Column.info(piped)).toMatchObject({ kind: "text", polymorphicRef: "delimited", delimiter: "|" });
    expect(Column.info(Column.Nullable(piped))).toMatchObject({ polymorphicRef: "delimited", delimiter: "|" });
    expect(Column.decode(plain, "User:7")).toBe("User:7");
  });

  test("json is a json column under the brand", () => {
    const ref = Column.PolymorphicRef.json();
    expect(Column.info(ref)).toMatchObject({ kind: "json", polymorphicRef: "json" });
    expect(Column.decode(ref, '{"id":7,"type":"User"}')).toEqual({ id: 7, type: "User" });
    expect(Column.encode(ref, { type: "User", id: "a" })).toBe('{"id":"a","type":"User"}');
  });

  test("the columns spread emits a discriminator and an id column", () => {
    const spread = Column.PolymorphicRef.columns("subject", () => [User, Team]);
    expect(Object.keys(spread)).toEqual(["subjectType", "subjectId"]);
    expect(Column.info(spread.subjectType)).toMatchObject({ kind: "text" });
    expect(Column.info(spread.subjectType).polymorphicTargets?.()).toEqual([User, Team]);
    expect(Column.info(spread.subjectId).kind).toBe("int32");
    // the discriminator is not validated at decode: targets resolve lazily
    expect(Column.decode(spread.subjectType, "Ghost")).toBe("Ghost");
    const nullable = Column.PolymorphicRef.columns.nullable("owner", () => [User]);
    expect(Column.decode(nullable.ownerType, null)).toBeNull();
    expect(Column.decode(nullable.ownerId, null)).toBeNull();
    expect(Column.info(nullable.ownerType).polymorphicTargets?.()).toEqual([User]);
    const big = Column.PolymorphicRef.columns.id(Column.Int64.number)("owner", () => [User]);
    expect(Column.info(big.ownerId).kind).toBe("int64");
    const both = Column.PolymorphicRef.columns.nullable.id(Column.Int64.bigint)("owner", () => [User]);
    expect(Column.info(both.ownerId).kind).toBe("int64");
    expect(Column.decode(both.ownerId, null)).toBeNull();
    expect(Column.decode(both.ownerId, "9007199254740993")).toBe(9007199254740993n);
  });

  test("the spread's self token is carried as is", () => {
    const spread = Column.PolymorphicRef.columns("parent", () => [Model.self, User]);
    expect(Column.info(spread.parentType).polymorphicTargets?.()).toEqual([Model.self, User]);
  });
});

class Note extends Model.define("Note", "notes", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.delimited()),
  ownerRef: Column.PolymorphicRef.json(),
  body: Column.String,
}).base() {}

describe("the ref surface of a polymorphic reference column", () => {
  const notes = () =>
    new FakeAdapter(
      {
        notes: [
          { id: 1, subject_ref: "User:1", owner_ref: '{"id":1,"type":"User"}', body: "a" },
          { id: 2, subject_ref: null, owner_ref: '{"id":2,"type":"Team"}', body: "b" },
        ],
      },
      { models: [Note] },
    );

  test("isNull and isNotNull, nothing else, own column and through a path", async () => {
    const a = notes();
    expect((await Note.on(a).where((n) => n.subjectRef.isNull()).all()).map((n) => n.id)).toEqual([2]);
    expect((await Note.on(a).where((n) => n.subjectRef.isNotNull()).all()).map((n) => n.id)).toEqual([1]);
    expect((n: any) => n.subjectRef.eq).toBeDefined();
    expect(() => Note.where((n) => (n.subjectRef as any).eq("User:1"))).toThrow(TypeError);
    expect(() => Note.where((n) => (n.ownerRef as any).at((f: any) => f.id))).toThrow(TypeError);
    expect(() => Note.where((n) => (n.ownerRef as any).contains({}))).toThrow(TypeError);
    expect(() => Note.on(a).order((n) => n.subjectRef as never)).toThrow(/order on model Note picks a column ref/);
    expect(() => Note.on(a).groupBy((n) => n.subjectRef as never)).toThrow(/must pick a column ref/);
    expect(() => Note.on(a).select((n) => ({ r: n.subjectRef as never }))).toThrow(/column ref/);
    expect(() => Note.where({ subjectRef: "User:1" } as never)).toThrow(
      /"subjectRef" on Note is a polymorphic reference column; read or filter it through its association member, or test it with isNull\(\)/,
    );
    expect(() => Note.where((n) => n.id.eq(n.subjectRef as never))).toThrow(
      /a polymorphic reference column is read through its association member/,
    );
  });

  test("the value is visible on the record and serializes as its wire form", async () => {
    const [first, second] = await Note.on(notes()).order((n) => n.id).all();
    expect(first!.subjectRef).toBe("User:1");
    expect(first!.ownerRef).toEqual({ id: 1, type: "User" });
    expect(second!.subjectRef).toBeNull();
    expect(first!.toJSON()).toEqual({ id: 1, subjectRef: "User:1", ownerRef: { id: 1, type: "User" }, body: "a" });
  });
});
```

The `expect((n: any) => n.subjectRef.eq).toBeDefined()` line is noise; delete it. The three `toThrow(TypeError)` pins say `eq`, `at`, and `contains` are not functions on the ref.

- [ ] **Step 2: Write the failing type pins**

Create `tests/types/polymorphic-ref-columns.test-d.ts`:

```ts
import { describe, expectTypeOf, test } from "vitest";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";

class User extends Model.define("User", "users", { id: Column.Int32 }).base() {}
class Team extends Model.define("Team", "teams", { id: Column.Int32 }).base() {}

class Note extends Model.define("Note", "notes", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.delimited()),
  ownerRef: Column.PolymorphicRef.json(),
  ...Column.PolymorphicRef.columns("target", () => [User, Team]),
  ...Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)("parent", () => [Model.self, User]),
}).base() {
  children = Association.hasMany(Note, { foreignKey: (n) => n.parentId });
}

describe("Column.PolymorphicRef types", () => {
  test("the presets brand the value; the spread's discriminator is the targets' name union with Model.self rewritten", async () => {
    const note = (await Note.first())!;
    expectTypeOf(note.subjectRef).toEqualTypeOf<(string & Brand.Brand<"orm/text"> & Brand.Brand<"orm/polymorphicRef">) | null>();
    expectTypeOf<Column.KindOf<typeof note.ownerRef>>().toEqualTypeOf<"json">();
    expectTypeOf<Column.TagOf<typeof note.ownerRef>>().toEqualTypeOf<never>();
    expectTypeOf<Column.Untagged<typeof note.targetType>>().toEqualTypeOf<"User" | "Team">();
    expectTypeOf<Column.KindOf<typeof note.targetType>>().toEqualTypeOf<"text">();
    expectTypeOf<Column.Untagged<typeof note.targetId>>().toEqualTypeOf<number>();
    expectTypeOf<Column.KindOf<typeof note.targetId>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.Untagged<typeof note.parentType>>().toEqualTypeOf<"Note" | "User" | null>();
    expectTypeOf<Column.Untagged<typeof note.parentId>>().toEqualTypeOf<number | null>();
    expectTypeOf<Column.KindOf<typeof note.parentId>>().toEqualTypeOf<"int64">();
    // the spread's keys rename with the name argument
    expectTypeOf<keyof ReturnType<typeof Column.PolymorphicRef.columns<"subject", readonly [typeof User]>>>().toEqualTypeOf<"subjectType" | "subjectId">();
  });

  test("a polymorphic ref offers isNull/isNotNull and nothing else, in every position", () => {
    void Note.where((n) => n.subjectRef.isNull());
    void Note.where((n) => n.subjectRef.isNotNull());
    // @ts-expect-error no equality
    void Note.where((n) => n.subjectRef.eq("User:1"));
    // @ts-expect-error no json predicates on the json preset
    void Note.where((n) => n.ownerRef.contains({}));
    // @ts-expect-error no at
    void Note.where((n) => n.ownerRef.at((f) => f.id));
    // @ts-expect-error no order
    void Note.order((n) => n.subjectRef);
    // @ts-expect-error no grouping
    void Note.groupBy((n) => n.subjectRef);
    // @ts-expect-error no projection
    void Note.select((n) => ({ r: n.subjectRef }));
    // @ts-expect-error no criteria
    void Note.where({ subjectRef: "User:1" });
    // @ts-expect-error no updateAll
    void Note.updateAll({ subjectRef: "User:1" });
    // @ts-expect-error not a comparison value
    void Note.where((n) => n.id.eq(n.subjectRef));
    // the discriminator and id columns are ordinary columns
    void Note.where({ targetType: "User", targetId: 1 });
    void Note.order((n) => n.targetType);
  });

  test("the spread takes classes and Model.self only", () => {
    // @ts-expect-error a string is not a target
    void Column.PolymorphicRef.columns("x", () => ["User"]);
    // @ts-expect-error the targets are a thunk
    void Column.PolymorphicRef.columns("x", [User]);
  });
});
```

- [ ] **Step 3: Run both to verify they fail**

Run: `pnpm vitest run tests/runtime/polymorphic-ref-columns.test.ts tests/types/polymorphic-ref-columns.test-d.ts`
Expected: FAIL with `Column.PolymorphicRef is undefined` / `Property 'PolymorphicRef' does not exist`.

- [ ] **Step 4: The presets in Column.ts**

Add `import Chainable from "../utils/Chainable.mts";` to Column.ts. Insert after the sort-keys section (before `const temporalKinds = {`):

```ts
  // ----------------------- polymorphic reference columns -----------------------
  // A polymorphic belongsTo stores (type, id) in one of three layouts
  // (Query.PolymorphicRef), and the COLUMNS declare which
  // (renamable-references.md "Column.PolymorphicRef"): a single text column
  // ("User:7", the delimited layout), a single json column
  // ({"type":"User","id":7}), or a pair, `${name}Type` plus `${name}Id`,
  // which the `columns` spread emits. The single-column presets carry the
  // reserved `orm/polymorphicRef` brand, which the ref surface reads to
  // offer isNull/isNotNull and nothing else: the association member is the
  // one way to read or filter a reference. The pair's discriminator is a
  // text column whose RECORD TYPE is the literal union of the targets'
  // names, read from a thunk the babel transform splits like an
  // association target (so the names are not available at define time:
  // the stored value is checked against the targets when the association
  // resolves them, never at decode). `Model.self` in the thunk stands for
  // the model being defined; `define` rewrites it in the type, the
  // association substitutes its owner at resolution.
  export namespace PolymorphicRef {
    /** The single text column, `"<type><delimiter><id>"`. */
    export type Delimited = Schema.brand<Schema.brand<typeof Schema.String, "orm/text">, "orm/polymorphicRef">;
    const delimitedFactory =
      ({ delimiter }: { readonly delimiter?: string }) =>
      (): Delimited =>
        String.annotate({
          "orm/polymorphicRef": "delimited",
          ...(delimiter === undefined ? {} : { "orm/delimiter": delimiter }),
        }).pipe(Schema.brand("orm/polymorphicRef")) as unknown as Delimited;
    /** `Column.PolymorphicRef.delimited()`, or
     * `Column.PolymorphicRef.delimited.delimiter("|")()`. Without the
     * modifier the delimiter is the configured default
     * (`Orm.configure({ polymorphic: { delimiter } })`, built-in ":"), read
     * when the association resolves its layout. Nullability is
     * `Column.Nullable(...)` outside, like every column. */
    export const delimited = Chainable.create(Chainable.wrapFactory(delimitedFactory), {
      delimiter: () => (text: string) => ({ delimiter: text }),
    });

    /** The single json column's shape: the type name and the id (a bigint
     * id as its decimal string, json.md). */
    export const JsonShape = Schema.Struct({
      type: Schema.String,
      id: Schema.Union([Schema.Number, Schema.String]),
    });
    export type Json = Schema.brand<JsonColumn<typeof JsonShape>, "orm/polymorphicRef">;
    /** `Column.PolymorphicRef.json()`: `{"type":"User","id":7}`. */
    export const json = (): Json =>
      Column.Json(JsonShape)
        .annotate({ "orm/polymorphicRef": "json" })
        .pipe(Schema.brand("orm/polymorphicRef")) as unknown as Json;

    /** A class list's model-name union; `Model.self` reads as the sentinel
     * that `define` rewrites to the model's own name. */
    export type TargetNames<Targets> = Targets extends readonly (infer C)[]
      ? C extends { readonly modelName: infer N extends string }
        ? N
        : C extends Self
          ? "orm/self"
          : never
      : never;
    /** The discriminator column: text-kinded, typed as the names union. */
    export type Discriminator<Names extends string> = Schema.brand<
      Schema.Literals<readonly Names[]>,
      "orm/text"
    >;
    type Target = { readonly modelName: string } | Self;
    /** `Column.PolymorphicRef.discriminator(() => [User, Team])`: the type
     * column of the columns layout on its own, for a hand-written pair. */
    export const discriminator = <const Targets extends readonly Target[]>(
      targets: () => Targets,
    ): Discriminator<TargetNames<Targets>> =>
      String.annotate({ "orm/polymorphicTargets": targets }) as unknown as Discriminator<
        TargetNames<Targets>
      >;

    type Wrap<S extends Any, Nullable extends boolean> = Nullable extends true ? Schema.NullOr<S> : S;
    /** What the spread emits: `${Name}Type` and `${Name}Id`. */
    export type Spread<Name extends string, Targets, Id extends Any, Nullable extends boolean> = {
      readonly [K in `${Name}Type`]: Wrap<Discriminator<TargetNames<Targets>>, Nullable>;
    } & { readonly [K in `${Name}Id`]: Wrap<Id, Nullable> };
    /** The spread's chainable: the modifiers change the output type, so the
     * type is written by hand (typescript-conventions, Chainable edge case
     * 1): `nullable` wraps both columns, `id(constructor)` picks the id
     * column (default `Column.Int32`). */
    export type Columns<Id extends Any, Nullable extends boolean> = (<
      const Name extends string,
      const Targets extends readonly Target[],
    >(
      name: Name,
      targets: () => Targets,
    ) => Spread<Name, Targets, Id, Nullable>) & {
      readonly nullable: Columns<Id, true>;
      readonly id: <I extends Any>(id: I) => Columns<I, Nullable>;
    };
    const columnsFactory =
      ({ nullable = false, id = Int32 as Any }: { readonly nullable?: boolean; readonly id?: Any }) =>
      (name: string, targets: () => readonly Target[]) => {
        const wrap = (column: Any): Any => (nullable ? Nullable(column) : column);
        return {
          [`${name}Type`]: wrap(discriminator(targets as () => readonly Target[]) as unknown as Any),
          [`${name}Id`]: wrap(id),
        };
      };
    /** `...Column.PolymorphicRef.columns("subject", () => [User, Team])` and
     * its modifier forms, `columns.nullable(...)`, `columns.id(Column.Int64.number)(...)`,
     * `columns.nullable.id(...)(...)`. */
    export const columns: Columns<typeof Int32, false> = Chainable.create(
      Chainable.wrapFactory(columnsFactory),
      {
        nullable: { nullable: true },
        id: () => (id: Any) => ({ id }),
      },
    ) as unknown as Columns<typeof Int32, false>;
  }
```

`Column.Json(JsonShape)` inside the namespace refers to the outer `Json` constructor: write `Json(JsonShape)` (the namespace is inside `Column`). Rename the inner `JsonShape` to `RefShape` to avoid confusion with `src/model/JsonShape.ts`.

Add to `Info`:

```ts
    /** A single-column polymorphic reference preset's layout. */
    readonly polymorphicRef?: "delimited" | "json";
    /** The delimited preset's declared delimiter (`delimited.delimiter(text)`). */
    readonly delimiter?: string;
    /** The discriminator preset's target thunk (`PolymorphicRef.columns`). */
    readonly polymorphicTargets?: () => readonly unknown[];
```

and in `info`'s `out` shape and reads:

```ts
    if (merged["orm/polymorphicRef"] === "delimited" || merged["orm/polymorphicRef"] === "json")
      out.polymorphicRef = merged["orm/polymorphicRef"];
    if (typeof merged["orm/delimiter"] === "string") out.delimiter = merged["orm/delimiter"];
    if (typeof merged["orm/polymorphicTargets"] === "function")
      out.polymorphicTargets = merged["orm/polymorphicTargets"] as () => readonly unknown[];
```

If `pnpm typecheck` reports errors inside `src/utils/*.mts` once Chainable is imported as a value (the directory is excluded from `include` but pulled in by the import), ledger it and fix the cause (missing `@types/node` reference for `NodeJS.Timeout` in `UFunction.mts`, which is present in node_modules); do not reimplement Chainable.

- [ ] **Step 5: The discriminator literal rewrite in Define.ts**

Replace `OwnSelf`'s `: C` arm (the fall-through when the value is not self-tagged) with the literal rewrite:

```ts
type OwnSelf<Name extends string, C> = C extends Schema.Top
  ? [NonNullable<C["Type"]>] extends [Brand.Brand<"orm/self">]
    ? C extends Schema.NullOr<infer I extends Schema.Top>
      ? Schema.NullOr<Schema.brand<I["Rebuild"], `${Name}.id`>>
      : Schema.brand<C["Rebuild"], `${Name}.id`>
    : OwnSelfLiteral<Name, C>
  : C;

// A discriminator whose target thunk named Model.self carries the literal
// sentinel "orm/self" in its union; the mapped type rewrites it to Name,
// rebuilding the preset (through Nullable) with the sentinel replaced.
type Names<S extends Schema.Top> = Column.Untagged<NonNullable<S["Type"]>> & string;
type SelfName<Name extends string, N> = N extends "orm/self" ? Name : N;
type OwnSelfLiteral<Name extends string, C extends Schema.Top> = C extends Schema.NullOr<
  infer I extends Schema.Top
>
  ? [Extract<Names<I>, "orm/self">] extends [never]
    ? C
    : Schema.NullOr<Column.PolymorphicRef.Discriminator<SelfName<Name, Names<I>>>>
  : [Extract<Names<C>, "orm/self">] extends [never]
    ? C
    : Column.PolymorphicRef.Discriminator<SelfName<Name, Names<C>>>;
```

- [ ] **Step 6: The ref surface in Relation.ts**

Types. After `jsonGateSym` declare:

```ts
// Present on a ref over a polymorphic reference column (the
// `orm/polymorphicRef` brand): the column is read through its association
// member, so the ref offers the null tests and nothing else, and the
// classifiers refuse it as a comparison value.
declare const polymorphicRefSym: unique symbol;
type IsPolymorphicRef<V> = [NonNullable<V>] extends [Brand.Brand<"orm/polymorphicRef">] ? true : false;
```

Wrap `RefOperators`:

```ts
type RefOperators<V, Opaque extends boolean = false, Kind = Column.KindOf<V>> = IsPolymorphicRef<V> extends true
  ? { readonly [polymorphicRefSym]: true; readonly [unorderableSym]: true } &
      (null extends V ? { isNull(): Where<Opaque>; isNotNull(): Where<Opaque> } : {})
  : (the existing body);
```

Wrap `ScalarRef<T>`'s operator part the same way (the arm after `[refKind]?: ...`): `IsPolymorphicRef<T> extends true ? { readonly [polymorphicRefSym]: true; readonly [unorderableSym]: true } & (null extends T ? { isNull(): WhereExpr; isNotNull(): WhereExpr } : {}) : (existing)`. `ColumnValues` and `Criteria` exclude the key: change their key filters to `IsColumnValue<Inst[K]> extends true ? (IsPolymorphicRef<Inst[K]> extends true ? never : K) : never`. `DeclaredColumns` and `WhereRefs` keep the key (the schema seam sees it; the ref exists with isNull).

Runtime. In `whereRefs`'s column branch (after `const schema = ...`), before `declaredOrder`:

```ts
        if (schema !== undefined && Column.info(schema).polymorphicRef !== undefined)
          return polymorphicRefRef(prop, schema, { column }, token);
```

with, beside `jsonPredicatesFor`:

```ts
/** The ref over a polymorphic reference column (Column.PolymorphicRef):
 * the null tests only, no column symbol, so every pick floor refuses it
 * with its own message and the association member stays the one way to
 * read or filter the reference. */
const polymorphicRefRef = (prop: string, schema: Column.Any, operand: Query.StatementOperand, token?: symbol) => ({
  [propSym]: prop,
  ...(token === undefined ? {} : { [scopeSym]: token }),
  [refSchemaSym]: schema,
  [refKindSym]: Column.info(schema).kind,
  [polymorphicRefSym]: true,
  isNull: (): Query.Condition => ({ operand, op: "isNull", value: null }),
  isNotNull: (): Query.Condition => ({ not: { operand, op: "isNull", value: null } }),
});
```

(`polymorphicRefSym` needs a runtime symbol too: `const polymorphicRefSym = Symbol("orm.ref.polymorphicRef");` replaces the `declare const` for the value side; keep the type-level `unique symbol` by declaring the const with `as const`-style: `const polymorphicRefSym: unique symbol = Symbol(...)`.) In `scalarRef`, after `schema` is computed: `if (schema !== undefined && Column.info(schema).polymorphicRef !== undefined) return polymorphicRefRef(selectColumn ?? "", schema, { scalar: node });`. In both outer-ref classifiers (`classifyOuter` in `scalarRef` and `outerRef` in `whereRefs`), before the `columnSym in value` check:

```ts
    if (polymorphicRefSym in value)
      throw new Error(
        `a polymorphic reference column is read through its association member, not compared; ` +
          `test it with isNull()/isNotNull().`,
      );
```

In `criteriaConditions`, inside the map before the null check:

```ts
      if (schema !== undefined && Column.info(schema).polymorphicRef !== undefined)
        throw new Error(
          `"${prop}" on ${Reflect_.of(model).name} is a polymorphic reference column; read or ` +
            `filter it through its association member, or test it with isNull().`,
        );
```

- [ ] **Step 7: Run both files, then the suite**

Run: `pnpm vitest run tests/runtime/polymorphic-ref-columns.test.ts tests/types/polymorphic-ref-columns.test-d.ts`
Expected: PASS.
Run: `pnpm test && pnpm typecheck`
Expected: PASS (nothing yet uses the presets through an association).

---

### Task 4: `Association.belongsTo.polymorphic`, convention binding, the refusals, and discriminator validation

**Files:**
- Modify: `src/model/Association.ts` (`PolymorphicOptions` deleted, `PolymorphicBelongsTo` reshaped, `belongsTo.polymorphic`, the array overload removed, `resolveDeclaredTargets`)
- Modify: `src/model/Reflect.ts` (`polymorphicRef(ownerCls, key, association)`, `polymorphicTargets`, `columnsByName` simplification, `asRouting`)
- Modify: `src/Orm.ts:118-126` (`polymorphic: { delimiter }` only)
- Modify: `src/model/Record.ts:1814-1835`, `src/model/Relation.ts:3294-3325` (call the Reflect resolvers)
- Modify: `tests/helpers/models.ts` (Note), `tests/runtime/polymorphic.test.ts:44-56,70-85`, `tests/runtime/polymorphic-layouts.test.ts` (whole file), `tests/runtime/exists.test.ts:210-230`, `tests/integration/kysely.test.ts:505-625`, `tests/types/polymorphic.test-d.ts:113-123`, `tests/types/inverse.test-d.ts:51`, `tests/rename/fixtures/Book.ts:19`
- Test: the modified files above; new pins in `tests/runtime/polymorphic-layouts.test.ts` and `tests/types/polymorphic.test-d.ts`

**Interfaces:**
- Consumes: Task 3's presets and `Info` fields, `Self`/`isSelf`, Task 2's `pickedForeignKey` shape (a private helper; this task adds `pickedProp`).
- Produces: `Association.belongsTo.polymorphic(targets, options?)` with `PolymorphicBelongsTo<Ts> = { [brand]; kind; targets; columns: { type; id } | undefined; ref: picker | undefined }`; `Association.DiscriminatorFor<T, Ts>`, `Association.IdColumn<I>`, `Association.PolymorphicRefColumn<R>`; `Association.resolveDeclaredTargets(thunk, owner): Promise<readonly Class[]>`; `Reflect_.polymorphicRef(ownerCls, key, association): Query.PolymorphicRef` (memoized); `Reflect_.polymorphicTargets(ownerCls, key, association): Promise<readonly Class[]>` (resolves and validates); `Orm.Configuration.polymorphic = { readonly delimiter?: string }`.

- [ ] **Step 1: Rewrite the fixtures and the failing tests**

`tests/helpers/models.ts` `Note`:

```ts
export class Note extends Model.define("Note", "notes", {
  id: Column.Int32,
  ...Column.PolymorphicRef.columns.nullable("subject", () => [User, PaymentMethod]),
  body: Column.String,
})
  .scope({
    short: (q) => q.where((n) => n.body.like("s%")),
  })
  .base() {
  subject = Association.belongsTo.polymorphic([User, PaymentMethod]);
}
```

`tests/runtime/polymorphic.test.ts:44-56` (`Untyped`): keep `thingType: Column.String, thingId: Column.Int32`, change the member to `Association.belongsTo.polymorphic([User, PaymentMethod])`; the test still expects `/Unknown polymorphic type "Ghost" for "thing" on Untyped/`. Lines 70-85 (the include node pin) are unchanged in content.

`tests/runtime/polymorphic-layouts.test.ts`: rewrite the models at the top:

```ts
class Sticker extends Model.define("Sticker", "stickers", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.delimited()),
  label: Column.String,
})
  .scope({ starred: (q) => q.where((s) => s.label.like("%*%")) })
  .base() {
  subject = Association.belongsTo.polymorphic([Owner, Widget]);
}

class Badge extends Model.define("Badge", "badges", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.json()),
  label: Column.String,
}).base() {
  subject = Association.belongsTo.polymorphic([Owner, Widget]);
}

class BigBadge extends Model.define("BigBadge", "big_badges", {
  id: Column.Int32,
  subjectRef: Column.Nullable(Column.PolymorphicRef.json()),
  label: Column.String,
}).base() {
  subject = Association.belongsTo.polymorphic([Ledger, Owner]);
}
```

Delete the two tests "the implicit ref column is a json column, computed once per layout" and "reading the column map resolves the global layout once per read"; replace with:

```ts
    test("the declared json preset is the json column the matcher parses", () => {
      expect(Column.info(Reflect_.of(Badge).columnsByName["subject_ref"]!).kind).toBe("json");
    });
```

Replace the `describe("global configuration", ...)` block with:

```ts
  describe("declaring the layout by column", () => {
    afterEach(() => {
      Orm.configure({ polymorphic: undefined });
    });

    test("the delimited preset reads the configured delimiter when it declares none", async () => {
      class Tag extends Model.define("Tag", "tags", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.PolymorphicRef.delimited()),
        label: Column.String,
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner, Widget]);
      }
      Orm.configure({ polymorphic: { delimiter: "/" } });
      const local = new FakeAdapter({ ...seed(), tags: [{ id: 1, subject_ref: "Owner/2", label: "t" }] });
      const subject = await (await Tag.on(local).find(1))!.subject;
      if (!Model.is(subject, Owner)) throw new Error("expected an Owner");
      expect(subject.id).toBe(2);
    });

    test("a declared delimiter beats the configured one", async () => {
      class Pin extends Model.define("Pin", "pins", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.PolymorphicRef.delimited.delimiter("|")()),
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner, Widget]);
      }
      Orm.configure({ polymorphic: { delimiter: "/" } });
      const local = new FakeAdapter({ ...seed(), pins: [{ id: 1, subject_ref: "Owner|2" }] });
      expect((await (await Pin.on(local).find(1))!.subject)!.id).toBe(2);
      expect(Reflect_.polymorphicRef(Pin, "subject", Reflect_.of(Pin).associations.get("subject") as never)).toEqual({
        layout: "delimited",
        column: "subject_ref",
        delimiter: "|",
      });
    });

    test("the columns convention binds <member>Type and <member>Id", async () => {
      class Flag extends Model.define("Flag", "flags", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns.nullable("subject", () => [Owner, Widget]),
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner, Widget]);
      }
      const local = new FakeAdapter({ ...seed(), flags: [{ id: 1, subject_type: "Owner", subject_id: 2 }] });
      expect((await (await Flag.on(local).find(1))!.subject)!.id).toBe(2);
    });

    test("pickers bind columns under any name", async () => {
      class Pair extends Model.define("Pair", "pairs", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns("holder", () => [Owner, Widget]),
        thing: Column.Nullable(Column.PolymorphicRef.delimited()),
      }).base() {
        byPair = Association.belongsTo.polymorphic([Owner, Widget], {
          type: () => this.holderType,
          id: () => this.holderId,
        });
        byRef = Association.belongsTo.polymorphic([Owner, Widget], { ref: () => this.thing });
      }
      const local = new FakeAdapter({
        ...seed(),
        pairs: [{ id: 1, holder_type: "Widget", holder_id: "w-1", thing: "Owner:1" }],
      });
      const pair = (await Pair.on(local).find(1))!;
      expect((await pair.byPair)!.id).toBe("w-1");
      expect((await pair.byRef)!.id).toBe(1);
      const meta = Reflect_.of(Pair);
      expect(Reflect_.polymorphicRef(Pair, "byPair", meta.associations.get("byPair") as never)).toEqual({
        layout: "columns",
        typeColumn: "holder_type",
        idColumn: "holder_id",
      });
      expect(Reflect_.polymorphicRef(Pair, "byRef", meta.associations.get("byRef") as never)).toEqual({
        layout: "delimited",
        column: "thing",
        delimiter: ":",
      });
    });

    test("both conventions declared, or neither, refuse by name", () => {
      class Both extends Model.define("Both", "boths", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns("subject", () => [Owner]),
        subjectRef: Column.PolymorphicRef.delimited(),
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner]);
      }
      expect(() => Reflect_.polymorphicRef(Both, "subject", Reflect_.of(Both).associations.get("subject") as never)).toThrow(
        /"subject" on Both declares both subjectType\/subjectId and subjectRef; pick the columns with \{ type, id \} or \{ ref \}/,
      );
      class Neither extends Model.define("Neither", "neithers", {
        id: Column.Int32,
        subjectType: Column.String,
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner]);
      }
      expect(() => Reflect_.polymorphicRef(Neither, "subject", Reflect_.of(Neither).associations.get("subject") as never)).toThrow(
        /"subject" on Neither: no reference columns found by convention \(subjectType and subjectId, or subjectRef\); declare them, or pick columns with \{ type, id \} or \{ ref \}/,
      );
      class Plain extends Model.define("Plain", "plains", {
        id: Column.Int32,
        subjectRef: Column.Nullable(Column.String),
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner]);
      }
      expect(() => Reflect_.polymorphicRef(Plain, "subject", Reflect_.of(Plain).associations.get("subject") as never)).toThrow(
        /"subject" on Plain: "subjectRef" is not a Column\.PolymorphicRef preset/,
      );
    });

    test("the discriminator's targets must agree with the association's, Model.self included", async () => {
      class Agree extends Model.define("Agree", "agrees", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns.nullable("parent", () => [Model.self, Owner]),
      }).base() {
        parent = Association.belongsTo.polymorphic([Agree, Owner]);
      }
      const local = new FakeAdapter({
        ...seed(),
        agrees: [
          { id: 1, parent_type: null, parent_id: null },
          { id: 2, parent_type: "Agree", parent_id: 1 },
        ],
      });
      const child = (await Agree.on(local).find(2))!;
      expect((await child.parent)!.id).toBe(1);
      class Disagree extends Model.define("Disagree", "disagrees", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns("subject", () => [Owner, Widget]),
      }).base() {
        subject = Association.belongsTo.polymorphic([Owner]);
      }
      const other = new FakeAdapter({ ...seed(), disagrees: [{ id: 1, subject_type: "Owner", subject_id: 1 }] });
      await expect((await Disagree.on(other).find(1))!.subject).rejects.toThrow(
        /"subject" on Disagree: the discriminator column "subjectType" names \[Owner, Widget\] but the association targets \[Owner\]/,
      );
      await expect(Disagree.on(other).includes({ subject: {} }).find(1)).rejects.toThrow(/the discriminator column "subjectType" names/);
    });
  });
```

`tests/runtime/exists.test.ts:210-230`: `Stamp` gets `subjectRef: Column.Nullable(Column.PolymorphicRef.delimited())` (already has `Column.Nullable(Column.String)`; replace) and `subject = Association.belongsTo.polymorphic([Photo])`.

`tests/integration/kysely.test.ts:505-625`: `PolySticker` adds `subjectRef: Column.Nullable(Column.PolymorphicRef.delimited())` and `subject = Association.belongsTo.polymorphic([PolyOwner])`; `PolyBadge` adds `subjectRef: Column.Nullable(Column.PolymorphicRef.json())` and the same member; `BigBadge` likewise with `.json()` and `[BigOwner]`. The tables already have the `subject_ref` columns.

`tests/types/polymorphic.test-d.ts:113-123`: replace the "layout options" test with:

```ts
  test("belongsTo.polymorphic takes classes; the plain door refuses a list; pickers are typed", () => {
    class Owner extends Model.define("Owner", "owners", { id: Column.Int32 }).base() {}
    class Widget extends Model.define("Widget", "widgets", { id: Column.String }).base() {}
    class Tag extends Model.define("Tag", "tags", {
      id: Column.Int32,
      ...Column.PolymorphicRef.columns("subject", () => [Owner, Widget]),
      kind: Column.Literal("Owner", "Widget"),
      wrongKind: Column.Literal("Owner"),
      ref: Column.Nullable(Column.PolymorphicRef.delimited()),
      plain: Column.String,
      label: Column.String,
    }).base() {
      subject = Association.belongsTo.polymorphic([Owner, Widget]);
      byPair = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.subjectType, id: () => this.subjectId });
      byLiteral = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.kind, id: () => this.subjectId });
      byRef = Association.belongsTo.polymorphic([Owner, Widget], { ref: () => this.ref });
      // @ts-expect-error the literal union must equal the targets' names
      bad1 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.wrongKind, id: () => this.subjectId });
      // @ts-expect-error a plain string column is not a discriminator
      bad2 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.plain, id: () => this.subjectId });
      // @ts-expect-error the ref must carry the preset brand
      bad3 = Association.belongsTo.polymorphic([Owner, Widget], { ref: () => this.plain });
      // @ts-expect-error the id must be an id-kinded column
      bad4 = Association.belongsTo.polymorphic([Owner, Widget], { type: () => this.kind, id: () => this.label as unknown as boolean });
      // @ts-expect-error the layout options are gone
      bad5 = Association.belongsTo.polymorphic([Owner, Widget], { layout: "json" });
      // @ts-expect-error a class list in the plain door points at .polymorphic
      bad6 = Association.belongsTo([Owner, Widget]);
    }
    void Tag;
  });
```

`tests/types/inverse.test-d.ts:51`: `bad3 = Association.belongsTo.polymorphic([() => A]);` keeps its `@ts-expect-error`.

`tests/rename/fixtures/Book.ts`: add `...Column.PolymorphicRef.columns("owner", () => [Author]),` to the columns and change line 19 to `owner = Association.belongsTo.polymorphic([Author]);`.

- [ ] **Step 2: Run the touched files to verify they fail**

Run: `pnpm vitest run tests/runtime/polymorphic-layouts.test.ts tests/runtime/polymorphic.test.ts tests/types/polymorphic.test-d.ts`
Expected: FAIL with `belongsTo.polymorphic is not a function`.

- [ ] **Step 3: Association.ts**

Delete `PolymorphicOptions`. Replace `PolymorphicBelongsTo` with:

```ts
  /** `Association.belongsTo.polymorphic([Post, Photo])`: the member's row
   * names its class and id, in a layout the COLUMNS declare
   * (Column.PolymorphicRef): the `subjectType`/`subjectId` pair or the
   * single `subjectRef` by convention, or the columns the pickers name.
   * Targets are enumerated classes (the type needs the union; the babel
   * transform splits each), never an open set. No inverse option: the has
   * side points here with `as`, so nothing ever needs to resolve backwards. */
  export type PolymorphicBelongsTo<Ts extends readonly Class[]> = {
    readonly [brand]: true;
    readonly kind: "polymorphicBelongsTo";
    readonly targets: { readonly [K in keyof Ts]: () => Ts[K] };
    /** The columns-layout pickers (`{ type, id }`), when declared. */
    readonly columns: { readonly type: () => unknown; readonly id: () => unknown } | undefined;
    /** The single-column picker (`{ ref }`), when declared. */
    readonly ref: (() => unknown) | undefined;
  };
```

Remove the array overload of `belongsTo` and its implementation branch; the implementation signature becomes `belongsTo(target: Class, options?: { foreignKey?: ...; inverse?: ... })`. Add, after the `belongsTo` function:

```ts
  // The polymorphic door's option checks, on the picked VALUE types (the
  // own model is `this`, as for foreignKey): the type column's literal
  // union must equal the targets' names, the id column must be id-kinded,
  // the ref column must carry the preset brand.
  type TargetNames<Ts extends readonly Class[]> = ModelName<Ts[number]>;
  export type DiscriminatorFor<T, Ts extends readonly Class[]> = [Column.Untagged<NonNullable<T>>] extends [
    TargetNames<Ts>,
  ]
    ? [TargetNames<Ts>] extends [Column.Untagged<NonNullable<T>>]
      ? unknown
      : { "the type column's literals must equal the targets' names": { column: Column.Untagged<NonNullable<T>>; targets: TargetNames<Ts> } }
    : { "the type column's literals must equal the targets' names": { column: Column.Untagged<NonNullable<T>>; targets: TargetNames<Ts> } };
  export type IdColumn<I> = [Column.KindOf<NonNullable<I>>] extends [never]
    ? { "id must read an id-kinded column": I }
    : Column.Untagged<NonNullable<I>> extends number | bigint | string
      ? unknown
      : { "id must read an id-kinded column": I };
  export type PolymorphicRefColumn<R> = [NonNullable<R>] extends [Brand.Brand<"orm/polymorphicRef">]
    ? unknown
    : { "ref must read a Column.PolymorphicRef column": R };

  export namespace belongsTo {
    export function polymorphic<const Ts extends readonly Class[]>(targets: Ts): PolymorphicBelongsTo<[...Ts]>;
    export function polymorphic<const Ts extends readonly Class[], T, I>(
      targets: Ts,
      options: {
        readonly type: () => T & DiscriminatorFor<T, Ts>;
        readonly id: () => I & IdColumn<I>;
      },
    ): PolymorphicBelongsTo<[...Ts]>;
    export function polymorphic<const Ts extends readonly Class[], R>(
      targets: Ts,
      options: { readonly ref: () => R & PolymorphicRefColumn<R> },
    ): PolymorphicBelongsTo<[...Ts]>;
    export function polymorphic(
      targets: readonly Class[],
      options?: { type?: () => unknown; id?: () => unknown; ref?: () => unknown },
    ): any {
      if (!Array.isArray(targets))
        throw new Error("Association.belongsTo.polymorphic takes an array of target classes.");
      return {
        [brand]: true,
        kind: "polymorphicBelongsTo",
        targets: targets.map(normalizeTarget),
        columns:
          options?.type !== undefined || options?.id !== undefined
            ? { type: options.type!, id: options.id! }
            : undefined,
        ref: options?.ref,
      };
    }
  }
```

`import type * as Brand from "effect/Brand";` at the top. Add beside `resolvePolymorphicTargets`:

```ts
  /** A discriminator's declared targets (`Column.PolymorphicRef.columns`'s
   * thunk) resolved against the owner: `Model.self` is the owner class, a
   * class is itself, a dynamic import (the babel emission) settles. */
  export const resolveDeclaredTargets = (
    declared: () => readonly unknown[],
    owner: Class,
  ): Promise<readonly Class[]> =>
    Promise.all(
      declared().map((value) =>
        isSelf(value) ? Promise.resolve(owner) : Promise.resolve(value as Class | Promise<Class>),
      ),
    );
```

with `import { isSelf } from "./Self.js";`.

- [ ] **Step 4: Reflect.ts**

Delete the `memo`/`columnsByName` closure and `implicitJsonColumn` in `of`; `columnsByName: declaredByName` directly. Replace `polymorphicRef`:

```ts
  /** A picked own column (the polymorphic pickers read `this`, as foreignKey
   * does): the property name, which must be declared. */
  const pickedProp = (ownerCls: any, key: string, label: string, pick: () => unknown): string => {
    const picked = (pick as (refs: unknown) => unknown)(keyEcho);
    if (typeof picked !== "string" || !of(ownerCls).columnNames.has(picked))
      throw new Error(
        `"${key}" on ${of(ownerCls).name}: ${label} picked ` +
          (typeof picked === "string" ? `"${picked}", which is not a declared column.` : `something that is not a declared column.`),
      );
    return picked;
  };

  const polymorphicRefs = new WeakMap<Association.PolymorphicBelongsTo<any>, Query.PolymorphicRef>();

  /** Resolves a polymorphic member's storage layout from the OWNER's
   * declared columns (renamable-references.md): the pickers when given,
   * else the convention `<member>Type` + `<member>Id` or `<member>Ref`
   * among the declared properties; both found, or neither, is refused by
   * name. A single column's kind says delimited (text) or json; the
   * delimiter is the column's own, else the configured default, else ":",
   * read when the ref is first resolved. Memoized per descriptor. */
  export const polymorphicRef = (
    ownerCls: any,
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
  ): Query.PolymorphicRef => {
    const cached = polymorphicRefs.get(association);
    if (cached !== undefined) return cached;
    const meta = of(ownerCls);
    const column = (prop: string) => meta.columnNames.get(prop)!;
    const single = (prop: string): Query.PolymorphicRef => {
      const info = Column.info(meta.columns[prop]!);
      if (info.polymorphicRef === undefined)
        throw new Error(
          `"${key}" on ${meta.name}: "${prop}" is not a Column.PolymorphicRef preset ` +
            `(Column.PolymorphicRef.delimited() or .json()); a reference column declares its layout.`,
        );
      return info.polymorphicRef === "json"
        ? { layout: "json", column: column(prop) }
        : {
            layout: "delimited",
            column: column(prop),
            delimiter: info.delimiter ?? Orm.config.polymorphic?.delimiter ?? ":",
          };
    };
    const pair = (typeProp: string, idProp: string): Query.PolymorphicRef => ({
      layout: "columns",
      typeColumn: column(typeProp),
      idColumn: column(idProp),
    });
    let ref: Query.PolymorphicRef;
    if (association.columns !== undefined)
      ref = pair(
        pickedProp(ownerCls, key, "type", association.columns.type),
        pickedProp(ownerCls, key, "id", association.columns.id),
      );
    else if (association.ref !== undefined) ref = single(pickedProp(ownerCls, key, "ref", association.ref));
    else {
      const typeProp = `${key}Type`;
      const idProp = `${key}Id`;
      const refProp = `${key}Ref`;
      const hasPair = meta.columnNames.has(typeProp) && meta.columnNames.has(idProp);
      const hasRef = meta.columnNames.has(refProp);
      if (hasPair && hasRef)
        throw new Error(
          `"${key}" on ${meta.name} declares both ${typeProp}/${idProp} and ${refProp}; ` +
            `pick the columns with { type, id } or { ref }.`,
        );
      if (!hasPair && !hasRef)
        throw new Error(
          `"${key}" on ${meta.name}: no reference columns found by convention ` +
            `(${typeProp} and ${idProp}, or ${refProp}); declare them, or pick columns with ` +
            `{ type, id } or { ref }.`,
        );
      ref = hasPair ? pair(typeProp, idProp) : single(refProp);
    }
    polymorphicRefs.set(association, ref);
    return ref;
  };

  const polymorphicTargetLists = new WeakMap<Association.PolymorphicBelongsTo<any>, Promise<readonly Class[]>>();

  /** The member's resolved target classes, checked against the
   * discriminator column's own declared targets when it has them (the
   * `Column.PolymorphicRef.columns` preset): the two name lists must agree,
   * `Model.self` standing for the owner. Validation happens here, at
   * resolution, because a split target's name is unknown at define time. */
  export const polymorphicTargets = (
    ownerCls: any,
    key: string,
    association: Association.PolymorphicBelongsTo<any>,
  ): Promise<readonly Class[]> => {
    const cached = polymorphicTargetLists.get(association);
    if (cached !== undefined) return cached;
    const promise = (async () => {
      const targets = await Association.resolvePolymorphicTargets(association);
      const ref = polymorphicRef(ownerCls, key, association);
      if (ref.layout === "columns") {
        const meta = of(ownerCls);
        const typeProp = [...meta.columnNames].find(([, name]) => name === ref.typeColumn)![0];
        const declared = Column.info(meta.columns[typeProp]!).polymorphicTargets;
        if (declared !== undefined) {
          const names = (await Association.resolveDeclaredTargets(declared, ownerCls)).map((cls) => of(cls).name);
          const targetNames = targets.map((cls) => of(cls).name);
          const same = names.length === targetNames.length && names.every((name) => targetNames.includes(name));
          if (!same)
            throw new Error(
              `"${key}" on ${meta.name}: the discriminator column "${typeProp}" names ` +
                `[${names.join(", ")}] but the association targets [${targetNames.join(", ")}]; ` +
                `the two lists must agree.`,
            );
        }
      }
      return targets;
    })();
    polymorphicTargetLists.set(association, promise);
    promise.catch(() => polymorphicTargetLists.delete(association));
    return promise;
  };
```

`Class` needs `import type Class from "./Class.js";`. In `asRouting`, `polymorphicRef(asName, member)` becomes `polymorphicRef(targetCls, asName, member)`. Delete the stale doc comment above `implicitJson` ("Resolves a polymorphic member's storage layout: per-member options win...").

In `src/model/Record.ts:1814-1835` (`lazyLoad`): `Reflect_.polymorphicRef(state.cls, key, association)` and `const targets = await Reflect_.polymorphicTargets(state.cls, key, association);`. In `src/model/Relation.ts:3310-3317` (`resolveIncludes`): `const targets = await Reflect_.polymorphicTargets(model, key, association);` and `ref: Reflect_.polymorphicRef(model, key, association)` (read the enclosing function to confirm the owner variable's name).

- [ ] **Step 5: Orm.ts**

Replace the `polymorphic?:` field:

```ts
    /** The default delimiter of `Column.PolymorphicRef.delimited()` columns
     * that declare none (built-in ":"). The layout itself is declared by
     * the columns, never configured. */
    polymorphic?: {
      readonly delimiter?: string;
    };
```

- [ ] **Step 6: Run the touched files, then the suite**

Run: `pnpm vitest run tests/runtime/polymorphic-layouts.test.ts tests/runtime/polymorphic.test.ts tests/runtime/exists.test.ts tests/types/polymorphic.test-d.ts tests/types/inverse.test-d.ts tests/rename/rename.test.ts`
Expected: PASS.
Run: `pnpm test && pnpm typecheck`
Expected: PASS, including the PGlite integration suite. The babel transform test for the polymorphic array (`tests/babel/transform.test.ts:160-185`) still passes because it only exercises the transform on source text; Task 5 updates it.

---

### Task 5: The babel transform's new split sites

**Files:**
- Modify: `src/babel.ts` (the `CallExpression` visitor)
- Test: `tests/babel/transform.test.ts`

**Interfaces:**
- Consumes: nothing new from the runtime; the authored forms of Tasks 1, 3, 4.
- Produces: rewrites for `<Orm>.Association.belongsTo.polymorphic([A, B])`, `<Orm>.Column.tag(() => A)`, `<Orm>.Column.PolymorphicRef.columns[.nullable][.id(X)](name, () => [A, Model.self])`, `<Orm>.Column.PolymorphicRef.discriminator(() => [A])`; `Model.self` left alone; hand-written thunks elsewhere untouched.

- [ ] **Step 1: Write the failing transform tests**

In `tests/babel/transform.test.ts`, change the polymorphic test's authored lines to `Association.belongsTo.polymorphic([Post, Photo], { type: () => this.kind, id: () => this.subjectId })` and the pin `expect(out).toContain('typeColumn: "kind"')` to `expect(out).toContain("type: () => this.kind")`, and the mixed form to `Association.belongsTo.polymorphic([Post, Local])`. Then add:

```ts
  test("rewrites the class thunk of Column.tag and drops the import", async () => {
    const out = await transform(`
      import { Model, Column } from "@repo/orm";
      import User from "./User.js";
      class Profile extends Model.define("Profile", "profiles", {
        id: Column.Int32,
        userId: Column.Int32.pipe(Column.tag(() => User)),
        selfId: Column.Int32.pipe(Column.tag(Model.self)),
      }).base() {}
    `);
    expect(out).toContain('Column.tag(() => import("./User.js").then(m => m.default))');
    expect(out).toContain("Column.tag(Model.self)");
    expect(out).not.toContain('import User from "./User.js"');
  });

  test("rewrites every class in a PolymorphicRef.columns thunk, through the modifiers, leaving Model.self", async () => {
    const out = await transform(`
      import { Model, Column, Association } from "@repo/orm";
      import User from "./User.js";
      import { Team } from "./models.js";
      class Note extends Model.define("Note", "notes", {
        id: Column.Int32,
        ...Column.PolymorphicRef.columns("subject", () => [User, Team]),
        ...Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)("parent", () => [Model.self, User]),
        kind: Column.PolymorphicRef.discriminator(() => [Team]),
      }).base() {
        subject = Association.belongsTo.polymorphic([User, Team]);
      }
    `);
    expect(out).toContain(
      'Column.PolymorphicRef.columns("subject", () => [import("./User.js").then(m => m.default), import("./models.js").then(m => m.Team)])',
    );
    expect(out).toContain(
      'Column.PolymorphicRef.columns.nullable.id(Column.Int64.number)("parent", () => [Model.self, import("./User.js").then(m => m.default)])',
    );
    expect(out).toContain('Column.PolymorphicRef.discriminator(() => [import("./models.js").then(m => m.Team)])');
    expect(out).toContain(
      'Association.belongsTo.polymorphic([() => import("./User.js").then(m => m.default), () => import("./models.js").then(m => m.Team)])',
    );
    expect(out).not.toContain('import User from "./User.js"');
    expect(out).not.toContain("import { Team }");
  });

  test("the new sites fire only on the ORM's own Column import", async () => {
    const out = await transform(`
      import { Column } from "some-other-lib";
      import User from "./User.js";
      const c = Column.tag(() => User);
      const d = Column.PolymorphicRef.columns("x", () => [User]);
    `);
    expect(out).toContain("Column.tag(() => User)");
    expect(out).toContain('columns("x", () => [User])');
    expect(out).toContain('import User from "./User.js"');
  });
```

- [ ] **Step 2: Run to verify they fail**

Run: `pnpm vitest run tests/babel/transform.test.ts`
Expected: FAIL (the new sites are untouched; `belongsTo.polymorphic`'s callee is not an identifier receiver).

- [ ] **Step 3: Generalize the visitor**

Replace the `ASSOCIATION_METHODS` constant and the header comment's last paragraph with a description of the four sites, and rewrite the `CallExpression` visitor's prelude:

```ts
      CallExpression(path, state) {
        // The callee as a chain of names from its root identifier, through
        // member accesses and intermediate calls: `Association.hasMany`,
        // `Association.belongsTo.polymorphic`, `Column.tag`,
        // `Column.PolymorphicRef.columns.nullable.id(...)`.
        const chainOf = (node: t.Node): string[] | undefined => {
          if (t.isIdentifier(node)) return [node.name];
          if (t.isCallExpression(node)) return chainOf(node.callee);
          if (t.isMemberExpression(node) && !node.computed && t.isIdentifier(node.property)) {
            const inner = chainOf(node.object);
            return inner === undefined ? undefined : [...inner, node.property.name];
          }
          return undefined;
        };
        const chain = chainOf(path.node.callee);
        if (chain === undefined || chain.length < 2) return;
        // Receiver gate: the chain's root is an import from this ORM; a
        // namespace import contributes one extra step (`Orm.Column.tag`).
        const rootBinding = path.scope.getBinding(chain[0]!)?.path;
        const rootSource = importSourceOf(rootBinding);
        if (rootSource === undefined || !modules.has(rootSource)) return;
        const names = rootBinding!.isImportNamespaceSpecifier() ? chain.slice(2) : chain.slice(1);
        const args = path.get("arguments");
```

Keep `importedTargetOf` and `dynamicImportOf` as they are. Replace `rewriteTarget` and the tail with:

```ts
        // An association target: a class reference replaced by a thunked
        // dynamic import. A polymorphic door passes an ARRAY of targets;
        // each element is its own split point.
        const rewriteTarget = (target: NodePath<any>) => {
          const found = importedTargetOf(target.node as t.Node | null | undefined);
          if (!found) return;
          target.replaceWith(
            t.arrowFunctionExpression([], dynamicImportOf(found.source, found.imported)),
          );
          state.ormRewrote!.add(found.localName);
        };
        // A class reference INSIDE an authored thunk (`Column.tag(() => User)`,
        // `columns(name, () => [Model.self, User])`): the thunk stays, the
        // reference becomes the dynamic import. `Model.self` is not a class
        // import and is left alone, as is anything local.
        const rewriteInsideThunk = (thunk: NodePath<any> | undefined) => {
          if (thunk === undefined || !thunk.isArrowFunctionExpression() || thunk.node.params.length > 0) return;
          const body = thunk.get("body") as NodePath<any>;
          const rewriteReference = (reference: NodePath<any>) => {
            const found = importedTargetOf(reference.node as t.Node | null | undefined);
            if (!found) return;
            reference.replaceWith(dynamicImportOf(found.source, found.imported));
            state.ormRewrote!.add(found.localName);
          };
          if (body.isArrayExpression()) for (const element of body.get("elements")) rewriteReference(element);
          else rewriteReference(body);
        };
        const last = names[names.length - 1]!;
        if (names.length === 1 && ASSOCIATION_METHODS.has(last)) {
          const argument = args[0];
          if (!argument) return;
          if (argument.isArrayExpression())
            for (const element of argument.get("elements")) rewriteTarget(element);
          else rewriteTarget(argument);
        } else if (names.length === 2 && names[0] === "belongsTo" && last === "polymorphic") {
          const argument = args[0];
          if (argument?.isArrayExpression())
            for (const element of argument.get("elements")) rewriteTarget(element);
        } else if (names.length === 1 && last === "tag") rewriteInsideThunk(args[0]);
        else if (names[0] === "PolymorphicRef" && names[1] === "columns" && args.length === 2)
          rewriteInsideThunk(args[1]);
        else if (names.length === 2 && names[0] === "PolymorphicRef" && last === "discriminator")
          rewriteInsideThunk(args[0]);
      },
```

Note the chain for `import { Association } from "@repo/orm"; Association.hasMany(X)` is `["Association", "hasMany"]`, so `names` is `["hasMany"]`; for `import Association from ".../Association.js"` likewise. The `columns` site requires exactly two arguments so the inner `columns.nullable.id(X)` call (one argument) is skipped. The `header comment` of the file gains one paragraph naming the column sites.

- [ ] **Step 4: Run the transform tests, then the suite**

Run: `pnpm vitest run tests/babel/transform.test.ts`
Expected: PASS.
Run: `pnpm test && pnpm typecheck`
Expected: PASS.

---

### Task 6: The keys-only json path proxy, `at(picker)`, and the sort-key pick

**Files:**
- Create: `src/model/JsonPath.ts` (types and the runtime proxy)
- Modify: `src/model/SortKey.ts` (`Refs`, `Pick`; delete `TypedRefs`/`FreeformRefs`/`PathToken`)
- Modify: `src/model/Column.ts` (`sortKeyRefs`/`isSortKeyPath`/`sortKey` runtime in the sort keys section)
- Modify: `src/model/Relation.ts` (`TypedAt`/`FreeformAt` 462-499, `jsonPredicatesFor` 2728-2760)
- Modify: every `.at("` and `stored.at(` site: `tests/runtime/json.test.ts`, `tests/types/json.test-d.ts`, `tests/runtime/sort-key.test.ts`, `tests/types/sort-key.test-d.ts`, `tests/runtime/custom-columns.test.ts:288`, `tests/types/custom-columns.test-d.ts:210,216`, `tests/runtime/composite.test.ts:95`, `tests/types/composite.test-d.ts:27`, `tests/integration/kysely.test.ts:2389,2398,2428,2665-2741`
- Test: the files above, with new pins in `tests/runtime/json.test.ts` and `tests/types/json.test-d.ts`

**Interfaces:**
- Consumes: `JsonShape.Keys/NodeAt/Leaf/IsFreeform/IsCodec`, `Column.jsonFieldAt`, `Column.jsonPathOutput`, `Derived.arrayStep`.
- Produces: `JsonPath.Token<N>` (`{ [pathNode]: N; [pathLeaf]: JsonShape.Leaf<N> }`), `JsonPath.AnyToken`, `JsonPath.LeafToken`, `JsonPath.Root<S>`, `JsonPath.Node<N>`, `JsonPath.Steps`; runtime `JsonPath.root()`, `JsonPath.stepsOf(value)`, `JsonPath.pick(picker, what)` (runs the picker on a fresh root, refuses a non-token or an empty path by name, returns the steps); `SortKey.Refs<S> = JsonPath.Root<S>`, `SortKey.Pick = JsonPath.LeafToken | readonly [JsonPath.LeafToken, ...JsonPath.LeafToken[]]`; `at<N>(pick: (fields: JsonPath.Root<S>) => JsonPath.Token<N> | undefined)` on json refs.

- [ ] **Step 1: Write the failing tests**

In `tests/types/json.test-d.ts` (lines 217-273), rewrite the three `at` tests:

```ts
describe("at: typed paths", () => {
  test("a path yields a derived ref of the field's decoded type, kinded by its encoded JSON primitive", () => {
    void AtDoc.where((d) => {
      expectTypeOf(d.data.at((f) => f.weight)).toEqualTypeOf<DerivedRef<number, "column", false, "float64">>();
      expectTypeOf(d.data.at((f) => f.tags[0])).toEqualTypeOf<DerivedRef<string, "column", false, "text">>();
      expectTypeOf(d.data.at((f) => f.meta.level)).toEqualTypeOf<DerivedRef<"low" | "high", "column", false, "text">>();
      expectTypeOf(d.data.at((f) => f.flag)).toEqualTypeOf<DerivedRef<boolean, "column", false, "boolean">>();
      expectTypeOf(d.data.at((f) => f.meta.flags[2]!.on)).toEqualTypeOf<DerivedRef<boolean, "column", false, "boolean">>();
      expectTypeOf(d.data.at((f) => f.meta.at)).toEqualTypeOf<DerivedRef<Temporal.Instant, "column", false, "text">>();
      expectTypeOf(d.data.at((f) => f.meta.pair)).toEqualTypeOf<DerivedRef<{ readonly a: string; readonly b: string }, "column", false, "text">>();
      expectTypeOf(d.scores.at((f) => f.anything)).toEqualTypeOf<DerivedRef<number, "column", false, "float64">>();
      expectTypeOf(d.blob.at((f) => f.k![0]!.deep)).toEqualTypeOf<DerivedRef<string, "column", false, "text">>();
      // a field named like an operator is just a field
      expectTypeOf(d.data.at((f) => f.gt)).toEqualTypeOf<DerivedRef<number, "column", false, "float64">>();
      return d.data.at((f) => f.weight).gt(1);
    });
    void AtDoc.where((d) => d.data.at((f) => f.weight).isNull());
    void AtDoc.where((d) => d.data.at((f) => f.tags[0]).like("a%"));
    void AtDoc.where((d) => d.data.at((f) => f.meta.at).lt(Temporal.Instant.from("2026-01-01T00:00:00Z")));
    void AtDoc.where((d) => d.data.at((f) => f.meta.pair).eq({ a: "x", b: "y" }));
    // @ts-expect-error the codec field takes its decoded type, not its text
    void AtDoc.where((d) => d.data.at((f) => f.meta.at).lt("2026-01-01T00:00:00Z"));
    // @ts-expect-error not a key of the struct
    void AtDoc.where((d) => d.data.at((f) => f.wieght).gt(1));
    // @ts-expect-error a codec leaf has no keys of its own
    void AtDoc.where((d) => d.data.at((f) => f.meta.at.epochNanoseconds).gt(1));
    // @ts-expect-error a string key does not index an array
    void AtDoc.where((d) => d.data.at((f) => f.tags["first"]).eq("a"));
    // @ts-expect-error the field is a number, so the value must be one
    void AtDoc.where((d) => d.data.at((f) => f.weight).gt("2"));
    // @ts-expect-error the string form is gone
    void AtDoc.where((d) => d.data.at("weight").gt(1));
    // @ts-expect-error no operator lives on a proxy node
    void AtDoc.where((d) => d.data.at((f) => f.weight.gt(1)));
  });

  test("a subtree, the root, and a codec from a struct are refused as paths", () => {
    void AtDoc.where((d) => {
      expectTypeOf(d.data.at((f) => f.meta)).toEqualTypeOf<
        Orm.TypeError<"This path yields a json value; extracting a subtree is not supported yet, name a scalar field">
      >();
      expectTypeOf(d.data.at((f) => f.meta.nested)).toEqualTypeOf<
        Orm.TypeError<"This path yields a json value; extracting a subtree is not supported yet, name a scalar field">
      >();
      return d.data.at((f) => f.weight).gt(1);
    });
    // @ts-expect-error the root is not a path
    void AtDoc.where((d) => d.data.at((f) => f).gt(1));
    // @ts-expect-error a json column of scalar shape has no paths
    void Doc.where((d) => d.label.at((f) => f.x).eq("a"));
  });

  test("a derived ref is accepted by order, group, and aggregate picks, refused as a comparison value", () => {
    void AtDoc.order((d) => d.data.at((f) => f.weight), "desc", { nulls: "last" });
    void AtDoc.select((d) => ({ id: d.id })).order((d) => d.data.at((f) => f.weight));
    // @ts-expect-error a derived ref is not a comparison value
    void AtDoc.where((d) => d.id.gt(d.data.at((f) => f.weight)));
    void AtDoc.groupBy((d) => d.data.at((f) => f.weight));
    void AtDoc.min((d) => d.data.at((f) => f.weight));
    void AtDoc.sum((d) => d.data.at((f) => f.weight));
    void AtDoc.select((d) => ({ w: d.data.at((f) => f.weight) }));
    // @ts-expect-error a derived ref has no at of its own this slice
    void AtDoc.where((d) => d.data.at((f) => f.meta).at((f) => f.at));
  });
});
```

Add `gt: Schema.Number` to `AtDoc`'s `data` struct (read the schema at lines 195-215 first) for the operator-named field pin; include it in the runtime fixture rows of `tests/runtime/json.test.ts` as `gt: 0` where the `data` column is seeded (or leave it optional with `Schema.optional(Schema.Number)`).

In `tests/runtime/json.test.ts`, every `d.data.at("a", "b")` becomes `d.data.at((f) => f.a.b)`, `at("tags", 0)` becomes `at((f) => f.tags[0])`, `at("tags", -1)` becomes `at((f) => f.tags[-1])`, `d.blob.at("k")` becomes `d.blob.at((f) => f.k)`, and the refusal test (lines 721-736) becomes:

```ts
  test("refuses a missing path, the root, a non-path, a subtree, and a codec from a struct", () => {
    expect(() => Doc.where((d) => (d.data as any).at((f: any) => f.nope).eq(1))).toThrow(
      /at on "data" of AtDoc: the schema says nothing about path "nope"/,
    );
    expect(() => Doc.where((d) => (d.data as any).at((f: any) => f.meta.at.epochNanoseconds).eq(1))).toThrow(
      /the schema says nothing about path "meta\.at\.epochNanoseconds"/,
    );
    expect(() => Doc.where((d) => (d.data as any).at((f: any) => f).eq(1))).toThrow(
      /at on "data" of AtDoc needs at least one path step/,
    );
    expect(() => Doc.where((d) => (d.data as any).at("weight").eq(1))).toThrow(
      /at on "data" of AtDoc takes a picker over the column's fields \(\(f\) => f\.someField\)/,
    );
    expect(() => Doc.where((d) => (d.data as any).at(() => "weight").eq(1))).toThrow(
      /at on "data" of AtDoc: the picker must return a field of its argument/,
    );
    expect(() => Doc.where((d) => (d.data as any).at((f: any) => f.meta).eq({}))).toThrow(
      /at on "data" of AtDoc: path "meta" yields a json value; extracting a subtree is not supported yet, name a scalar field/,
    );
    expect(() => Doc.where((d) => (d.data as any).at((f: any) => f.meta.nested).eq({ upper: "Q" }))).toThrow(
      /at on "data" of AtDoc: path "meta\.nested" yields a json value/,
    );
  });
```

Sort keys: `tests/runtime/sort-key.test.ts` and `tests/types/sort-key.test-d.ts`: `Column.sortKey((stored) => [stored.at("major"), stored.at("minor"), stored.at("patch")])` becomes `Column.sortKey((f) => [f.major, f.minor, f.patch])`; `stored.at("points")` becomes `(f) => f.points`; `s.at("scores", -1)` becomes `(f) => f.scores[-1]`; `s.at("x")` on freeform becomes `(f) => f.x`; the declaration-refusal test's picks become `(s) => s.meta` (subtree), `(s) => s.nope` (missing), `() => "points"` (non-path, message now `the pick must return a field of its argument (or a tuple of them)`), and `() => null` stays. The type pins: `(stored) => stored.at("meta")` becomes `(f) => f.meta` (`@ts-expect-error` kept: a subtree token is not a leaf token), `stored.at("nope")` becomes `f.nope`, `Column.String.pipe(Column.sortKey((f) => f.x))` keeps its error, `stored.at("tags", 0)` becomes `f.tags[0]` (compiles: `| undefined` is accepted).

The remaining sites: `tests/runtime/custom-columns.test.ts:288` and `tests/types/custom-columns.test-d.ts:210,216` (`p.version.at((f) => f.major)`, and the `tag` pin `p.version.at((f) => f.tag)` keeps its `@ts-expect-error`), `tests/runtime/composite.test.ts:95` and `tests/types/composite.test-d.ts:27` (`d.data.at((f) => f.weight)`), `tests/integration/kysely.test.ts:2389,2398` (sort keys), `2428`, `2665-2741` (`at((f) => f.weight)`, `at((f) => f.tags[-1])`, the `"0" as any` pin becomes `at((f) => (f.tags as any)["0"])`, `d.settings.at((f) => f.at)`, `d.blob.at((f) => f.k)`, `d.blob.at((f) => f.n)`).

- [ ] **Step 2: Run the json files to verify they fail**

Run: `pnpm vitest run tests/runtime/json.test.ts tests/types/json.test-d.ts tests/runtime/sort-key.test.ts tests/types/sort-key.test-d.ts`
Expected: FAIL (`at` expects strings; the sort-key refs offer `at` only).

- [ ] **Step 3: Create `src/model/JsonPath.ts`**

```ts
import type { Schema } from "effect";
import Derived from "../query/Derived.js";
import type JsonShape from "./JsonShape.js";

// The keys-only json path proxy (renamable-references.md "Json paths"): a
// picker receives a Proxy that records each property access as a path
// step and is TYPED by the JsonShape walk, so a struct node exposes its
// keys, an array node a numeric index (negatives included), a freeform
// node an open string index, and a codec leaf nothing. No node carries an
// operator: `at(picker)` turns the recorded path into the ref with the
// leaf's operators, so a field named `gt` or `at` is just a field. The
// IR is unchanged: the steps feed the same `jsonFieldAt` validation and
// the same `orm.json.at` node.
//
// Under `noUncheckedIndexedAccess` an index step (array, record, freeform)
// reads as `Node | undefined`, as any index read does; a one-step pick
// still compiles because `at` and `sortKey` accept the undefined union,
// and a longer chain past an index takes `!` (`f.flags[2]!.on`).
namespace JsonPath {
  type Top = Schema.Top;

  declare const pathNode: unique symbol;
  declare const pathLeaf: unique symbol;

  /** What every node is at the type level: the schema node it stands at
   * and what the walk says it reads as, so `at` infers the node and a
   * sort-key pick can require a leaf. */
  export type Token<N> = {
    readonly [pathNode]: N;
    readonly [pathLeaf]: JsonShape.Leaf<N>;
  };
  export type AnyToken = { readonly [pathNode]: unknown };
  /** A token whose node reads as a JSON scalar: what a sort key orders by. */
  export type LeafToken = { readonly [pathLeaf]: "text" | "float64" | "boolean" } | undefined;

  /** A freeform node (`Schema.Json`): any key, each a freeform node. */
  export interface Freeform<N> extends Token<N> {
    readonly [key: string]: Freeform<N>;
  }
  /** An array or record node: a numeric or string index to its element. */
  export interface Indexed<N, E> extends Token<N> {
    readonly [index: number]: Node<E>;
  }
  export interface Keyed<N, E> extends Token<N> {
    readonly [key: string]: Node<E>;
  }
  /** The node one step offers, by the walk's reading of its schema. */
  export type Node<N> = JsonShape.IsFreeform<N> extends true
    ? Freeform<N>
    : JsonShape.IsCodec<N> extends true
      ? Token<N>
      : [JsonShape.Keys<N>] extends [never]
        ? Token<N>
        : number extends JsonShape.Keys<N>
          ? Indexed<N, JsonShape.NodeAt<N, number>>
          : string extends JsonShape.Keys<N>
            ? Keyed<N, JsonShape.NodeAt<N, string>>
            : Token<N> & { readonly [K in JsonShape.Keys<N>]: Node<JsonShape.NodeAt<N, K>> };

  /** The picker's argument for a column declared with schema `S`: the
   * root's keys, never itself a token (a pick needs at least one step). */
  export type Root<S extends Top> = JsonShape.IsFreeform<S> extends true
    ? { readonly [key: string]: Freeform<S> }
    : number extends JsonShape.Keys<S>
      ? { readonly [index: number]: Node<JsonShape.NodeAt<S, number>> }
      : string extends JsonShape.Keys<S>
        ? { readonly [key: string]: Node<JsonShape.NodeAt<S, string>> }
        : { readonly [K in JsonShape.Keys<S>]: Node<JsonShape.NodeAt<S, K>> };

  export type Steps = readonly (string | number)[];

  const stepsKey = Symbol("orm.jsonPath.steps");

  const node = (steps: Steps): unknown =>
    new Proxy(
      {},
      {
        get: (_target, key) => {
          if (key === stepsKey) return steps;
          if (typeof key === "symbol") return undefined;
          // An integer-looking key is an index step; the walk reads an
          // object's "0" property and an array's element 0 the same way.
          return node([...steps, Derived.arrayStep(key) ?? key]);
        },
      },
    );

  /** A fresh root proxy. */
  export const root = (): any => node([]);

  /** The steps a value records, undefined for anything that is not a node. */
  export const stepsOf = (value: unknown): Steps | undefined => {
    if (value === null || (typeof value !== "object" && typeof value !== "function")) return undefined;
    const steps = (value as { readonly [stepsKey]?: unknown })[stepsKey];
    return Array.isArray(steps) ? (steps as Steps) : undefined;
  };

  /** Runs a picker and returns the path it recorded; a non-function, a
   * non-node result, or the root (no steps) is refused by name. */
  export const pick = (picker: unknown, what: string): Steps => {
    if (typeof picker !== "function")
      throw new Error(`${what} takes a picker over the column's fields ((f) => f.someField).`);
    const steps = stepsOf((picker as (fields: unknown) => unknown)(root()));
    if (steps === undefined) throw new Error(`${what}: the picker must return a field of its argument.`);
    if (steps.length === 0) throw new Error(`${what} needs at least one path step.`);
    return steps;
  };
}

export default JsonPath;
```

`Derived.arrayStep` takes `string | number`; the proxy key is a string here. (A `Schema.Record` whose key is a literal union gives `Keys` a literal union, which falls to the mapped arm; good.)

- [ ] **Step 4: SortKey.ts and the sort-key runtime**

Replace `SortKey.ts`'s body after `Pick` with:

```ts
  export type Pick = JsonPath.LeafToken | readonly [JsonPath.LeafToken, ...JsonPath.LeafToken[]];

  /** The pick's argument for a json base declared with schema `S`: the
   * keys-only proxy; `never` for anything else, so a scalar base fails to
   * compile. */
  export type Refs<S> = S extends Schema.Top ? JsonPath.Root<S> : never;
```

with `import type JsonPath from "./JsonPath.js";` (drop the `JsonShape` and `Orm` imports if unused). In Column.ts replace `sortKeyRefs`/`isSortKeyPath` with a path resolver, and the body of `sortKey`:

```ts
  /** One sort-key path validated against the column's own schema at
   * declaration: the steps the picker recorded, and the leaf's output
   * column. */
  const sortKeyPath = (column: Any, steps: JsonPath.Steps): SortKey.Path => {
    const shown = steps.join(".");
    const field = jsonFieldAt(column, steps);
    if (field === "subtree")
      throw new Error(`Column.sortKey: path "${shown}" yields a json value; a sort key orders by a scalar field.`);
    if (field === undefined) throw new Error(`Column.sortKey: the schema says nothing about path "${shown}".`);
    return { path: steps, output: field === "freeform" ? String : jsonPathOutput(field) };
  };
```

and in `sortKey`:

```ts
      const picked = pick(JsonPath.root()) as unknown;
      const tokens = Array.isArray(picked) ? picked : [picked];
      if (tokens.length === 0) throw new Error(`Column.sortKey: an empty tuple orders by nothing; pick at least one path.`);
      const stored: readonly SortKey.Path[] = tokens.map((token) => {
        const steps = JsonPath.stepsOf(token);
        if (steps === undefined || steps.length === 0)
          throw new Error(`Column.sortKey: the pick must return a field of its argument (or a tuple of them).`);
        return sortKeyPath(column, steps);
      });
```

with `import JsonPath from "./JsonPath.js";` (a value import; JsonPath imports Derived, which Column already imports, so no cycle is added).

- [ ] **Step 5: `at(picker)` in Relation.ts**

Replace `TypedAt` and `FreeformAt` (462-499):

```ts
type TypedAt<S extends Schema.Top, Opaque extends boolean> = {
  /** A path into the json value, picked on a keys-only proxy typed from
   * the schema: `d.data.at((f) => f.meta.points)`. The leaf's operators
   * live on the ref this returns, never on the proxy. */
  at<N>(pick: (fields: JsonPath.Root<S>) => JsonPath.Token<N> | undefined): PathRef<N, Opaque>;
};

/** A freeform column: any path, read as text. */
type FreeformAt<S extends Schema.Top, Opaque extends boolean> = {
  at(
    pick: (fields: JsonPath.Root<S>) => JsonPath.AnyToken | undefined,
  ): DerivedRef<string, "column", Opaque, "text">;
};
```

and `JsonPredicates`'s tail becomes `(JsonShape.IsFreeform<S> extends true ? FreeformAt<S, Opaque> : TypedAt<S, Opaque>)`. Import `JsonPath` as a value (`import JsonPath from "./JsonPath.js";`). In `jsonPredicatesFor`, the `at` method:

```ts
    at: (pick: unknown) => {
      const path = JsonPath.pick(pick, what);
      const shown = path.join(".");
      const field = Column.jsonFieldAt(schema, path);
      ... (unchanged from here)
```

- [ ] **Step 6: Run the json and sort-key files, then the suite**

Run: `pnpm vitest run tests/runtime/json.test.ts tests/types/json.test-d.ts tests/runtime/sort-key.test.ts tests/types/sort-key.test-d.ts tests/runtime/custom-columns.test.ts tests/types/custom-columns.test-d.ts tests/runtime/composite.test.ts tests/types/composite.test-d.ts`
Expected: PASS.
Run: `pnpm test && pnpm typecheck`
Expected: PASS, including the PGlite suite.

---

### Task 7: The independent review

**Files:**
- Create: `.superpowers/sdd/2026-10-13-renamable-references/review-package.diff` (`git diff -U10 HEAD -- <changed files>`)

- [ ] **Step 1: Build the package and dispatch one reviewer**

`git diff -U10 HEAD -- $(git diff --name-only HEAD) > .superpowers/sdd/2026-10-13-renamable-references/review-package.diff` plus the new untracked files listed with `git status --short`. Dispatch ONE code reviewer (Agent tool, model `fable`, the `superpowers:requesting-code-review` template) over the package with the spec path and this plan's path, telling it the tree is uncommitted by instruction.

- [ ] **Step 2: Fix Critical and Important findings with a failing test first; ledger Minors as deferred**

Run: `pnpm test && pnpm typecheck` after the fixes.
Expected: PASS.

---

### Task 8: The record, the doc move, the sibling docs, and memory

**Files:**
- Move: `docs/designing/renamable-references.md` to `docs/implemented/renamable-references.md` (`git mv`)
- Modify: `docs/implemented/renamable-references.md` (status line, "As built" section)
- Modify: `docs/implemented/inverse-associations.md` (addendum), `docs/implemented/json.md` ("Builder sugar and typed paths"), `docs/implemented/custom-columns.md` (sort-key examples at 149, 483-487, 514, 527-528), `docs/gaps.md:125,160-163`, `docs/implementation-plan.md` (an update note at the polymorphic declaration section, 849-907), `docs/designing/driver-dates.md:281` (`IdTagged` to `Owned`)
- Modify: memory `/Users/patrickw/.claude2/projects/-Users-patrickw-Projects-orm2/memory/renamable-references.md` (new) and `MEMORY.md` (one index line)

- [ ] **Step 1: The as-built section and the move**

Write "## As built (2026-10-13)" at the end of the design doc: the deviations with reasons (the own-side picker is `() => this.column`, not `(n) => n.column`; the discriminator validation lives in `Reflect_.polymorphicTargets`; the delimiter default is read at resolution; tags are a lazy getter; the `| undefined` index reads), the probes and what they showed, every ledger ruling, and the test count. Change the status line to `Status: BUILT 2026-10-13; the "As built" section at the end is the record.` Then `git mv docs/designing/renamable-references.md docs/implemented/renamable-references.md` and fix links (`grep -rn "renamable-references.md" docs`).

- [ ] **Step 2: The sibling docs**

- `inverse-associations.md`: an "Addendum (2026-10-13), foreign keys and polymorphic pickers" paragraph: has-side pickers are `ColumnNames` projections over the target (same discipline as `InverseNames`), own-side pickers read `this` (the class's own instance type in a field initializer, which no parameter could be typed as), `belongsTo.polymorphic` is its own door, string `foreignKey` and the array overload are gone.
- `json.md` "Builder sugar and typed paths": a "Revised 2026-10-13" paragraph: `at` takes a picker over a keys-only proxy; the string form is gone; the index-step `| undefined` note.
- `custom-columns.md`: rewrite the sort-key examples to the picker form and add one sentence under the sort-key as-built bullet.
- `gaps.md:125`: "associations get `foreignKey`/`typeColumn`" becomes "associations take `foreignKey` pickers and polymorphic layouts are declared by `Column.PolymorphicRef` presets"; `gaps.md:160-163`: unchanged in substance, reword "single-column polymorphic layout" to "a single-column `Column.PolymorphicRef` preset".
- `implementation-plan.md`: after the polymorphic declaration paragraph (849), add `*(Update 2026-10-13: the authored door is `Association.belongsTo.polymorphic([User, PaymentMethod])`, the layout is declared by the columns (`Column.PolymorphicRef`), and the `layout`/`typeColumn`/`column` options are gone; see docs/implemented/renamable-references.md.)*`
- `docs/designing/driver-dates.md:281`: `IdTagged` to `Owned`.

- [ ] **Step 3: Memory**

Create `/Users/patrickw/.claude2/projects/-Users-patrickw-Projects-orm2/memory/renamable-references.md` with the frontmatter convention (`name`, `description`, `metadata: type: project`) and the build summary (surfaces, rulings, the `this` picker, the lazy tags, the proxy), and add one index line to `MEMORY.md`.

- [ ] **Step 4: Final verification**

Run: `pnpm test && pnpm typecheck`
Expected: PASS. Record the count in the ledger and the report.
