# Custom Columns Slice 1: The Codec Primitive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Status:** executed inline 2026-10-13, all five tasks plus the review fix and three review minors; 890 tests, typecheck clean; record in `docs/implemented/custom-columns.md` "As built, slice 1". Uncommitted at hand-off.

**Goal:** Build the one codec primitive every column family shares, move the temporal columns onto it with text-only decoders, make the wire-form contract one loud refusal at the binder and the group key, and key group buckets by wire form through the column, all behavior-preserving on the existing suite except for instance decoding.

**Architecture:** A column becomes an effect `decodeTo` codec from a wire node to a decoded value with the kind annotation and brand re-applied; `Column.encode` runs the codec's own encode direction. A `Wire` module owns the "wire values are JSON" check, applied by the kysely binder and by the group-key container. A `Buckets` class over `RecordTuple.Map` keys buckets by each component's wire form and exposes decoded keys, so nothing registers a class anywhere. `TemporalValues` shrinks to `compare` once no seam recognizes a Temporal value by sight.

**Tech Stack:** TypeScript, effect v4 (`Schema.decodeTo`, `SchemaGetter`, `SchemaIssue`), record-tuple, vitest, PGlite for the integration pins.

**Spec:** `docs/designing/custom-columns.md`, sections "One codec primitive", "The seams, as built", "Two live gaps", and sequencing step 1. Steps 2 to 6 of that sequencing (`Column.decodeTo`, the kind-based schema seam, `Condition.composite`, `Column.sortKey`, the brand) are a second plan written after this one lands.

## Global Constraints

- Never commit. The user commits after each task; every task ends with a "stop for the user to commit" step.
- Writing style (memory `writing-style.md`): no em dashes, no all-caps emphasis, plain voice, in code comments and docs alike.
- Only properly formed tests live in the repo (memory `scratch-tests-not-in-codebase.md`); no probes left behind.
- Constructors on the authoring surface, kind strings inside (memory `constructors-not-kind-strings.md`).
- Baseline: 870 tests pass, `pnpm typecheck` clean. `pnpm lint` cannot run (no eslint config in the repo, pre-existing).
- Type-level surfaces stay unchanged in this slice: `OrderableValue`, `Naming.ColumnCompatible`, and `Serialize.Value` keep their Temporal arms. They move in the second plan.
- The json column stays on its declared schema with `orm/encode` in this slice; only `Column.encode`'s lookup order changes (codec first, annotation second).

## Review Focus

1. An `in` list whose elements include a class instance reaches the kysely binder: the refusal must name the offending element's constructor, not the array. Pinned in Task 1.
2. A nullable temporal column round-trips null in both directions through the codec union, and encoding a Temporal through the wrapper still yields ISO text. Pinned in Task 2.
3. A group whose key is null (a nullable column) buckets under null and `get(null)` finds it. Pinned in Task 3.
4. A JS Date handed to a bucket lookup on a column with no codec (a text column, where `Column.encode` is identity) is refused naming `Date` and the key, instead of being interned as an empty object. A Date in a temporal column's row is refused earlier, at decode. Pinned in Task 3.
5. Two rows whose json key text differs only in key order share one bucket, and `get` with a plain object finds it, since the wire key is canonical text. Pinned in Task 3.

---

### Task 1: The wire-form check, and the binder's generalized refusal

**Files:**
- Create: `src/query/Wire.ts`
- Modify: `src/adapters/kysely.ts:30-50` (the imports and `bindValue`)
- Test: `tests/runtime/wire.test.ts` (new), `tests/integration/kysely.test.ts:2310-2328`

**Interfaces:**
- Produces: `Wire.isJson(value: unknown): boolean` and `Wire.assert(value: unknown, position: string): void`, default-exported namespace `Wire` from `src/query/Wire.ts`. Task 3 calls `Wire.assert` at the group key. The refusal message always contains the word `unencoded`.

- [x] **Step 1: Write the failing unit test**

Create `tests/runtime/wire.test.ts`:

```ts
import { describe, expect, test } from "vitest";
import Wire from "../../src/query/Wire.js";

// The wire-form contract: rows, condition values, group keys, and update
// changes are JSON values. Anything else never went through its column's
// codec, and is refused by name rather than stringified into something the
// database silently mismatches.

class Money {
  constructor(readonly cents: number) {}
}

describe("Wire.isJson", () => {
  test("accepts JSON values, bigint included", () => {
    for (const value of [null, "text", 1, 1.5, NaN, true, 10n, [], [1, "a", null], {}, { a: [{ b: 2 }] }])
      expect(Wire.isJson(value)).toBe(true);
  });

  test("refuses instances, Dates, Temporal values, undefined, functions, symbols, at any depth", () => {
    for (const value of [
      new Money(5),
      new Date(0),
      Temporal.Instant.from("2026-01-01T00:00:00Z"),
      undefined,
      () => 1,
      Symbol("s"),
      [1, new Money(5)],
      { a: { b: new Date(0) } },
    ])
      expect(Wire.isJson(value)).toBe(false);
  });
});

describe("Wire.assert", () => {
  test("passes JSON through silently", () => {
    expect(() => Wire.assert({ a: [1, "b"] }, "test")).not.toThrow();
  });

  test("names the first offending leaf and the position, and says unencoded", () => {
    expect(() => Wire.assert(new Money(5), "KyselyAdapter")).toThrow(
      /^KyselyAdapter: a Money instance reached the wire unencoded/,
    );
    expect(() => Wire.assert([1, new Date(0)], "KyselyAdapter")).toThrow(/a Date instance/);
    expect(() => Wire.assert({ at: Temporal.Instant.from("2026-01-01T00:00:00Z") }, "x")).toThrow(
      /an Instant instance/,
    );
    expect(() => Wire.assert(undefined, "x")).toThrow(/undefined reached the wire/);
  });
});
```

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run tests/runtime/wire.test.ts`
Expected: FAIL, cannot resolve `../../src/query/Wire.js`.

- [x] **Step 3: Write `src/query/Wire.ts`**

```ts
// The wire-form contract (docs/designing/custom-columns.md, principle 4):
// a row, a condition value, a group key, and an update change are JSON
// values. Anything else at those positions is a value that never went
// through its column's codec at the door, and it is refused by name so a
// stray instance is never JSON.stringified into something the database
// silently mismatches (a class instance stringifies to its own fields and
// a text comparison returns zero rows with no error anywhere).
namespace Wire {
  /** Whether a value is a JSON value: null, a string, a number, a boolean,
   * a bigint (an int64 parameter), an array of JSON values, or a plain
   * object of them. A class instance, a Date, a Temporal value, a
   * function, a symbol, and undefined are not. */
  export const isJson = (value: unknown): boolean => offender(value) === none;

  /** Refuses a value that is not JSON, naming the first offending leaf
   * (so an instance inside an `in` list or under a key is the one named)
   * and the position. The message says "unencoded": the cure is always
   * the column's codec at the door. */
  export const assert = (value: unknown, position: string): void => {
    const found = offender(value);
    if (found === none) return;
    throw new Error(
      `${position}: ${describe(found)} reached the wire unencoded. Wire ` +
        `values are JSON; encode through the column at the door (Column.encode).`,
    );
  };

  // A sentinel distinct from every value, including undefined, which is
  // itself an offender.
  const none = Symbol("Wire.none");

