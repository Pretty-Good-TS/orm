# Custom Columns Slice 2: The Public Surface Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** executed inline 2026-10-13, all eight tasks plus the review fix pass (two findings fixed, then the three deferred minors resolved); 959 tests, typecheck clean; record in `docs/implemented/custom-columns.md` "As built, slice 2". Uncommitted at hand-off.

**Goal:** Ship the public custom-column surface on the codec primitive slice 1 built: `Column.decodeTo` over scalar and json bases, the json column itself on the primitive, the kind-based type channel (comparison, order, min/max, the schema seam, serialization), `Condition.composite` with its lowering plugin, and `Column.sortKey` over json bases, so the design in `docs/designing/custom-columns.md` is complete and moves to `docs/implemented/`.

**Architecture:** `Column.decodeTo(target, { decode, encode })` is a pipeable that composes effect's `decodeTo` over the base column through the private `codec` primitive and re-applies the base's kind annotation, kind brand, and (for a json base) the schema phantom with the decoded type beside it. Every type-level gate that used to name Temporal types reads the `orm/<kind>` brand instead (`IsComparable`, `IsOrderable`, `OrderedColumnRef`, `Naming.ColumnCompatible`, `Serialize.Value`). The json column becomes a text codec whose target is an identity declaration carrying the stored-null flag, so `orm/encode` disappears and `Column.encode` is the schema's own encode for every column. `Condition.composite` is one new closed IR arm (row-value comparison) whose components are any ref `order` accepts, including association scalars; the IR gains `Query.Condition.operands`/`withOperands` as the one way a walker reaches what a condition compares, so every plugin walker handles the new arm through them rather than by shape. The matcher evaluates the arm natively, the kysely adapter compiles it through `refTuple`/`tuple` on all three dialects, a `compositeComparisons` capability gates, and `lower-composite-comparisons` cures as an or-tree. `Column.sortKey` stores validated paths on the column and lowers through `orm.json.at` operands: one order entry per path, `gt`/`lt` to a single path comparison or a composite.

**Tech Stack:** TypeScript 6, effect v4 (`Schema.decodeTo`, `Schema.declareConstructor`, `Schema.brand`), kysely 0.29 (`refTuple`, `tuple`), vitest (runtime and `test-d` type tests), PGlite for integration parity, tsc for the isolated registry programs.

**Spec:** `docs/designing/custom-columns.md`, every section; sequencing steps 2 to 6 and the json column onto the primitive. Slice 1's record is the "As built, slice 1" section there and `docs/superpowers/plans/2026-10-13-custom-columns-slice-1.md`.

## Global Constraints