  /** The first non-JSON leaf in a value, or `none`. */
  const offender = (value: unknown): unknown => {
    if (value === null) return none;
    switch (typeof value) {
      case "string":
      case "number":
      case "boolean":
      case "bigint":
        return none;
      case "object":
        break;
      default:
        return value;
    }
    if (Array.isArray(value)) {
      for (const element of value) {
        const found = offender(element);
        if (found !== none) return found;
      }
      return none;
    }
    const proto = Object.getPrototypeOf(value);
    if (proto !== null && proto !== Object.prototype) return value;
    for (const member of Object.values(value as object)) {
      const found = offender(member);
      if (found !== none) return found;
    }
    return none;
  };

  const describe = (value: unknown): string => {
    if (value === undefined) return "undefined";
    if (typeof value === "function") return "a function";
    if (typeof value === "symbol") return "a symbol";
    const name = (value as { constructor?: { name?: string } }).constructor?.name;
    return name ? `${/^[AEIOU]/.test(name) ? "an" : "a"} ${name} instance` : "a non-JSON value";
  };
}

export default Wire;
```

- [x] **Step 4: Run the unit test to verify it passes**

Run: `pnpm vitest run tests/runtime/wire.test.ts`
Expected: PASS, 4 tests.

- [x] **Step 5: Generalize the kysely binder**

In `src/adapters/kysely.ts`, replace the import of `TemporalValues` and the `bindValue` function (lines 32 to 50) with:

```ts
import Wire from "../query/Wire.js";

/** One value crossing into the driver, in WIRE form already: the builders
 * encode through the column at the door (Column.encode), so a temporal
 * value is canonical ISO text and a json value is canonical JSON text,
 * both of which Postgres parses for the compared column's type. Nothing
 * is recognized by shape here. A value that is not JSON (hand-built IR
 * carrying an instance where the IR is plain JSON) is a contract
 * violation and is refused by name rather than JSON.stringified into
 * something the database would mismatch silently or reject with a less
 * useful error. */
const bindValue = (value: unknown): unknown => {
  Wire.assert(value, "KyselyAdapter");
  return value;
};
```

Check that `TemporalValues` has no other use in the file (`grep -n TemporalValues src/adapters/kysely.ts` prints nothing).

- [x] **Step 6: Extend the integration pin**

In `tests/integration/kysely.test.ts`, replace the `describe("wire-form contract at the binder", ...)` block (lines 2310 to 2328) with:

```ts
describe("wire-form contract at the binder", () => {
  // The builders encode values at the door (Column.encode), so the IR is
  // plain JSON. Hand-built IR carrying an instance would otherwise be
  // JSON.stringified: a Temporal into a quoted ISO string Postgres rejects
  // with a cast error, a class instance into its own fields that a text
  // comparison mismatches with no error at all. Both are refused by name.
  const select = (value: unknown) =>
    adapter.select({
      type: "select",
      model: "User",
      table: "users",
      conditions: [{ operand: { column: "email" }, op: "eq", value }],
      order: [],
      includes: [],
    });

  test("a Temporal instance reaching the adapter unencoded is refused, not stringified", async () => {
    await expect(select(Temporal.Instant.from("2026-01-01T00:00:00Z"))).rejects.toThrow(
      /an Instant instance reached the wire unencoded/,
    );
  });

  test("a class instance is refused by name, including inside an in list", async () => {
    class Money {
      constructor(readonly cents: number) {}
    }
    await expect(select(new Money(5))).rejects.toThrow(/a Money instance reached the wire unencoded/);
    await expect(
      adapter.select({
        type: "select",
        model: "User",
        table: "users",
        conditions: [{ operand: { column: "email" }, op: "in", value: ["a@b.c", new Money(5)] }],
        order: [],
        includes: [],
      }),
    ).rejects.toThrow(/a Money instance reached the wire unencoded/);
  });
});
```

- [x] **Step 7: Run the full suite and typecheck**

Run: `pnpm test && pnpm typecheck`
Expected: 870 plus 5 new tests pass (4 unit, 1 added integration), typecheck clean.

- [x] **Step 8: Stop for the user to commit**

Report the test count. The user commits; never commit.

---

### Task 2: The codec primitive, the temporal columns on it, and text-only decoding

**Files:**
- Modify: `src/model/Column.ts:1-9` (imports), `:255-395` (the temporal section), `:920-934` (the `Info.encode` comment), `:1175-1185` (`Column.encode`)
- Modify: `src/plugins/translate-driver-dates.ts:84-111` (`convert`), and the module comment at lines 1-35
- Test: `tests/runtime/column-codec.test.ts:17-33`, `tests/runtime/temporal.test.ts:23-67` and `:140-158`, `tests/runtime/translate-driver-dates.test.ts:11-16`

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: a private `codec(wire, target, kind, label, { decode, encode })` in `Column.ts` returning `Schema.brand<Schema.decodeTo<To, From>, \`orm/${K}\`>`; the five temporal constructors built on it with the same exported names and value types as today; `Column.encode(column, value)` now encodes through the column's own codec when the column (or its `Nullable` member) carries an encoding link, else through `orm/encode`, else identity. `translate-driver-dates` emits ISO text.

- [x] **Step 1: Write the failing codec tests**

In `tests/runtime/column-codec.test.ts`, replace the file header comment (lines 6 to 8) and the `describe("Column.encode", ...)` block (lines 17 to 33) with:

```ts
// Column dispatch: a column is a codec from its wire form to its decoded
// value (the temporal columns are text codecs), the builders encode
// through it at the door, and execution surfaces compare wire forms with
// the column's declared KIND. No value is ever recognized by sight.
```

```ts
describe("Column.encode", () => {
  test("temporal columns encode to canonical ISO text through their codec", () => {
    expect(Column.encode(Column.Instant, Temporal.Instant.from("2026-01-01T00:00:00+00:00"))).toBe(
      "2026-01-01T00:00:00Z",
    );
    expect(Column.encode(Column.Duration, Temporal.Duration.from("P30D"))).toBe("P30D");
    expect(Column.encode(Column.PlainTime, Temporal.PlainTime.from("10:00"))).toBe("10:00:00");
  });

  test("a value the codec's target refuses is refused, not passed through", () => {
    // Text is the wire form, not a decoded value: the codec's own encode
    // direction validates the target first.
    expect(() => Column.encode(Column.Instant, "2026-01-01T00:00:00Z")).toThrow();
    expect(() => Column.encode(Column.Instant, new Date(0))).toThrow();
  });

  test("sees through Nullable; null, undefined, and no column are identity", () => {
    const nullable = Column.Nullable(Column.PlainDate);
    expect(Column.encode(nullable, Temporal.PlainDate.from("2026-01-01"))).toBe("2026-01-01");
    expect(Column.encode(nullable, null)).toBeNull();
    expect(Column.encode(Column.String, "text")).toBe("text");
    expect(Column.encode(undefined, { a: 1 })).toEqual({ a: 1 });
  });

  test("a column with no codec and no encoder is identity, a json column still encodes canonically", () => {
    expect(Column.encode(Column.Int32, 5)).toBe(5);
    expect(Column.encode(Column.Json(Schema.Struct({ b: Schema.Number, a: Schema.String })), { b: 1, a: "x" })).toBe(
      '{"a":"x","b":1}',
    );
  });
});
```

Add `import { Schema } from "effect";` at the top of the file.

- [x] **Step 2: Write the failing temporal decode tests**

In `tests/runtime/temporal.test.ts`, replace lines 7 to 10 (the module comment) with:

```ts
// Time is Temporal: one column constructor per database column type, each
// a text codec whose target is the Temporal class the ORM's own global
// provides. Decoders read database text only (the wire form); the
// matcher compares through Temporal's own total order.
```

Replace the first test (`"each column decodes database text and Temporal values"`, lines 24 to 67) with:

```ts
  test("each column decodes database text", async () => {
    const adapter = new FakeAdapter({
      events: [
        // the text spellings drivers hand back when configured to pass
        // temporal columns through: space separator, bare-hour offset
        {
          id: 1,
          at: "2026-01-01 12:30:00.123+00",
          on_day: "2026-01-01",
          wall: "2026-01-01 12:30:00.5",
          tod: "12:34:56.789",
          ended_at: null,
        },
        {
          id: 2,
          at: "2026-02-01 00:00:00+00",
          on_day: "2026-02-01",
          wall: "2026-02-01 08:15:00",
          tod: "23:59:59",
          ended_at: "2026-03-02T00:00:00Z",
        },
      ],
    });
    const [a, b] = await Event.on(adapter).order((e) => e.id).all();
    expect(a!.at).toBeInstanceOf(Temporal.Instant);
    expect(a!.at.toString()).toBe(iso);
    expect(a!.onDay.toString()).toBe("2026-01-01");
    expect(a!.wall.toString()).toBe("2026-01-01T12:30:00.5");
    expect(a!.tod.toString()).toBe("12:34:56.789");
    expect(a!.endedAt).toBeNull();
    expect(b!.at.toString()).toBe("2026-02-01T00:00:00Z");
    expect(b!.onDay.toString()).toBe("2026-02-01");
    expect(b!.wall.toString()).toBe("2026-02-01T08:15:00");
    expect(b!.endedAt).toBeInstanceOf(Temporal.Instant);
    expect(b!.endedAt!.toString()).toBe("2026-03-02T00:00:00Z");
  });

  test("a Temporal instance at decode is refused: the wire form is text", () => {
    // A driver parser that mints Temporal values itself hands the codec a
    // value that is not its wire form. The cure is the parser passing text
    // through (docs/designing/driver-dates.md), never a tolerant decoder.
    expect(() => Column.decode(Column.Instant, Temporal.Instant.from("2026-01-01T00:00:00Z"))).toThrow(
      /Expected string/,
    );
    expect(() => Column.decode(Column.Nullable(Column.PlainDate), Temporal.PlainDate.from("2026-01-01"))).toThrow();
    expect(Column.decode(Column.Nullable(Column.PlainDate), null)).toBeNull();
  });

  test("malformed text is a decode issue naming the column", () => {
    expect(() => Column.decode(Column.Instant, "not a date")).toThrow(/Column\.Instant: /);
    expect(() => Column.decode(Column.Duration, "P1X")).toThrow(/Column\.Duration: /);
  });
```

In the `"decode a Temporal.Duration or ISO-8601 text, but not a driver object"` test (lines 141 to 158), the FakeAdapter still normalizes an instance seed to text (the fixture stands in for a typed database), so keep its seeds; change its title to `"decodes ISO-8601 text, but not a driver object"` and replace the line `expect(TemporalValues.kindOf(a!.ran)).toBe("Temporal.Duration");` with `expect(a!.ran).toBeInstanceOf(Temporal.Duration);`.

At line 123, replace `expect(TemporalValues.kindOf(newest)).toBe("Temporal.Instant");` with `expect(newest).toBeInstanceOf(Temporal.Instant);`.

Leave the `TemporalValues` import for now; the last test in the file still uses `TemporalValues.compare` and Task 4 revisits it.

- [x] **Step 3: Run the tests to verify they fail**

Run: `pnpm vitest run tests/runtime/column-codec.test.ts tests/runtime/temporal.test.ts`
Expected: FAIL. `Column.encode(Column.Instant, "2026-...")` returns the text instead of throwing; `Column.decode(Column.Instant, instance)` returns the instance instead of throwing; the malformed-text message does not name the column.

- [x] **Step 4: Add the codec primitive to `Column.ts`**

In `src/model/Column.ts`, change the first import line to:

```ts
import { Effect, Option, Schema, SchemaGetter } from "effect";
```

Replace the temporal section from the comment `// values as canonical ISO text, which Postgres casts.` through the end of the `Duration` constructor (lines 255 to 391, keeping the `temporalKinds` table that follows) with the block below. Keep the long comment about `timestamptz` versus `timestamp` and the absence of `ZonedDateTime` (lines 256 to 279) verbatim at the top of it; only the code after `parsed` changes.