- Never commit. The user commits after each task; every task ends with a "stop for the user to commit" step. The one staging action in this plan is the `git mv` of the design doc in Task 8.
- Writing style (memory `writing-style.md`): no em dashes, no all-caps emphasis, plain voice, in code comments, docs, and test names alike.
- Only properly formed tests live in the repo (memory `scratch-tests-not-in-codebase.md`); probes are deleted once they answer.
- Constructors on the authoring surface, kind strings inside (memory `constructors-not-kind-strings.md`): `Column.decodeTo` takes a base column constructor, never a kind name.
- Declared over inferred (memory `design-decision-preferences.md`): nothing sniffs a value's shape; the base supplies the kind, a sort key is declared, a capability is declared.
- Baseline: 890 tests pass, `pnpm typecheck` clean (slice 1 uncommitted on master's working tree). `pnpm lint` cannot run (no eslint config, pre-existing).
- Line numbers below are from the working tree after slice 1. Re-read a region before editing it; the user edits between tasks.
- `noUncheckedIndexedAccess` is on: index reads need `!` or a guard.
- The decode parameter of `Column.decodeTo` is inferred from the pipe's base (probed 2026-10-13: `Column.String.pipe(Column.decodeTo(Schema.instanceOf(RRule), { decode: (text) => ... }))` types `text` as `string`, and `typeof Rule.Type` is `RRule & Brand<"orm/text">`; a value carrying both `orm/json` and `orm/sortKey` reads `KindOf` as `"json"` and `TagOf` as `never`). If a later TypeScript release breaks that inference, the fallback is an explicit type argument on `decodeTo`, never a class overload.

## Review Focus

1. A composite whose value row holds a null in the deciding position yields UNKNOWN (the row is not selected, and `not` of it is not selected either), never false, on both executors. Pinned in Task 5 (the null table, matcher and PGlite side by side) and Task 6 (the or-tree on the same rows).
6. A scope call, a subquery, or an outer reference inside an association scalar's filter is still flattened, forwarded, lowered, gated, or aliased when that scalar is a composite component, exactly as when it is the operand arm. Pinned in Task 5, one test per walker.
7. A sort-keyed json column reached through a singular association path orders, compares, and serves as a composite component with every path pushed inside the path's scalar, so a user who moves a column behind `hasOne` loses nothing. Pinned in Task 7.
2. A custom column whose `decode` throws on a stored row fails the whole decode naming the column and the thrown message; it never yields a null or a partially built record. Pinned in Task 1.
3. A sort-keyed json row whose stored object lacks the path orders as SQL NULL under the dialect's placement rule, identically in memory and in SQL. Pinned in Task 7.
4. `Column.decodeTo` on a `Column.Nullable` base, and `Column.sortKey` on a scalar base or on a `Nullable` wrapper, are refused by name at declaration time, before any model is defined. Pinned in Tasks 1 and 7.
5. A hand-rolled unkinded opaque column (`Schema.declareConstructor`) no longer compiles under `order` or `gt`, while `eq` and `isNull` still do, so the matcher is never asked to order a value it cannot compare. Pinned in Task 2.

---

### Task 1: `Column.decodeTo` over scalar bases

**Files:**
- Modify: `src/model/Column.ts` (new section after the temporal section, before `temporalKinds` at line 396; `Info` comment unchanged)
- Modify: `src/model/Relation.ts:604-606` (`NumericRef`)
- Test: `tests/runtime/custom-columns.test.ts` (new), `tests/types/custom-columns.test-d.ts` (new)

**Interfaces:**
- Consumes: the private `codec(wire, target, kind, label, { decode, encode })` from slice 1 (Column.ts 301-327), `info`, `nullableMember`, `nodeAnnotations`, `constructorNames`.
- Produces: `Column.decodeTo<To extends Schema.Top, From extends Column.Any>(target: To, transformation: { decode: (stored: Untagged<From["Type"]>) => To["Encoded"]; encode: (decoded: To["Encoded"]) => Untagged<From["Type"]> }): (base: From) => Column.DecodedTo<From, To>`, and the type `Column.DecodedTo<From, To> = Schema.brand<Schema.decodeTo<To, From>, \`orm/${KindOf<From["Type"]>}\`>` (Task 4 widens it for json bases). The thrown-decode label is `Column.decodeTo over <base constructor name>`. `NumericRef` admits any ref whose kind phantom is `int16 | int32 | int64 | float32 | float64`.

- [ ] **Step 1: Write the failing runtime tests**

Create `tests/runtime/custom-columns.test.ts`:

```ts
import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";

// A custom column is an effect codec piped onto a base column
// (docs/designing/custom-columns.md "The declaration"): the base supplies
// the wire node and the kind, the author supplies two plain functions, and
// every seam downstream reads the codec: the door encodes through it, the
// matcher compares wire forms by the base's kind, min/max decode the winner
// through it, group keys intern its wire form, toJSON emits its wire form.

class RRule {
  constructor(readonly text: string) {}
  static fromString(text: string): RRule {
    if (!text.startsWith("FREQ=")) throw new Error(`not a rule: ${text}`);
    return new RRule(text);
  }
  toString(): string {
    return this.text;
  }
}

class Money {
  constructor(readonly cents: number) {}
}

export const Rule = Column.String.pipe(
  Column.decodeTo(Schema.instanceOf(RRule), {
    decode: (text) => RRule.fromString(text),
    encode: (rule) => rule.toString(),
  }),
);

export const Cents = Column.Int32.pipe(
  Column.decodeTo(Schema.instanceOf(Money), {
    decode: (cents) => new Money(cents),
    encode: (money) => money.cents,
  }),
);

// The five targets that are not classes ("Targets that are not classes").
const Email = Schema.String.pipe(Schema.brand("Email"));
const EmailColumn = Column.String.pipe(
  Column.decodeTo(Email, {
    decode: (text) => text.trim().toLowerCase() as typeof Email.Type,
    encode: (email) => email,
  }),
);
const Status = Schema.Literals(["draft", "published", "archived"]);
const codes = ["draft", "published", "archived"] as const;
const StatusColumn = Column.Int16.pipe(
  Column.decodeTo(Status, {
    decode: (code) => codes[code]!,
    encode: (name) => codes.indexOf(name),
  }),
);
const Tags = Column.String.pipe(
  Column.decodeTo(Schema.Array(Schema.String), {
    decode: (text) => (text === "" ? [] : text.split(",")),
    encode: (tags) => tags.join(","),
  }),
);
const Kilograms = Column.Int32.pipe(
  Column.decodeTo(Schema.Number, {
    decode: (grams) => grams / 1000,
    encode: (kilograms) => Math.round(kilograms * 1000),
  }),
);
// A temporal base: text to Instant through the base, then to a number.
const EpochMillis = Column.Instant.pipe(
  Column.decodeTo(Schema.Number, {
    decode: (instant) => instant.epochMilliseconds,
    encode: (millis) => Temporal.Instant.fromEpochMilliseconds(millis),
  }),
);

class Event extends Model.define("Event", "events", {
  id: Column.Int32,
  rule: Rule,
  expires: Column.Nullable(Rule),
  cents: Cents,
  email: EmailColumn,
  status: StatusColumn,
  tags: Tags,
  kg: Kilograms,
  at: EpochMillis,
}).base() {}

const seeded = () =>
  new FakeAdapter(
    {
      events: [
        { id: 1, rule: "FREQ=DAILY", expires: null, cents: 500, email: " A@B.C ", status: 1, tags: "a,b", kg: 1500, at: "2026-01-01T00:00:00Z" },
        { id: 2, rule: "FREQ=WEEKLY", expires: "FREQ=YEARLY", cents: 250, email: "d@e.f", status: 0, tags: "", kg: 2000, at: "2026-02-01T00:00:00Z" },
      ],
    },
    { models: [Event] },
  );

describe("Column.decodeTo: round trip through every base kind", () => {
  test("rows decode through the base, then the author's decode", async () => {
    const [a, b] = await Event.on(seeded()).order((e) => e.id).all();
    expect(a!.rule).toBeInstanceOf(RRule);
    expect(a!.rule.text).toBe("FREQ=DAILY");
    expect(a!.expires).toBeNull();
    expect(b!.expires).toBeInstanceOf(RRule);
    expect(a!.cents).toEqual(new Money(500));
    expect(a!.email).toBe("a@b.c");
    expect(a!.status).toBe("published");
    expect(b!.status).toBe("draft");
    expect(a!.tags).toEqual(["a", "b"]);
    expect(b!.tags).toEqual([]);
    expect(a!.kg).toBe(1.5);
    expect(a!.at).toBe(Temporal.Instant.from("2026-01-01T00:00:00Z").epochMilliseconds);
  });

  test("Column.encode is the author's encode then the base's: the base's wire form", () => {
    expect(Column.encode(Rule, new RRule("FREQ=DAILY"))).toBe("FREQ=DAILY");
    expect(Column.encode(Column.Nullable(Rule), new RRule("FREQ=DAILY"))).toBe("FREQ=DAILY");
    expect(Column.encode(Column.Nullable(Rule), null)).toBeNull();
    expect(Column.encode(Cents, new Money(500))).toBe(500);
    expect(Column.encode(StatusColumn, "published")).toBe(1);
    expect(Column.encode(Tags, ["a", "b"])).toBe("a,b");
    expect(Column.encode(Kilograms, 1.5)).toBe(1500);
    expect(Column.encode(EpochMillis, 0)).toBe("1970-01-01T00:00:00Z");
  });

  test("a value the target refuses is refused at encode, not passed through", () => {
    expect(() => Column.encode(Cents, 5)).toThrow();
    expect(() => Column.encode(Rule, "FREQ=DAILY")).toThrow();
  });

  test("a throwing decode is a decode issue naming the column and the message; a base refusal is the base's", () => {
    expect(() => Column.decode(Rule, "nope")).toThrow(/Column\.decodeTo over Column\.String: not a rule: nope/);
    expect(() => Column.decode(Cents, "x")).toThrow(/Expected number/);
    expect(() => Column.decode(Cents, "x")).not.toThrow(/decodeTo/);
  });

  test("the base must be a column constructor, and Nullable wraps outside", () => {
    expect(() =>
      Schema.String.pipe(
        Column.decodeTo(Schema.instanceOf(RRule), {
          decode: (text) => new RRule(text),
          encode: (rule) => rule.text,
        }),
      ),
    ).toThrow(/Column\.decodeTo: the base must be a column constructor/);
    expect(() =>
      Column.Nullable(Column.String).pipe(
        Column.decodeTo(Schema.instanceOf(RRule), {
          decode: (text) => new RRule(String(text)),
          encode: (rule) => rule.text,
        }),
      ),
    ).toThrow(/Column\.decodeTo: the base is Column\.Nullable/);
  });
});

describe("Column.decodeTo: the seams dispatch by column", () => {
  test("door encoding: where, criteria, in, updateAll carry the base's wire form", async () => {
    const a = seeded();
    expect((await Event.on(a).where((e) => e.rule.eq(new RRule("FREQ=DAILY"))).all()).map((e) => e.id)).toEqual([1]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: { column: "rule" }, op: "eq", value: "FREQ=DAILY" }]);
    expect((await Event.on(a).where({ cents: new Money(250) }).all()).map((e) => e.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: { column: "cents" }, op: "eq", value: 250 }]);
    expect((await Event.on(a).where((e) => e.status.in(["draft", "archived"])).all()).map((e) => e.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: { column: "status" }, op: "in", value: [0, 2] }]);
    await Event.on(a).where({ id: 1 }).updateAll({ cents: new Money(900), tags: ["z"] });
    const update = a.calls.find((call) => call.method === "update");
    expect(update?.method === "update" ? json(update.query.changes) : undefined).toEqual({ cents: 900, tags: "z" });
  });

  test("ordering and comparison follow the base's kind; min/max decode the winner", async () => {
    const a = seeded();
    expect((await Event.on(a).order((e) => e.cents).all()).map((e) => e.id)).toEqual([2, 1]);
    expect((await Event.on(a).where((e) => e.cents.gt(new Money(300))).all()).map((e) => e.id)).toEqual([1]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: { column: "cents" }, op: "gt", value: 300 }]);
    // the integer-code enum orders by its code, the base's order
    expect((await Event.on(a).order((e) => e.status).all()).map((e) => e.id)).toEqual([2, 1]);
    expect(await Event.on(a).max((e) => e.cents)).toEqual(new Money(500));
    expect(await Event.on(a).min((e) => e.rule)).toEqual(new RRule("FREQ=DAILY"));
    expect(await Event.on(a).max((e) => e.at)).toBe(Temporal.Instant.from("2026-02-01T00:00:00Z").epochMilliseconds);
  });

  test("sum and avg stay by kind over a numeric base, returning the base's number", async () => {
    expect(await Event.on(seeded()).sum((e) => e.cents)).toBe(750);
    expect(await Event.on(seeded()).avg((e) => e.kg)).toBe(1750);
  });

  test("having encodes the aggregate's comparison value through the column", async () => {
    const a = seeded();
    const groups = await Event.on(a)
      .groupBy((e) => e.status)
      .aggregate((g) => ({ top: g.max((e) => e.cents) }))
      .having((g) => g.max((e) => e.cents).gt(new Money(300)))
      .all();
    expect([...groups.keys()]).toEqual(["published"]);
    expect(groups.get("published")).toEqual({ top: new Money(500) });
    const group = a.calls.find((call) => call.method === "group")!;
    expect(group.method === "group" && json(group.query.having)).toEqual([
      { agg: "max", operand: { column: "cents" }, kind: "int32", op: "gt", value: 300 },
    ]);
  });

  test("group keys intern the wire form and expose the decoded value", async () => {
    const groups = await Event.on(seeded()).groupBy((e) => e.cents).all();
    expect(groups.size).toBe(2);
    for (const key of groups.keys()) expect(key).toBeInstanceOf(Money);
    expect(groups.get(new Money(500))!.map((e) => e.id)).toEqual([1]);
  });

  test("toJSON emits the wire form of every custom column", async () => {
    const record = (await Event.on(seeded()).where({ id: 1 }).first())!;
    expect(record.toJSON()).toEqual({
      id: 1,
      rule: "FREQ=DAILY",
      expires: null,
      cents: 500,
      email: "a@b.c",
      status: 1,
      tags: "a,b",
      kg: 1500,
      at: "2026-01-01T00:00:00Z",
    });
  });
});
```

If the having IR's `kind` or operand field names differ from the pin (read `tests/runtime/aggregate.test.ts:232-245` for the exact shape `lastGroup(adapter).having` has today), adjust the pin to that shape; the load-bearing assertion is `value: 300`.

- [ ] **Step 2: Write the failing type tests**

Create `tests/types/custom-columns.test-d.ts`:

```ts
import { describe, expectTypeOf, test } from "vitest";
import { Schema } from "effect";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";

class RRule {
  constructor(readonly text: string) {}
}
class Money {
  constructor(readonly cents: number) {}
}

const Rule = Column.String.pipe(
  Column.decodeTo(Schema.instanceOf(RRule), {
    decode: (text) => {
      // the base's untagged decoded type, inferred through the pipe
      expectTypeOf(text).toEqualTypeOf<string>();
      return new RRule(text);
    },
    encode: (rule) => {
      expectTypeOf(rule).toEqualTypeOf<RRule>();
      return rule.text;
    },
  }),
);
const Cents = Column.Int32.pipe(
  Column.decodeTo(Schema.instanceOf(Money), {
    decode: (cents) => {
      expectTypeOf(cents).toEqualTypeOf<number>();
      return new Money(cents);
    },
    encode: (money) => money.cents,
  }),
);
const Status = Schema.Literals(["draft", "published", "archived"]);
const codes = ["draft", "published", "archived"] as const;
const StatusColumn = Column.Int16.pipe(
  Column.decodeTo(Status, {
    decode: (code) => codes[code]!,
    encode: (name) => codes.indexOf(name),
  }),
);
const Tags = Column.String.pipe(
  Column.decodeTo(Schema.Array(Schema.String), {
    decode: (text) => text.split(","),
    encode: (tags) => tags.join(","),
  }),
);

class Event extends Model.define("Event", "events", {
  id: Column.Int32,
  rule: Rule,
  expires: Column.Nullable(Rule),
  cents: Cents,
  status: StatusColumn,
  tags: Tags,
}).base() {}

describe("Column.decodeTo types", () => {
  test("the value type is the target's, branded with the base's kind; Untagged strips it", async () => {
    const event = (await Event.first())!;
    expectTypeOf(event.rule).toEqualTypeOf<RRule & Brand.Brand<"orm/text">>();
    expectTypeOf(event.expires).toEqualTypeOf<(RRule & Brand.Brand<"orm/text">) | null>();
    expectTypeOf(event.cents).toEqualTypeOf<Money & Brand.Brand<"orm/int32">>();
    expectTypeOf(event.status).toEqualTypeOf<("draft" | "published" | "archived") & Brand.Brand<"orm/int16">>();
    expectTypeOf<Column.KindOf<Event["cents"]>>().toEqualTypeOf<"int32">();
    expectTypeOf<Column.KindOf<Event["tags"]>>().toEqualTypeOf<"text">();
    expectTypeOf<Column.Untagged<Event["cents"]>>().toEqualTypeOf<Money>();
    expectTypeOf<Column.TagOf<Event["cents"]>>().toEqualTypeOf<never>();
  });

  test("values at every door are decoded values", () => {
    void Event.where((e) => e.rule.eq(new RRule("FREQ=DAILY")));
    void Event.where((e) => e.cents.in([new Money(1)]));
    void Event.where((e) => e.status.eq("published"));
    void Event.where({ cents: new Money(1), status: "draft" });
    void Event.where((e) => e.expires.isNull());
    // @ts-expect-error the wire form is not a value: text is refused where an RRule is expected
    void Event.where((e) => e.rule.eq("FREQ=DAILY"));
    // @ts-expect-error cents are a Money, not a number
    void Event.where({ cents: 500 });
    // @ts-expect-error a code is not a status name
    void Event.where((e) => e.status.eq(1));
  });

  test("sum and avg follow the numeric base kind; min and max return the decoded domain", () => {
    expectTypeOf(Event.sum((e) => e.cents)).toEqualTypeOf<Promise<number | null>>();
    expectTypeOf(Event.max((e) => e.cents)).toEqualTypeOf<Promise<Money | null>>();
    expectTypeOf(Event.min((e) => e.rule)).toEqualTypeOf<Promise<RRule | null>>();
    // @ts-expect-error a text base does not sum
    void Event.sum((e) => e.rule);
  });
});
```

(Ordering, comparison, serialization, and the schema seam at the type level land in Task 2, which changes the gates those read.)

- [ ] **Step 3: Run both to verify they fail**

Run: `pnpm vitest run tests/runtime/custom-columns.test.ts tests/types/custom-columns.test-d.ts`
Expected: FAIL. The runtime file fails at import: `Column.decodeTo is not a function`. The type file reports `Property 'decodeTo' does not exist`.

- [ ] **Step 4: Add `decodeTo` to `Column.ts`**

In `src/model/Column.ts`, insert directly above `const temporalKinds = {` (line 396):

```ts
  // ------------------------------ custom columns -----------------------------
  // A custom column is a codec piped onto a base column
  // (docs/designing/custom-columns.md "The declaration"): the base supplies
  // the wire node and the kind, the author supplies decode and encode as two
  // plain functions, and the result is built through the same primitive the
  // temporal columns use, so every seam reads it the same way. The base's
  // kind rides on top (`kinded` re-applies the annotation and the brand,
  // which effect's own decodeTo would drop: the composed schema's top node
  // is the target's), and two facts about the STORED value ride along as
  // annotations: the numeric parameters and the json needle encoder. The
  // literals and a declared order do not: they speak about decoded values.

  /** A custom column's schema type: the target under the base's kind brand.
   * (Task 4 of the slice 2 plan widens this for a json base.) */
  export type DecodedTo<From extends Any, To extends Schema.Top> = Schema.brand<
    Schema.decodeTo<To, From>,
    `orm/${KindOf<From["Type"]>}`
  >;

  const inheritedKeys = ["orm/numeric", "orm/encodeSubset"] as const;

  /** Pipes a codec onto a base column: `Column.String.pipe(Column.decodeTo(
   * Schema.instanceOf(RRule), { decode, encode }))`. `decode` receives the
   * base's decoded value (text for a text base, a number for a numeric
   * one, a Temporal for a temporal one, the stored shape for a json one)
   * and returns the target's encoded side; `encode` is the reverse. A
   * throwing `decode` is a decode issue naming the column; `encode` is not
   * guarded. The base must be a column constructor (it supplies the kind)
   * and must not be `Column.Nullable`: nullability wraps outside the codec,
   * so null never reaches `decode` or `encode`. */
  export const decodeTo =
    <To extends Schema.Top, From extends Any>(
      target: To,
      transformation: {
        readonly decode: (stored: NoInfer<Untagged<From["Type"]>>) => NoInfer<To["Encoded"]>;
        readonly encode: (decoded: NoInfer<To["Encoded"]>) => NoInfer<Untagged<From["Type"]>>;
      },
    ) =>
    (base: From): DecodedTo<From, To> => {
      const ast = base.ast as Parameters<typeof nullableMember>[0] &
        Parameters<typeof nodeAnnotations>[0];
      if (nullableMember(ast) !== undefined)
        throw new Error(
          `Column.decodeTo: the base is Column.Nullable; wrap Nullable outside ` +
            `the codec instead: Column.Nullable(Column.String.pipe(Column.decodeTo(...))).`,
        );
      const kind = info(base).kind;
      if (kind === undefined)
        throw new Error(
          `Column.decodeTo: the base must be a column constructor (Column.String, ` +
            `Column.Int32, Column.Json(schema), ...), which supplies the kind; ` +
            `this schema declares none.`,
        );
      const built = codec(base, target, kind, `Column.decodeTo over ${constructorNames[kind]}`, {
        decode: transformation.decode as (encoded: From["Type"]) => To["Encoded"],
        encode: transformation.encode as (decoded: To["Encoded"]) => From["Type"],
      });
      const annotations = nodeAnnotations(ast);
      const inherited: { [key: string]: unknown } = {};
      for (const key of inheritedKeys)
        if (annotations[key] !== undefined) inherited[key] = annotations[key];
      return (
        Object.keys(inherited).length === 0 ? built : built.annotate(inherited)
      ) as unknown as DecodedTo<From, To>;
    };

```

`nodeAnnotations` (line 1010) returns the merged annotation record; if its return type is possibly undefined in the current code, write `nodeAnnotations(ast) ?? {}`. `constructorNames` (line 532) is a module-level `const` declared later in the namespace; it is read at call time, after module initialization, so the order is fine.

- [ ] **Step 5: Widen `NumericRef`**

In `src/model/Relation.ts`, replace lines 600-606 (the `NumericRef` doc comment and type) with:

```ts
/** What a `sum`/`avg` pick must return: a number column, a number-typed
 * derived ref, or any ref whose kind phantom is a number kind (a custom
 * column over a numeric base sums as its base). Never a json column of
 * number shape. Identity tags are ignored (the anchor is untagged): a tag
 * guards assignment, not arithmetic, so `sum((pm) => pm.id)` stays legal.
 * `int64` is admitted so the spec's own `Money` over `Column.Int64.number`
 * sums; a custom column over the bigint form sums as the adapter sums
 * bigints. `numeric` (decimal text) stays out, as it is today. */
export type NumericRef = (
  | RefOf<number>
  | DerivedRef<number, "column", any, any>
  | {
      readonly [refKind]?: "int16" | "int32" | "int64" | "float32" | "float64";
      readonly [scalarSym]?: never;
      eq(value: never): unknown;
    }
) & {
  readonly [jsonRefSym]?: never;
};
```

- [ ] **Step 6: Run the two test files**

Run: `pnpm vitest run tests/runtime/custom-columns.test.ts tests/types/custom-columns.test-d.ts`
Expected: PASS, 11 runtime tests and 3 type tests.

If `Column.decode(Cents, "x")` does not match `/Expected number/`, read the actual message (`Column.Int32` is `kinded(Schema.Number, "int32")`, so effect names the number schema) and pin that wording; the point is that the message does not mention `decodeTo`.

- [ ] **Step 7: Run the full suite and typecheck**

Run: `pnpm test && pnpm typecheck`
Expected: 890 plus 14 tests pass, typecheck clean.

- [ ] **Step 8: Stop for the user to commit**

Report the test count.

---

### Task 2: The kind-based type channel, schema seam, and serialization types

**Files:**
- Modify: `src/model/Relation.ts:4` (import), `:281-286` (`OrderableValue`), `:401-417` (`IsOrderable`), `:507-544` (`ColumnRef`, `RefOperators`), `:339-356` (`DerivedRef`), `:613-620` (`OrderedColumnRef`), `:641-661` (`ScalarRef`), `:719-726`, `:880-885`, `:1232-1237` (min/max signatures)
- Modify: `src/model/Record.ts:29`, `:208-213`, `:298`, `:306-311`, `:319-324`
- Modify: `src/model/Define.ts:25`, `:199-206`
- Modify: `src/model/Naming.ts:1-3`, `:50-76`
- Modify: `src/model/Serialize.ts:1-2`, `:88-105`
- Modify: `src/query/Temporal.ts:24-40` (the two types, if unused after this task)
- Test: `tests/types/custom-columns.test-d.ts` (extend), `tests/registry/dialect-durations/app.ts` (extend), `tests/types/serialize.test-d.ts` (unchanged, must keep passing), `tests/types/columns.test-d.ts` (unchanged, must keep passing)

**Interfaces:**
- Consumes: `Column.KindOf`, `Column.Kind`, `Column.Unkinded`, `Column.TagOf` (Column.ts 49-91, 863-891); `CanOrderDurations` (Relation.ts 275-279); `IsJson` (308).
- Produces: in Relation.ts the private types `ComparableKind`, `HasSortKey<V>`, `IsComparable<V, Kind = Column.KindOf<V>>`, `IsOrderable<V, Kind = Column.KindOf<V>>`; `RefOperators<V, Opaque, Kind>` gains the third parameter and `ColumnRef`/`DerivedRef` pass theirs; `OrderedColumnRef<V>` is `never` unless `IsComparable<V>` and not json; `OrderableValue` is deleted and the six `V extends string | number | OrderableValue | null` constraints become plain `V`. `Naming.ColumnCompatible` is the kind rule. `Serialize.Value` is the kind rule. Task 7 relies on `HasSortKey` and the json arm's `Comparable` under it.

- [ ] **Step 1: Write the failing type pins**

Append to `tests/types/custom-columns.test-d.ts` (inside the file, after the existing describe; add the imports it needs at the top: `import { Effect, Option } from "effect"; import * as Issue from "effect/SchemaIssue"; import type { Kysely } from "kysely"; import type { KyselyAdapter } from "../../src/adapters/kysely.js";`):

```ts
describe("ordering and comparison follow the base kind", () => {
  test("text and numeric bases order and compare by default; values are decoded values", () => {
    void Event.order((e) => e.cents);
    void Event.order((e) => e.rule, "desc");
    void Event.order((e) => e.status);
    void Event.where((e) => e.cents.gt(new Money(1)));
    void Event.where((e) => e.rule.lt(new RRule("FREQ=")));
    void Event.where((e) => e.status.gte("published"));
    // @ts-expect-error the comparison value is a Money, not the wire number
    void Event.where((e) => e.cents.gt(5));
  });

  test("a hand-rolled unkinded opaque column has equality but no order and no comparison", () => {
    const Opaque = Schema.declareConstructor<RRule>()([], () => (input, ast) =>
      typeof input === "string"
        ? Effect.succeed(new RRule(input))
        : Effect.fail(new Issue.InvalidType(ast, Option.some(input))),
    );
    class Legacy extends Model.define("Legacy", "legacies", { id: Column.Int32, rule: Opaque }).base() {}
    void Legacy.where((l) => l.rule.eq(new RRule("x")));
    void Legacy.where((l) => l.rule.in([new RRule("x")]));
    // @ts-expect-error an unkinded opaque value has no order the matcher could apply
    void Legacy.order((l) => l.rule);
    // @ts-expect-error nor a comparison
    void Legacy.where((l) => l.rule.gt(new RRule("x")));
    // @ts-expect-error nor min
    void Legacy.min((l) => l.rule);
    // a plain unkinded primitive column keeps the primitive's order
    class Plain extends Model.define("Plain", "plains", { id: Column.Int32, n: Schema.Number }).base() {}
    void Plain.order((p) => p.n);
    void Plain.where((p) => p.n.gt(1));
  });

  test("a boolean column orders but does not compare, as before", () => {
    class Flag extends Model.define("Flag", "flags", { id: Column.Int32, on: Column.Boolean }).base() {}
    void Flag.order((f) => f.on);
    // @ts-expect-error no gt on a boolean
    void Flag.where((f) => f.on.gt(true));
    // @ts-expect-error no min on a boolean
    void Flag.min((f) => f.on);
  });
});

describe("serialization follows the base kind", () => {
  test("a scalar-base custom value serializes as its wire type, a literal column keeps its literals", async () => {
    const out = (await Event.first())!.toJSON();
    expectTypeOf(out.rule).toEqualTypeOf<string>();
    expectTypeOf(out.expires).toEqualTypeOf<string | null>();
    expectTypeOf(out.cents).toEqualTypeOf<number>();
    expectTypeOf(out.status).toEqualTypeOf<number>();
    expectTypeOf(out.tags).toEqualTypeOf<string>();
    class Tagged extends Model.define("Tagged", "tagged", {
      id: Column.Int32,
      kind: Column.Literal("a", "b"),
      cents: Cents.pipe(Column.tag("Tagged.cents")),
    }).base() {}
    const tagged = (await Tagged.first())!.toJSON();
    expectTypeOf(tagged.kind).toEqualTypeOf<"a" | "b">();
    expectTypeOf(tagged.cents).toEqualTypeOf<number & Brand.Brand<"Tagged.cents">>();
  });
});

describe("the kysely schema seam reads the kind's wire type", () => {
  interface EventsDatabase {
    events: { id: number; rule: string; expires: string | null; cents: number; status: number; tags: string };
  }
  interface DriftedDatabase {
    events: { id: number; rule: string; expires: string | null; cents: string; status: number; tags: string };
  }
  declare const db: Kysely<EventsDatabase>;
  declare const adapter: KyselyAdapter<EventsDatabase, "postgres">;
  declare const drifted: Kysely<DriftedDatabase>;
  declare const driftedAdapter: KyselyAdapter<DriftedDatabase, "postgres">;

  test("a custom column composes against a DB column of its base kind's wire type and refuses another", () => {
    void db.selectFrom("events").where(adapter.filter(Event.where({ id: 1 })));
    // @ts-expect-error cents is an int32 base, so the DB column must read as a number, not text
    void drifted.selectFrom("events").where(driftedAdapter.filter(Event.where({ id: 1 })));
  });
});
```

In `tests/registry/dialect-durations/app.ts`, append after the last line:

```ts
// A custom column over a Duration base follows the same dialect gate: it
// orders as its base, and its base does not order here.
class Span {
  constructor(readonly text: string) {}
}
const SpanColumn = Column.Duration.pipe(
  Column.decodeTo(Schema.instanceOf(Span), {
    decode: (duration) => new Span(duration.toString()),
    encode: (span) => Temporal.Duration.from(span.text),
  }),
);
class Task extends Model.define("Task", "tasks", { id: Column.Int32, span: SpanColumn }).base() {}
void Task.where((t) => t.span.eq(new Span("PT1H")));
// @ts-expect-error — gt follows the Duration base, which the mysql dialect cannot order
void Task.where((t) => t.span.gt(new Span("PT1H")));
// @ts-expect-error — order likewise
void Task.order((t) => t.span);
```

and add `import { Schema } from "effect";` beside its first import. The program's `MysqlDatabase` interface needs no `tasks` table (the adapter is never composed against it there).

- [ ] **Step 2: Run the pins to verify they fail**

Run: `pnpm vitest run tests/types/custom-columns.test-d.ts && pnpm vitest run tests/registry/registry.test.ts -t "duration"`
Expected: FAIL. In the type file: `Event.order((e) => e.cents)` is refused today (a `Money` ref carries the unorderable marker, since `Money` is not `number | string | OrderableValue`), the unused `@ts-expect-error` on `Legacy.order` reports (today it compiles), `out.cents` is typed `Money`, and the drifted seam compiles (no kind rule). The registry program fails on the unused `@ts-expect-error` lines for `Task`.

- [ ] **Step 3: Replace the orderability types in `Relation.ts`**

Change line 4 from `import type TemporalValues from "../query/Temporal.js";` to nothing (delete the line) after confirming `grep -n TemporalValues src/model/Relation.ts` lists only line 4 and the `OrderableValue` definition.

Delete `OrderableValue` (lines 281-286, with its comment). Keep `CanOrderDurations` (275-279).

Replace `IsOrderable` (lines 408-417, with its comment) with:

```ts
// The kind family decides comparison (gt/lt, min/max) and order, read off
// the `orm/<kind>` brand the value carries (custom-columns.md "The
// type-level channel"): text, numeric, and temporal kinds compare; a
// duration compares when the dialect orders durations; json compares only
// under a declared sort key (Column.sortKey); boolean orders but offers no
// comparison, as before. A value with no kind brand is a hand-rolled
// column: a primitive keeps the primitive's order, anything else has none
// (the matcher would have nothing to compare by). A derived ref passes its
// own kind, since its value type is the leaf's plain type.
type ComparableKind = Exclude<Column.Kind, "json" | "boolean" | "duration">;
type HasSortKey<V> = [NonNullable<V>] extends [Brand.Brand<"orm/sortKey">] ? true : false;
type IsComparable<V, Kind = Column.KindOf<V>> = [Kind] extends [never]
  ? NonNullable<V> extends number | string
    ? true
    : false
  : Kind extends ComparableKind
    ? true
    : Kind extends "duration"
      ? CanOrderDurations
      : Kind extends "json"
        ? HasSortKey<V>
        : false;
type IsOrderable<V, Kind = Column.KindOf<V>> = [Kind] extends [never]
  ? NonNullable<V> extends number | string | boolean
    ? true
    : false
  : Kind extends "boolean"
    ? true
    : IsComparable<V, Kind>;
```

`Brand` is already imported as a type at line 2.

Replace `RefOperators` (lines 524-544) with:

```ts
type RefOperators<V, Opaque extends boolean = false, Kind = Column.KindOf<V>> = (IsJson<V> extends true
  ? // A json column: equality by value when the dialect has it, never
    // `like`, and a comparison only under a declared sort key (Task 7).
    (CanCompareJson extends true ? Equality<V, Opaque> : GatedEquality<V>) &
      JsonPredicates<Column.JsonSchemaOf<V>, Opaque> & { readonly [jsonRefSym]: true } &
      (HasSortKey<V> extends true
        ? Comparable<NonNullable<V>, Opaque>
        : { readonly [unorderableSym]: true })
  : Equality<V, Opaque> &
      (IsComparable<V, Kind> extends true ? Comparable<NonNullable<V>, Opaque> : {}) &
      // `like` follows the decoded type being a string: a custom column
      // whose decoded value is text (an Email) is text on both sides; one
      // whose decoded value is not (an RRule) never sees it.
      (NonNullable<V> extends string ? { like(pattern: string | RefOf<string>): Where<Opaque> } : {}) &
      // Order gate: a value with no order carries the marker `order` rejects.
      (IsOrderable<V, Kind> extends true ? {} : { readonly [unorderableSym]: true })) &
  (null extends V ? { isNull(): Where<Opaque>; isNotNull(): Where<Opaque> } : {});
```

In `ColumnRef` (line 518) change `} & RefOperators<V, false>;` to `} & RefOperators<V, false, Kind>;`. In `DerivedRef` (line 356) change `RefOperators<V | null, Opaque>;` to `RefOperators<V | null, Opaque, Kind>;`.

Replace `OrderedColumnRef` (lines 613-620) with:

```ts
export type OrderedColumnRef<V> = IsJson<V> extends true
  ? never
  : IsComparable<V> extends true
    ? {
        readonly [refValue]?: (value: Column.Untagged<V>) => Column.Untagged<V>;
        readonly [scalarSym]?: never;
        readonly [jsonRefSym]?: never;
        eq(value: never): unknown;
      }
    : never;
```

In `ScalarRef` (lines 652-660) replace the `IsOrderable<T> extends true ? { gt...lte } : { [unorderableSym]: true }` block with two blocks:

```ts
      (IsComparable<T> extends true
        ? {
            gt(value: Column.Untagged<NonNullable<T>> | RefOf<NonNullable<T>>): WhereExpr;
            gte(value: Column.Untagged<NonNullable<T>> | RefOf<NonNullable<T>>): WhereExpr;
            lt(value: Column.Untagged<NonNullable<T>> | RefOf<NonNullable<T>>): WhereExpr;
            lte(value: Column.Untagged<NonNullable<T>> | RefOf<NonNullable<T>>): WhereExpr;
          }
        : {}) &
      (IsOrderable<T> extends true ? {} : { readonly [unorderableSym]: true })) &
```

Replace every `min<V extends string | number | OrderableValue | null>(` and `max<V extends string | number | OrderableValue | null>(` in Relation.ts (lines 719, 723, 880, 883, 1232, 1235) with `min<V>(` and `max<V>(`. `OrderedColumnRef<V>` now carries the gate.

- [ ] **Step 4: `Record.ts` and `Define.ts`**

`src/model/Record.ts`: delete `type OrderableValue,` from the import at line 29 and `type MinMaxDomain = string | number | OrderableValue | null;` at line 298. Change the six signatures: lines 208 and 211 become `min<V, K>(` / `max<V, K>(` and their pick becomes `pick: (refs: WhereRefs<InstanceType<T>>) => ColumnRef<V, K> & OrderedColumnRef<V>,` (import `OrderedColumnRef` from `./Relation.js` beside `ColumnRef` if it is not already imported); lines 306, 309, 319, 322 become `min<V>(` / `max<V>(`.

`src/model/Define.ts`: delete `OrderableValue,` at line 25; lines 199 and 203 become `min<This extends Class, V>(` and `max<This extends Class, V>(`.

- [ ] **Step 5: `Naming.ColumnCompatible` by kind**

In `src/model/Naming.ts`, replace lines 50-76 (the comment, `ColumnCompatible`, and `TextBacked`) with:

```ts
/** Whether one model column's type is compatible with the DB's read type.
 * Plain rule first: the model type must extend the DB type. Then the kind
 * rule: a kind-branded model column accepts a DB column of its kind's WIRE
 * type, nullability aligned. Text, numeric, json, and the temporal kinds
 * are text on the wire (drivers pass them through as text, see
 * docs/designing/driver-dates.md and json.md); the integer and float kinds
 * are numbers; int64 is a number, a bigint, or text by driver; boolean is
 * boolean. A custom column (Column.decodeTo) carries its base's kind and
 * needs no arm of its own. An unkinded model column that does not extend
 * the DB type is a mismatch. */
type ColumnCompatible<M, D> = [M] extends [D]
  ? true
  : [Column.KindOf<M>] extends [never]
    ? false
    : [NonNullable<D>] extends [WireOf<Column.KindOf<M>>]
      ? null extends M
        ? null extends D
          ? true
          : false
        : true
      : false;

/** A kind's wire type as a kysely schema spells it. */
type WireOf<K extends Column.Kind> = K extends "int16" | "int32" | "float32" | "float64"
  ? number
  : K extends "int64"
    ? number | bigint | string
    : K extends "boolean"
      ? boolean
      : string;
```

Replace the imports at lines 1-3 with `import type Column from "./Column.js";` (keep any other import the file has; `Brand` and `TemporalValues` are no longer used, confirm with `grep -n "Brand\.\|TemporalValues" src/model/Naming.ts` printing nothing).

- [ ] **Step 6: `Serialize.Value` by kind**

In `src/model/Serialize.ts`, replace lines 88-105 (the doc comment, `Value`, and `Tagged`) with:

```ts
  /** One column value's serialized type. A json column serializes
   * through its schema's encode, and the schema rides the value type as a
   * phantom (json.md "json is json"), so the serialized shape is the
   * schema's encoded side, exact (`Column.JsonSchemaOf<V>["Encoded"]`,
   * with null kept when the column is nullable). Every other column: the
   * kind brand off and the identity tag kept (`Column.Unkinded`, what
   * `ids()` yields, so a serialized id is still an id), then the kind's
   * wire type when the decoded type is not already it (a Temporal, a
   * custom column's value) and bigint to string always, the tag riding
   * the result. A value with no kind is left as it is. */
  export type Value<V> = "json" extends Column.KindOf<V>
    ? (V extends null ? null : never) | Column.JsonSchemaOf<V>["Encoded"]
    : Column.Unkinded<V> extends infer U
      ? U extends null
        ? null
        : U extends bigint
          ? Tagged<string, V>
          : [Column.KindOf<V>] extends [never]
            ? U
            : U extends Wire<Column.KindOf<V>>
              ? U
              : Tagged<Wire<Column.KindOf<V>>, V>
      : never;
  type Tagged<T, V> = [Column.TagOf<V>] extends [never] ? T : T & Brand.Brand<Column.TagOf<V>>;
  /** A kind's JSON wire type: numbers for the number kinds (int64's
   * number form included; its bigint form is caught above), boolean,
   * else text. */
  type Wire<K extends Column.Kind> = K extends "int16" | "int32" | "float32" | "float64"
    ? number
    : K extends "int64"
      ? number | string
      : K extends "boolean"
        ? boolean
        : string;
```

Change line 2 from `import type TemporalValues from "../query/Temporal.js";` to nothing (delete) after `grep -n TemporalValues src/model/Serialize.ts` shows no other use.

- [ ] **Step 7: Trim `TemporalValues`**

Run `grep -rn "TemporalValues\.\(Orderable\|Any\)" src tests`. If it prints nothing, delete the `Orderable` and `Any` type exports from `src/query/Temporal.ts` (lines 24-40 including their comments) and update the namespace's leading comment to say the module holds `compare` only. If a use remains, leave the types and record where in the ledger.

- [ ] **Step 8: Run the type tests, the registry programs, and the suite**

Run: `pnpm vitest run tests/types tests/registry && pnpm test && pnpm typecheck`
Expected: every test passes (the count from Task 1 plus 6 type tests), typecheck clean. `tests/types/columns.test-d.ts` (temporal comparison and duration pins), `tests/types/json.test-d.ts` (json has no order), `tests/types/serialize.test-d.ts` (Temporal and bigint as string, literals kept), and `tests/registry/dialect-durations` all pass unchanged: the kind rule reproduces them.

If `expectTypeOf(out.cents).toEqualTypeOf<number>()` reports `number & Brand<never>` or similar, `Tagged` is being applied with an empty tag: confirm `[Column.TagOf<V>] extends [never]` branches to the bare type and that `Column.TagOf` excludes `orm/` brands (Column.ts 863).

- [ ] **Step 9: Stop for the user to commit**

Report the test count.

---

### Task 3: The json column onto the primitive

**Files:**
- Modify: `src/model/Column.ts:35-37` (the phantom key), `:549-613` (`Json`), `:664-704` (`JsonValue`, `JsonSchemaOf`, `jsonSchema`, `jsonEncoder`), `:870-881` (`StripJsonSchema`, `Untagged`), `:909-958` (`Info` comment and interface), `:1086-1088` (`info` reading `orm/encode`), `:1181-1196` (`encode`)
- Modify: `src/model/Relation.ts:2491-2504` (`pathOutputOf` moves to Column.ts as `jsonPathOutput`)
- Modify: `src/model/Serialize.ts:38-47` (`column`)
- Test: `tests/runtime/json.test.ts` (message pins only, where the prefix changed), `tests/runtime/serialize.test.ts:138-168` (the `jsonEncoder` test becomes a `Serialize.column` pin), `tests/types/json.test-d.ts` (unchanged, must keep passing)

**Interfaces:**
- Consumes: `codec` (Column.ts 301-327), `descend` (462-470), `encoderOf` (475-483), `JsonText.canonical`, `encodeSubset` (625-664).
- Produces: `Column.Json(schema)` typed `Column.JsonColumn<S>` (a `Schema.brand<Schema.decodeTo<Schema.declareConstructor<T, T, readonly [S]>, typeof Schema.String>, "orm/json">` where `T = JsonValue<S> & { readonly [jsonSchemaKey]?: { readonly schema: S } }`); the phantom slot is now an object with a `schema` field and an optional `decoded` field that Task 4 fills; `Column.jsonSchema(column)` finds the json declaration through encoding links (a custom column over a json base); `Column.jsonPathOutput(field)` (moved from Relation.ts); `Info.encode`, `orm/encode`, and `Column.jsonEncoder` are deleted; `Column.encode` is the schema's own encode or identity; `Serialize.column` serializes a json-kind column as the parsed canonical text of its wire form.

- [ ] **Step 1: Write the failing tests**

In `tests/runtime/serialize.test.ts`, replace the test at lines 138-168 (`"Column.jsonEncoder is built once per column, keeps unknown keys, and is absent for other columns"`) with:

```ts
  test("Serialize.column serializes a json column as its schema's encoded object form, unknown keys kept", () => {
    const Doc = Column.Json(Schema.Struct({ when: InstantText, n: Schema.Number }));
    expect(
      Serialize.column(Doc, { when: Temporal.Instant.from("2026-01-01T00:00:00Z"), n: 1, extra: "kept" }),
    ).toEqual({ when: "2026-01-01T00:00:00Z", n: 1, extra: "kept" });
    expect(Serialize.column(Column.Nullable(Doc), null)).toBeNull();
    // a json column of string shape serializes as the string, not as text-in-text
    expect(Serialize.column(Column.Json(Schema.String), "x")).toBe("x");
    // no encoder is reachable for a column that is not a json column
    expect("jsonEncoder" in Column).toBe(false);
  });
```

In `tests/runtime/json.test.ts`, add inside `describe("Column.Json metadata", ...)` (line 215):

```ts
  test("the json column is a text codec: Column.encode is its own encode, info carries no encoder", () => {
    const Doc = Column.Json(Schema.Struct({ b: Schema.Number, a: Schema.String }));
    expect(Column.encode(Doc, { b: 1, a: "x" })).toBe('{"a":"x","b":1}');
    expect(Column.info(Doc)).not.toHaveProperty("encode");
    expect(Column.info(Doc).encodeSubset).toEqual(expect.any(Function));
    expect(Column.jsonSchema(Doc)).toBeDefined();
    expect(Column.jsonSchema(Column.Nullable(Doc))).toBeDefined();
    expect(Column.jsonSchema(Column.String)).toBeUndefined();
    // the wire node is text: a parsed object at decode is refused
    expect(() => Column.decode(Doc, { a: "x", b: 1 })).toThrow(/Expected string/);
  });
```

- [ ] **Step 2: Run them to verify they fail**

Run: `pnpm vitest run tests/runtime/serialize.test.ts tests/runtime/json.test.ts`
Expected: FAIL. `"jsonEncoder" in Column` is true; `Column.info(Doc)` has `encode`; `Column.decode(Doc, object)` throws an `InvalidType` whose message does not say `Expected string` (read it; the new codec's wire node is `Schema.String`, which does).

- [ ] **Step 3: Rebuild `Column.Json` on the primitive**

In `src/model/Column.ts`, replace lines 35-37 (`declare const jsonSchemaKey: unique symbol;` and its comment) with:

```ts
// The json phantom: the schema a json value was declared with rides the
// value type under this key so the ref surface (`at`, `contains`) and the
// serializer read it from the type alone; a custom column over a json
// base (Column.decodeTo) keeps the schema and adds the decoded type
// beside it, so `Untagged` yields the decoded value, not the stored shape.
declare const jsonSchemaKey: unique symbol;
```

Replace the `Json` constructor (lines 549-613, from the doc comment `/** A JSON column, wire form canonical text, kind "json". ...` through the closing `};`) with:

```ts
  /** The json column's schema type: a text codec whose target is the
   * decoded json value under the `orm/json` brand, carrying the declared
   * schema as a phantom. */
  export type JsonColumn<S extends Schema.Top> = Schema.brand<
    Schema.decodeTo<
      Schema.declareConstructor<
        JsonValue<S> & { readonly [jsonSchemaKey]?: { readonly schema: S } },
        JsonValue<S> & { readonly [jsonSchemaKey]?: { readonly schema: S } },
        readonly [S]
      >,
      typeof Schema.String
    >,
    "orm/json"
  >;

  /** A JSON column, wire form canonical text, kind `"json"`, built on the
   * codec primitive: decode parses the text and runs the schema with
   * unknown keys preserved (so a decoded value still equals its stored
   * row); encode runs the schema's encode (a codec field becomes its
   * encoded form), then stringifies canonically, and the scan refuses what
   * is still not JSON, naming the path. The target is an identity
   * declaration with one job: a stored top-level null is refused unless
   * the column is piped through `Column.jsonNullAsNull`, which annotates
   * the declaration the parser receives. The decoded type is the schema's
   * minus top-level null, carrying the reserved `orm/json` brand the ref
   * surface reads to narrow operators, and the schema itself as a phantom
   * the json predicates and the serializer read; every value position
   * strips both (Column.Untagged). A column constructor inside the schema
   * is refused: json holds JSON values. Freeform: `Column.Json(Schema.Json)`. */
  export const Json = <S extends Schema.Top>(schema: S): JsonColumn<S> => {
    type T = JsonValue<S> & { readonly [jsonSchemaKey]?: { readonly schema: S } };
    refuseColumnConstructors(schema.ast as Node, undefined);
    const decodeThrough = Schema.decodeUnknownSync(schema as any) as (
      value: unknown,
      options?: { readonly onExcessProperty: "preserve" },
    ) => unknown;
    const encodeThrough = Schema.encodeUnknownSync(schema as any) as (
      value: unknown,
      options?: { readonly onExcessProperty: "preserve" },
    ) => unknown;
    const target = Schema.declareConstructor<T>()([schema], () => (input, ast) =>
      input === null
        ? (ast as { readonly annotations?: { readonly [key: string]: unknown } }).annotations?.[
            "orm/jsonNull"
          ] === "asNull"
          ? Effect.succeed(null as unknown as T)
          : Effect.fail(new Issue.InvalidValue(Option.some(input), { message: jsonNullMessage }))
        : Effect.succeed(input as T),
    );
    return codec(Schema.String, target, "json", "Column.Json", {
      decode: (text) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(text) as unknown;
        } catch {
          throw new Error("malformed JSON text");
        }
        return parsed === null ? null : decodeThrough(parsed, { onExcessProperty: "preserve" });
      },
      encode: (value) => JsonText.canonical(encodeThrough(value, { onExcessProperty: "preserve" })),
    }).annotate({
      "orm/jsonSchema": schema,
      "orm/encodeSubset": (value: unknown) =>
        JsonText.canonical(encodeSubset(schema.ast as Node, value)),
    }) as unknown as JsonColumn<S>;
  };
```

The `codec` primitive wraps a thrown `decode` as `Column.Json: <message>`, so a malformed text still reads `Column.Json: malformed JSON text` and a stored null still reads the unchanged `jsonNullMessage` (it carries its own `Column.Json:` prefix, and reaches the target parser as `null` because decode passes null through). A schema violation inside the text now reads `Column.Json: <effect's issue text>`; the path is still named inside it.

- [ ] **Step 4: The readers, the phantom, and the encoder**

Replace `JsonSchemaOf` (lines 674-678) with:

```ts
  /** The schema a json value type was declared with: what the builder's
   * json predicates and the serializer walk. `never` for any other value. */
  export type JsonSchemaOf<V> = NonNullable<V> extends { readonly [jsonSchemaKey]?: infer P }
    ? P extends { readonly schema: infer S extends Schema.Top }
      ? S
      : never
    : never;
```

Replace `jsonSchema` (lines 682-687) with:

```ts
  /** The json declaration under a column: the column's own codec node when
   * it is a json column, else the first node down its encoding links that
   * is one (a custom column over a json base); through `Nullable`. */
  const jsonDeclaration = (node: Node | undefined): Node | undefined => {
    const start = descend(node);
    if (start === undefined) return undefined;
    if (start.annotations?.["orm/jsonSchema"] !== undefined) return start;
    for (const link of start.encoding ?? []) {
      const found = jsonDeclaration(link.to);
      if (found !== undefined) return found;
    }
    return undefined;
  };

  /** The schema a json column was declared with, through `Nullable` and
   * through a codec over it; undefined for a column that is not json. */
  export const jsonSchema = (column: Any): Any | undefined =>
    jsonDeclaration(column.ast as Node)?.annotations?.["orm/jsonSchema"] as Any | undefined;
```

Delete `jsonEncoder` and `jsonEncoders` (lines 689-704, the doc comment through the WeakMap).

Run `grep -n "typeParameters" src/model/Column.ts`. If `fieldAt` (772-796) or any other reader reaches the schema through `declaration.typeParameters[0]` rather than `jsonSchema(column)`, change it to call `jsonSchema(column)`; the type parameter is still present but the annotation is the one reader now.

Replace `StripJsonSchema` (lines 870-874) with:

```ts
  type StripJsonSchema<U> = U extends { readonly [jsonSchemaKey]?: infer P }
    ? P extends { readonly decoded: infer D }
      ? D
      : P extends { readonly schema: infer S extends Schema.Top }
        ? JsonValue<S>
        : U
    : U;
```

Add, directly above `const jsonEncoders` was (now beside `jsonSchema`):

```ts
  /** The output column for a json path: the leaf node itself, kinded by
   * the wire primitive its encoded side is, so a comparison value encodes
   * through the leaf's own codec at the door and a result decodes back
   * through it. Built once per leaf node (jsonFieldAt memoizes the node). */
  export const jsonPathOutput = (field: {
    readonly node: Any;
    readonly kind: "text" | "float64" | "boolean";
  }): Any => {
    const cached = pathOutputs.get(field.node);
    if (cached) return cached;
    const output = field.node.annotate({ "orm/kind": field.kind });
    pathOutputs.set(field.node, output);
    return output;
  };
  const pathOutputs = new WeakMap<Any, Any>();
```

In `src/model/Relation.ts`, delete `pathOutputs` and `pathOutputOf` (lines 2491-2504 with the comment) and change the one call at line 2533 from `pathOutputOf(field)` to `Column.jsonPathOutput(field)`.

In `Column.ts`, delete the `encode` bullet from the `Info` doc comment (lines 931-934), delete `readonly encode?: (value: unknown) => unknown;` from the interface, and delete the two lines in `info` that read `orm/encode` (1087-1088). Replace `encode` (lines 1181-1196) with:

```ts
  /** A decoded value in wire form: the column's own encode direction (a
   * codec: the temporal columns, the json column, a custom column), else
   * identity (a plain column is its wire form). Identity for null and
   * undefined, and when `column` is undefined (a property that is not a
   * column). Sees through `Nullable`. */
  export const encode = (column: Any | undefined, value: unknown): unknown => {
    if (column === undefined || value === null || value === undefined) return value;
    const ast = column.ast as Node;
    const member = (nullableMember(ast) as Node | undefined) ?? ast;
    return member.encoding === undefined ? value : encoderOf(member)(value);
  };
```

Run `grep -rn "orm/encode\"\|\.encode\b" src tests --include=*.ts | grep -v "Column.encode\|encodeSubset\|encodeThrough\|\.encode(" ` and resolve anything that still reads `info(...).encode` or writes `"orm/encode"`.

- [ ] **Step 5: `Serialize.column` by kind**

In `src/model/Serialize.ts`, replace `column` (lines 38-47, with its comment) with:

```ts
  /** One column's serialized value: the wire form through the column's
   * own codec (`Column.encode`), then by kind: a json column's canonical
   * text parsed back to its object form (the schema's encoded side, unknown
   * keys kept, as the json encode keeps them), every other kind through
   * `value` (ISO text for a temporal column, the base's wire form for a
   * custom column, identity for a plain one). */
  export const column = (schema: Column.Any, input: unknown): unknown => {
    if (input === null || input === undefined) return input;
    const wire = Column.encode(schema, input);
    return Column.info(schema).kind === "json" ? (JSON.parse(wire as string) as unknown) : value(wire);
  };
```

- [ ] **Step 6: Run the json, serialize, columns, and type tests**

Run: `pnpm vitest run tests/runtime/json.test.ts tests/runtime/serialize.test.ts tests/runtime/columns.test.ts tests/runtime/buckets.test.ts tests/types/json.test-d.ts tests/types/serialize.test-d.ts`
Expected: PASS except possibly message pins in `json.test.ts`'s `"Column.Json decode"` block (lines 67-114) whose text now carries the `Column.Json: ` prefix in front of effect's issue text. For each such failure, keep the path assertion and widen the prefix: a pin of the form `toThrow(/^Expected .../)` becomes `toThrow(/Expected .../)`. Do not loosen a pin that names a path.

- [ ] **Step 7: Run the full suite and typecheck**

Run: `pnpm test && pnpm typecheck`
Expected: every test passes (Task 2's count plus 2 minus 0: the `jsonEncoder` test was replaced one for one), typecheck clean.

- [ ] **Step 8: Stop for the user to commit**

Report the test count.

---

### Task 4: `Column.decodeTo` over json bases

**Files:**
- Modify: `src/model/Column.ts` (the `DecodedTo` type from Task 1)
- Test: `tests/runtime/custom-columns.test.ts` (extend), `tests/types/custom-columns.test-d.ts` (extend), `tests/integration/kysely.test.ts` (new describe)

**Interfaces:**
- Consumes: Task 1's `decodeTo` (it already inherits `orm/encodeSubset`), Task 3's `jsonSchema` through encoding links and the `{ schema, decoded }` phantom slot.
- Produces: `Column.DecodedTo<From, To>` carries, for a json base, the phantom `{ readonly [jsonSchemaKey]?: { readonly schema: JsonSchemaOf<From["Type"]>; readonly decoded: To["Type"] } }` on the value type, so `at`/`contains`/`has` are typed from the base schema and `Untagged` yields `To["Type"]`.

- [ ] **Step 1: Write the failing runtime tests**

Append to `tests/runtime/custom-columns.test.ts`:

```ts
class Version {
  constructor(readonly major: number, readonly minor: number, readonly patch: number) {}
  toString(): string {
    return `${this.major}.${this.minor}.${this.patch}`;
  }
}
const VersionShape = Schema.Struct({ major: Schema.Number, minor: Schema.Number, patch: Schema.Number });
export const Release = Column.Json(VersionShape).pipe(
  Column.decodeTo(Schema.instanceOf(Version), {
    decode: ({ major, minor, patch }) => new Version(major, minor, patch),
    encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
  }),
);
const Counts = Column.Json(Schema.Record(Schema.String, Schema.Number)).pipe(
  Column.decodeTo(Schema.Map(Schema.String, Schema.Number), {
    decode: (record) => new Map(Object.entries(record)),
    encode: (map) => Object.fromEntries(map),
  }),
);

class Package extends Model.define("Package", "packages", {
  id: Column.Int32,
  version: Release,
  previous: Column.Nullable(Release),
  counts: Counts,
}).base() {}

const packages = () =>
  new FakeAdapter(
    {
      packages: [
        { id: 1, version: '{"major":1,"minor":2,"patch":3}', previous: null, counts: '{"a":1}' },
        { id: 2, version: '{"patch":0,"minor":9,"major":1}', previous: '{"major":1,"minor":2,"patch":3}', counts: '{"b":2,"a":1}' },
        { id: 3, version: '{"major":2,"minor":0,"patch":0}', previous: null, counts: '{}' },
      ],
    },
    { models: [Package] },
  );

describe("Column.decodeTo over a json base", () => {
  test("rows decode through the json base's schema, then the author's decode", async () => {
    const [a, b] = await Package.on(packages()).order((p) => p.id).all();
    expect(a!.version).toBeInstanceOf(Version);
    expect(a!.version.toString()).toBe("1.2.3");
    expect(a!.previous).toBeNull();
    expect(b!.previous!.toString()).toBe("1.2.3");
    expect(a!.counts).toEqual(new Map([["a", 1]]));
  });

  test("Column.encode is canonical json text of the author's encode", () => {
    expect(Column.encode(Release, new Version(1, 2, 3))).toBe('{"major":1,"minor":2,"patch":3}');
    expect(Column.encode(Column.Nullable(Release), null)).toBeNull();
    expect(Column.encode(Counts, new Map([["b", 2], ["a", 1]]))).toBe('{"a":1,"b":2}');
  });

  test("at, contains, and has read the base's stored shape", async () => {
    const a = packages();
    expect((await Package.on(a).where((p) => p.version.at("major").gt(1)).all()).map((p) => p.id)).toEqual([3]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { operand: { derived: { of: { column: "version" }, name: "orm.json.at", args: { path: ["major"] }, kind: "float64" } }, op: "gt", value: 1 },
    ]);
    expect((await Package.on(a).where((p) => p.version.contains({ minor: 9 })).all()).map((p) => p.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { custom: "orm.json.contains", args: { column: "version", value: '{"minor":9}' } },
    ]);
    expect((await Package.on(a).where((p) => p.counts.has("b")).all()).map((p) => p.id)).toEqual([2]);
  });

  test("equality is by value, encoded through the codec at the door", async () => {
    const a = packages();
    expect((await Package.on(a).where((p) => p.version.eq(new Version(1, 9, 0))).all()).map((p) => p.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { operand: { column: "version" }, op: "eq", value: '{"major":1,"minor":9,"patch":0}' },
    ]);
    expect((await Package.on(a).where({ previous: new Version(1, 2, 3) }).all()).map((p) => p.id)).toEqual([2]);
  });

  test("group keys intern the canonical text and expose instances; lookups take instances", async () => {
    const groups = await Package.on(packages()).groupBy((p) => p.counts).all();
    expect(groups.size).toBe(3);
    for (const key of groups.keys()) expect(key).toBeInstanceOf(Map);
    expect(groups.get(new Map([["a", 1], ["b", 2]]))!.map((p) => p.id)).toEqual([2]);
  });

  test("toJSON emits the base's object form", async () => {
    const record = (await Package.on(packages()).where({ id: 2 }).first())!;
    expect(record.toJSON()).toEqual({
      id: 2,
      version: { major: 1, minor: 9, patch: 0 },
      previous: { major: 1, minor: 2, patch: 3 },
      counts: { a: 1, b: 2 },
    });
  });

  test("a stored row the base's schema refuses fails as a json decode, naming the field", async () => {
    const bad = new FakeAdapter(
      { packages: [{ id: 1, version: '{"major":"x"}', previous: null, counts: "{}" }] },
      { models: [Package] },
    );
    await expect(Package.on(bad).all()).rejects.toThrow(/major/);
  });
});
```

- [ ] **Step 2: Write the failing type pins**

Append to `tests/types/custom-columns.test-d.ts`:

```ts
class Version {
  constructor(readonly major: number, readonly minor: number, readonly patch: number) {}
}
const VersionShape = Schema.Struct({ major: Schema.Number, minor: Schema.Number, patch: Schema.Number });
const Release = Column.Json(VersionShape).pipe(
  Column.decodeTo(Schema.instanceOf(Version), {
    decode: (stored) => {
      expectTypeOf(stored).toEqualTypeOf<{ readonly major: number; readonly minor: number; readonly patch: number }>();
      return new Version(stored.major, stored.minor, stored.patch);
    },
    encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
  }),
);
class Package extends Model.define("Package", "packages", {
  id: Column.Int32,
  version: Release,
  previous: Column.Nullable(Release),
}).base() {}

describe("Column.decodeTo over a json base", () => {
  test("the value is the target under the json kind; the phantom keeps the base schema; Untagged is the decoded type", async () => {
    const pkg = (await Package.first())!;
    expectTypeOf<Column.KindOf<Package["version"]>>().toEqualTypeOf<"json">();
    expectTypeOf<Column.Untagged<Package["version"]>>().toEqualTypeOf<Version>();
    expectTypeOf<Column.Untagged<Package["previous"]>>().toEqualTypeOf<Version | null>();
    expectTypeOf<Column.JsonSchemaOf<Package["version"]>>().toEqualTypeOf<typeof VersionShape>();
    expectTypeOf(pkg.version.major).toEqualTypeOf<number>();
  });

  test("at, contains, and has are typed from the base schema; eq takes the decoded value", () => {
    void Package.where((p) => p.version.at("major").gt(1));
    void Package.where((p) => p.version.contains({ minor: 9 }));
    void Package.where((p) => p.version.has("major"));
    void Package.where((p) => p.version.eq(new Version(1, 2, 3)));
    void Package.where({ previous: new Version(1, 2, 3) });
    // @ts-expect-error not a key of the stored shape
    void Package.where((p) => p.version.at("tag").gt(1));
    // @ts-expect-error the needle is the stored shape, never a decoded value
    void Package.where((p) => p.version.contains(new Version(1, 2, 3)));
    // @ts-expect-error text is not a Version
    void Package.where((p) => p.version.eq("1.2.3"));
    // @ts-expect-error a json base has no order without a sort key
    void Package.order((p) => p.version);
    // @ts-expect-error nor a comparison
    void Package.where((p) => p.version.gt(new Version(1, 0, 0)));
  });

  test("serialization is the base schema's encoded side", async () => {
    const out = (await Package.first())!.toJSON();
    expectTypeOf(out.version).toEqualTypeOf<{ readonly major: number; readonly minor: number; readonly patch: number }>();
    expectTypeOf(out.previous).toEqualTypeOf<{ readonly major: number; readonly minor: number; readonly patch: number } | null>();
  });
});
```

If `contains(new Version(1, 2, 3))` compiles (a class instance is structurally a subset of the shape), replace that pin with `// @ts-expect-error a needle key outside the shape` on `p.version.contains({ tag: "x" })`.

- [ ] **Step 3: Run both to verify they fail**

Run: `pnpm vitest run tests/runtime/custom-columns.test.ts tests/types/custom-columns.test-d.ts`
Expected: FAIL. Runtime: the `at`/`contains`/`has` sugar exists (the column's kind is json) but `Column.Untagged<Package["version"]>` is `never`-ish or the stored shape at the type level, and `at` is not typed; `p.version.at(...)` reports `Property 'at' does not exist` in the type file because `JsonSchemaOf<Package["version"]>` is `never` without the phantom.

- [ ] **Step 4: Carry the phantom through `DecodedTo`**

In `src/model/Column.ts`, replace the `DecodedTo` type from Task 1 with:

```ts
  /** A custom column's schema type: the target under the base's kind
   * brand, and for a json base the schema phantom with the decoded type
   * beside it, so `at`/`contains`/`has` stay typed from the base schema and
   * `Untagged` yields the decoded value rather than the stored shape. */
  export type DecodedTo<From extends Any, To extends Schema.Top> = Schema.brand<
    Schema.decodeTo<Retargeted<From, To>, From>,
    `orm/${KindOf<From["Type"]>}`
  >;
  type Retargeted<From extends Any, To extends Schema.Top> = "json" extends KindOf<From["Type"]>
    ? To & {
        readonly Type: To["Type"] & {
          readonly [jsonSchemaKey]?: {
            readonly schema: JsonSchemaOf<From["Type"]>;
            readonly decoded: To["Type"];
          };
        };
      }
    : To;
```

- [ ] **Step 5: Run the two files**

Run: `pnpm vitest run tests/runtime/custom-columns.test.ts tests/types/custom-columns.test-d.ts`
Expected: PASS.

If the runtime `contains` IR pin differs in how the needle text is spelled, read `tests/runtime/json.test.ts:831-856` for the exact shape and align; the load-bearing fact is that the needle encodes through the inherited `orm/encodeSubset` of the base.

- [ ] **Step 6: The PGlite parity describe**

In `tests/integration/kysely.test.ts`, add before the final `describe("json columns", ...)` (line 2350):

```ts
describe("custom columns on real SQL", () => {
  class RRule {
    constructor(readonly text: string) {}
  }
  class Money {
    constructor(readonly cents: number) {}
  }
  class Version {
    constructor(readonly major: number, readonly minor: number, readonly patch: number) {}
  }
  const Rule = Column.String.pipe(
    Column.decodeTo(Schema.instanceOf(RRule), { decode: (t) => new RRule(t), encode: (r) => r.text }),
  );
  const Cents = Column.Int32.pipe(
    Column.decodeTo(Schema.instanceOf(Money), { decode: (c) => new Money(c), encode: (m) => m.cents }),
  );
  const Release = Column.Json(
    Schema.Struct({ major: Schema.Number, minor: Schema.Number, patch: Schema.Number }),
  ).pipe(
    Column.decodeTo(Schema.instanceOf(Version), {
      decode: (s) => new Version(s.major, s.minor, s.patch),
      encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
    }),
  );
  class CustomEvent extends Model.define("CustomEvent", "custom_events", {
    id: Column.Int32,
    rule: Rule,
    cents: Cents,
    version: Column.Nullable(Release),
  }).base() {}

  beforeAll(async () => {
    await sql`create table custom_events (id integer primary key, rule text not null, cents integer not null, version jsonb)`.execute(db);
    await sql`insert into custom_events (id, rule, cents, version) values
      (1, 'FREQ=DAILY', 500, '{"major":1,"minor":2,"patch":3}'),
      (2, 'FREQ=WEEKLY', 250, '{"patch":0,"minor":9,"major":1}'),
      (3, 'FREQ=DAILY', 900, null)`.execute(db);
  });

  test("every seam agrees with the matcher: eq/neq/in on text, numeric, and json bases, order, min/max, groups, at", async () => {
    const fake = new FakeAdapter(
      { custom_events: await db.selectFrom("custom_events").selectAll().execute() },
      { models: [CustomEvent] },
    );
    const ids = async (relation: { all(): Promise<readonly { id: number }[]> }) =>
      (await relation.all()).map((r) => r.id).sort();
    for (const executor of [adapter, fake]) {
      const on = CustomEvent.on(executor);
      expect(await ids(on.where((e) => e.rule.eq(new RRule("FREQ=DAILY"))))).toEqual([1, 3]);
      expect(await ids(on.where((e) => e.rule.neq(new RRule("FREQ=DAILY"))))).toEqual([2]);
      expect(await ids(on.where((e) => e.cents.in([new Money(250), new Money(900)])))).toEqual([2, 3]);
      expect(await ids(on.where((e) => e.cents.gt(new Money(300))))).toEqual([1, 3]);
      expect(await ids(on.where((e) => e.version.eq(new Version(1, 9, 0))))).toEqual([2]);
      expect(await ids(on.where((e) => e.version.at("major").gt(1)))).toEqual([]);
      expect(await ids(on.where((e) => e.version.isNull()))).toEqual([3]);
      expect((await on.order((e) => e.cents, "desc").all()).map((e) => e.id)).toEqual([3, 1, 2]);
      expect(await on.max((e) => e.cents)).toEqual(new Money(900));
      expect((await on.min((e) => e.rule))!.text).toBe("FREQ=DAILY");
      const groups = await on.groupBy((e) => e.rule).aggregate((g) => ({ n: g.count() })).all();
      expect(groups.get(new RRule("FREQ=DAILY"))).toEqual({ n: 2 });
      const buckets = await on.groupBy((e) => e.version).all();
      expect(buckets.get(new Version(1, 2, 3))!.map((e) => e.id)).toEqual([1]);
      expect(buckets.get(null)!.map((e) => e.id)).toEqual([3]);
    }
    const [first] = await CustomEvent.on(adapter).order((e) => e.id).all();
    expect(first!.rule).toBeInstanceOf(RRule);
    expect(first!.cents).toEqual(new Money(500));
    expect(first!.version).toBeInstanceOf(Version);
  });

  test("updateAll writes the wire form", async () => {
    await CustomEvent.on(adapter).where({ id: 2 }).updateAll({ cents: new Money(275), version: new Version(2, 0, 0) });
    const row = await db.selectFrom("custom_events").selectAll().where("id", "=", 2).executeTakeFirstOrThrow();
    expect(row.cents).toBe(275);
    expect(row.version).toBe('{"major":2,"minor":0,"patch":0}');
  });
});
```

`db` is `Kysely<any>` in this file (line 40) so the raw selects type-check; the PGlite dialect returns json columns as text (tests/helpers/PGliteDialect.ts 63-70), which is why `row.version` is compared as text.

- [ ] **Step 7: Run the integration file, then the full suite and typecheck**

Run: `pnpm vitest run tests/integration/kysely.test.ts -t "custom columns" && pnpm test && pnpm typecheck`
Expected: PASS; every test passes (Task 3's count plus 7 runtime, 3 type, 2 integration), typecheck clean.

- [ ] **Step 8: Stop for the user to commit**

Report the test count.

---

### Task 5: `Condition.composite`, the IR arm, the condition-operand helpers, and every executor

**Files:**
- Modify: `src/query/Query.ts:147-162` (the `Condition` union), `:436-506` (a `Condition` namespace beside `Operand`)
- Modify: `src/query/Adapter.ts:121-127` (capabilities)
- Modify: `src/query/Lower.ts:28-70`, `:102-154` (walkers and the gate)
- Modify: `src/query/Matcher.ts:533-620` (`evaluate3`, `supportsOne`)
- Modify: `src/adapters/kysely.ts:69-91` (`qualify`), `:118-150` (`aliasOuterRefs`), `:269-294` (capabilities), `:606` (`compile`)
- Modify: `src/plugins/flatten-scopes.ts:48-55`, `src/plugins/lower-scopes.ts:42-56`, `:121-128`, `src/plugins/forward-scopes.ts:111-118`, `src/plugins/lower-uncorrelated-subqueries.ts:18-32`, `:82-107`, `src/plugins/lower-scalar-aggregates.ts:52-66`, `:78-96`, `:333-348`
- Modify: `src/model/Relation.ts` (new `composite` export; `positionalSym` stores the `Positional` object at 2024 and 2326; `positionIndex` extracted from `operatorsFor` 2444-2460; `orderEntryOf` reads `.operand()` at 3672)
- Modify: `src/model/Condition.ts:2`, `:27` (re-export)
- Modify: `tests/helpers/FakeAdapter.ts:45-50`, `:57-79`, `:116-120`
- Test: `tests/runtime/composite.test.ts` (new), `tests/types/composite.test-d.ts` (new), `tests/registry/dialect-durations/app.ts` (extend), `tests/integration/kysely.test.ts` (new describe)

**Interfaces:**
- Consumes: `Query.Op`, `Query.StatementOperand`, `Query.Operand.{hasScalar, mapScalar, mapColumn, scalarConditions}` (Query.ts 436-506); `Column.encode`; the ref symbols `columnSym`, `operandSym`, `scalarSym`, `refSchemaSym`, `refKindSym`, `positionalSym` (Relation.ts 1399-1415, 1949); the `refValue` and `scalarValue` phantoms (260, 623); `Positional` (2344-2352).
- Produces: two IR arms `{ composite: readonly StatementOperand[]; op: Exclude<Op, "in" | "isNull" | "like">; value: readonly unknown[] }` and `{ composite; op: "in"; value: readonly (readonly unknown[])[] }`; `Query.Condition.operands(c)`, `Query.Condition.withOperands(c, operands)`, `Query.Condition.scalarConditions(c)`, `Query.Condition.mapScalars(c, f)`, which every walker uses from now on so an arm with operands is handled in one place; `Adapter["capabilities"].compositeComparisons?: boolean`; `Lower.assertCapabilities` gates on it; `Condition.composite(...refs)` returning `Condition.Composite<Refs>` with `eq/neq/gt/gte/lt/lte(row)` and `in(rows)`, components being any orderable ref (own column, derived, association scalar, declaration-ordered column); `Relation.ts` exports `composite`, `Composite`, `CompositeComponent`, and the private `componentOf` carries a `// Task 7` hook for sort-keyed refs. The ref's `[positionalSym]` now holds the whole `Positional` object. Task 6's plugin rewrites the arms; Task 7's tuple sort keys emit them.

- [ ] **Step 1: Write the failing runtime tests**

Create `tests/runtime/composite.test.ts`:

```ts
import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import { flattenScopes } from "../../src/plugins/flatten-scopes.js";
import { lowerScalarAggregates } from "../../src/plugins/lower-scalar-aggregates.js";
import { lowerUncorrelatedSubqueries } from "../../src/plugins/lower-uncorrelated-subqueries.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";
import { Charge, PaymentMethod, User, seed } from "../helpers/models.js";

// Row-value comparison (docs/designing/custom-columns.md "Composite
// comparison"): a tuple of refs against a tuple of values, one closed IR
// arm, evaluated natively by the matcher with SQL's null rule (components
// compare left to right and stop at the first pair that is unequal or
// null; a null in that pair is UNKNOWN, otherwise that pair decides).
// Components are any orderable ref: own columns, derived refs, association
// scalars, declaration-ordered columns; every walker over nested
// conditions reaches a scalar component through Query.Condition.operands.

class Point extends Model.define("Point", "points", {
  id: Column.Int32,
  a: Column.Nullable(Column.Int32),
  b: Column.Nullable(Column.Int32),
}).base() {}

export const pointRows = [
  { id: 1, a: 1, b: null },
  { id: 2, a: 1, b: 2 },
  { id: 3, a: 2, b: 0 },
  { id: 4, a: 0, b: 5 },
  { id: 5, a: null, b: 1 },
];

const points = (options?: ConstructorParameters<typeof FakeAdapter>[1]) =>
  new FakeAdapter({ points: pointRows.map((row) => ({ ...row })) }, { models: [Point], ...options });

/** The null table, verified against PGlite (custom-columns.md), as
 * (op, row, expected ids). The integration file runs the same table. */
export const nullTable: readonly [
  "eq" | "neq" | "gt" | "gte" | "lt" | "lte",
  readonly [number | null, number | null],
  readonly number[],
][] = [
  ["gt", [0, 5], [1, 2, 3]],
  ["gt", [1, 5], [3]],
  ["gte", [1, 2], [2, 3]],
  ["eq", [1, 2], [2]],
  ["eq", [1, null], []],
  ["neq", [1, 2], [3, 4]],
  ["lt", [1, 2], [4]],
  ["lte", [1, 2], [2, 4]],
];

describe("Condition.composite on the matcher", () => {
  test("every operator follows the null table, row by row", async () => {
    for (const [op, row, expected] of nullTable) {
      const ids = (await Point.on(points()).where((p) => Condition.composite(p.a, p.b)[op](row)).all()).map((p) => p.id);
      expect([op, row, ids]).toEqual([op, row, expected]);
    }
  });

  test("not over an UNKNOWN row comparison selects nothing either", async () => {
    // (1, NULL) > (1, 5) is UNKNOWN for row 1, so neither it nor its negation selects row 1
    const ids = (await Point.on(points()).where((p) => Model.not(Condition.composite(p.a, p.b).gt([1, 5]))).all()).map((p) => p.id);
    expect(ids).toEqual([2, 4]);
  });

  test("in takes a list of rows; an empty list is known empty", async () => {
    const a = points();
    expect((await Point.on(a).where((p) => Condition.composite(p.a, p.b).in([[2, 0], [1, 2]])).all()).map((p) => p.id)).toEqual([2, 3]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { composite: [{ column: "a" }, { column: "b" }], op: "in", value: [[2, 0], [1, 2]] },
    ]);
    expect((await Point.on(a).where((p) => Condition.composite(p.a, p.b).in([])).all()).map((p) => p.id)).toEqual([]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: { column: "a" }, op: "in", value: [] }]);
  });

  test("the IR carries the components and the row; values encode through each component's column", async () => {
    const a = new FakeAdapter(seed(), { models: [PaymentMethod] });
    // keyset pagination on plain columns, the case that earns the feature
    const page = await PaymentMethod.on(a)
      .where((pm) => Condition.composite(pm.chargesCount, pm.id).lt([5, 3]))
      .order((pm) => pm.chargesCount, "desc")
      .order((pm) => pm.id, "desc")
      .all();
    expect(json(a.lastSelect().conditions)).toEqual([
      { composite: [{ column: "charges_count" }, { column: "id" }], op: "lt", value: [5, 3] },
    ]);
    for (const pm of page) expect(pm.chargesCount < 5 || (pm.chargesCount === 5 && pm.id < 3)).toBe(true);
    // a derived component over an own column, and a Temporal value, encode through their columns
    class Doc extends Model.define("Doc", "docs", {
      id: Column.Int32,
      at: Column.Instant,
      data: Column.Json(Schema.Struct({ weight: Schema.Number })),
    }).base() {}
    const docs = new FakeAdapter(
      {
        docs: [
          { id: 1, at: "2026-01-01T00:00:00Z", data: '{"weight":1}' },
          { id: 2, at: "2026-02-01T00:00:00Z", data: '{"weight":2}' },
        ],
      },
      { models: [Doc] },
    );
    expect(
      (await Doc.on(docs).where((d) => Condition.composite(d.at, d.id).gt([Temporal.Instant.from("2026-01-01T00:00:00Z"), 1])).all()).map((d) => d.id),
    ).toEqual([2]);
    expect(json(docs.lastSelect().conditions)).toEqual([
      { composite: [{ column: "at" }, { column: "id" }], op: "gt", value: ["2026-01-01T00:00:00Z", 1] },
    ]);
    expect((await Doc.on(docs).where((d) => Condition.composite(d.data.at("weight"), d.id).gte([2, 1])).all()).map((d) => d.id)).toEqual([2]);
    expect(json(docs.lastSelect().conditions)).toEqual([
      {
        composite: [
          { derived: { of: { column: "data" }, name: "orm.json.at", args: { path: ["weight"] }, kind: "float64" } },
          { column: "id" },
        ],
        op: "gte",
        value: [2, 1],
      },
    ]);
  });

  test("an association scalar is a component: the matcher evaluates the subquery per row", async () => {
    const a = new FakeAdapter(seed(), { models: [PaymentMethod, Charge] });
    // (count of charges, id) > (1, 1): a payment method with more than one
    // charge, or exactly one charge and an id above 1
    const expected = (await PaymentMethod.on(a).all())
      .filter((pm) => {
        const n = seed().charges.filter((c) => c.payment_method_id === pm.id).length;
        return n > 1 || (n === 1 && pm.id > 1);
      })
      .map((pm) => pm.id);
    const rows = await PaymentMethod.on(a)
      .where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1]))
      .all();
    expect(rows.map((pm) => pm.id)).toEqual(expected);
    const [first] = json(a.lastSelect().conditions) as { composite: unknown[] }[];
    expect(first!.composite[0]).toMatchObject({ scalar: { table: "charges" } });
    // a column through a singular path, too
    const users = new FakeAdapter(seed(), { models: [User, PaymentMethod] });
    const viaPath = await PaymentMethod.on(users)
      .where((pm) => Condition.composite(pm.user.email, pm.id).gte(["b", 1]))
      .all();
    expect(viaPath.length).toBeGreaterThan(0);
  });

  test("a declaration-ordered column is a component: its value lowers to the position", async () => {
    class Ordered extends Model.define("Ordered", "payment_methods", {
      id: Column.Int32,
      kind: Column.Literal("card", "bank").pipe(Column.declarationOrder),
      chargesCount: Column.Int32,
    }).base() {}
    const a = new FakeAdapter(seed(), { models: [Ordered] });
    const rows = await Ordered.on(a).where((o) => Condition.composite(o.kind, o.id).gt(["card", 2])).all();
    for (const o of rows) expect(o.kind === "bank" || (o.kind === "card" && o.id > 2)).toBe(true);
    expect(json(a.lastSelect().conditions)).toEqual([
      {
        composite: [
          { derived: { of: { column: "kind" }, name: "orm.list.among", args: { list: ["card", "bank"] }, kind: "int32" } },
          { column: "id" },
        ],
        op: "gt",
        value: [0, 2],
      },
    ]);
    expect(() => Ordered.on(a).where((o) => Condition.composite(o.kind, o.id).gt(["bogus" as never, 2]))).toThrow(
      /"bogus" is not one of the declared literals of "kind"/,
    );
  });

  test("refusals by name: no components, a ref on the right, a plain json column, a short row", () => {
    class Doc extends Model.define("Doc", "docs", { id: Column.Int32, data: Column.Json(Schema.Json) }).base() {}
    expect(() => (Condition.composite as (...refs: unknown[]) => unknown)()).toThrow(/Condition\.composite needs at least one component/);
    expect(() => Point.on(points()).where((p) => Condition.composite(p.a, p.b).gt([p.a, 1] as never))).toThrow(
      /a ref on the right of a composite is not supported; compare against values/,
    );
    expect(() => Point.on(points()).where((p) => Condition.composite(p.a, p.b).gt([1] as never))).toThrow(
      /2 components, got a row of 1/,
    );
    expect(() => Doc.on(new FakeAdapter({ docs: [] })).where((d) => Condition.composite(d.data as never, d.id).gt([{}, 1]))).toThrow(
      /a json column has no order/,
    );
  });

  test("the compositeComparisons capability gates before any round trip", async () => {
    const incapable = points({ capabilities: { compositeComparisons: false } });
    await expect(Point.on(incapable).where((p) => Condition.composite(p.a, p.b).gt([0, 0])).all()).rejects.toThrow(
      /compositeComparisons/,
    );
    expect(incapable.calls).toHaveLength(0);
  });
});

describe("walkers reach a scalar component's own conditions", () => {
  // A scalar leaf carries the filter inside its subquery. Every plugin that
  // rewrites something nested in conditions must find it inside a composite
  // exactly as inside the operand arm; Query.Condition.operands is what
  // makes that one case.
  class ScopedPM extends Model.define("ScopedPM", "payment_methods", {
    id: Column.Int32,
    userId: Column.Int32,
    chargesCount: Column.Int32,
  }).base() {
    charges = Association.hasMany(Charge, { foreignKey: "paymentMethodId" });
  }

  test("flatten-scopes flattens a scope group inside the scalar's filter", async () => {
    const a = new FakeAdapter(seed(), { models: [ScopedPM, Charge], plugins: [flattenScopes()] });
    await ScopedPM.on(a)
      .where((pm) => Condition.composite(pm.charges.count((c) => c.amount.gt(0)), pm.id).gt([0, 0]))
      .all();
    const [first] = json(a.lastSelect().conditions) as { composite: { scalar: { conditions: unknown[] } }[] }[];
    expect(first!.composite[0]!.scalar.conditions).toEqual([{ operand: { column: "amount" }, op: "gt", value: 0 }]);
  });

  test("lower-uncorrelated-subqueries lowers a subquery inside the scalar's filter", async () => {
    const naive = new FakeAdapter(seed(), { models: [User, PaymentMethod], matcher: { tables: undefined } });
    await expect(
      User.on(naive)
        .where((u) => Condition.composite(u.paymentMethods.count((pm) => pm.charges.some()), u.id).gt([0, 0]))
        .all(),
    ).rejects.toThrow(/No in-memory evaluator for subquery/);
    const cured = new FakeAdapter(seed(), {
      models: [User, PaymentMethod],
      matcher: { tables: undefined },
      plugins: [lowerUncorrelatedSubqueries()],
    });
    const rows = await User.on(cured)
      .where((u) => Condition.composite(u.paymentMethods.count((pm) => pm.charges.some()), u.id).gt([0, 0]))
      .all();
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(cured.lastSelect().conditions)).not.toContain("subquery");
  });

  test("lower-scalar-aggregates refuses a scalar inside a composite by name, before any round trip", async () => {
    const stripped = new FakeAdapter(seed(), {
      models: [PaymentMethod, Charge],
      capabilities: { scalarSubqueries: false },
      plugins: [lowerScalarAggregates()],
    });
    await expect(
      PaymentMethod.on(stripped)
        .where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1]))
        .all(),
    ).rejects.toThrow(/lower-scalar-aggregates: a scalar inside a row-value comparison/);
    expect(stripped.calls).toHaveLength(0);
  });

  test("the scalarSubqueries gate sees a scalar component", async () => {
    const incapable = new FakeAdapter(seed(), { models: [PaymentMethod, Charge], capabilities: { scalarSubqueries: false } });
    await expect(
      PaymentMethod.on(incapable)
        .where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1]))
        .all(),
    ).rejects.toThrow(/scalarSubqueries/);
    expect(incapable.calls).toHaveLength(0);
  });
});
```

The forwarded-scopes pair (`forward-scopes` and `lower-scopes`) is pinned in `tests/runtime/forwarded-scopes.test.ts`: read how its two-edge fixture mounts `lowerScopes({ models })` on the server adapter and `forwardScopes()` on the client (lines 120-145), then add one test there in the same shape whose client query is `.where((pm) => Condition.composite(pm.charges.count((c) => c.large()), pm.id).gt([0, 0]))` using a scope the fixture already declares on `Charge` (or `.scoped()` if that is the fixture's name), and assert the rows match the unforwarded local query and that the server adapter's last select carries no `scope` arm (`JSON.stringify(...)` does not contain `"scope"`). If the fixture's `Charge` declares no scope, use the `PaymentMethod` scope the fixture does declare through `u.paymentMethods.count((pm) => pm.ok())` on `User`.

- [ ] **Step 2: Write the failing type pins**

Create `tests/types/composite.test-d.ts`:

```ts
import { describe, expectTypeOf, test } from "vitest";
import { Schema } from "effect";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import type { WhereExpr } from "../../src/model/Relation.js";
import { PaymentMethod } from "../helpers/models.js";

class Doc extends Model.define("Doc", "docs", {
  id: Column.Int32,
  at: Column.Instant,
  data: Column.Json(Schema.Struct({ weight: Schema.Number })),
  kind: Column.Literal("x", "y").pipe(Column.declarationOrder),
}).base() {}

describe("Condition.composite types", () => {
  test("values are typed per position as the component's untagged type; in takes rows", () => {
    void PaymentMethod.where((pm) => {
      const where = Condition.composite(pm.chargesCount, pm.kind).lt([5, "card"]);
      expectTypeOf(where).toEqualTypeOf<WhereExpr>();
      return where;
    });
    void PaymentMethod.where((pm) => Condition.composite(pm.chargesCount, pm.id).in([[5, 3], [4, 9]]));
    void PaymentMethod.where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1]));
    void PaymentMethod.where((pm) => Condition.composite(pm.user.email, pm.id).gte(["b", 1]));
    void Doc.where((d) => Condition.composite(d.at, d.id).gt([Temporal.Instant.from("2026-01-01T00:00:00Z"), 1]));
    void Doc.where((d) => Condition.composite(d.data.at("weight"), d.id).gte([1.5, 1]));
    void Doc.where((d) => Condition.composite(d.kind, d.id).gt(["x", 1]));
    // @ts-expect-error positions are typed: a string is not a chargesCount
    void PaymentMethod.where((pm) => Condition.composite(pm.chargesCount, pm.kind).lt(["card", 5]));
    // @ts-expect-error a row, not a scalar
    void PaymentMethod.where((pm) => Condition.composite(pm.chargesCount, pm.id).lt(5));
    // @ts-expect-error a plain json column is not an orderable component
    void Doc.where((d) => Condition.composite(d.data, d.id).gt([{ weight: 1 }, 1]));
    // @ts-expect-error a count is a number, not text
    void PaymentMethod.where((pm) => Condition.composite(pm.charges.count(), pm.id).gt(["1", 1]));
  });
});
```

In `tests/registry/dialect-durations/app.ts`, change the first import to `import { Association, Column, Condition, Model } from "../../../src/index.js";` and append:

```ts
// A duration the dialect cannot order is not a composite component either,
// own or through a path: the component floor is the order floor.
// @ts-expect-error — a non-orderable duration fails the component floor
void Job.where((j) => Condition.composite(j.ran, j.id).gt([d, 1]));
// @ts-expect-error — the same through a singular path
void Job.where((j) => Condition.composite(j.detail.span, j.id).gt([d, 1]));
```

- [ ] **Step 3: Run them to verify they fail**

Run: `pnpm vitest run tests/runtime/composite.test.ts tests/types/composite.test-d.ts && pnpm vitest run tests/registry/registry.test.ts -t "duration"`
Expected: FAIL: `Condition.composite is not a function`; `Property 'composite' does not exist on type 'typeof Condition'`; the registry program fails on `Condition` not being exported.

- [ ] **Step 4: The IR arms and the condition-operand helpers**

In `src/query/Query.ts`, add to the `Condition` union after the `outerColumn` arm (after line 162):

```ts
    | {
        /** Row-value comparison: `(a, b) <op> ($1, $2)`, every component an
         * orderable operand and the value a row of wire forms, one per
         * component. SQL's rule, which the matcher mirrors: components
         * compare left to right and stop at the first pair that is unequal
         * or null; a null in that pair is UNKNOWN, otherwise that pair
         * decides. Its own arm (not a field on the operand arm) so every
         * exhaustive consumer fails to compile until it handles it; walkers
         * over nested conditions reach its components through
         * `Condition.operands`, never by arm shape. */
        readonly composite: readonly StatementOperand[];
        readonly op: Exclude<Op, "in" | "isNull" | "like">;
        readonly value: readonly unknown[];
      }
    | {
        /** Row-value IN: a list of rows. A separate arm from the tuple
         * form so a row and a list of rows cannot be confused on the wire;
         * an empty list is emitted as the known-empty `in []` on the first
         * component instead. */
        readonly composite: readonly StatementOperand[];
        readonly op: "in";
        readonly value: readonly (readonly unknown[])[];
      }
```

After the `Operand` namespace's closing brace (line 506) add:

```ts
  /** The one way a walker reaches what a condition compares. Every arm
   * that carries operands (the operand arms, the composite arms) answers
   * here, so a walker over nested conditions (scalar filters inside the
   * operands) never enumerates arm shapes: it reads `operands`, rewrites,
   * and puts them back with `withOperands`. A new arm with operands is
   * added in these two functions and nowhere else. */
  export namespace Condition {
    export const operands = (c: Condition): readonly StatementOperand[] =>
      "composite" in c ? c.composite : "operand" in c ? [c.operand] : [];

    /** The condition with its operands replaced positionally; the spread
     * keeps the arm's other fields and any symbol annex. */
    export const withOperands = (
      c: Condition,
      operands: readonly StatementOperand[],
    ): Condition =>
      "composite" in c
        ? { ...c, composite: operands }
        : "operand" in c
          ? { ...c, operand: operands[0]! }
          : c;

    /** The conditions nested under the operands: every scalar leaf's own
     * filter. What every walker over nested conditions descends into. */
    export const scalarConditions = (c: Condition): readonly Condition[] =>
      operands(c).flatMap(Operand.scalarConditions);

    /** Every scalar leaf under the operands rewritten. */
    export const mapScalars = (c: Condition, f: (scalar: Scalar) => Scalar): Condition =>
      withOperands(
        c,
        operands(c).map((operand) => Operand.mapScalar(operand, f)),
      );
  }
```

A type alias and a namespace share a name the same way `Operand` already does in this file.

In `src/query/Adapter.ts`, add to the `capabilities` type (lines 121-127) after `orderableDurations`:

```ts
    /** Row-value comparison (`Condition.composite`) compiles natively.
     * Cured by @repo/orm/plugins/lower-composite-comparisons. */
    readonly compositeComparisons?: boolean;
```

and one line in the doc comment above it in the style of the other flags: `compositeComparisons: the adapter compiles (a, b) <op> (x, y) row comparisons; absent, core refuses the arm before any round trip.`

In `tests/helpers/FakeAdapter.ts`: add `readonly compositeComparisons: boolean;` to the capabilities type (45-50), `compositeComparisons?: boolean;` to the constructor's `capabilities` option (60-66), and `compositeComparisons: options?.capabilities?.compositeComparisons ?? true,` to the assignment (116-120).

- [ ] **Step 5: Every walker reads `Query.Condition.operands`**

Each walker below swaps its hand-written operand branch for the helper. The arms it handles explicitly stay.

`src/query/Lower.ts`: replace the `"operand" in c` branch of `nested` (lines 40-43) with

```ts
            : [
                ...("subquery" in c ? c.subquery.conditions : []),
                ...Query.Condition.scalarConditions(c),
              ];
```

(the trailing `: []` goes away, since the expression now ends there), and `hasScalar` (64-69) with

```ts
  const hasScalar = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some(
      (c) => Query.Condition.operands(c).some(Query.Operand.hasScalar) || hasScalar(nested(c)),
    );
```

Add after `hasScalar`:

```ts
  const hasComposite = (conditions: readonly Query.Condition[]): boolean =>
    conditions.some((c) => "composite" in c || hasComposite(nested(c)));

  const nodeHasComposite = (node: Query.IncludeNode): boolean =>
    node.kind === "aggregate"
      ? hasComposite(node.scalar.conditions)
      : "conditions" in node &&
        (hasComposite(node.conditions) || node.children.some(nodeHasComposite));
```

and in `assertCapabilities`, after the `scalarSubqueries` throw:

```ts
    if (
      capabilities.compositeComparisons !== true &&
      (hasComposite(conditions) || includes?.some(nodeHasComposite))
    )
      throw new Error(
        `This query carries a row-value comparison (\`Condition.composite\`), ` +
          `and neither the adapter nor a mounted plugin declares the ` +
          `\`compositeComparisons\` capability. Mount ` +
          `@repo/orm/plugins/lower-composite-comparisons to rewrite it into ` +
          `the equivalent or-tree, or execute through a capable adapter ` +
          `(the kysely adapter is one).`,
      );
```

`src/plugins/flatten-scopes.ts`: replace lines 48-55 (the `"operand" in c && Query.Operand.hasScalar(c.operand)` branch) with

```ts
  if (Query.Condition.operands(c).some(Query.Operand.hasScalar))
    return Query.Condition.mapScalars(c, (scalar) => ({
      ...scalar,
      conditions: scalar.conditions.map(condition),
    }));
```

`src/plugins/lower-scopes.ts`: in `hasArm` (42-56) replace the `"operand" in c ? ... : "scope" in c` tail with

```ts
            : "scope" in c
              ? true
              : hasArm(Query.Condition.scalarConditions(c)) ||
                ("subquery" in c && hasArm(c.subquery.conditions)),
```

and in `condition` (121-128) replace the operand branch with

```ts
  if (Query.Condition.operands(c).some(Query.Operand.hasScalar))
    return Query.Condition.mapScalars(c, (scalar) => ({
      ...scalar,
      conditions: scalar.conditions.map((m) => condition(models, m)),
    }));
```

`src/plugins/forward-scopes.ts`: replace the operand branch (111-118) with

```ts
  if (Query.Condition.operands(c).some(Query.Operand.hasScalar))
    return Query.Condition.mapScalars(c, (scalar) => ({
      ...scalar,
      conditions: scalar.conditions.map((m) => condition(m, kept)),
    }));
```

`src/plugins/lower-uncorrelated-subqueries.ts`: in `hasSubquery` (18-32) replace the `"operand" in condition ? ... : false` tail with

```ts
            : "subquery" in condition ||
              hasSubquery(Query.Condition.scalarConditions(condition)),
```

and in `condition` (82-107) replace the `if ("operand" in c) { ... }` block with

```ts
  if ("subquery" in c)
    return { operand: await loweredOperand(run, c.operand), op: "in", value: await values(run, c.subquery) };
  // A scalar passes through unlowered (its value varies per outer row; it
  // gates on `scalarSubqueries` instead), but an uncorrelated subquery
  // nested inside its chain (an aggregate's `some()`-style filter) is still
  // context-free and lowers in place, exactly as inside `exists`, whichever
  // arm the scalar sits in.
  const operands = Query.Condition.operands(c);
  if (operands.some(Query.Operand.hasScalar))
    return Query.Condition.withOperands(
      c,
      await Promise.all(operands.map((operand) => loweredOperand(run, operand))),
    );
  return c;
```

`src/plugins/lower-scalar-aggregates.ts`: in `hasScalar` (52-66) replace the operand tail with

```ts
            : Query.Condition.operands(c).some(Query.Operand.hasScalar) ||
              ("subquery" in c && hasScalar(c.subquery.conditions)),
```

in `disqualified` (78-96) with

```ts
            : Query.Condition.operands(c).some(Query.Operand.hasScalar) ||
              ("subquery" in c && disqualified(c.subquery.conditions)) ||
              "outerColumn" in c,
```

and in `rewriteCondition` (333-348), before the `"operand" in condition && "value" in condition` branch, add the partial-cure refusal (the plugin contributed `scalarSubqueries`, so the gate let this through; it has no plan for it):

```ts
  if ("composite" in condition && condition.composite.some(Query.Operand.hasScalar))
    throw new Error(
      `lower-scalar-aggregates: a scalar inside a row-value comparison ` +
        `(Condition.composite) has no group decorrelation: the per-group ` +
        `constant would have to be compared as one component of a row. ` +
        `Compare the scalar on its own, or ${ROUTE_OUT}`,
    );
```

`src/adapters/kysely.ts`: in `qualify` (69-91) replace the `"operand" in condition ? {...}` branch with

```ts
    : Query.Condition.operands(condition).length > 0
    ? // A scalar leaf's own conditions live in the subquery's scope and the
      // outer-ref arm compiles qualified; mapColumn touches column leaves only.
      Query.Condition.withOperands(
        condition,
        Query.Condition.operands(condition).map((operand) =>
          Query.Operand.mapColumn(operand, (name) => `${table}.${name}`),
        ),
      )
    : condition;
```

and in `aliasOuterRefs` (118-150) replace the `"operand" in condition ? {...}` branch with

```ts
    : Query.Condition.operands(condition).length > 0
    ? // Outer refs INSIDE a scalar leaf's chain follow the alias, and the
      // arm's own outerTable does too.
      Query.Condition.mapScalars(
        "outerColumn" in condition && condition.outerTable === from
          ? { ...condition, outerTable: to }
          : condition,
        (scalar) => ({
          ...scalar,
          conditions: scalar.conditions.map((c) => aliasOuterRefs(from, to, c)),
        }),
      )
    : condition;
```

Run `grep -rn '"operand" in' src` afterwards. What remains should be the places that need the operand arm specifically: the subquery splice in lower-uncorrelated-subqueries, the matcher's and kysely's evaluation of the arm, the scalar cure's `spliced`, `Relation.hasOuterRefs`, and `Lower.nested`'s subquery read. Anything else that only wanted "the operands" switches to the helper.

- [ ] **Step 6: The matcher**

In `src/query/Matcher.ts`, inside `evaluate3`, add directly above `if ("operand" in condition) {` (line 533):

```ts
      if ("composite" in condition) {
        const table = stack[stack.length - 1]!.table;
        const lefts = condition.composite.map((component) => ({
          value: operandValue(component, stack),
          context: { column: operandColumn(component, table) },
        }));
        const eq = ops["eq"];
        // `in` decides each candidate row with equality.
        const decider = ops[condition.op === "in" ? "eq" : condition.op];
        if (!eq || !decider)
          throw new Error(
            `No in-memory evaluator registered for operator "${condition.op}" ` +
              `(a row-value comparison needs "eq" and the operator itself).`,
          );
        // SQL's row rule: left to right, stop at the first pair that is
        // unequal or null; null there is UNKNOWN, otherwise that pair
        // decides through the operator's own evaluator. All equal: eq, in,
        // and the inclusive comparisons are true, the rest false.
        const row = (rights: readonly unknown[]): boolean | undefined => {
          for (const [i, left] of lefts.entries()) {
            const right = rights[i];
            if (isNullish(left.value) || isNullish(right)) return undefined;
            const same = eq(left.value, right, left.context);
            if (same === undefined) return undefined;
            if (same) continue;
            return decider(left.value, right, left.context);
          }
          return (
            condition.op === "eq" || condition.op === "in" || condition.op === "gte" || condition.op === "lte"
          );
        };
        if (condition.op !== "in") return row(condition.value);
        let unknown = false;
        for (const candidate of condition.value) {
          const v = row(candidate);
          if (v === true) return true;
          if (v === undefined) unknown = true;
        }
        return unknown ? undefined : false;
      }
```

In `supportsOne`, hoist `operandOk` out of the `"operand"` branch to a `const` declared above the function (it closes over `tables`, `supportsOne`, and `derivationEvaluator` only), and add before `if ("operand" in condition) {`:

```ts
      if ("composite" in condition)
        return ops["eq"] !== undefined && ops[condition.op] !== undefined && condition.composite.every(operandOk);
```

- [ ] **Step 7: The kysely adapter**

`DialectCapabilities` (269-282): add `readonly compositeComparisons: true;` after `orderableDurations`; `dialectCapabilities` (284-294): add `compositeComparisons: true,`. The doc comment above the type gains: `compositeComparisons: native on all three; SQLite's row values take IN only against a subquery, so the IN arm is spelled with VALUES there.`

In `compile` (569-660), add before `if ("operand" in condition) {` (line 606):

```ts
    if ("composite" in condition) {
      // kysely's tuple builders are variadic at runtime; their overloads
      // stop at five, so they are called through a loose signature.
      const builder = eb as unknown as {
        refTuple: (...parts: unknown[]) => Expression<unknown>;
        tuple: (...parts: unknown[]) => Expression<unknown>;
      };
      const left = builder.refTuple(
        ...condition.composite.map((component) => this.compileOperand(eb, component)),
      );
      if (condition.op === "in") {
        if (condition.value.length === 0) return eb.lit(false);
        // SQLite's row values take IN against a subquery only; a VALUES
        // list is one. Postgres and MySQL take the tuple list natively.
        if (this.dialect === "sqlite")
          return sql<SqlBool>`${left} in (values ${sql.join(
            condition.value.map((row) => sql`(${sql.join(row.map((value) => sql`${bindValue(value)}`))})`),
          )})`;
        const rows = condition.value.map((row) => builder.tuple(...row.map(bindValue)));
        return eb(left as never, "in", rows as never) as Expression<SqlBool>;
      }
      return eb(
        left as never,
        OPERATORS[condition.op],
        builder.tuple(...condition.value.map(bindValue)) as never,
      ) as Expression<SqlBool>;
    }
```

`this.dialect` is the declared dialect the adapter stores (its transaction clone passes it on); `sql` is imported at line 1.

- [ ] **Step 8: `composite` in `Relation.ts`, the `Positional` object on refs, and the `Condition` re-export**

Store the whole `Positional` on refs: change `...(positional === undefined ? {} : { [positionalSym]: positional.operand }),` at lines 2024 (`scalarRef`) and 2326 (`whereRefs`) to `...(positional === undefined ? {} : { [positionalSym]: positional }),`, and in `orderEntryOf` (3672) change `picked[positionalSym]()` to `picked[positionalSym].operand()`. Update the comment above `positionalSym` (1945-1949) to say the ref carries the `Positional` record (literals, operand thunk, and names), read by `order`, the positional comparisons, and `composite`.

In `operatorsFor` (2444-2460), extract the index lookup so `composite` shares it. Replace `byPosition` with:

```ts
  const byPosition =
    (op: Query.Op) =>
    (value: unknown = null): Query.Condition => {
      if (outerRef(value) !== undefined)
        throw new Error(
          `${positional!.what}: comparing a declaration-ordered column against ` +
            `another column isn't supported; compare against a literal.`,
        );
      return { operand: positional!.operand(), op, value: positionIndex(positional!, value) };
    };
```

and add above `operatorsFor`:

```ts
/** A declared literal's position, the wire form of a comparison value on
 * a declaration-ordered column; a value outside the list is refused. */
const positionIndex = (positional: Positional, value: unknown): number => {
  const index = positional.literals.indexOf(value as string | number | boolean);
  if (index === -1)
    throw new Error(
      `${positional.what}: ${JSON.stringify(value)} is not one of the declared ` +
        `literals of "${positional.prop}" (${positional.literals.join(", ")}).`,
    );
  return index;
};
```

Add after `native` (after line 140); if TypeScript reports use-before-declaration on the symbols, move the whole block below `positionalSym`'s declaration (1949) instead:

```ts
// ------------------------- row-value comparison ---------------------------
// `Condition.composite(a, b).lt([x, y])` (custom-columns.md "Composite
// comparison"): components are any orderable ref (an own column, a derived
// ref, an association scalar, a declaration-ordered column, a sort-keyed
// json column, which expands to its paths), every value encodes through its
// component's column at the door (a declared order to its position), and
// the result is the IR's composite arm. A ref on the right is refused: the
// IR has no same-scope column-vs-column arm anywhere, and the outer-ref
// twin waits for a case that needs it.

/** A component: any ref `order` accepts. */
export type CompositeComponent = SomeOrderableRef | SomeOrderableDerivedRef | SomeOrderableScalarRef;
type ComponentValue<R> = R extends { readonly [scalarSym]: Query.Scalar }
  ? R extends { readonly [scalarValue]?: (value: infer T) => unknown }
    ? T
    : never
  : R extends { readonly [refValue]?: (value: infer T) => unknown }
    ? T
    : never;
type RowOf<Refs extends readonly unknown[]> = { readonly [I in keyof Refs]: ComponentValue<Refs[I]> };

export type Composite<Refs extends readonly unknown[]> = {
  eq(row: RowOf<Refs>): WhereExpr;
  neq(row: RowOf<Refs>): WhereExpr;
  gt(row: RowOf<Refs>): WhereExpr;
  gte(row: RowOf<Refs>): WhereExpr;
  lt(row: RowOf<Refs>): WhereExpr;
  lte(row: RowOf<Refs>): WhereExpr;
  in(rows: readonly RowOf<Refs>[]): WhereExpr;
};

const isRefShaped = (value: unknown): boolean =>
  value !== null &&
  typeof value === "object" &&
  (columnSym in value || operandSym in value || scalarSym in value);

type Component = {
  readonly operands: readonly Query.StatementOperand[];
  readonly values: (value: unknown) => readonly unknown[];
};

/** A component's operands (one, or a sort key's several) and the encoder
 * of its value into the row's wire forms. */
const componentOf = (ref: unknown, index: number): Component => {
  const where = `Condition.composite: component ${index + 1}`;
  if (ref === null || typeof ref !== "object") throw new Error(`${where} is not a ref.`);
  const refuseRef = (value: unknown) => {
    if (isRefShaped(value))
      throw new Error(`${where}: a ref on the right of a composite is not supported; compare against values.`);
  };
  // Task 7: a sort-keyed json ref expands here.
  if (positionalSym in ref) {
    const positional = (ref as { [positionalSym]: Positional })[positionalSym];
    return {
      operands: [positional.operand()],
      values: (value) => {
        refuseRef(value);
        return [positionIndex(positional, value)];
      },
    };
  }
  const schema = (ref as { [refSchemaSym]?: Column.Any })[refSchemaSym];
  const values = (value: unknown) => {
    refuseRef(value);
    return [Column.encode(schema, value)];
  };
  if (operandSym in ref)
    return { operands: [(ref as { [operandSym]: Query.StatementOperand })[operandSym]], values };
  if (scalarSym in ref)
    return { operands: [{ scalar: (ref as { [scalarSym]: Query.Scalar })[scalarSym] }], values };
  if (!(columnSym in ref)) throw new Error(`${where} is not a ref.`);
  if ((ref as { [refKindSym]?: Column.Kind })[refKindSym] === "json")
    throw new Error(
      `${where}: a json column has no order; declare Column.sortKey on it or pick a path with at().`,
    );
  return { operands: [{ column: (ref as { [columnSym]: string })[columnSym] }], values };
};

export const composite = <const Refs extends readonly [CompositeComponent, ...CompositeComponent[]]>(
  ...refs: Refs
): Composite<Refs> => {
  if (refs.length === 0) throw new Error(`Condition.composite needs at least one component.`);
  const components = refs.map((ref, index) => componentOf(ref, index));
  const operands = components.flatMap((component) => component.operands);
  const row = (values: unknown): readonly unknown[] => {
    if (!Array.isArray(values) || values.length !== refs.length)
      throw new Error(
        `Condition.composite: ${refs.length} components, got a row of ` +
          `${Array.isArray(values) ? values.length : "a non-array"}.`,
      );
    return components.flatMap((component, i) => component.values(values[i]));
  };
  const compare =
    (op: "eq" | "neq" | "gt" | "gte" | "lt" | "lte") =>
    (values: unknown): WhereExpr =>
      ({ composite: operands, op, value: row(values) }) as unknown as WhereExpr;
  return {
    eq: compare("eq"),
    neq: compare("neq"),
    gt: compare("gt"),
    gte: compare("gte"),
    lt: compare("lt"),
    lte: compare("lte"),
    in: (rows: readonly unknown[]): WhereExpr =>
      (rows.length === 0
        ? { operand: operands[0]!, op: "in", value: [] }
        : { composite: operands, op: "in", value: rows.map(row) }) as unknown as WhereExpr,
  } as Composite<Refs>;
};
```

A scalar component's positional form (a declaration-ordered column through a path) already carries the `among` inside its scalar select (`pathRef`, 2155-2172), so the `positionalSym` branch covers both the own-column and the path case.

In `src/model/Condition.ts`, change line 2 to `import { composite as composite_, native as native_ } from "./Relation.js";` and add after the `native` export (line 27):

```ts
  /** Row-value comparison: `Condition.composite(r.publishedAt, r.id).lt([at,
   * id])`, SQL's `(a, b) < ($1, $2)`, for keyset pagination and tuple
   * ordering. Components are any ref `order` accepts: own columns, derived
   * refs, association scalars, declaration-ordered columns, sort-keyed json
   * columns; values are decoded values per position; `in` takes rows.
   * Gated by the `compositeComparisons` capability; cured on an adapter
   * without it by @repo/orm/plugins/lower-composite-comparisons. */
  export const composite: typeof composite_ = composite_;
  export type Composite<Refs extends readonly unknown[]> = Relation_.Composite<Refs>;
```

- [ ] **Step 9: Run the two files and the walker tests**

Run: `pnpm vitest run tests/runtime/composite.test.ts tests/types/composite.test-d.ts tests/runtime/forwarded-scopes.test.ts tests/runtime/projection-plugins.test.ts tests/runtime/plugins.test.ts tests/runtime/declaration-order.test.ts`
Expected: PASS, 12 runtime tests in the composite file and 1 type test; the existing plugin and declaration-order suites pass unchanged (the helper reproduces their operand branches).

If the singular-path pin (`pm.user.email` as a component) returns no rows, read the seed's user emails in `tests/helpers/models.ts:163-212` and pick a bound that selects some.

- [ ] **Step 10: The PGlite parity describe**

In `tests/integration/kysely.test.ts`, add before `describe("json columns", ...)`:

```ts
describe("Condition.composite on real SQL", () => {
  class Point extends Model.define("Point", "points", {
    id: Column.Int32,
    a: Column.Nullable(Column.Int32),
    b: Column.Nullable(Column.Int32),
  }).base() {}

  beforeAll(async () => {
    await sql`create table points (id integer primary key, a integer, b integer)`.execute(db);
    await sql`insert into points (id, a, b) values (1, 1, null), (2, 1, 2), (3, 2, 0), (4, 0, 5), (5, null, 1)`.execute(db);
  });

  test("the null table holds on Postgres and the matcher agrees row by row; the SQL is a row comparison", async () => {
    const { nullTable } = await import("../runtime/composite.test.js");
    const fake = new FakeAdapter({ points: await db.selectFrom("points").selectAll().execute() }, { models: [Point] });
    for (const [op, row, expected] of nullTable) {
      for (const executor of [adapter, fake]) {
        const ids = (await Point.on(executor).where((p) => Condition.composite(p.a, p.b)[op](row)).all())
          .map((p) => p.id)
          .sort();
        const label = executor === fake ? "fake" : "sql";
        expect([op, row, label, ids]).toEqual([op, row, label, expected]);
      }
    }
    capturedSql.length = 0;
    await Point.on(capturing).where((p) => Condition.composite(p.a, p.b).gt([0, 5])).all();
    expect(capturedSql.join("\n")).toMatch(/\("a", "b"\) > \(\$1, \$2\)/);
    expect((await Point.on(adapter).where((p) => Condition.composite(p.a, p.b).in([[2, 0], [1, 2]])).all()).map((p) => p.id).sort()).toEqual([2, 3]);
  });

  test("a scalar component compiles as a subquery inside the row, agreeing with the matcher", async () => {
    const fake = new FakeAdapter(seed(), { models: [PaymentMethod, Charge] });
    await resetTables();
    const sqlIds = (await PaymentMethod.on(adapter).where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1])).all())
      .map((pm) => pm.id)
      .sort();
    const fakeIds = (await PaymentMethod.on(fake).where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1])).all())
      .map((pm) => pm.id)
      .sort();
    expect(sqlIds).toEqual(fakeIds);
    capturedSql.length = 0;
    await PaymentMethod.on(capturing).where((pm) => Condition.composite(pm.charges.count(), pm.id).gt([1, 1])).all();
    expect(capturedSql.join("\n")).toMatch(/\(\(select count\(\*\)[\s\S]*\), "id"\) > \(\$1, \$2\)/);
  });
});
```

Importing a test file for its exported table is the one cross-file import in the suite; if vitest refuses to import a `.test.ts` module, move `nullTable` and `pointRows` to `tests/helpers/composite.ts` and import from there in both files. If the subquery regex does not match the exact spelling the adapter emits for a count scalar (read `compileScalar`, 702-714), pin the shape it does emit; the fact pinned is a subquery as the first tuple member.

- [ ] **Step 11: Run the integration file, then the full suite and typecheck**

Run: `pnpm vitest run tests/integration/kysely.test.ts -t "composite" && pnpm test && pnpm typecheck`
Expected: PASS; every test passes (Task 4's count plus 16), typecheck clean. `tests/runtime/correlated.test.ts` and `scalar.test.ts` gate pins still pass (the new gate adds a flag, FakeAdapter declares it), and the dialect-durations program compiles with its new negative pins.

- [ ] **Step 12: Stop for the user to commit**

Report the test count.

---

### Task 6: The `lower-composite-comparisons` plugin

**Files:**
- Create: `src/plugins/lower-composite-comparisons.ts`
- Modify: `package.json` (exports, after the `translate-driver-dates` entry at lines 38-41), `tsdown.config.ts:13-24` (entry list and the comment at 3-11)
- Test: `tests/runtime/composite.test.ts` (extend)

**Interfaces:**
- Consumes: the two IR arms from Task 5; `Query.Operand.hasScalar`, `Query.Operand.mapScalar`.
- Produces: `lowerCompositeComparisons(): Adapter.Plugin` named `"lower-composite-comparisons"`, contributing `{ compositeComparisons: true }`, rewriting every composite arm (in conditions, include nodes, scalar conditions under order and projection operands) into the equivalent or-tree.

- [ ] **Step 1: Write the failing tests**

Append to `tests/runtime/composite.test.ts` (add `import { lowerCompositeComparisons } from "../../src/plugins/lower-composite-comparisons.js";` at the top):

```ts
describe("lower-composite-comparisons", () => {
  test("mounting the plugin cures an adapter without the capability, with the same rows as the native arm", async () => {
    for (const [op, row, expected] of nullTable) {
      const cured = points({
        capabilities: { compositeComparisons: false },
        plugins: [lowerCompositeComparisons()],
      });
      const ids = (await Point.on(cured).where((p) => Condition.composite(p.a, p.b)[op](row)).all()).map((p) => p.id);
      expect([op, row, ids]).toEqual([op, row, expected]);
      // the adapter never saw the arm
      expect(JSON.stringify(cured.lastSelect().conditions)).not.toContain("composite");
    }
  });

  test("in lowers to an or of equalities; an empty list stays the known-empty in", async () => {
    const cured = points({ capabilities: { compositeComparisons: false }, plugins: [lowerCompositeComparisons()] });
    expect((await Point.on(cured).where((p) => Condition.composite(p.a, p.b).in([[2, 0], [1, 2]])).all()).map((p) => p.id)).toEqual([2, 3]);
    expect(json(cured.lastSelect().conditions)).toEqual([
      {
        or: [
          { and: [{ operand: { column: "a" }, op: "eq", value: 2 }, { operand: { column: "b" }, op: "eq", value: 0 }] },
          { and: [{ operand: { column: "a" }, op: "eq", value: 1 }, { operand: { column: "b" }, op: "eq", value: 2 }] },
        ],
      },
    ]);
    expect((await Point.on(cured).where((p) => Condition.composite(p.a, p.b).in([])).all()).map((p) => p.id)).toEqual([]);
  });

  test("the strict and inclusive trees", async () => {
    const cured = points({ capabilities: { compositeComparisons: false }, plugins: [lowerCompositeComparisons()] });
    await Point.on(cured).where((p) => Condition.composite(p.a, p.b).gt([1, 2])).all();
    expect(json(cured.lastSelect().conditions)).toEqual([
      {
        or: [
          { and: [{ operand: { column: "a" }, op: "gt", value: 1 }] },
          { and: [{ operand: { column: "a" }, op: "eq", value: 1 }, { operand: { column: "b" }, op: "gt", value: 2 }] },
        ],
      },
    ]);
    await Point.on(cured).where((p) => Condition.composite(p.a, p.b).lte([1, 2])).all();
    expect(json(cured.lastSelect().conditions)).toEqual([
      {
        or: [
          { and: [{ operand: { column: "a" }, op: "lt", value: 1 }] },
          { and: [{ operand: { column: "a" }, op: "eq", value: 1 }, { operand: { column: "b" }, op: "lt", value: 2 }] },
          { and: [{ operand: { column: "a" }, op: "eq", value: 1 }, { operand: { column: "b" }, op: "eq", value: 2 }] },
        ],
      },
    ]);
    await Point.on(cured).where((p) => Condition.composite(p.a, p.b).neq([1, 2])).all();
    expect(json(cured.lastSelect().conditions)).toEqual([
      { not: { and: [{ operand: { column: "a" }, op: "eq", value: 1 }, { operand: { column: "b" }, op: "eq", value: 2 }] } },
    ]);
  });

  test("the plugin contributes the capability", () => {
    expect(lowerCompositeComparisons().capabilities).toEqual({ compositeComparisons: true });
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `pnpm vitest run tests/runtime/composite.test.ts`
Expected: FAIL, cannot resolve `../../src/plugins/lower-composite-comparisons.js`.

- [ ] **Step 3: Write the plugin**

Create `src/plugins/lower-composite-comparisons.ts`:

```ts
import type Adapter from "../query/Adapter.js";
import Query from "../query/Query.js";

// The portable cure for the `compositeComparisons` capability
// (docs/designing/custom-columns.md "Composite comparison"): a row-value
// comparison rewritten as the or-tree it is equivalent to under
// three-valued logic. For `>`: `a > x OR (a = x AND b > y) OR ...`, one
// term per component with the equalities of the components before it; the
// inclusive forms add the all-equal term; `=` is the all-equal conjunction,
// `!=` its negation, `in` an or of all-equal conjunctions per row. The
// equivalence holds with nulls: a null in a pair makes that pair's
// equality UNKNOWN, which poisons every later term and the deciding term
// alike, exactly the row rule (verified against PGlite, see the spec's
// table; the suite runs both forms on the same rows). Contributes the
// capability, so an adapter that lacks native row values mounts it (a
// hand-written adapter; the kysely adapter is native on all three
// dialects).

type CompositeArm = Extract<Query.Condition, { readonly composite: unknown }>;

const pair = (operand: Query.StatementOperand, op: Query.Op, value: unknown): Query.Condition => ({
  operand,
  op,
  value,
});

const allEqual = (
  components: readonly Query.StatementOperand[],
  row: readonly unknown[],
): Query.Condition => ({ and: components.map((component, i) => pair(component, "eq", row[i])) });

const lexicographic = (
  components: readonly Query.StatementOperand[],
  op: "gt" | "gte" | "lt" | "lte",
  row: readonly unknown[],
): Query.Condition => {
  const strict = op === "gt" || op === "gte" ? "gt" : "lt";
  const terms = components.map((component, i) => ({
    and: [
      ...components.slice(0, i).map((earlier, j) => pair(earlier, "eq", row[j])),
      pair(component, strict, row[i]),
    ],
  }));
  return { or: op === "gte" || op === "lte" ? [...terms, allEqual(components, row)] : terms };
};

const lower = (c: CompositeArm): Query.Condition => {
  if (c.op === "in")
    return c.value.length === 0
      ? pair(c.composite[0]!, "in", [])
      : { or: c.value.map((row) => allEqual(c.composite, row)) };
  if (c.op === "eq") return allEqual(c.composite, c.value);
  if (c.op === "neq") return { not: allEqual(c.composite, c.value) };
  return lexicographic(c.composite, c.op, c.value);
};

const condition = (c: Query.Condition): Query.Condition => {
  if ("composite" in c) return lower(c);
  if ("or" in c) return { or: c.or.map(condition) };
  // A spread keeps a scope group's annex, which is not this plugin's to shed.
  if ("and" in c) return { ...c, and: c.and.map(condition) };
  if ("not" in c) return { not: condition(c.not) };
  if ("exists" in c)
    return { exists: { ...c.exists, conditions: c.exists.conditions.map(condition) } };
  if ("subquery" in c)
    return { ...c, subquery: { ...c.subquery, conditions: c.subquery.conditions.map(condition) } };
  if ("operand" in c && Query.Operand.hasScalar(c.operand))
    return {
      ...c,
      operand: Query.Operand.mapScalar(c.operand, (scalar) => ({
        ...scalar,
        conditions: scalar.conditions.map(condition),
      })),
    };
  return c;
};

const conditions = (cs: readonly Query.Condition[]): readonly Query.Condition[] =>
  cs.map(condition);

const orderEntry = (entry: Query.OrderEntry): Query.OrderEntry =>
  Query.Operand.hasScalar(entry.operand)
    ? {
        ...entry,
        operand: Query.Operand.mapScalar(entry.operand, (scalar) => ({
          ...scalar,
          conditions: conditions(scalar.conditions),
        })),
      }
    : entry;

const projection = (
  p: NonNullable<Query.Select["projection"]>,
): NonNullable<Query.Select["projection"]> => ({
  ...p,
  entries: p.entries.map((entry) =>
    Query.Operand.hasScalar(entry.value)
      ? {
          ...entry,
          value: Query.Operand.mapScalar(entry.value, (scalar) => ({
            ...scalar,
            conditions: conditions(scalar.conditions),
          })),
        }
      : entry,
  ),
});

const node = (n: Query.IncludeNode): Query.IncludeNode =>
  n.kind === "aggregate"
    ? { ...n, scalar: { ...n.scalar, conditions: conditions(n.scalar.conditions) } }
    : "conditions" in n
      ? { ...n, conditions: conditions(n.conditions), children: n.children.map(node) }
      : n;

const execute = async (
  request: Adapter.Request,
  next: (request: Adapter.Request) => Promise<unknown>,
): Promise<unknown> => {
  if (request.kind === "select" || request.kind === "count") {
    const query = request.query;
    return next({
      ...request,
      query: {
        ...query,
        conditions: conditions(query.conditions),
        order: query.order.map(orderEntry),
        includes: query.includes.map(node),
        ...(query.projection === undefined ? {} : { projection: projection(query.projection) }),
      },
    });
  }
  return next({
    ...request,
    query: { ...request.query, conditions: conditions(request.query.conditions) },
  } as Adapter.Request);
};

/** Mount on an adapter without native row-value comparison:
 * `plugins: [lowerCompositeComparisons()]`. Contributes
 * `compositeComparisons`. */
export const lowerCompositeComparisons = (): Adapter.Plugin => ({
  name: "lower-composite-comparisons",
  capabilities: { compositeComparisons: true },
  execute: ((
    request: Adapter.Request,
    next: (request: Adapter.Request) => Promise<unknown>,
  ) => execute(request, next)) as Adapter.Plugin["execute"],
});
```

Add to `package.json` `exports`, after the `translate-driver-dates` block:

```json
    "./plugins/lower-composite-comparisons": {
      "types": "./dist/plugins/lower-composite-comparisons.d.mts",
      "import": "./dist/plugins/lower-composite-comparisons.mjs"
    },
```

Add `"./src/plugins/lower-composite-comparisons.ts",` to the `entry` list in `tsdown.config.ts` and `lower-composite-comparisons: the row-value comparison or-tree` to the comment's plugin list.

- [ ] **Step 4: Run the composite tests, then the suite and typecheck**

Run: `pnpm vitest run tests/runtime/composite.test.ts && pnpm test && pnpm typecheck`
Expected: PASS; every test passes (Task 5's count plus 4), typecheck clean.

- [ ] **Step 5: Stop for the user to commit**

Report the test count.

---

### Task 7: `Column.sortKey` over json bases

**Files:**
- Create: `src/model/SortKey.ts` (types only)
- Modify: `src/model/Column.ts` (new `sortKey` export and the runtime pick surface, after `decodeTo`; `Info.sortKey`; `info` reading `orm/sortKey`)
- Modify: `src/model/Relation.ts` (`sortKeySym`, the channel beside `declaredOrder` at 2185-2237, `whereRefs` column body 2306-2336, `scalarRef` 1996-2030 and `pathRef` 2155-2182, `ScalarRef`'s json arm 641-651, `componentOf`'s Task 7 hook, `orderEntryOf` 3662-3684 and its two callers at 3931-3938 and 3736-3748, `refuseDeclaredAggregate` 2230-2237)
- Test: `tests/runtime/sort-key.test.ts` (new), `tests/types/sort-key.test-d.ts` (new), `tests/integration/kysely.test.ts` (extend the custom columns describe)

**Interfaces:**
- Consumes: `Column.jsonFieldAt` (750-768), `Column.jsonPathOutput` (Task 3), `Column.jsonSchema`, `Derived.node` and `Derived.at` (Derived.ts 184-249), the composite arm (Task 5), `HasSortKey` and the json arm's `Comparable` (Task 2).
- Produces: `Column.sortKey(pick)`, a pipeable adding the `orm/sortKey` annotation (`readonly { path; output }[]`) and the `orm/sortKey` brand; `Info.sortKey?: readonly SortKey.Path[]`; `SortKey.Refs<S>`, `SortKey.Path`, `SortKey.Pick` types; in Relation.ts the private `sortKeySym` channel `{ operands: StatementOperand[]; row: (value) => unknown[]; what }` built for an own column (operands are `orm.json.at` nodes) and for a column through a singular path (each node pushed inside the path's scalar select, as `among` is), read by `gt/gte/lt/lte`, `orderEntriesOf`, and `composite`; `scalarRef` takes the channel as a trailing parameter; `ScalarRef`'s json arm offers the comparisons under `HasSortKey`.

- [ ] **Step 1: Write the failing runtime tests**

Create `tests/runtime/sort-key.test.ts`:

```ts
import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json } from "../helpers/ir.js";

// A sort key declares an order over a json base's STORED shape
// (docs/designing/custom-columns.md "Ordering"): paths picked from the
// schema, lowered through orm.json.at operands. `order` emits one entry per
// path with the query's direction; `gt`/`lt` read the paths off the
// encoded value and compare one path directly or a tuple through
// Condition.composite; eq/in/group stay by value; min/max are refused.

class Version {
  constructor(readonly major: number, readonly minor: number, readonly patch: number) {}
}
const VersionShape = Schema.Struct({ major: Schema.Number, minor: Schema.Number, patch: Schema.Number });
const Release = Column.Json(VersionShape).pipe(
  Column.decodeTo(Schema.instanceOf(Version), {
    decode: (s) => new Version(s.major, s.minor, s.patch),
    encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
  }),
  Column.sortKey((stored) => [stored.at("major"), stored.at("minor"), stored.at("patch")]),
);
class Rating {
  constructor(readonly points: number, readonly note: string) {}
}
const RatingShape = Schema.Struct({ points: Schema.optional(Schema.Number), note: Schema.String });
const Score = Column.Json(RatingShape).pipe(
  Column.decodeTo(Schema.instanceOf(Rating), {
    decode: (s) => new Rating(s.points ?? 0, s.note),
    encode: (r) => ({ points: r.points, note: r.note }),
  }),
  Column.sortKey((stored) => stored.at("points")),
);
// a plain json column takes a sort key the same way
const Plain = Column.Json(RatingShape).pipe(Column.sortKey((stored) => stored.at("points")));

class Review extends Model.define("Review", "reviews", {
  id: Column.Int32,
  version: Release,
  score: Score,
  plain: Column.Nullable(Plain),
}).base() {}

const at = (column: string, path: readonly string[], kind: string) => ({
  derived: { of: { column }, name: "orm.json.at", args: { path }, kind },
});

const reviews = () =>
  new FakeAdapter(
    {
      reviews: [
        { id: 1, version: '{"major":1,"minor":9,"patch":0}', score: '{"points":80,"note":"b"}', plain: '{"points":2,"note":"x"}' },
        { id: 2, version: '{"major":1,"minor":10,"patch":0}', score: '{"points":95,"note":"a"}', plain: null },
        { id: 3, version: '{"major":2,"minor":0,"patch":0}', score: '{"note":"c"}', plain: '{"points":1,"note":"y"}' },
      ],
    },
    { models: [Review] },
  );

describe("Column.sortKey", () => {
  test("the declaration is readable; reserved brands are not tags", () => {
    expect(Column.info(Release).sortKey!.map((p) => p.path)).toEqual([["major"], ["minor"], ["patch"]]);
    expect(Column.info(Score).sortKey!.map((p) => p.path)).toEqual([["points"]]);
    expect(Column.info(Column.Nullable(Plain)).sortKey!.map((p) => p.path)).toEqual([["points"]]);
    expect(Column.info(Release).tags).toBeUndefined();
    expect(Column.info(Release).kind).toBe("json");
  });

  test("a single path: order emits one at entry, gt reads the path off the encoded value", async () => {
    const a = reviews();
    expect((await Review.on(a).order((r) => r.score, "desc").all()).map((r) => r.id)).toEqual([2, 1, 3]);
    expect(json(a.lastSelect().order)).toEqual([{ operand: at("score", ["points"], "float64"), direction: "desc" }]);
    expect((await Review.on(a).where((r) => r.score.gt(new Rating(85, ""))).all()).map((r) => r.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: at("score", ["points"], "float64"), op: "gt", value: 85 }]);
    // the plain json column, nullable outside
    expect((await Review.on(a).where((r) => r.plain.gte({ points: 2, note: "" })).all()).map((r) => r.id)).toEqual([1]);
  });

  test("a tuple: order emits one entry per path, gt lowers to a composite", async () => {
    const a = reviews();
    expect((await Review.on(a).order((r) => r.version).all()).map((r) => r.id)).toEqual([1, 2, 3]);
    expect(json(a.lastSelect().order)).toEqual([
      { operand: at("version", ["major"], "float64"), direction: "asc" },
      { operand: at("version", ["minor"], "float64"), direction: "asc" },
      { operand: at("version", ["patch"], "float64"), direction: "asc" },
    ]);
    expect((await Review.on(a).order((r) => r.version, "desc", { nulls: "last" }).all()).map((r) => r.id)).toEqual([3, 2, 1]);
    expect(json(a.lastSelect().order)[0]).toEqual({ operand: at("version", ["major"], "float64"), direction: "desc", nulls: "last" });
    expect((await Review.on(a).where((r) => r.version.gt(new Version(1, 9, 0))).all()).map((r) => r.id)).toEqual([2, 3]);
    expect(json(a.lastSelect().conditions)).toEqual([
      {
        composite: [at("version", ["major"], "float64"), at("version", ["minor"], "float64"), at("version", ["patch"], "float64")],
        op: "gt",
        value: [1, 9, 0],
      },
    ]);
  });

  test("eq, in, and group keys stay by value", async () => {
    const a = reviews();
    expect((await Review.on(a).where((r) => r.version.eq(new Version(1, 10, 0))).all()).map((r) => r.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { operand: { column: "version" }, op: "eq", value: '{"major":1,"minor":10,"patch":0}' },
    ]);
    const groups = await Review.on(a).groupBy((r) => r.score).all();
    expect(groups.get(new Rating(80, "b"))!.map((r) => r.id)).toEqual([1]);
  });

  test("a missing path is SQL NULL, placed by the dialect's rule on both executors", async () => {
    // Postgres: NULLS LAST under asc, NULLS FIRST under desc
    expect((await Review.on(reviews()).order((r) => r.score).all()).map((r) => r.id)).toEqual([1, 2, 3]);
    expect((await Review.on(reviews()).order((r) => r.score, "desc").all()).map((r) => r.id)).toEqual([3, 2, 1]);
    // gt against a missing path is UNKNOWN: row 3 never selects
    expect((await Review.on(reviews()).where((r) => r.score.lt(new Rating(1000, ""))).all()).map((r) => r.id)).toEqual([1, 2]);
  });

  test("a sort-keyed ref is a composite component, expanded to its paths", async () => {
    const a = reviews();
    const rows = await Review.on(a)
      .where((r) => Condition.composite(r.version, r.id).gt([new Version(1, 10, 0), 1]))
      .all();
    expect(rows.map((r) => r.id)).toEqual([2, 3]);
    expect(json(a.lastSelect().conditions)).toEqual([
      {
        composite: [
          at("version", ["major"], "float64"),
          at("version", ["minor"], "float64"),
          at("version", ["patch"], "float64"),
          { column: "id" },
        ],
        op: "gt",
        value: [1, 10, 0, 1],
      },
    ]);
  });

  test("through a singular path: order and comparison push each path inside the scalar", async () => {
    class Detail extends Model.define("Detail", "details", { id: Column.Int32, jobId: Column.Int32, version: Release }).base() {}
    class Job extends Model.define("Job", "jobs", { id: Column.Int32 }).base() {
      detail = Association.hasOne(Detail, { foreignKey: "jobId" });
    }
    const a = new FakeAdapter(
      {
        jobs: [{ id: 1 }, { id: 2 }, { id: 3 }],
        details: [
          { id: 10, job_id: 1, version: '{"major":1,"minor":9,"patch":0}' },
          { id: 11, job_id: 2, version: '{"major":2,"minor":0,"patch":0}' },
          { id: 12, job_id: 3, version: '{"major":1,"minor":10,"patch":0}' },
        ],
      },
      { models: [Job, Detail] },
    );
    expect((await Job.on(a).order((j) => j.detail.version, "desc").all()).map((j) => j.id)).toEqual([2, 3, 1]);
    const entries = json(a.lastSelect().order) as { operand: { scalar: { select: { operand: unknown } } } }[];
    expect(entries).toHaveLength(3);
    expect(entries[0]!.operand.scalar.select.operand).toEqual(at("version", ["major"], "float64"));
    expect((await Job.on(a).where((j) => j.detail.version.gt(new Version(1, 9, 0))).all()).map((j) => j.id)).toEqual([2, 3]);
    const [condition] = json(a.lastSelect().conditions) as { composite: { scalar: unknown }[]; value: unknown[] }[];
    expect(condition!.composite).toHaveLength(3);
    expect(condition!.composite.every((c) => "scalar" in c)).toBe(true);
    expect(condition!.value).toEqual([1, 9, 0]);
  });

  test("min and max are refused by name under a sort key", async () => {
    await expect(Review.on(reviews()).max((r) => r.score as never)).rejects.toThrow(
      /max over "score" is refused: the column declares a sort key/,
    );
    expect(() =>
      Review.on(reviews())
        .groupBy((r) => r.id)
        .aggregate((g) => ({ top: g.min((r) => r.version as never) })),
    ).toThrow(/min over "version" is refused/);
  });

  test("declaration-time refusals: a scalar base, a Nullable wrapper, an empty tuple, a subtree, a non-path pick", () => {
    // The types refuse every one of these; the runtime refuses them by
    // name for a caller past the types, so the pipe is applied untyped.
    const sortKeyOf = (pick: (stored: any) => unknown) =>
      Column.sortKey(pick as never) as unknown as (column: Column.Any) => unknown;
    expect(() => sortKeyOf(() => null)(Column.String)).toThrow(
      /Column\.sortKey declares an order over a json base's stored shape; this column is Column\.String/,
    );
    expect(() => sortKeyOf(() => null)(Column.Nullable(Column.Json(RatingShape)))).toThrow(
      /Column\.sortKey: pipe it onto the json column, inside Column\.Nullable/,
    );
    expect(() => sortKeyOf(() => [])(Column.Json(RatingShape))).toThrow(
      /Column\.sortKey: an empty tuple orders by nothing/,
    );
    const Nested = Schema.Struct({ meta: Schema.Struct({ points: Schema.Number }) });
    expect(() => sortKeyOf((s) => s.at("meta"))(Column.Json(Nested))).toThrow(
      /Column\.sortKey: path "meta" yields a json value/,
    );
    expect(() => sortKeyOf((s) => s.at("nope"))(Column.Json(Nested))).toThrow(
      /Column\.sortKey: the schema says nothing about path "nope"/,
    );
    expect(() => sortKeyOf(() => "points")(Column.Json(RatingShape))).toThrow(
      /Column\.sortKey: the pick must return a path from `at`/,
    );
  });
});
```

(Postgres places NULLS FIRST under `desc`, so row 3 leads there and the matcher mirrors it.)

- [ ] **Step 2: Write the failing type pins**

Create `tests/types/sort-key.test-d.ts`:

```ts
import { describe, expectTypeOf, test } from "vitest";
import { Schema } from "effect";
import type * as Brand from "effect/Brand";
import Model from "../../src/Model.js";
import Association from "../../src/model/Association.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";

class Version {
  constructor(readonly major: number, readonly minor: number, readonly patch: number) {}
}
const VersionShape = Schema.Struct({ major: Schema.Number, minor: Schema.Number, patch: Schema.Number });
const Release = Column.Json(VersionShape).pipe(
  Column.decodeTo(Schema.instanceOf(Version), {
    decode: (s) => new Version(s.major, s.minor, s.patch),
    encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
  }),
  Column.sortKey((stored) => [stored.at("major"), stored.at("minor"), stored.at("patch")]),
);
const Nested = Schema.Struct({ meta: Schema.Struct({ points: Schema.Number }), tags: Schema.Array(Schema.String) });
const Scored = Column.Json(Nested).pipe(Column.sortKey((stored) => stored.at("meta", "points")));

class Review extends Model.define("Review", "reviews", {
  id: Column.Int32,
  version: Release,
  scored: Scored,
  plain: Column.Json(VersionShape),
}).base() {}

describe("Column.sortKey types", () => {
  test("the brand rides the value; the kind and tags read through two reserved brands", async () => {
    const review = (await Review.first())!;
    expectTypeOf(review.version).toMatchTypeOf<Version & Brand.Brand<"orm/json"> & Brand.Brand<"orm/sortKey">>();
    expectTypeOf<Column.KindOf<Review["version"]>>().toEqualTypeOf<"json">();
    expectTypeOf<Column.TagOf<Review["version"]>>().toEqualTypeOf<never>();
    expectTypeOf<Column.Untagged<Review["version"]>>().toEqualTypeOf<Version>();
    expectTypeOf<Column.JsonSchemaOf<Review["version"]>>().toEqualTypeOf<typeof VersionShape>();
  });

  test("a sort-keyed json ref orders and compares with decoded values; min/max stay refused; eq stays by value", () => {
    void Review.order((r) => r.version, "desc");
    void Review.where((r) => r.version.gt(new Version(1, 9, 0)));
    void Review.where((r) => r.scored.lte({ meta: { points: 1 }, tags: [] }));
    void Review.where((r) => r.version.eq(new Version(1, 9, 0)));
    void Review.where((r) => r.version.at("major").gt(1));
    void Review.where((r) => Condition.composite(r.version, r.id).lt([new Version(2, 0, 0), 9]));
    // through a singular path, the same surface
    class Detail extends Model.define("Detail", "details", { id: Column.Int32, version: Release, plain: Column.Json(VersionShape) }).base() {}
    class Job extends Model.define("Job", "jobs", { id: Column.Int32 }).base() {
      detail = Association.hasOne(Detail);
    }
    void Job.order((j) => j.detail.version);
    void Job.where((j) => j.detail.version.gt(new Version(1, 0, 0)));
    void Job.where((j) => Condition.composite(j.detail.version, j.id).gt([new Version(1, 0, 0), 1]));
    // @ts-expect-error a json column through a path still has no order without a sort key
    void Job.order((j) => j.detail.plain);
    // @ts-expect-error min is refused under a sort key
    void Review.min((r) => r.version);
    // @ts-expect-error max likewise
    void Review.max((r) => r.scored);
    // @ts-expect-error a json column without a sort key still has no order
    void Review.order((r) => r.plain);
    // @ts-expect-error nor a comparison
    void Review.where((r) => r.plain.gt(new Version(1, 0, 0)));
  });

  test("the pick is typed from the schema: a subtree or an unknown key fails to compile", () => {
    // @ts-expect-error a subtree yields a json value, which has no order
    void Column.Json(Nested).pipe(Column.sortKey((stored) => stored.at("meta")));
    // @ts-expect-error not a key of the shape
    void Column.Json(Nested).pipe(Column.sortKey((stored) => stored.at("nope")));
    // @ts-expect-error a scalar base takes no sort key
    void Column.String.pipe(Column.sortKey((stored) => stored.at("x")));
    void Column.Json(Nested).pipe(Column.sortKey((stored) => stored.at("tags", 0)));
  });
});
```

- [ ] **Step 3: Run both to verify they fail**

Run: `pnpm vitest run tests/runtime/sort-key.test.ts tests/types/sort-key.test-d.ts`
Expected: FAIL: `Column.sortKey is not a function`; `Property 'sortKey' does not exist`.

- [ ] **Step 4: `SortKey.ts` and `Column.sortKey`**

Create `src/model/SortKey.ts`:

```ts
import type { Schema } from "effect";
import type Column from "./Column.js";
import type JsonShape from "./JsonShape.js";
import type Orm from "../Orm.js";

/** The types of `Column.sortKey`'s pick surface. The pick receives the
 * json base's stored shape as a ref with `at`, typed from the schema
 * exactly as the query-site `at` is (the same JsonShape walk), and returns
 * one path or a tuple of paths. A subtree pick fails to compile here for
 * the same reason it does in a query. The runtime half lives in Column.ts
 * (it needs only jsonFieldAt and jsonPathOutput). */
namespace SortKey {
  /** One stored path and the leaf's output column, what the column stores
   * and what the relation turns into an `orm.json.at` operand. */
  export type Path = {
    readonly path: readonly (string | number)[];
    readonly output: Column.Any;
  };
  export type Pick = Path | readonly [Path, ...Path[]];

  type PathToken<N> = N extends Schema.Top
    ? JsonShape.Leaf<N> extends "subtree"
      ? Orm.TypeError<"This path yields a json value; a sort key orders by a scalar field">
      : JsonShape.Leaf<N> extends "text" | "float64" | "boolean"
        ? Path
        : Orm.TypeError<"The schema says nothing scalar at this path">
    : Orm.TypeError<"The schema says nothing scalar at this path">;

  type TypedRefs<S extends Schema.Top> = {
    at<K1 extends JsonShape.Keys<S>>(k1: K1): PathToken<JsonShape.NodeAt<S, K1>>;
    at<K1 extends JsonShape.Keys<S>, K2 extends JsonShape.Keys<JsonShape.NodeAt<S, K1>>>(
      k1: K1,
      k2: K2,
    ): PathToken<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>>;
    at<
      K1 extends JsonShape.Keys<S>,
      K2 extends JsonShape.Keys<JsonShape.NodeAt<S, K1>>,
      K3 extends JsonShape.Keys<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>>,
    >(
      k1: K1,
      k2: K2,
      k3: K3,
    ): PathToken<JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>, K3>>;
    at<
      K1 extends JsonShape.Keys<S>,
      K2 extends JsonShape.Keys<JsonShape.NodeAt<S, K1>>,
      K3 extends JsonShape.Keys<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>>,
      K4 extends JsonShape.Keys<JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>, K3>>,
    >(
      k1: K1,
      k2: K2,
      k3: K3,
      k4: K4,
    ): PathToken<
      JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<JsonShape.NodeAt<S, K1>, K2>, K3>, K4>
    >;
  };

  type FreeformRefs = {
    at(...path: readonly [string | number, ...(string | number)[]]): Path;
  };

  /** The pick's argument for a json base declared with schema `S`; `never`
   * for anything else, so a scalar base fails to compile. */
  export type Refs<S> = S extends Schema.Top
    ? JsonShape.IsFreeform<S> extends true
      ? FreeformRefs
      : TypedRefs<S>
    : never;
}

export default SortKey;
```

In `src/model/Column.ts`, add `import type SortKey from "./SortKey.js";` to the imports, add `readonly sortKey?: readonly SortKey.Path[];` to `Info` with the doc bullet `- \`sortKey\` — a json column's declared order (\`Column.sortKey\`), the stored paths in priority order.`, add `if (Array.isArray(merged["orm/sortKey"])) out.sortKey = merged["orm/sortKey"] as readonly SortKey.Path[];` to `info` beside the `orm/order` line, and insert after `decodeTo`:

```ts
  // -------------------------------- sort keys --------------------------------
  const sortKeyPathSym = Symbol("orm.sortKey.path");

  /** The runtime of the pick surface: `at` validates the path against the
   * column's own schema here, at declaration, and yields a token carrying
   * the path and the leaf's output column. */
  const sortKeyRefs = (column: Any) => ({
    at: (...path: readonly (string | number)[]): SortKey.Path & { readonly [sortKeyPathSym]: true } => {
      if (path.length === 0) throw new Error(`Column.sortKey: at needs at least one path step.`);
      const shown = path.join(".");
      const field = jsonFieldAt(column, path);
      if (field === "subtree")
        throw new Error(
          `Column.sortKey: path "${shown}" yields a json value; a sort key orders by a scalar field.`,
        );
      if (field === undefined)
        throw new Error(`Column.sortKey: the schema says nothing about path "${shown}".`);
      return { path, output: field === "freeform" ? String : jsonPathOutput(field), [sortKeyPathSym]: true };
    },
  });

  const isSortKeyPath = (value: unknown): value is SortKey.Path =>
    value !== null && typeof value === "object" && sortKeyPathSym in value;

  /** Declares an order over a json base's stored shape:
   * `Column.Json(Shape).pipe(Column.sortKey((stored) => stored.at("points")))`
   * or a tuple of paths, ordered lexicographically. Usable on a plain json
   * column or on a custom column over one; piped inside `Column.Nullable`.
   * The paths are validated against the schema here, at declaration. The
   * relation lowers them through `orm.json.at`: `order` emits one entry per
   * path, `gt`/`lt` compare the paths read off the encoded value (one path
   * directly, a tuple through `Condition.composite`), `eq`/`in`/group stay
   * by value, `min`/`max` are refused by name. A scalar base is refused:
   * it orders as itself. */
  export const sortKey =
    <S extends Any & { readonly Type: Brand.Brand<"orm/json"> }>(
      pick: (stored: SortKey.Refs<JsonSchemaOf<S["Type"]>>) => SortKey.Pick,
    ) =>
    (column: S): Schema.brand<S["Rebuild"], "orm/sortKey"> => {
      if (nullableMember(column.ast as Parameters<typeof nullableMember>[0]) !== undefined)
        throw new Error(`Column.sortKey: pipe it onto the json column, inside Column.Nullable.`);
      const kind = info(column).kind;
      if (kind !== "json")
        throw new Error(
          `Column.sortKey declares an order over a json base's stored shape; this column is ` +
            `${kind === undefined ? "not a column constructor" : constructorNames[kind]}, which orders as itself.`,
        );
      const picked = pick(sortKeyRefs(column) as never) as unknown;
      const paths = Array.isArray(picked) ? picked : [picked];
      if (paths.length === 0) throw new Error(`Column.sortKey: an empty tuple orders by nothing; pick at least one path.`);
      for (const path of paths)
        if (!isSortKeyPath(path))
          throw new Error(`Column.sortKey: the pick must return a path from \`at\` (or a tuple of them).`);
      const stored: readonly SortKey.Path[] = (paths as readonly SortKey.Path[]).map((p) => ({ path: p.path, output: p.output }));
      return column.annotate({ "orm/sortKey": stored }).pipe(Schema.brand("orm/sortKey")) as Schema.brand<
        S["Rebuild"],
        "orm/sortKey"
      >;
    };
```

`String` inside the namespace is `Column.String` (the text column), which is what a freeform path reads as, the same as `jsonPredicatesFor`'s `Column.String`. The constraint on `S` (its `Type` carries the `orm/json` brand) is what makes `Column.String.pipe(Column.sortKey(...))` fail to compile; a `Nullable` wrapper's `Type` includes `null` and fails it too, so both runtime refusals are reachable only past the types.

- [ ] **Step 5: The channel in `Relation.ts`**

Add after `refuseDeclaredAggregate` (line 2237):

```ts
/** On a ref over a sort-keyed json column: the `orm.json.at` operands in
 * priority order, and the reader of a decoded value's row (the value is
 * encoded through the column to its canonical text, parsed, and each path
 * read; a missing path is null, SQL's NULL). */
const sortKeySym = Symbol("orm.ref.sortKey");
type SortKeyChannel = {
  readonly operands: readonly Query.StatementOperand[];
  readonly row: (value: unknown) => readonly unknown[];
  readonly what: string;
};
const readPath = (value: unknown, path: readonly (string | number)[]): unknown => {
  let current = value;
  for (const step of path) {
    if (current === null || typeof current !== "object") return null;
    current = Array.isArray(current)
      ? current[Number(step)]
      : (current as { readonly [key: string]: unknown })[String(step)];
    if (current === undefined) return null;
  }
  return current;
};
/** The channel for a sort-keyed column: own (`wrap` is identity, the
 * operands are the `orm.json.at` nodes) or through a singular path
 * (`wrap` pushes each node inside the path's scalar select, the way
 * `pathRef` pushes `among`). */
const sortKeyChannel = (
  what: string,
  column: string,
  schema: Column.Any,
  paths: readonly { readonly path: readonly (string | number)[]; readonly output: Column.Any }[],
  wrap: (operand: Query.LocalOperand) => Query.StatementOperand = (operand) => operand,
): SortKeyChannel => {
  const operands = paths.map((p) =>
    wrap(Derived.node(Derived.at, { path: p.path }, { column }, "json", p.output, what)),
  );
  const row = (value: unknown): readonly unknown[] => {
    if (isRefShaped(value))
      throw new Error(`${what}: comparing a sort-keyed column against another column isn't supported; compare against a value.`);
    const text = Column.encode(schema, value);
    if (text === null || text === undefined) return paths.map(() => null);
    const stored = JSON.parse(text as string) as unknown;
    return paths.map((p) => readPath(stored, p.path));
  };
  return { operands, row, what };
};
const sortKeyOperators = (channel: SortKeyChannel) => {
  const compare =
    (op: "gt" | "gte" | "lt" | "lte") =>
    (value: unknown): Query.Condition => {
      const row = channel.row(value);
      return channel.operands.length === 1
        ? { operand: channel.operands[0]!, op, value: row[0] }
        : { composite: channel.operands, op, value: row };
    };
  return {
    [sortKeySym]: channel,
    gt: compare("gt"),
    gte: compare("gte"),
    lt: compare("lt"),
    lte: compare("lte"),
  };
};
```

`Derived` is already imported in Relation.ts (it builds `among`). `isRefShaped` is Task 5's helper; if `composite` was moved below line 1949, both helpers sit near each other.

In `whereRefs`'s column body (2306-2336), replace `return { ...base, ...jsonSugar };` with:

```ts
        const sortKey = schema === undefined ? undefined : Column.info(schema).sortKey;
        const sorted =
          sortKey === undefined ? {} : sortKeyOperators(sortKeyChannel(what, column, schema, sortKey));
        return { ...base, ...jsonSugar, ...sorted };
```

Through a singular path: in `pathRef` (2155-2182), after the `positional` constant and before `return scalarRef(...)`, add

```ts
        const schema = Reflect_.of(target).columns[prop];
        const sortKey = schema === undefined ? undefined : Column.info(schema).sortKey;
        const sorted =
          sortKey === undefined || schema === undefined
            ? undefined
            : sortKeyChannel(what, column, schema, sortKey, (operand) => ({
                scalar: { ...node, select: { operand } },
              }));
```

and pass `sorted` as a new trailing argument of the `scalarRef(...)` call. In `scalarRef` (1996-2030) add the trailing parameter `sorted?: SortKeyChannel` and, after the `...operatorsFor(operand, schema, classifyOuter, positional),` spread in its returned object, add `...(sorted === undefined ? {} : sortKeyOperators(sorted)),`.

In `ScalarRef`'s json arm (641-651, as Task 2 left it) replace `readonly [unorderableSym]: true;` inside the json branch with the sort-key gate:

```ts
      readonly [jsonRefSym]: true;
    } & (HasSortKey<T> extends true
      ? {
          gt(value: Column.Untagged<NonNullable<T>>): WhereExpr;
          gte(value: Column.Untagged<NonNullable<T>>): WhereExpr;
          lt(value: Column.Untagged<NonNullable<T>>): WhereExpr;
          lte(value: Column.Untagged<NonNullable<T>>): WhereExpr;
        }
      : { readonly [unorderableSym]: true })
```

(a sort-key comparison takes a value, never a ref, so no `RefOf` arm).

In `componentOf` (Task 5), replace the `// Task 7: a sort-keyed json ref expands here.` line with (this sits before the `positionalSym` branch, so a sort-keyed column, own or through a path, expands to its path operands, scalars included):

```ts
  if (sortKeySym in ref) {
    const channel = (ref as { [sortKeySym]: SortKeyChannel })[sortKeySym];
    return { operands: channel.operands, values: channel.row };
  }
```

(If `componentOf` sits above `sortKeySym`'s declaration in the file, move the composite block below the channel; the order within the module is not load-bearing.)

Replace `orderEntryOf` (3662-3684) with:

```ts
  const orderEntriesOf = (
    pick: (refs: any) => any,
    direction: "asc" | "desc",
    nulls?: "first" | "last",
  ): readonly Query.OrderEntry[] => {
    const picked = pick(whereRefs(model));
    const placement = nulls === undefined ? {} : { nulls };
    // A sort-keyed json column sorts by its paths in priority order, all in
    // the query's direction; a declaration-ordered column (own or through
    // a path) by the positional operand; then a derived ref, a scalar, a
    // bare column.
    if (picked !== null && typeof picked === "object" && sortKeySym in picked)
      return (picked[sortKeySym] as SortKeyChannel).operands.map((operand) => ({ operand, direction, ...placement }));
    if (picked !== null && typeof picked === "object" && positionalSym in picked)
      return [{ operand: picked[positionalSym](), direction, ...placement }];
    if (picked !== null && typeof picked === "object" && operandSym in picked)
      return [{ operand: picked[operandSym], direction, ...placement }];
    if (picked !== null && typeof picked === "object" && scalarSym in picked)
      return [{ operand: { scalar: picked[scalarSym] }, direction, ...placement }];
    if (picked !== null && typeof picked === "object" && columnSym in picked)
      return [{ operand: { column: picked[columnSym] }, direction, ...placement }];
    throw new Error(
      `order on model ${Reflect_.of(model).name} picks a column ref or an ` +
        `association scalar (an aggregate over a plural member, or a ` +
        `singular path's column).`,
    );
  };
```

and change the two callers: line 3936 to `order: [...state.order, ...orderEntriesOf(pick, direction, options?.nulls)],` and line 3745 to `order: [...pstate.order, ...orderEntriesOf(pick, direction, options?.nulls)],`.

Replace `refuseDeclaredAggregate` (2230-2237) with:

```ts
const refuseDeclaredAggregate = (model: any, prop: string, verb: string): void => {
  if (verb !== "min" && verb !== "max") return;
  if (declaredOrder(model, prop) !== undefined)
    throw new Error(
      `${verb} over "${prop}" is refused: the column declares its order ` +
        `(Column.declarationOrder), and ${verb} would return a position, ` +
        `not the literal.`,
    );
  const schema = Reflect_.of(model).columns[prop];
  if (schema !== undefined && Column.info(schema).sortKey !== undefined)
    throw new Error(
      `${verb} over "${prop}" is refused: the column declares a sort key ` +
        `(Column.sortKey), and ${verb} would return a path's value, not the column's.`,
    );
};
```

- [ ] **Step 6: Run the two files**

Run: `pnpm vitest run tests/runtime/sort-key.test.ts tests/types/sort-key.test-d.ts`
Expected: PASS, 9 runtime tests and 3 type tests.

If the `hasOne` option name differs from `{ foreignKey: "jobId" }` (read `tests/helpers/models.ts` for how `User.profile` is declared), use the fixture's spelling.

If the `min`/`max` refusal test does not throw for `Review.on(...).max(...)`, the pick went through a caller that passes a descriptive string as `verb` (see `aggregablePick`'s callers at 2085 and 2632, a pre-existing quirk recorded in the slice 2 ledger); `Relation.max` goes through `aggRefsFor` (3453) with the literal verb, so the pin should hold there. Do not widen the fix beyond the pin.

- [ ] **Step 7: The PGlite parity pins**

In `tests/integration/kysely.test.ts`, inside the `"custom columns on real SQL"` describe from Task 4, add a `Scored` column and a test:

```ts
  class Rating {
    constructor(readonly points: number, readonly note: string) {}
  }
  const Score = Column.Json(Schema.Struct({ points: Schema.optional(Schema.Number), note: Schema.String })).pipe(
    Column.decodeTo(Schema.instanceOf(Rating), {
      decode: (s) => new Rating(s.points ?? 0, s.note),
      encode: (r) => ({ points: r.points, note: r.note }),
    }),
    Column.sortKey((stored) => stored.at("points")),
  );
  const Versioned = Column.Json(
    Schema.Struct({ major: Schema.Number, minor: Schema.Number, patch: Schema.Number }),
  ).pipe(
    Column.decodeTo(Schema.instanceOf(Version), {
      decode: (s) => new Version(s.major, s.minor, s.patch),
      encode: (v) => ({ major: v.major, minor: v.minor, patch: v.patch }),
    }),
    Column.sortKey((stored) => [stored.at("major"), stored.at("minor"), stored.at("patch")]),
  );
  class Scored extends Model.define("Scored", "scored", {
    id: Column.Int32,
    score: Score,
    version: Versioned,
  }).base() {}

  test("sort keys: order and comparison agree with the matcher, including a missing path", async () => {
    await sql`create table scored (id integer primary key, score jsonb not null, version jsonb not null)`.execute(db);
    await sql`insert into scored (id, score, version) values
      (1, '{"points":80,"note":"b"}', '{"major":1,"minor":9,"patch":0}'),
      (2, '{"points":95,"note":"a"}', '{"major":1,"minor":10,"patch":0}'),
      (3, '{"note":"c"}', '{"major":2,"minor":0,"patch":0}')`.execute(db);
    const fake = new FakeAdapter({ scored: await db.selectFrom("scored").selectAll().execute() }, { models: [Scored] });
    for (const executor of [adapter, fake]) {
      const on = Scored.on(executor);
      expect((await on.order((s) => s.score).all()).map((s) => s.id)).toEqual([1, 2, 3]);
      expect((await on.order((s) => s.score, "desc").all()).map((s) => s.id)).toEqual([3, 2, 1]);
      expect((await on.order((s) => s.version, "desc").all()).map((s) => s.id)).toEqual([3, 2, 1]);
      expect((await on.where((s) => s.score.gt(new Rating(85, ""))).all()).map((s) => s.id)).toEqual([2]);
      expect((await on.where((s) => s.version.gt(new Version(1, 9, 0))).all()).map((s) => s.id).sort()).toEqual([2, 3]);
      expect((await on.where((s) => s.score.lt(new Rating(1000, ""))).all()).map((s) => s.id).sort()).toEqual([1, 2]);
    }
    capturedSql.length = 0;
    await Scored.on(capturing).order((s) => s.version, "desc").all();
    expect(capturedSql.join("\n")).toMatch(/order by \(.*#>>.*major.*\)::float8 desc, \(.*minor.*\)::float8 desc, \(.*patch.*\)::float8 desc/s);
  });
```

If the emitted cast type is not `float8` (read `postgresTypes` in kysely.ts 333-347 for `float64`), pin the name that table gives.

- [ ] **Step 8: Run the integration file, then the full suite and typecheck**

Run: `pnpm vitest run tests/integration/kysely.test.ts -t "custom columns" && pnpm test && pnpm typecheck`
Expected: PASS; every test passes (Task 6's count plus 13), typecheck clean. `tests/runtime/declaration-order.test.ts` and `tests/types/json.test-d.ts` ("json has no order") still pass.

- [ ] **Step 9: Stop for the user to commit**

Report the test count.

---

### Task 8: The record, the doc move, the review, and memory

**Files:**
- Move: `docs/designing/custom-columns.md` to `docs/implemented/custom-columns.md` (`git mv`)
- Modify: `docs/implemented/custom-columns.md` (status line, "As built, slice 2" section, sequencing marks)
- Modify: every doc that links `custom-columns.md` (`grep -rln "custom-columns.md" docs`): `docs/gaps.md:331-345`, `docs/designing/driver-dates.md`, `docs/implemented/json.md`, `docs/implemented/plugins.md`, `docs/implemented/derived-values.md` if it links, `docs/superpowers/plans/2026-10-13-custom-columns-slice-1.md`
- Modify: `docs/implemented/plugins.md:263-310` (an update note recording the new plugin)
- Modify: memory `custom-columns-derived-values.md` and `MEMORY.md`

- [ ] **Step 1: Move the doc and fix every link**

Run `git mv docs/designing/custom-columns.md docs/implemented/custom-columns.md`, then `grep -rn "custom-columns.md" docs` and rewrite each relative link so it resolves: from `docs/designing/*.md` the path is `../implemented/custom-columns.md`; from `docs/implemented/*.md` it is `custom-columns.md`; from `docs/gaps.md` it is `implemented/custom-columns.md`; from `docs/superpowers/plans/*.md` it is `../../implemented/custom-columns.md`. Change the gaps.md entry's lead (line 331) from `*Designed 2026-07-31, re-evaluated ...` to `*Built 2026-10-13 ([custom-columns.md](implemented/custom-columns.md)): a custom column is an effect codec piped onto a base column ...` keeping the rest of the sentence.

- [ ] **Step 2: The status line and the as-built section**

In `docs/implemented/custom-columns.md`, change the status line (line 3) to `Status: BUILT 2026-10-13 in two slices (the codec primitive, then the public surface); the "As built" sections at the end are the record. Date: 2026-07-31, revised ...` keeping the dates. In the sequencing list, mark items 2 to 6 `(built, below)` the way item 1 is.

Insert before `## Sequencing & testing obligations`, after the slice 1 section:

```markdown
## As built, slice 2 (2026-10-13)

The public surface, on the primitive slice 1 built. Deviations from the
text above, each with its reason:

- **`Column.decodeTo`** is the pipeable the declaration section shows,
  typed `(target, { decode, encode }) => (base) => Column.DecodedTo<Base,
  Target>`; the base's type reaches `decode`'s parameter through the pipe
  (probed, not assumed). The thrown-decode label is `Column.decodeTo over
  <base constructor>`, since a column does not know its property name;
  the struct decode names the property around it. A `Nullable` base and a
  base with no kind are refused at declaration. `orm/numeric` and
  `orm/encodeSubset` ride onto the codec; literals and a declared order do
  not. **`like`** follows the decoded type being a string (an Email column
  keeps it; an RRule column never had it), not the presence of a codec:
  a string-decoded custom column is text on both sides, so it is not the
  leak the section above describes.
- **The kind channel.** `IsComparable<V, Kind>` and `IsOrderable<V, Kind>`
  read the brand; `RefOperators`, `ColumnRef`, and `DerivedRef` carry the
  kind parameter so a json path's leaf (unbranded, kinded by the
  derivation) is judged by its kind. `OrderedColumnRef` carries the
  min/max gate and the six value constraints that named `OrderableValue`
  are gone with it. Boolean orders but never compares, as before. A
  `sum`/`avg` pick admits any ref whose kind phantom is `int16`, `int32`,
  `int64`, `float32`, or `float64`; `numeric` stays out as it is today.
  `Naming.ColumnCompatible` and `Serialize.Value` are the
  kind rules the seams section describes; a literal column keeps its
  literals in the serialized type because its decoded type already is its
  wire type.
- **The json column on the primitive.** A `Schema.String` codec whose
  target is an identity declaration with one job, the stored-null flag
  (`Column.jsonNullAsNull` annotates the declaration node, which is the
  codec's own top node, so the pipe needs no rebuild). Decode parses and
  runs the schema with unknown keys preserved inside the primitive's
  `decode`; encode is the schema's encode then canonical text. The schema
  rides as the `orm/jsonSchema` annotation and `Column.jsonSchema` finds
  it through encoding links, which is how a custom column over a json base
  gets `at`, `contains`, and `has`. `orm/encode`, `Info.encode`, and
  `Column.jsonEncoder` are deleted: `Column.encode` is the schema's own
  encode or identity for every column, and `Serialize.column` serializes a
  json-kind column as the parsed canonical text of its wire form. The
  phantom slot became an object, `{ schema }` on a json column and
  `{ schema, decoded }` on a custom column over one, so `Untagged` yields
  the decoded type.
- **`Condition.composite`** takes any ref `order` accepts: own columns,
  derived refs, association scalars, declaration-ordered columns (the
  value lowers to its position), and sort-keyed json columns (expanded to
  their paths). The one refusal is a ref on the right: the IR has no
  same-scope column-vs-column arm anywhere, and the outer-ref twin waits
  for a case. What made scalar components cheap is an IR change rather
  than seven plugin patches: `Query.Condition.operands` and
  `withOperands` are the one way a walker reaches what a condition
  compares, so every walker over nested conditions (the three scope
  plugins, the subquery and scalar cures, the capability gates, the kysely
  qualifier and aliaser) reads them instead of enumerating arm shapes, and
  a future arm with operands is added in those two functions only. The
  scalar cure (`lower-scalar-aggregates`) refuses a scalar inside a row
  comparison by name, the partial-cure rule. The kysely adapter declares
  `compositeComparisons` on all three dialects; SQLite's row values take
  `IN` only against a subquery, so its `IN` arm is spelled with `VALUES`
  (untested, no SQLite runs in the suite; Postgres and MySQL take the
  tuple list). `lower-composite-comparisons` remains the cure for an
  adapter without the capability. The matcher decides each pair with the
  adapter's `eq` evaluator and the operator's own, so overrides apply.
  The ref's `positionalSym` now carries the whole `Positional` record
  (literals included) so `composite` and the positional comparisons share
  one lookup.
- **`Column.sortKey`** validates its paths at declaration (earlier than
  the define-time refusal the section above planned, and for the same
  reason: the column has its schema in hand), stores `{ path, output }`
  per path under `orm/sortKey`, and the relation builds the `orm.json.at`
  operands when the ref is built: own columns directly, columns through a
  singular association path with each node pushed inside the path's
  scalar select, the way `among` travels. Both order, compare, and serve
  as composite components.
```

- [ ] **Step 3: Record the plugin**

In `docs/implemented/plugins.md`, add after the 2026-07-11 update notes (after line 309):

```markdown
*(Update 2026-10-13: `@repo/orm/plugins/lower-composite-comparisons` shipped
with custom-columns slice 2 ([custom-columns.md](custom-columns.md) "As
built, slice 2"): the cure for the `compositeComparisons` gate, a
row-value comparison rewritten as its or-tree, equivalent under
three-valued logic and pinned row by row against the native arm on the
same null table. It contributes the capability; the kysely adapter
declares it natively on all three dialects, so the plugin serves
hand-written adapters. The same slice added `Query.Condition.operands`
and `withOperands`, the one way a walker reaches a condition's operands:
every plugin walker here reads them now, so a new arm with operands never
needs a plugin patch.)*
```

- [ ] **Step 4: Run the independent review**

Run `/code-review` over the working tree diff at high effort, fix every finding with a failing test first where the finding is behavioral, and rerun `pnpm test && pnpm typecheck`.

- [ ] **Step 5: Update memory**

In `/Users/patrickw/.claude2/projects/-Users-patrickw-Projects-orm2/memory/custom-columns-derived-values.md`, add a line recording slice 2 as built: the test count, the plan path, the doc move, and the deviations listed in the as-built section (`Query.Condition.operands`/`withOperands` as the walker contract, SQLite `VALUES` spelling untested, `like` rule, sort key at declaration, json on the primitive with `orm/jsonSchema`, `Positional` on the ref). Replace the `NEXT:` note with the remaining follow-ups: a ref on the right of a composite (the outer-ref twin of the arm), the MySQL and SQLite json bindings json.md still lists. Update the index line in `MEMORY.md` to say slices 1 and 2 are built and the design moved to docs/implemented.

- [ ] **Step 6: Stop for the user to commit**

Report the final test count and the list of files changed.