```ts
  /** Swallow-parse: Temporal `from` throws on malformed text; `compare`
   * turns that into UNKNOWN. */
  const parsed = <T>(parse: () => T): T | undefined => {
    try {
      return parse();
    } catch {
      return undefined;
    }
  };

  // ---------------------------- the codec primitive ----------------------------
  // Every column family is the same idea, "a codec from a wire node to a
  // decoded value, with a kind" (docs/designing/custom-columns.md "One
  // codec primitive"). This builds one: effect's `decodeTo` from the wire
  // schema to the target, the author's two functions as the transformation,
  // then the kind annotation and the `orm/<kind>` brand re-applied, because
  // the composed schema's top node is the TARGET's and would otherwise carry
  // neither. `Column.encode` runs the codec's own encode direction. A
  // throwing `decode` becomes a decode issue naming the column; `encode`
  // is not guarded, since it runs on values the type itself produced.

  const codec = <From extends Schema.Top, To extends Schema.Top, K extends Kind>(
    wire: From,
    target: To,
    kind: K,
    label: string,
    transformation: {
      readonly decode: (encoded: From["Type"]) => To["Encoded"];
      readonly encode: (decoded: To["Encoded"]) => From["Type"];
    },
  ): Schema.brand<Schema.decodeTo<To, From>, `orm/${K}`> =>
    kinded(
      wire.pipe(
        Schema.decodeTo(target, {
          decode: SchemaGetter.transformOrFail((input: From["Type"]) => {
            try {
              return Effect.succeed(transformation.decode(input));
            } catch (error) {
              return Effect.fail(
                new Issue.InvalidValue(Option.some(input), {
                  message: `${label}: ${error instanceof Error ? error.message : String(error)}`,
                }),
              );
            }
          }),
          encode: SchemaGetter.transform(transformation.encode),
        }),
      ),
      kind,
    );

  /** One Temporal column: a text codec whose target is the Temporal class
   * the ORM's own global provides (src/query/Temporal.ts installs it; the
   * interim before Temporal is native everywhere is short, so no second
   * implementation is tolerated and `instanceOf` is the guard). Decodes
   * database TEXT only, the wire form: `from` parses SQL spellings
   * natively (space separator, bare-hour offset). Encodes the canonical
   * ISO text `toString` gives, which Postgres casts. A driver that mints
   * Temporal values itself has its rows refused by the codec; the cure is
   * the parser passing text through (docs/designing/driver-dates.md). */
  const temporal = <K extends Kind, T extends { toString(): string }>(
    kind: K,
    type: (abstract new (...args: never[]) => T) & { readonly from: (text: string) => T },
    label: string,
  ) =>
    codec(Schema.String, Schema.instanceOf(type), kind, label, {
      decode: (text) => type.from(text),
      encode: (value) => value.toString(),
    });

  /** An absolute point in time, `timestamptz` (Postgres) / any UTC-stored
   * datetime. (Not ZonedDateTime: timestamptz stores NO zone, see the
   * section note.) */
  export const Instant = temporal("instant", Temporal.Instant, "Column.Instant");

  /** A wall-clock datetime with no zone, `timestamp` (without time zone).
   * (Not an Instant: without a zone it has no instant identity, see the
   * section note.) */
  export const PlainDateTime = temporal("plainDateTime", Temporal.PlainDateTime, "Column.PlainDateTime");

  /** A calendar date, `date`. */
  export const PlainDate = temporal("plainDate", Temporal.PlainDate, "Column.PlainDate");

  /** A clock time, `time` (without time zone). */
  export const PlainTime = temporal("plainTime", Temporal.PlainTime, "Column.PlainTime");

  /** A span of time, `interval` on Postgres, a text column elsewhere.
   * Decodes an ISO-8601 duration string (`"PT1H30M"`, `"P1M"`); a driver
   * that hands back an interval OBJECT (node-postgres, PGlite) is converted
   * by driver config (`intervalstyle = iso_8601` plus a text parser), not
   * here (docs/designing/driver-dates.md).
   *
   * The portable surface is storage plus BY-FORM equality. `eq`, `neq`,
   * and `in` compare by the written form (`"P1M"` equals `"P1M"`, not
   * `"P30D"`); groupBy/distinct bucket the same way. There is no portable
   * ORDER: comparing durations needs a convention (a month as 30 days, a
   * day as 24 hours) that is Postgres-specific, and non-Postgres databases
   * store durations as text, which cannot be ordered as a duration. So
   * `gt`/`lt`/`min`/`max` and `order` are gated on the dialect capability
   * (`orderableDurations`); order intervals through the native query
   * surface elsewhere.
   *
   * Two Postgres facts to know (verified against PGlite). First, Postgres
   * NORMALIZES on write within each of its three stored fields (months,
   * days, microseconds), using exact identities only: `PT60M` is stored
   * and read back as `PT1H`, `P1W` as `P7D`, `P14M` as `P1Y2M`. Cross-field
   * forms are preserved (`P30D` stays `P30D`, `PT24H` stays `PT24H`), so a
   * written form survives a round trip only across field boundaries.
   * Second, Postgres's `=` and `GROUP BY` apply the 30-day/24-hour
   * convention, so `'1 mon' = '30 days'` and `'1 day' = '24 hours'` are
   * true and collapse to one group. The matcher applies no convention, so
   * on Postgres it diverges from SQL exactly on those cross-field pairs
   * and nowhere else; a text backend agrees with the matcher exactly. */
  export const Duration = temporal("duration", Temporal.Duration, "Column.Duration");
```

If `tsc` rejects `Temporal.Instant` against the `type` parameter (the constructor's static side has overloads of `from` wider than `(text: string) => T`), widen the parameter to `{ readonly from: (item: any) => T }`; the call sites pass only text.

- [x] **Step 5: Make `Column.encode` codec-first**

Replace the `encode` export (lines 1175 to 1185) with:

```ts
  /** A decoded value in wire form. A column that is a codec (the temporal
   * columns, and any column built on the primitive) encodes through its
   * own schema, which validates the value against the codec's target
   * first: text is the wire form, not a decoded value, so it is refused
   * rather than passed through. A declared json column encodes through its
   * `orm/encode` annotation until it moves onto the primitive. Identity for
   * every other column, for null and undefined, and when `column` is
   * undefined (a property that is not a column). Sees through `Nullable`. */
  export const encode = (column: Any | undefined, value: unknown): unknown => {
    if (column === undefined || value === null || value === undefined) return value;
    const ast = column.ast as Node;
    const member = (nullableMember(ast) as Node | undefined) ?? ast;
    if (member.encoding !== undefined) return encoderOf(member)(value);
    const encoder = info(column).encode;
    return encoder === undefined ? value : encoder(value);
  };
```

`nullableMember` and `encoderOf` are the existing private helpers in this file (`encoderOf` builds `Schema.encodeUnknownSync(Schema.make(node))` once per node).

Update the `encode` bullet of the `Info` comment (lines 931 to 934) to:

```ts
   * - `encode` — a declared json column's wire encoder (`orm/encode`),
   *   canonical text through the schema. Columns built on the codec
   *   primitive carry none: `Column.encode` runs their own encode
   *   direction. Absent means identity. */
```

- [x] **Step 6: Make `translate-driver-dates` emit text**

In `src/plugins/translate-driver-dates.ts`, replace the `convert` function (lines 84 to 111) with:

```ts
const convert = (
  value: unknown,
  kind: Kind,
  zones: TranslateDriverDates.Preset,
  label: string,
): unknown => {
  // Only a driver-minted Date needs translating; text (a configured driver,
  // an in-memory fixture) passes through untouched. The output is the
  // column's WIRE form, ISO text, which the text-only temporal codec
  // decodes; a Temporal instance would be refused there.
  if (!(value instanceof Date)) return value;
  const instant = Temporal.Instant.fromEpochMilliseconds(value.getTime());
  if (kind === "instant") return instant.toString();
  const zone = zones[zoneKeys[kind as keyof typeof zoneKeys]];
  if (zone === undefined)
    throw new Error(
      `translate-driver-dates: the driver returned a JS Date for ${label} ` +
        `(a "${kind}" column), but no zone convention is declared for ` +
        `"${kind}". Fix one of: mount a preset (translateDriverDates({ ` +
        `models, ...pglite })), declare the zone (translateDriverDates({ ` +
        `models, ${kind}: "local" | "+00:00" })), or configure the driver ` +
        `to return temporal columns as text.`,
    );
  const zoned = instant.toZonedDateTimeISO(zoneId(zone));
  return (
    kind === "plainDateTime"
      ? zoned.toPlainDateTime()
      : kind === "plainDate"
        ? zoned.toPlainDate()
        : zoned.toPlainTime()
  ).toString();
};
```

In the same file's module comment (lines 1 to 35), change every statement that the plugin converts Dates "to Temporal values" or "back to the Temporal values core wants" to say it converts them to the column's wire form, ISO text, before core decodes. In `tests/runtime/translate-driver-dates.test.ts` lines 11 to 16, make the same wording change in the comment ("converts a driver's JS Dates to the ISO text core's codecs decode").

- [x] **Step 7: Run the codec and temporal tests**

Run: `pnpm vitest run tests/runtime/column-codec.test.ts tests/runtime/temporal.test.ts tests/runtime/translate-driver-dates.test.ts`
Expected: PASS.

- [x] **Step 8: Run the full suite and typecheck**

Run: `pnpm test && pnpm typecheck`
Expected: every test passes (the count from Task 1 plus 3 new, minus none), typecheck clean. The `FakeAdapter` still normalizes instance seeds through `TemporalValues.encode`, so fixtures seeded with instances keep working; Task 4 moves that to the fixture itself.

If `tests/types/columns.test-d.ts` reports a changed `typeof Column.Instant`, read the failing assertion: the value type (`Temporal.Instant & Brand<"orm/instant">`) is unchanged, so only an assertion on the schema interface itself could break, and it should be updated to `Schema.brand<Schema.decodeTo<Schema.instanceOf<Temporal.Instant>, typeof Schema.String>, "orm/instant">`.

- [x] **Step 9: Stop for the user to commit**

Report the test count.

---

### Task 3: Group buckets keyed by wire form through the column

**Files:**
- Create: `src/model/Buckets.ts`
- Modify: `src/model/Relation.ts:3-4` (imports), `:3326-3375` (delete `temporalKeysSupported` and `assertGroupKeyValue`), `:3376-3440` (`ResolvedGroupPick` and `resolveGroupPick`), `:3846-3866` and `:3920-3930` (the two map constructions)
- Test: `tests/runtime/buckets.test.ts` (new)

**Interfaces:**
- Consumes: `Wire.assert` from Task 1; `Column.encode` from Task 2.
- Produces: `class Buckets<E extends readonly [unknown, unknown]> extends RecordTuple.Map<E>`, default export of `src/model/Buckets.ts`, constructed as `new Buckets<E>(shape, entries)` where `shape` is `"bare" | "tuple" | "object"` and `entries` is `readonly { column: Column.Any | undefined; label: string; alias: string | undefined }[]`. `ResolvedGroupPick.entries[i]` gains `column: Column.Any | undefined`.

- [x] **Step 1: Write the failing tests**

Create `tests/runtime/buckets.test.ts`:

```ts
import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// Group buckets are keyed by WIRE form through the pick's columns
// (docs/designing/custom-columns.md "Group keys intern by wire form"): the
// container encodes a lookup key the same way the door encodes a condition
// value, exposes decoded keys on iteration, and refuses a key component
// that is not JSON by name. Nothing registers a class anywhere.

class Event extends Model.define("Event", "events", {
  id: Column.Int32,
  at: Column.Instant,
  endedAt: Column.Nullable(Column.Instant),
  data: Column.Json(Schema.Struct({ tags: Schema.Array(Schema.String), weight: Schema.Number })),
  label: Column.String,
}).base() {}

const seeded = () =>
  new FakeAdapter({
    events: [
      { id: 1, at: "2026-01-01 00:00:00+00", ended_at: null, data: '{"tags":["a"],"weight":1}', label: "x" },
      { id: 2, at: "2026-02-01 00:00:00+00", ended_at: "2026-02-02T00:00:00Z", data: '{"weight":1,"tags":["a"]}', label: "y" },
      { id: 3, at: "2026-01-01 00:00:00+00", ended_at: null, data: '{"tags":["b"],"weight":2}', label: "x" },
    ],
  });

describe("buckets keyed by wire form", () => {
  test("a Temporal key: decoded on iteration, looked up by an instance, in both forms", async () => {
    const groups = await Event.on(seeded()).groupBy((e) => e.at).all();
    expect(groups.size).toBe(2);
    for (const key of groups.keys()) expect(key).toBeInstanceOf(Temporal.Instant);
    expect(groups.get(Temporal.Instant.from("2026-01-01T00:00:00Z"))!.map((e) => e.id)).toEqual([1, 3]);
    expect(groups.has(Temporal.Instant.from("2026-02-01T00:00:00Z"))).toBe(true);
    expect(groups.has(Temporal.Instant.from("2027-02-01T00:00:00Z"))).toBe(false);
    const counts = await Event.on(seeded())
      .groupBy((e) => e.at)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(counts.get(Temporal.Instant.from("2026-01-01T00:00:00Z"))).toEqual({ n: 2 });
    expect([...counts.entries()].map(([key, value]) => [key.toString(), value])).toEqual([
      ["2026-01-01T00:00:00Z", { n: 2 }],
      ["2026-02-01T00:00:00Z", { n: 1 }],
    ]);
  });

  test("a null key buckets under null", async () => {
    const groups = await Event.on(seeded()).groupBy((e) => e.endedAt).all();
    expect(groups.get(null)!.map((e) => e.id)).toEqual([1, 3]);
    expect(groups.get(Temporal.Instant.from("2026-02-02T00:00:00Z"))!.map((e) => e.id)).toEqual([2]);
  });

  test("a json key buckets by canonical text, so key order in the stored text does not split a group", async () => {
    const groups = await Event.on(seeded()).groupBy((e) => e.data).all();
    expect(groups.size).toBe(2);
    expect(groups.get({ tags: ["a"], weight: 1 })!.map((e) => e.id)).toEqual([1, 2]);
    expect(groups.get({ weight: 1, tags: ["a"] })!.map((e) => e.id)).toEqual([1, 2]);
  });

  test("tuple and object picks encode each component through its own column", async () => {
    const tuple = await Event.on(seeded()).groupBy((e) => [e.label, e.at] as const).all();
    expect(tuple.get(["x", Temporal.Instant.from("2026-01-01T00:00:00Z")])!.map((e) => e.id)).toEqual([1, 3]);
    const object = await Event.on(seeded()).groupBy((e) => ({ l: e.label, when: e.at })).all();
    const [key] = [...object.keys()];
    expect(key.l).toBe("x");
    expect(key.when).toBeInstanceOf(Temporal.Instant);
    expect(key.when.toString()).toBe("2026-01-01T00:00:00Z");
    expect(object.get({ l: "y", when: Temporal.Instant.from("2026-02-01T00:00:00Z") })!.map((e) => e.id)).toEqual([2]);
  });

  test("forEach and the iterator yield decoded keys", async () => {
    const groups = await Event.on(seeded()).groupBy((e) => e.at).all();
    const seen: string[] = [];
    groups.forEach((bucket, key) => seen.push(`${key.toString()}:${bucket.length}`));
    expect(seen).toEqual(["2026-01-01T00:00:00Z:2", "2026-02-01T00:00:00Z:1"]);
    expect([...groups].map(([key]) => key.toString())).toEqual(["2026-01-01T00:00:00Z", "2026-02-01T00:00:00Z"]);
  });
});

describe("a key component that is not JSON is refused by name", () => {
  test("a hand-rolled declared column whose decoded value is an instance", async () => {
    class Rule {
      constructor(readonly text: string) {}
    }
    const RuleColumn = Schema.declareConstructor<Rule>()([], () => (input, ast) =>
      typeof input === "string"
        ? Effect.succeed(new Rule(input))
        : Effect.fail(new Issue.InvalidType(ast, Option.some(input))),
    );
    class Job extends Model.define("Job", "jobs", { id: Column.Int32, rule: RuleColumn }).base() {}
    const adapter = new FakeAdapter({
      jobs: [
        { id: 1, rule: "FREQ=DAILY" },
        { id: 2, rule: "FREQ=DAILY" },
      ],
    });
    // Before wire-form keys, both instances interned as empty objects and
    // shared one bucket silently.
    await expect(Job.on(adapter).groupBy((j) => j.rule).all()).rejects.toThrow(
      /groupBy key "rule": a Rule instance reached the wire unencoded/,
    );
  });

  test("a Date handed to a lookup on a column with no codec", async () => {
    // A temporal column's codec refuses a Date at encode on its own; a
    // text column encodes by identity, so the wire check is what catches
    // it, naming the key.
    const groups = await Event.on(seeded()).groupBy((e) => e.label).all();
    expect(() => groups.get(new Date(0) as never)).toThrow(
      /groupBy key "label": a Date instance reached the wire unencoded/,
    );
    expect(() => groups.has(new Date(0) as never)).toThrow(/unencoded/);
  });
});
```

Add `import { Effect, Option } from "effect";` and `import * as Issue from "effect/SchemaIssue";` beside the `Schema` import.

- [x] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run tests/runtime/buckets.test.ts`
Expected: the Temporal, null, json, tuple, and iteration tests pass already (record-tuple interns Temporal and plain objects today); the two refusal tests FAIL: the declared-column case resolves to one bucket of two rows instead of rejecting, and the Date case throws record-tuple's own foreign-object error instead of the named refusal.

- [x] **Step 3: Write `src/model/Buckets.ts`**

```ts
import { RecordTuple } from "record-tuple";
import Wire from "../query/Wire.js";
import Column from "./Column.js";

/** One component of a group key: the column its values encode through
 * (undefined for a value with no column, already its wire form), the name
 * a refusal gives it, and its alias in the object form. */
export type BucketEntry = {
  readonly column: Column.Any | undefined;
  readonly label: string;
  readonly alias: string | undefined;
};

export type BucketShape = "bare" | "tuple" | "object";

type Pair = { readonly key: unknown; readonly value: unknown };

/** The structurally keyed container `groupBy` returns, keyed by WIRE form
 * through the pick's columns (docs/designing/custom-columns.md "Group keys
 * intern by wire form"). The stored key is each component encoded through
 * its column (what the door does to a condition value) and checked to be
 * JSON, shaped like the decoded key; record-tuple interns that plain
 * shape. The decoded key is kept beside the bucket and is what iteration
 * yields, and `get`/`has`/`delete` encode the key they are given the same
 * way, so a lookup by a fresh Temporal value, a plain json object, or a
 * decoded instance finds its bucket with nothing registered anywhere.
 * Bucket equality is therefore wire equality, the same "same value" the
 * matcher's `eq` means. A component that is not JSON after encoding (a
 * declared column whose decoded value has no codec, a driver Date) is
 * refused naming the key. */
class Buckets<E extends readonly [unknown, unknown]> extends RecordTuple.Map<E> {
  constructor(
    private readonly shape: BucketShape,
    private readonly components: readonly BucketEntry[],
  ) {
    super();
  }

  /** The decoded key's components, aligned with the entries. */
  private split(key: unknown): readonly unknown[] {
    if (this.shape === "bare") return [key];
    if (this.shape === "tuple") return Array.isArray(key) ? key : [];
    const object = (key ?? {}) as { readonly [alias: string]: unknown };
    return this.components.map((entry) => object[entry.alias!]);
  }

  /** The wire key: each component encoded through its column and checked
   * to be JSON, shaped like the decoded key. */
  private wire(key: unknown): unknown {
    const encoded = this.split(key).map((component, i) => {
      const entry = this.components[i]!;
      const value = Column.encode(entry.column, component);
      Wire.assert(value, `groupBy key "${entry.label}"`);
      return value;
    });
    if (this.shape === "bare") return encoded[0];
    if (this.shape === "tuple") return encoded;
    return Object.fromEntries(this.components.map((entry, i) => [entry.alias!, encoded[i]]));
  }

  private pairs(): readonly Pair[] {
    return [...(super.values() as Iterable<Pair>)];
  }

  override get<Key extends E[0]>(key: Key): RecordTuple.Map.Value<E, Key> | undefined {
    const pair = super.get(this.wire(key) as never) as Pair | undefined;
    return pair?.value as RecordTuple.Map.Value<E, Key> | undefined;
  }

  override has(key: E[0]): boolean {
    return super.has(this.wire(key) as never);
  }

  override set<Key extends E[0]>(key: Key, value: RecordTuple.Map.Value<E, Key>): this {
    return super.set(this.wire(key) as never, { key, value } as never);
  }

  override delete(key: E[0]): boolean {
    return super.delete(this.wire(key) as never);
  }

  override entries(): MapIterator<RecordTuple.Map.Pair<E>> {
    return this.pairs()
      .map((pair) => [pair.key, pair.value] as RecordTuple.Map.Pair<E>)
      .values() as unknown as MapIterator<RecordTuple.Map.Pair<E>>;
  }

  override keys(): MapIterator<E[0]> {
    return this.pairs()
      .map((pair) => pair.key as E[0])
      .values() as unknown as MapIterator<E[0]>;
  }

  override values(): MapIterator<E[1]> {
    return this.pairs()
      .map((pair) => pair.value as E[1])
      .values() as unknown as MapIterator<E[1]>;
  }

  override forEach(
    callback: (value: E[1], key: E[0], map: Map<E[0], E[1]>) => void,
    thisArg?: unknown,
  ): void {
    for (const pair of this.pairs()) callback.call(thisArg, pair.value as E[1], pair.key as E[0], this);
  }

  override [Symbol.iterator](): MapIterator<RecordTuple.Map.Pair<E>> {
    return this.entries();
  }
}

export default Buckets;
```

`pairs()` reads the superclass's own `values()` (the stored pairs), never the overridden one, because `super.values()` binds to the prototype method. `size` and `clear` are inherited unchanged.

- [x] **Step 4: Wire `Buckets` into `Relation.ts`**

Change the imports at lines 3 and 4 to:

```ts
import { RecordTuple } from "record-tuple";
import type TemporalValues from "../query/Temporal.js";
import Buckets from "./Buckets.js";
```

(`TemporalValues` is used only as a type in this file after this task: `OrderableValue` at line 284. If `tsc` reports a value use elsewhere in the file, keep the value import.)

Delete `temporalKeysProbe`, `temporalKeysSupported`, and `assertGroupKeyValue` (lines 3329 to 3374) including their comments. If `RecordTuple` is then unused, remove its import too (`groupKeyOf` and `Buckets` do not use it directly).

In the `ResolvedGroupPick` type (lines 3376 to 3388), add a field after `decode`:

```ts
    /** The column the key's values encode through for bucket lookup: the
     * own column, or a derived key's output column. */
    readonly column: Column.Any | undefined;
```

In `resolveGroupPick`, the derived entry (lines 3398 to 3404) gains `column: output,` and the bare entry (lines 3413 to 3418) gains `column: Reflect_.of(model).columns[prop],`.

Add one helper directly above `const grouped = (pick: ResolvedGroupPick) => ({`:

```ts
/** The bucket container for a pick: keyed by wire form through each
 * entry's column, a refusal naming the entry by its alias or property. */
const bucketsOf = (pick: ResolvedGroupPick) =>
  new Buckets<any>(
    pick.shape,
    pick.entries.map((e) => ({
      column: e.column,
      label: e.alias ?? e.prop ?? "derived key",
      alias: e.alias,
    })),
  );
```

In the buckets form (`all` under `grouped`, lines 3851 to 3866), replace the map construction and loop with:

```ts
      const map = bucketsOf(pick);
      for (const record of records) {
        const key = groupKeyOf(
          pick,
          pick.entries.map((e) =>
            e.prop === undefined
              ? e.decode(Lower.operandOver(adapter, e.operand, meta.rowOf(record), meta.table))
              : record[e.prop],
          ),
        );
        const bucket = map.get(key);
        if (bucket) bucket.push(record);
        else map.set(key, [record]);
      }
      return map;
```

In the aggregate form (`all` under `aggregated`, lines 3922 to 3931), replace the map construction and the key line with:

```ts
          const map = bucketsOf(pick);
          for (const row of rows) {
            const key = groupKeyOf(
              pick,
              pick.entries.map((e, i) => e.decode(row[`$g:${i}`])),
            );
```

(The rest of that loop is unchanged: the aggregate values decode and `map.set(key, value)`.)

- [x] **Step 5: Run the buckets tests**

Run: `pnpm vitest run tests/runtime/buckets.test.ts`
Expected: PASS, 7 tests.

- [x] **Step 6: Run the full suite and typecheck**

Run: `pnpm test && pnpm typecheck`
Expected: every test passes (Task 2's count plus 7), typecheck clean. The existing group pins (`tests/runtime/aggregate.test.ts`, `tests/runtime/json.test.ts` line 343, `tests/runtime/temporal.test.ts` line 160, `tests/runtime/translate-driver-dates.test.ts` lines 88 to 131) exercise Temporal, json, and derived keys through the new container unchanged.

If `tsc` rejects `GroupedRelation.all()`'s declared `RecordTuple.Map<...>` return against the `Buckets<any>` value, the cause is the `private` fields on the subclass; make `shape` and `components` `readonly` non-private fields (a subclass with extra public fields is assignable to its base).

- [x] **Step 7: Stop for the user to commit**

Report the test count.

---

### Task 4: Retire every seam that recognizes a Temporal value by sight

**Files:**
- Modify: `src/query/Temporal.ts:30-115` (delete `is`, `encode`; make `kindOf` private)
- Modify: `src/model/Serialize.ts:2,25-47,95-104`
- Modify: `src/query/Matcher.ts:150-160` (and its `TemporalValues` import)
- Modify: `src/query/JsonText.ts:1,45-49`
- Modify: `src/query/Derived.ts:121-127,169-175` (and its `TemporalValues` import)
- Modify: `tests/helpers/FakeAdapter.ts:6,70-78`
- Modify: `src/query/Distinct.ts:3-22` (comment only)
- Test: `tests/runtime/serialize.test.ts:115-128`, `tests/runtime/temporal.test.ts:4,209-213`

**Interfaces:**
- Consumes: `Column.encode` from Task 2.
- Produces: `TemporalValues` exports only the types `Orderable` and `Any` and the function `compare`.

- [x] **Step 1: Write the failing serializer test**

In `tests/runtime/serialize.test.ts`, replace the test at lines 115 to 128 (`"Serialize.value converts a Temporal or bigint scalar..."`) with:

```ts
  test("Serialize.value converts a bigint and leaves every other value as it is", () => {
    expect(Serialize.value(BigInt(1))).toBe("1");
    expect(Serialize.value(undefined)).toBeUndefined();
    expect(Serialize.value(null)).toBeNull();
    expect(Serialize.value(1.5)).toBe(1.5);
    const list = [1, 2];
    const object = { a: 1 };
    expect(Serialize.value(list)).toBe(list);
    expect(Serialize.value(object)).toBe(object);
    // A Temporal value is not a scalar the serializer converts by sight;
    // its column's codec converts it (Serialize.column).
    const date = Temporal.PlainDate.from("2026-01-01");
    expect(Serialize.value(date)).toBe(date);
  });

  test("Serialize.column converts a temporal value through its column's codec, a bigint through value", () => {
    expect(Serialize.column(Column.PlainDate, Temporal.PlainDate.from("2026-01-01"))).toBe("2026-01-01");
    expect(Serialize.column(Column.Nullable(Column.Duration), Temporal.Duration.from("PT1H"))).toBe("PT1H");
    expect(Serialize.column(Column.Nullable(Column.Duration), null)).toBeNull();
    expect(Serialize.column(Column.Int64.bigint, BigInt(7))).toBe("7");
    expect(Serialize.column(Column.String, "text")).toBe("text");
  });
```

If the file does not already import `Column`, add `import Column from "../../src/model/Column.js";`.

- [x] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run tests/runtime/serialize.test.ts`
Expected: FAIL on `expect(Serialize.value(date)).toBe(date)` (today it returns the ISO text).

- [x] **Step 3: Shrink `TemporalValues`**

In `src/query/Temporal.ts`, inside the namespace: change `export const kindOf` to `const kindOf` (it stays as `compare`'s own discriminator), delete `export const is`, delete `export const encode` and its comment, and replace the namespace's leading comment (lines 20 to 24) with:

```ts
// Ordering for the Temporal value types the column vocabulary produces (see
// Column.Instant and friends). Nothing else about a Temporal value is
// decided here: a column is a codec (model/Column.ts), so encoding is the
// codec's, equality is wire equality, and no seam recognizes a Temporal
// value by sight. Discrimination inside `compare` is by Symbol.toStringTag,
// spec-defined on every Temporal type.
```

- [x] **Step 4: Serializer through the codec**

In `src/model/Serialize.ts`, remove the `TemporalValues` value import if it becomes unused (it is still used as a type in `Value`; keep `import type TemporalValues from "../query/Temporal.js";`). Replace `value` and `column` (lines 25 to 47) with:

```ts
  /** One column value as JSON.stringify would render it after the ORM's
   * own conversions: a bigint as a string (JSON.stringify throws on a
   * bigint), everything else as is. Scalars only, by design: a non-json
   * column never holds a composite, a temporal column converts through its
   * codec and a json column through its schema (`column`), so a
   * value-shape walk here would be a second, divergent conversion path.
   * Applied on the explicit call too, so an explicit `toJSON()` and the
   * protocol yield the same object. */
  export const value = (input: unknown): unknown =>
    typeof input === "bigint" ? input.toString() : input;

  /** One column's serialized value: a json column through its schema's
   * encode (the developer's codecs decide its JSON form, and unknown keys
   * are kept as the column's own encode keeps them; the encoder is built
   * once per column), every other column through its own codec
   * (`Column.encode`, ISO text for a temporal column, identity for a plain
   * one), then through `value`. */
  export const column = (schema: Column.Any, input: unknown): unknown => {
    const encode = Column.jsonEncoder(schema);
    if (encode !== undefined && input !== null && input !== undefined) return encode(input);
    return value(Column.encode(schema, input));
  };
```

- [x] **Step 5: Matcher, JsonText, Derived, FakeAdapter, Distinct**

`src/query/Matcher.ts`: replace `isJsonComposite` (lines 156 to 160) and the comment above it with:

```ts
  // Rows and condition values are wire forms (plain JSON), so a composite
  // here is a parsed json value, and nothing else needs excluding.
  const isJsonComposite = (value: unknown): boolean =>
    typeof value === "object" && value !== null;
```

Remove the file's `TemporalValues` import.

`src/query/JsonText.ts`: delete lines 45 to 49 (the `TemporalValues.is` refusal) and the import on line 1. A Temporal value under a json value now falls to the "a value with its own toJSON" refusal two lines below, which names the same path. Update the `check` comment's last sentence to: "A Temporal value is refused as a value with its own toJSON: json holds JSON, and a Temporal that reaches the scan means no codec encoded it."

`src/query/Derived.ts`: change the `temporalParsers` type to `{ readonly [kind: string]: (text: string) => { toString(): string } }` and the body of the temporal branch in `castScalar` (line 172) to `return parse(text).toString();`. Remove the `TemporalValues` import.

`tests/helpers/FakeAdapter.ts`: replace the seed normalization (lines 70 to 77) with:

```ts
    // The fixture is a typed database: temporal values are STORED as the ISO
    // text a driver hands back, which is what the text-only codecs decode
    // and what the IR carries for condition values. Seeds may still be
    // written as Temporal instances for readability; the fixture normalizes
    // them in place against the ORM's own Temporal global (the ORM installs
    // it and tolerates no second implementation).
    for (const rows of Object.values(tables))
      for (const row of rows)
        for (const [column, value] of Object.entries(row))
          if (isTemporal(value)) row[column] = value.toString();
```

and add, at module level below the imports:

```ts
const temporalClasses = [
  Temporal.Instant,
  Temporal.PlainDateTime,
  Temporal.PlainDate,
  Temporal.PlainTime,
  Temporal.Duration,
];
const isTemporal = (value: unknown): value is { toString(): string } =>
  temporalClasses.some((type) => value instanceof type);
```

Remove the `TemporalValues` import on line 6.

`src/query/Distinct.ts`: replace the comment block (lines 3 to 22) with:

```ts
// Side-effect import: installs the Temporal global and registers its types
// with record-tuple, which the ORM owns (src/query/Temporal.ts).
import "./Temporal.js";

// SQL DISTINCT semantics over projected rows, for every CLIENT-SIDE executor
// (the lower-projection plugin, the lower-scalar-aggregates cure's hoisted
// distinct, FakeAdapter): key the mapped RAW value tuples with
// RecordTuple.deep, the groupBy precedent (projection.md; group buckets key
// by wire form through the column, model/Buckets.ts). NULLs-equal falls out
// (SQL DISTINCT semantics; `null` interns as itself); parsed jsonb objects
// compare structurally with key order canonicalized by record interning
// (the jsonb-equality alignment json.md pins). Rows are wire forms (a
// temporal value is ISO text on every adapter), so nothing opaque reaches
// deep; a JS Date is refused loudly by deep itself: it is a client parser
// default, never wire data (configure the parser to pass text through).
```

- [x] **Step 6: Update the remaining temporal test references**

In `tests/runtime/temporal.test.ts`, the last test (lines 209 to 213) calls `TemporalValues.compare` directly; keep it, since `compare` stays exported. Confirm no `TemporalValues.kindOf`, `.is`, or `.encode` use remains anywhere:

Run: `grep -rn "TemporalValues\.\(is\|encode\|kindOf\)" src tests`
Expected: no output.

- [x] **Step 7: Run the full suite and typecheck**

Run: `pnpm test && pnpm typecheck`
Expected: every test passes (Task 3's count plus 1), typecheck clean.

- [x] **Step 8: Stop for the user to commit**

Report the test count.

---

### Task 5: The as-built record, the forward pointers, and the review

**Files:**
- Modify: `docs/designing/custom-columns.md` (append an "As built, slice 1" section before "Sequencing & testing obligations"; mark step 1 of the sequencing as built)
- Modify: `docs/designing/driver-dates.md:339-344` (the planned-change note becomes a built note)
- Modify: memory `custom-columns-derived-values.md` and `MEMORY.md`

- [x] **Step 1: Append the as-built section to the spec**

Insert before `## Sequencing & testing obligations` in `docs/designing/custom-columns.md`:

```markdown
## As built, slice 1 (2026-10-13)

The codec primitive, the temporal columns on it, the wire-form refusal,
and wire-form group keys, behavior-preserving on the suite except for
instance decoding. Not yet: `Column.decodeTo`, the kind-based schema seam,
serialization's type arm by kind, `Condition.composite`, `Column.sortKey`,
the brand, and the json column onto the primitive (it keeps `orm/encode`;
`Column.encode` looks for a codec first, then the annotation).

- **`codec(wire, target, kind, label, { decode, encode })`** in
  `model/Column.ts`: effect's `decodeTo` with the transformation as two
  plain functions, a throwing `decode` turned into a decode issue naming
  the column, then the kind annotation and brand re-applied. The temporal
  constructors are `temporal(kind, Class, label)` over it: text in,
  `Schema.instanceOf` against the ORM's own global as the target, ISO text
  out. A Temporal instance at decode is refused by the wire node; text at
  encode is refused by the target. `TemporalValues` keeps `compare` and
  the two types.
- **`Column.encode`** runs the codec's own encode direction when the column
  or its `Nullable` member carries an encoding link, else `orm/encode`,
  else identity.
- **`query/Wire.ts`**: `isJson` and `assert`, the one refusal for a
  non-JSON wire value, naming the first offending leaf's constructor and
  the position, always with the word "unencoded". The kysely binder and
  the group-key container both call it.
- **`model/Buckets.ts`**: the container `groupBy` returns, extending
  `RecordTuple.Map`, keyed by each component encoded through its column
  and shaped like the decoded key; decoded keys ride beside the buckets
  and are what iteration yields; `get`/`has`/`delete` encode their
  argument the same way. `assertGroupKeyValue` and the record-tuple
  Temporal probe are deleted; a declared column whose decoded value has
  no codec is refused by name at the group key instead of collapsing.
- **`translate-driver-dates`** emits ISO text. **FakeAdapter** normalizes
  instance seeds against the Temporal global by `instanceof`. `Matcher`,
  `JsonText`, `Derived`, and `Serialize` no longer recognize a Temporal
  value by sight; a Temporal under a json value is refused as a value
  with its own `toJSON`. One deviation from the spec's table:
  `Derived.castScalar` keeps its own table of Temporal parsers (`from`
  then `toString`) rather than going through `Column.ofKind`, because
  `Column.ts` imports `Derived.ts` and the reverse import would be a
  cycle; the behavior is the same canonical wire text.
```

In the sequencing list, change item 1's lead to `**The codec primitive, with the temporal columns as its first client** (built, above)`.

- [x] **Step 2: Update driver-dates.md**

Replace the italic planned-change paragraph added on 2026-10-13 (lines 339 to 344) with:

```markdown
*Changed 2026-10-13 ([custom-columns.md](../implemented/custom-columns.md) "As built,
slice 1"): the plugin converts a driver Date to ISO TEXT rather than to a
Temporal instance, because the temporal decoders are text-only codecs.
The zone logic is unchanged; only the output form is. Seeds in
FakeAdapter follow the same rule.*
```

- [x] **Step 3: Run the independent review**

Run `/code-review` over the working tree diff at high effort, fix every finding with a failing test first where the finding is behavioral, and rerun `pnpm test && pnpm typecheck`.

- [x] **Step 4: Update memory**

In `/Users/patrickw/.claude3/projects/-Users-patrickw-Projects-orm2/memory/custom-columns-derived-values.md`, add a line recording slice 1 as built: the test count, the plan path, whether the `tsc` fallbacks in Task 2 step 4 (widening `temporal`'s `type` parameter) and Task 3 step 6 (`Buckets` fields made non-private) were taken, and that `Buckets` stores `{ key, value }` pairs under wire keys in the superclass's own storage. Update the index line in `MEMORY.md` to say slice 1 is built.

- [x] **Step 5: Stop for the user to commit**

Report the final test count and the list of files changed.
