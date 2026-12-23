import { describe, expect, test, vi } from "vitest";
import { Schema, SchemaGetter } from "effect";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import Condition from "../../src/model/Condition.js";
import Reflect_ from "../../src/model/Reflect.js";
import Association from "../../src/model/Association.js";
import Derived from "../../src/query/Derived.js";
import Json from "../../src/query/Json.js";
import Matcher from "../../src/query/Matcher.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json, predicate } from "../helpers/ir.js";

const InstantText = Schema.String.pipe(
  Schema.decodeTo(Schema.instanceOf(Temporal.Instant), {
    decode: SchemaGetter.transform((text: string) => Temporal.Instant.from(text)),
    encode: SchemaGetter.transform((instant: Temporal.Instant) => instant.toString()),
  }),
);

describe("Json.canonical", () => {
  test("sorts keys recursively, keeps array order, emits no whitespace", () => {
    expect(Json.canonical({ b: [3, { z: 1, y: 2 }], a: "x" })).toBe(
      '{"a":"x","b":[3,{"y":2,"z":1}]}',
    );
    expect(Json.canonical("hello")).toBe('"hello"');
    expect(Json.canonical([2, 1])).toBe("[2,1]");
    expect(Json.canonical(true)).toBe("true");
  });

  test("refuses what stringify would alter or reject, naming the path", () => {
    expect(() => Json.canonical({ a: 1, b: undefined }, { path: "data" })).toThrow(
      /data\.b: undefined is not JSON/,
    );
    expect(() => Json.canonical({ n: NaN }, { path: "data" })).toThrow(/data\.n: NaN is not JSON/);
    expect(() => Json.canonical({ n: Infinity })).toThrow(/n: Infinity is not JSON/);
    expect(() => Json.canonical({ big: 1n })).toThrow(/big: bigint is not JSON/);
    expect(() => Json.canonical({ f: () => 1 })).toThrow(/f: a function is not JSON/);
    expect(() =>
      Json.canonical(
        { meta: { at: Temporal.Instant.from("2026-01-01T00:00:00Z") } },
        { path: "data" },
      ),
    ).toThrow(/data\.meta\.at: a value with its own toJSON is not JSON/);
    expect(() => Json.canonical({ d: new Date(0) })).toThrow(/d: a Date is not JSON/);
    expect(() => Json.canonical({ t: { toJSON: () => 1 } })).toThrow(
      /t: a value with its own toJSON is not JSON/,
    );
    expect(() => Json.canonical({ list: [1, undefined] })).toThrow(
      /list\[1\]: undefined is not JSON/,
    );
  });

  test("accepts null in nested positions and every scalar", () => {
    expect(Json.canonical({ a: null, b: [null] })).toBe('{"a":null,"b":[null]}');
    expect(Json.canonical(0)).toBe("0");
    expect(Json.canonical(-0)).toBe("0");
  });
});

const decode = (column: Column.Any, input: unknown): unknown =>
  Schema.decodeUnknownSync(column as any)(input);

const Free = Column.Json(Schema.Json);
const Settings = Column.Json(Schema.Struct({ weight: Schema.Number }));
const Stamped = Column.Json(Schema.Struct({ at: InstantText, n: Schema.Number }));

describe("Column.Json decode", () => {
  test("decodes json text through the schema", () => {
    expect(decode(Free, '{"b":[1,2],"a":"x"}')).toEqual({ a: "x", b: [1, 2] });
    expect(decode(Column.Json(Schema.String), '"hello"')).toBe("hello");
    expect(decode(Column.Json(Schema.Array(Schema.Number)), "[1,2]")).toEqual([1, 2]);
    expect(decode(Settings, '{"weight":3}')).toEqual({ weight: 3 });
  });

  test("keeps unknown keys and surfaces schema failures as decode issues", () => {
    expect(decode(Settings, '{"weight":3,"extra":true}')).toEqual({ weight: 3, extra: true });
    expect(() => decode(Settings, '{"weight":"heavy"}')).toThrow();
    expect(() => decode(Column.Json(Schema.String), "1")).toThrow();
  });

  test("a codec field decodes to its instance", () => {
    const decoded = decode(Stamped, '{"at":"2026-01-01T00:00:00Z","n":1}') as {
      at: Temporal.Instant;
    };
    expect(decoded.at).toBeInstanceOf(Temporal.Instant);
  });

  test("refuses a parsed object, malformed text, and a top-level json null", () => {
    expect(() => decode(Free, { a: 1 })).toThrow();
    expect(() => decode(Free, "{nope")).toThrow(/malformed JSON text/);
    expect(() => decode(Free, "null")).toThrow(
      /a stored top-level json null is not a value; pipe Column\.jsonNullAsNull onto the Column\.Nullable json column to read it as null/,
    );
    expect(() => decode(Column.Nullable(Free), "null")).toThrow(/stored top-level json null/);
  });

  test("Column.jsonNullAsNull reads a stored json null as null", () => {
    const tolerant = Column.Nullable(Free).pipe(Column.jsonNullAsNull);
    expect(decode(tolerant, "null")).toBeNull();
    expect(decode(tolerant, null)).toBeNull();
    expect(decode(tolerant, '{"a":1}')).toEqual({ a: 1 });
    expect(decode(Column.Nullable(Settings).pipe(Column.jsonNullAsNull), "null")).toBeNull();
  });

  test("Column.jsonNullAsNull refuses anything but a Nullable json column, at the pipe", () => {
    expect(() => (Free as any).pipe(Column.jsonNullAsNull)).toThrow(
      /Column\.jsonNullAsNull applies to Column\.Nullable\(Column\.Json\(\.\.\.\)\) only; this column is not Column\.Nullable/,
    );
    expect(() => Column.Nullable(Column.String).pipe(Column.jsonNullAsNull)).toThrow(
      /Column\.jsonNullAsNull applies to Column\.Nullable\(Column\.Json\(\.\.\.\)\) only; the wrapped column is not a json column/,
    );
  });
});

describe("Column.Json encode", () => {
  test("encodes every shape to canonical text, strings included", () => {
    expect(Column.encode(Free, { b: 2, a: 1 })).toBe('{"a":1,"b":2}');
    expect(Column.encode(Column.Json(Schema.String), "hello")).toBe('"hello"');
    expect(Column.encode(Free, [2, 1])).toBe("[2,1]");
    expect(Column.encode(Column.Nullable(Free), null)).toBeNull();
  });

  test("refuses what the schema or stringify would change, naming the path", () => {
    // Schema.Json refuses undefined through effect's own validation.
    expect(() => Column.encode(Free, { a: 1, b: undefined })).toThrow(/b/);
    // A struct with an optional field reaches the scan.
    const Optional = Column.Json(Schema.Struct({ weight: Schema.optional(Schema.Number) }));
    expect(() => Column.encode(Optional, { weight: undefined })).toThrow(
      /weight: undefined is not JSON/,
    );
    // A schema declaring no temporal node refuses a Temporal anywhere in it.
    expect(() =>
      Column.encode(Free, { meta: { at: Temporal.Instant.from("2026-01-01T00:00:00Z") } }),
    ).toThrow(/meta\.at: a value with its own toJSON is not JSON/);
  });

  test("keeps unknown keys on the way out, so a decoded value re-encodes to its row", () => {
    expect(Column.encode(Settings, { weight: 3, extra: true })).toBe('{"extra":true,"weight":3}');
  });

  test("encodes through the schema, so a codec field is its encoded form", () => {
    expect(
      Column.encode(Stamped, { n: 1, at: Temporal.Instant.from("2026-01-01T00:00:00+00:00") }),
    ).toBe('{"at":"2026-01-01T00:00:00Z","n":1}');
    const Wrapped = Column.Json(
      Schema.Struct({
        at: Schema.NullOr(InstantText),
        days: Schema.Array(InstantText),
        maybe: Schema.optional(InstantText),
      }),
    );
    expect(
      Column.encode(Wrapped, {
        at: Temporal.Instant.from("2026-01-01T00:00:00Z"),
        days: [Temporal.Instant.from("2026-01-02T00:00:00Z")],
        maybe: Temporal.Instant.from("2026-01-03T00:00:00Z"),
      }),
    ).toBe(
      '{"at":"2026-01-01T00:00:00Z","days":["2026-01-02T00:00:00Z"],"maybe":"2026-01-03T00:00:00Z"}',
    );
    expect(Column.encode(Wrapped, { at: null, days: [] })).toBe('{"at":null,"days":[]}');
  });

  test("a Temporal with no codec at its path is refused by the scan, naming the path", () => {
    const Mixed = Column.Json(Schema.Struct({ at: InstantText, extra: Schema.Json }));
    expect(() =>
      Column.encode(Mixed, {
        at: Temporal.Instant.from("2026-01-01T00:00:00Z"),
        extra: { t: Temporal.Duration.from("PT1H") },
      }),
    ).toThrow(/extra\.t: a value with its own toJSON is not JSON/);
    // under a recursive schema the walk cannot see the node at construction;
    // the scan still refuses at the path
    type Tree = { readonly at?: unknown; readonly kids: readonly Tree[] };
    const TreeSchema: Schema.Codec<Tree> = Schema.Struct({
      at: Schema.optional(Schema.Json),
      kids: Schema.Array(Schema.suspend(() => TreeSchema)),
    }) as any;
    expect(() =>
      Column.encode(Column.Json(TreeSchema), {
        kids: [{ at: Temporal.Instant.from("2026-01-01T00:00:00Z"), kids: [] }],
      }),
    ).toThrow(/kids\[0\]\.at: a value with its own toJSON is not JSON/);
  });
});

describe("Column.Json refuses column constructors inside the schema", () => {
  test("names the constructor and the path, at any depth and under wrappers", () => {
    expect(() => Column.Json(Schema.Struct({ at: Column.Instant }))).toThrow(
      /Column\.Json: a column constructor \(Column\.Instant\) at path "at"; json holds JSON values, so a json schema takes plain Schema nodes, and conversion is a codec \(Schema\.decodeTo\)/,
    );
    expect(() =>
      Column.Json(Schema.Struct({ meta: Schema.Struct({ n: Schema.Array(Column.Int32) }) })),
    ).toThrow(/Column\.Int32\) at path "meta\.n\.\*"/);
    expect(() => Column.Json(Schema.Struct({ w: Schema.NullOr(Column.Float64) }))).toThrow(
      /Column\.Float64\) at path "w"/,
    );
    expect(() => Column.Json(Column.Int32)).toThrow(/Column\.Int32\) at the top level/);
    expect(() => Column.Json(Schema.Record(Schema.String, Column.Boolean))).toThrow(
      /Column\.Boolean\) at path "\*"/,
    );
    expect(() =>
      Column.Json(
        Schema.Struct({
          a: Schema.String,
          b: InstantText,
          c: Schema.Literals(["x", "y"]),
          d: Schema.NullOr(Schema.Number),
        }),
      ),
    ).not.toThrow();
  });
});

describe("Column.Json metadata", () => {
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

  test("declares the json kind, reports jsonNull, and hides the reserved brand", () => {
    expect(Column.info(Free).kind).toBe("json");
    expect(Column.info(Free).tags).toBeUndefined();
    expect(Column.info(Column.Nullable(Free).pipe(Column.jsonNullAsNull)).jsonNull).toBe("asNull");
    expect(Column.info(Column.Nullable(Free)).jsonNull).toBeUndefined();
    // An identity tag beside the brand still reports only the tag (the
    // runtime side of a tag; a json column cannot be a foreign key, since
    // no model's id is a json column).
    expect(Column.info(Column.withTag(Free, "Thing.id")).tags).toEqual(["Thing.id"]);
  });

  test("json has no order", () => {
    expect(Column.compare("json", '{"a":1}', '{"a":2}')).toBeUndefined();
  });
});

describe("a model with json columns", () => {
  class Doc extends Model.define("Doc", "docs", {
    id: Column.Int32,
    data: Column.Json(
      Schema.Struct({ tags: Schema.Array(Schema.String), weight: Schema.optional(Schema.Number) }),
    ),
    blob: Column.Nullable(Free),
    label: Column.Json(Schema.String),
  }).base() {}

  test("decodes a wire row and encodes it back through rowOf", () => {
    const meta = Reflect_.of(Doc);
    const decoded = meta.decode({
      id: 1,
      data: '{"weight":2,"tags":["a"]}',
      blob: null,
      label: '"x"',
    });
    expect(decoded).toEqual({ id: 1, data: { tags: ["a"], weight: 2 }, blob: null, label: "x" });
    expect(meta.rowOf({ ...decoded })).toEqual({
      id: 1,
      data: '{"tags":["a"],"weight":2}',
      blob: null,
      label: '"x"',
    });
  });

  test("a row with unknown keys decodes and encodes back to the same text", () => {
    const meta = Reflect_.of(Doc);
    const row = { id: 1, data: '{"extra":true,"tags":["a"]}', blob: null, label: '"x"' };
    expect(meta.rowOf({ ...meta.decode(row) })).toEqual(row);
  });
});

describe("json columns on FakeAdapter", () => {
  class JsonDoc extends Model.define("JsonDoc", "docs", {
    id: Column.Int32,
    data: Column.Json(
      Schema.Struct({ tags: Schema.Array(Schema.String), weight: Schema.optional(Schema.Number) }),
    ),
    blob: Column.Nullable(Free),
    label: Column.Json(Schema.String),
    settings: Column.Nullable(Column.Json(Schema.Struct({ at: InstantText }))),
  }).base() {}

  const adapter = () =>
    new FakeAdapter(
      {
        docs: [
          {
            id: 1,
            data: '{"tags":["a"],"weight":1}',
            blob: null,
            label: '"x"',
            settings: '{"at":"2026-01-01T00:00:00Z"}',
          },
          { id: 2, data: '{"weight": 1, "tags": ["a"]}', blob: "[1,2]", label: '"y"', settings: null },
          { id: 3, data: '{"tags":["b"]}', blob: '{"k":true}', label: '"x"', settings: null },
        ],
      },
      { models: [JsonDoc] },
    );

  test("equality is by value regardless of stored key order", async () => {
    const rows = await JsonDoc.on(adapter())
      .where((d) => d.data.eq({ weight: 1, tags: ["a"] }))
      .all();
    expect(rows.map((r) => r.id)).toEqual([1, 2]);
    expect(rows[0]!.data).toEqual({ tags: ["a"], weight: 1 });
  });

  test("a top-level json string compares as a json string", async () => {
    const rows = await JsonDoc.on(adapter())
      .where((d) => d.label.eq("x"))
      .all();
    expect(rows.map((r) => r.id)).toEqual([1, 3]);
    expect(rows[0]!.label).toBe("x");
  });

  test("in takes json members and criteria take plain shapes", async () => {
    expect(
      (
        await JsonDoc.on(adapter())
          .where((d) => d.blob.in([[1, 2], { k: true }]))
          .all()
      ).map((r) => r.id),
    ).toEqual([2, 3]);
    expect(
      (await JsonDoc.on(adapter()).where({ data: { tags: ["b"] } }).all()).map((r) => r.id),
    ).toEqual([3]);
    expect((await JsonDoc.on(adapter()).where({ blob: null }).all()).map((r) => r.id)).toEqual([
      1,
    ]);
  });

  test("an array criteria value on a json column is one value, never an in list", async () => {
    const a = adapter();
    expect((await JsonDoc.on(a).where({ blob: [1, 2] }).all()).map((r) => r.id)).toEqual([2]);
    expect(a.lastSelect().conditions).toEqual([
      { operand: { column: "blob" }, op: "eq", value: "[1,2]" },
    ]);
  });

  test("a struct's temporal field matches by its ISO text", async () => {
    const rows = await JsonDoc.on(adapter())
      .where((d) => d.settings.eq({ at: Temporal.Instant.from("2026-01-01T00:00:00+00:00") }))
      .all();
    expect(rows.map((r) => r.id)).toEqual([1]);
    expect(rows[0]!.settings!.at).toBeInstanceOf(Temporal.Instant);
  });

  test("group keys bucket by value", async () => {
    const groups = await JsonDoc.on(adapter())
      .groupBy((d) => d.data)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect([...groups.values()].map((v) => v.n).sort()).toEqual([1, 2]);
    expect(groups.get({ tags: ["a"], weight: 1 })).toEqual({ n: 2 });
  });

  test("the IR carries canonical text", async () => {
    const a = adapter();
    await JsonDoc.on(a)
      .where((d) => d.data.eq({ weight: 1, tags: ["a"] }))
      .all();
    expect(a.lastSelect().conditions).toEqual([
      { operand: { column: "data" }, op: "eq", value: '{"tags":["a"],"weight":1}' },
    ]);
    await JsonDoc.on(a).where({ id: 1 }).updateAll({ blob: { z: 1, y: [2] } });
    expect(a.calls.at(-1)).toMatchObject({
      method: "update",
      query: { changes: { blob: '{"y":[2],"z":1}' } },
    });
  });
});

describe("orm.json.at evaluation", () => {
  const at = (text: string | null, path: readonly (string | number)[], kind: Exclude<Column.Kind, "array">) =>
    Derived.evaluate(
      { of: { column: "data" }, name: "orm.json.at", args: { path }, kind },
      text,
      { evaluate: Derived.at.evaluate! },
      undefined,
      () => 0,
    );

  test("walks object keys and array indexes, from the end for a negative index", () => {
    const text = '{"a":{"b":[10,20,30]},"tags":["x","y"]}';
    expect(at(text, ["a", "b", 1], "int32")).toBe(20);
    expect(at(text, ["a", "b", -1], "int32")).toBe(30);
    expect(at(text, ["tags", 0], "text")).toBe("x");
    // a numeric-text step indexes an array, as Postgres reads it
    expect(at(text, ["tags", "1"], "text")).toBe("y");
    // a text step on an array that is not numeric is an absent path
    expect(at(text, ["tags", "first"], "text")).toBeNull();
  });

  test("absent path, json null at the path, and a non-scalar hit are UNKNOWN, carried as null", () => {
    expect(at('{"a":1}', ["b"], "int32")).toBeNull();
    expect(at('{"a":null}', ["a"], "int32")).toBeNull();
    expect(at('{"a":{"b":1}}', ["a"], "int32")).toBeNull();
    expect(at('{"a":[1]}', ["a"], "text")).toBeNull();
    expect(at('{"a":1}', ["a", "b"], "int32")).toBeNull();
    expect(at(null, ["a"], "int32")).toBeNull();
    expect(at("{nope", ["a"], "int32")).toBeNull();
  });

  test("casts the scalar's text by the declared kind, as Postgres casts #>> output", () => {
    expect(at('{"n":3}', ["n"], "int32")).toBe(3);
    expect(at('{"n":"3"}', ["n"], "int32")).toBe(3);
    expect(at('{"n":3.5}', ["n"], "int32")).toBeNull();
    expect(at('{"n":"abc"}', ["n"], "int32")).toBeNull();
    expect(at('{"n":3.5}', ["n"], "float64")).toBe(3.5);
    expect(at('{"n":3}', ["n"], "numeric")).toBe("3");
    expect(at('{"n":"3.50"}', ["n"], "numeric")).toBe("3.50");
    expect(at('{"n":3}', ["n"], "text")).toBe("3");
    expect(at('{"b":true}', ["b"], "text")).toBe("true");
    expect(at('{"b":true}', ["b"], "boolean")).toBe(true);
    expect(at('{"b":"f"}', ["b"], "boolean")).toBe(false);
    expect(at('{"b":1}', ["b"], "boolean")).toBe(true);
    expect(at('{"b":"maybe"}', ["b"], "boolean")).toBeNull();
    expect(at('{"t":"2026-01-01T00:00:00Z"}', ["t"], "instant")).toBe("2026-01-01T00:00:00Z");
    // the cast yields the kind's canonical wire form, the text the door
    // encodes a comparison value to, so equality by text is by value
    expect(at('{"t":"2026-01-01T00:00:00+00:00"}', ["t"], "instant")).toBe("2026-01-01T00:00:00Z");
    expect(at('{"t":"2026-01-01T02:00:00+02:00"}', ["t"], "instant")).toBe("2026-01-01T00:00:00Z");
    expect(at('{"t":"2026-01-01T00:00"}', ["t"], "plainDateTime")).toBe("2026-01-01T00:00:00");
    expect(at('{"t":"not a time"}', ["t"], "instant")).toBeNull();
    expect(at('{"d":"P1D"}', ["d"], "duration")).toBe("P1D");
    // a json output is subtree extraction, outside this slice: UNKNOWN
    expect(at('{"a":{"b":1}}', ["a"], "json")).toBeNull();
  });

  test("renders a json number as jsonb does: its text for a plain decimal, numeric output for an exponent form", () => {
    // jsonb stores numbers as numeric, so `#>>` hands the cast "1.0" (which
    // integer refuses) and "100" for 1e2; the matcher reads the source text
    // the same way instead of JavaScript's rendering of the parsed number.
    expect(at('{"n":1.0}', ["n"], "int32")).toBeNull();
    expect(at('{"n":1.0}', ["n"], "text")).toBe("1.0");
    expect(at('{"n":1.0}', ["n"], "numeric")).toBe("1.0");
    expect(at('{"n":1.50}', ["n"], "numeric")).toBe("1.50");
    expect(at('{"n":1e2}', ["n"], "int32")).toBe(100);
    expect(at('{"n":1e2}', ["n"], "text")).toBe("100");
    expect(at('{"n":1.5e1}', ["n"], "int32")).toBe(15);
    expect(at('{"n":1e-2}', ["n"], "numeric")).toBe("0.01");
    expect(at('{"n":1.50e1}', ["n"], "numeric")).toBe("15.0");
    expect(at('{"n":0.1e1}', ["n"], "text")).toBe("1");
    expect(at('{"n":-0}', ["n"], "text")).toBe("0");
    // a string holding an exponent form: numeric reads it, integer does not
    expect(at('{"n":"1e2"}', ["n"], "numeric")).toBe("100");
    expect(at('{"n":"1e2"}', ["n"], "int32")).toBeNull();
    // an integer beyond 2^53 is UNKNOWN under an integer kind (the wire form
    // is a number) and its own digits under text and numeric
    expect(at('{"n":12345678901234567890}', ["n"], "int64")).toBeNull();
    expect(at('{"n":12345678901234567890}', ["n"], "text")).toBe("12345678901234567890");
    expect(at('{"n":12345678901234567890}', ["n"], "numeric")).toBe("12345678901234567890");
  });

  test("the array step rule is one function, shared with the schema walk", () => {
    expect(Derived.arrayStep(2)).toBe(2);
    expect(Derived.arrayStep("2")).toBe(2);
    expect(Derived.arrayStep("-1")).toBe(-1);
    expect(Derived.arrayStep("first")).toBeUndefined();
    expect(Derived.arrayStep(" 1")).toBeUndefined();
    expect(Derived.arrayStep("+1")).toBeUndefined();
    expect(Derived.arrayStep(1.5)).toBeUndefined();
    const List = Column.Json(Schema.Array(Schema.Number));
    expect(Column.jsonFieldAt(List, ["0"])).toMatchObject({ kind: "float64" });
    expect(Column.jsonFieldAt(List, ["+1"])).toBeUndefined();
    // a union whose members are different JSON primitives says nothing
    // scalar about the field; a nullable member reads as its value member
    const Mixed = Column.Json(
      Schema.Struct({
        v: Schema.Union([Schema.Number, Schema.String]),
        n: Schema.NullOr(Schema.Number),
      }),
    );
    expect(Column.jsonFieldAt(Mixed, ["v"])).toBeUndefined();
    expect(Column.jsonFieldAt(Mixed, ["n"])).toMatchObject({ kind: "float64" });
  });

  test("is registered as a built-in and carried as Json.at", () => {
    expect(Derived.builtins.get("orm.json.at")).toBe(Derived.at);
    expect(Json.at[Derived.ref]).toBe(Derived.at);
    expect(Json.at.input.map((c) => Column.info(c).kind)).toEqual(["json"]);
  });
});

describe("at on the json column ref", () => {
  class Doc extends Model.define("AtDoc", "docs", {
    id: Column.Int32,
    data: Column.Json(
      Schema.Struct({
        weight: Schema.optional(Schema.Number),
        tags: Schema.Array(Schema.String),
        meta: Schema.Struct({
          at: InstantText,
          note: Schema.String,
          level: Schema.Literals(["low", "high"]),
          pair: Schema.String.pipe(
            Schema.decodeTo(Schema.Struct({ a: Schema.String, b: Schema.String }), {
              decode: SchemaGetter.transform((text: string) => {
                const [a = "", b = ""] = text.split(":");
                return { a, b };
              }),
              encode: SchemaGetter.transform((pair: { a: string; b: string }) => `${pair.a}:${pair.b}`),
            }),
          ),
          nested: Schema.Struct({ a: Schema.String }).pipe(
            Schema.decodeTo(Schema.Struct({ upper: Schema.String }), {
              decode: SchemaGetter.transform((o: { a: string }) => ({ upper: o.a.toUpperCase() })),
              encode: SchemaGetter.transform((o: { upper: string }) => ({ a: o.upper.toLowerCase() })),
            }),
          ),
        }),
        flag: Schema.Boolean,
      }),
    ),
    blob: Column.Nullable(Column.Json(Schema.Json)),
  }).base() {}

  const meta = (at: string) =>
    `"meta":{"at":"${at}","note":"n","level":"low","pair":"x:y","nested":{"a":"q"}}`;
  const adapter = () =>
    new FakeAdapter(
      {
        docs: [
          {
            id: 1,
            data: `{"weight":3,"tags":["a","b"],${meta("2026-01-01T00:00:00Z")},"flag":true}`,
            blob: '{"k":1}',
          },
          {
            id: 2,
            data: `{"weight":1,"tags":["c"],${meta("2026-02-01T00:00:00Z")},"flag":false}`,
            blob: '{"k":"x"}',
          },
          { id: 3, data: `{"tags":[],${meta("2025-12-01T00:00:00Z")},"flag":false}`, blob: null },
        ],
      },
      { models: [Doc] },
    );
  const weightNode = {
    derived: {
      of: { column: "data" },
      name: "orm.json.at",
      args: { path: ["weight"] },
      kind: "float64",
    },
  };

  test("filters through a typed path, the IR carrying the derived node", async () => {
    const a = adapter();
    const heavy = await Doc.on(a)
      .where((d) => d.data.at((f) => f.weight).gt(2))
      .all();
    expect(heavy.map((d) => d.id)).toEqual([1]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: weightNode, op: "gt", value: 2 }]);
    expect(
      (await Doc.on(a).where((d) => d.data.at((f) => f.tags[0]).eq("c")).all()).map((d) => d.id),
    ).toEqual([2]);
    expect(
      (await Doc.on(a).where((d) => d.data.at((f) => f.tags[-1]).eq("b")).all()).map((d) => d.id),
    ).toEqual([1]);
  });

  test("a temporal field encodes its comparison value at the door and compares by the kind", async () => {
    const a = adapter();
    const later = await Doc.on(a)
      .where((d) => d.data.at((f) => f.meta.at).gt(Temporal.Instant.from("2026-01-15T00:00:00Z")))
      .all();
    expect(later.map((d) => d.id)).toEqual([2]);
    expect(a.lastSelect().conditions[0]).toMatchObject({ op: "gt", value: "2026-01-15T00:00:00Z" });
  });

  test("absent and null paths are UNKNOWN, and isNull means absent or null", async () => {
    const a = adapter();
    expect(
      (await Doc.on(a).where((d) => d.data.at((f) => f.weight).isNull()).all()).map((d) => d.id),
    ).toEqual([3]);
    expect(
      (await Doc.on(a).where((d) => d.data.at((f) => f.weight).isNotNull()).all()).map((d) => d.id),
    ).toEqual([1, 2]);
    expect(
      (await Doc.on(a).where((d) => Model.not(d.data.at((f) => f.weight).gt(2))).all()).map((d) => d.id),
    ).toEqual([2]);
  });

  test("a numeric output orders as a decimal, not as text", async () => {
    const a = new FakeAdapter(
      {
        docs: [
          { id: 1, data: `{"tags":[],${meta("2026-01-01T00:00:00Z")},"flag":false}`, blob: '{"price":"10"}' },
          { id: 2, data: `{"tags":[],${meta("2026-01-01T00:00:00Z")},"flag":false}`, blob: '{"price":"9"}' },
          { id: 3, data: `{"tags":[],${meta("2026-01-01T00:00:00Z")},"flag":false}`, blob: '{"price":9.50}' },
        ],
      },
      { models: [Doc] },
    );
    // a numeric read of a json path is a cast: the derived-values plain form
    const price = (d: { blob: any }) => Json.at.output(Column.Numeric())(d.blob, { path: ["price"] });
    expect((await Doc.on(a).order((d) => price(d)).all()).map((d) => d.id)).toEqual([2, 3, 1]);
    expect((await Doc.on(a).where((d) => price(d).gt("9.5")).all()).map((d) => d.id)).toEqual([1]);
  });

  test("orders by a path with the nulls flag", async () => {
    const a = adapter();
    const asc = await Doc.on(a).order((d) => d.data.at((f) => f.weight)).all();
    expect(asc.map((d) => d.id)).toEqual([2, 1, 3]);
    const nullsFirst = await Doc.on(a)
      .order((d) => d.data.at((f) => f.weight), "asc", { nulls: "first" })
      .all();
    expect(nullsFirst.map((d) => d.id)).toEqual([3, 2, 1]);
    expect(json(a.lastSelect().order)).toEqual([
      { operand: weightNode, direction: "asc", nulls: "first" },
    ]);
  });

  test("a JSON scalar field reads as its primitive: number as float64, string as text, boolean as boolean", async () => {
    const a = adapter();
    expect((await Doc.on(a).where((d) => d.data.at((f) => f.flag).eq(true)).all()).map((d) => d.id)).toEqual([1]);
    expect(a.lastSelect().conditions[0]).toMatchObject({ operand: { derived: { kind: "boolean" } } });
    expect((await Doc.on(a).where((d) => d.data.at((f) => f.meta.level).eq("low")).all()).map((d) => d.id)).toEqual([1, 2, 3]);
    expect(a.lastSelect().conditions[0]).toMatchObject({ operand: { derived: { kind: "text" } } });
    // every member of a literal union encodes, not only the first
    expect((await Doc.on(a).where((d) => d.data.at((f) => f.meta.level).eq("high")).all()).map((d) => d.id)).toEqual([]);
    expect(a.lastSelect().conditions[0]).toMatchObject({ op: "eq", value: "high" });
    expect((await Doc.on(a).where((d) => d.data.at((f) => f.meta.note).eq("n")).all()).map((d) => d.id)).toEqual([1, 2, 3]);
  });

  test("a codec field takes its decoded type, encodes through the codec at the door, and reads as its encoded primitive", async () => {
    const a = adapter();
    const later = await Doc.on(a)
      .where((d) => d.data.at((f) => f.meta.at).gt(Temporal.Instant.from("2026-01-15T00:00:00+00:00")))
      .all();
    expect(later.map((d) => d.id)).toEqual([2]);
    expect(a.lastSelect().conditions[0]).toMatchObject({
      operand: { derived: { args: { path: ["meta", "at"] }, kind: "text" } },
      op: "gt",
      value: "2026-01-15T00:00:00Z",
    });
    // a codec whose encoded side is a string, decoded to a struct: still a text
    // read, and the value is the decoded struct encoded back
    expect((await Doc.on(a).where((d) => d.data.at((f) => f.meta.pair).eq({ a: "x", b: "y" })).all()).map((d) => d.id)).toEqual([1, 2, 3]);
    expect(a.lastSelect().conditions[0]).toMatchObject({ op: "eq", value: "x:y" });
  });

  test("a codec field compares as its encoded text: another ISO spelling of the same instant is a different string", async () => {
    const a = new FakeAdapter(
      {
        docs: [
          { id: 1, data: `{"tags":[],${meta("2026-01-01T00:00:00+00:00")},"flag":false}`, blob: null },
        ],
      },
      { models: [Doc] },
    );
    const found = await Doc.on(a)
      .where((d) => d.data.at((f) => f.meta.at).eq(Temporal.Instant.from("2026-01-01T00:00:00Z")))
      .all();
    expect(found).toEqual([]); // the stored text is "+00:00", the value encodes to "Z"
    // a cast to the instant is the derived-values plain form, outside the json sugar
    const cast = await Doc.on(a)
      .where((d) =>
        Json.at.output(Column.Instant)(d.data, { path: ["meta", "at"] }).eq(
          Temporal.Instant.from("2026-01-01T00:00:00Z"),
        ),
      )
      .all();
    expect(cast.map((d) => d.id)).toEqual([1]);
    expect(a.lastSelect().conditions[0]).toMatchObject({ operand: { derived: { kind: "instant" } } });
  });

  test("a freeform column reads any path as text", async () => {
    const a = adapter();
    expect((await Doc.on(a).where((d) => d.blob.at((f) => f.k).eq("1")).all()).map((d) => d.id)).toEqual([1]);
    expect(a.lastSelect().conditions[0]).toMatchObject({
      operand: { derived: { args: { path: ["k"] }, kind: "text" } },
      value: "1",
    });
    expect((await Doc.on(a).where((d) => d.blob.at((f) => f.k).eq("x")).all()).map((d) => d.id)).toEqual([2]);
    expect(Column.jsonFieldAt(Column.Json(Schema.Struct({ x: Schema.Json })), ["x", "deep"])).toBe("freeform");
  });

  test("a codec whose target is a union is a leaf, read by its encoded side", async () => {
    class Coded extends Model.define("CodedDoc", "docs", {
      id: Column.Int32,
      data: Column.Json(
        Schema.Struct({
          nl: Schema.Number.pipe(
            Schema.decodeTo(Schema.Literals(["a", "b"]), {
              decode: SchemaGetter.transform((n: number) => (n === 1 ? "a" : "b") as "a" | "b"),
              encode: SchemaGetter.transform((l: "a" | "b") => (l === "a" ? 1 : 2)),
            }),
          ),
        }),
      ),
    }).base() {}
    expect(Column.jsonFieldAt(Reflect_.of(Coded).columns["data"]!, ["nl"])).toMatchObject({ kind: "float64" });
    const a = new FakeAdapter(
      { docs: [{ id: 1, data: '{"nl":1}' }, { id: 2, data: '{"nl":2}' }] },
      { models: [Coded] },
    );
    expect((await Coded.on(a).where((d) => d.data.at((f) => f.nl).eq("b")).all()).map((d) => d.id)).toEqual([2]);
    expect(a.lastSelect().conditions[0]).toMatchObject({
      operand: { derived: { kind: "float64" } },
      op: "eq",
      value: 2,
    });
  });

  test("an annotated or unknown schema is freeform at runtime as it is by type", async () => {
    expect(Column.jsonFieldAt(Column.Json(Schema.Json.annotate({ description: "free" })), ["k"])).toBe("freeform");
    expect(Column.jsonFieldAt(Column.Json(Schema.Unknown), ["k", 0])).toBe("freeform");
    class Free extends Model.define("FreeDoc", "docs", {
      id: Column.Int32,
      blob: Column.Json(Schema.Json.annotate({ description: "free" })),
    }).base() {}
    const a = new FakeAdapter({ docs: [{ id: 1, blob: '{"k":1}' }] }, { models: [Free] });
    expect((await Free.on(a).where((d) => d.blob.at((f) => f.k).eq("1")).all()).map((d) => d.id)).toEqual([1]);
  });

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

  test("a derived ref is refused as a comparison value", () => {
    expect(() => Doc.where((d) => (d.id as any).gt(d.data.at((f) => f.weight)))).toThrow(
      /A derived ref \(orm\.json\.at\) cannot be a comparison value; compare it on its own methods/,
    );
  });
});

describe("at through a singular association path", () => {
  // A json column reached through hasOne/belongsTo opens a path the same
  // way an own column does; the derivation is pushed inside the scalar's
  // select (one row, the same value), as a sort key's paths are, so the
  // leaf orders, compares, and serves as a composite component.
  class Detail extends Model.define("PathDetail", "details", {
    id: Column.Int32,
    jobId: Column.Int32,
    data: Column.Json(Schema.Struct({ weight: Schema.optional(Schema.Number), meta: Schema.Struct({ note: Schema.String }) })),
    blob: Column.Json(Schema.Json),
  })
    .associations(
      (Base) =>
        class extends Base {
          job = Association.belongsTo(Job);
        },
    )
    .base() {}
  class Job extends Model.define("PathJob", "jobs", { id: Column.Int32 })
    .associations(
      (Base) =>
        class extends Base {
          detail = Association.hasOne(Detail, { inverse: (d) => d.job });
        },
    )
    .base() {}
  const jobs = () =>
    new FakeAdapter(
      {
        jobs: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
        details: [
          { id: 10, job_id: 1, data: '{"weight":5,"meta":{"note":"b"}}', blob: '{"x":"1"}' },
          { id: 11, job_id: 2, data: '{"weight":9,"meta":{"note":"a"}}', blob: '{"x":"2"}' },
          { id: 12, job_id: 3, data: '{"meta":{"note":"c"}}', blob: "{}" },
        ],
      },
      { models: [Job, Detail] },
    );
  const pushed = (path: readonly (string | number)[], kind: string) => ({
    scalar: expect.objectContaining({
      table: "details",
      select: { operand: { derived: { of: { column: "data" }, name: "orm.json.at", args: { path }, kind } } },
    }),
  });

  test("comparison and null tests on the leaf; a missing path and a missing row are both NULL", async () => {
    const a = jobs();
    expect((await Job.on(a).where((j) => j.detail.data.at((f) => f.weight).gt(6)).all()).map((j) => j.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([{ operand: pushed(["weight"], "float64"), op: "gt", value: 6 }]);
    expect((await Job.on(a).where((j) => j.detail.data.at((f) => f.meta.note).eq("c")).all()).map((j) => j.id)).toEqual([3]);
    expect((await Job.on(a).where((j) => j.detail.data.at((f) => f.weight).isNull()).all()).map((j) => j.id)).toEqual([3, 4]);
    expect((await Job.on(a).where((j) => j.detail.blob.at((f) => f.x).gt("1")).all()).map((j) => j.id)).toEqual([2]);
  });

  test("order and a composite component, the leaf pushed inside the scalar", async () => {
    const a = jobs();
    expect((await Job.on(a).order((j) => j.detail.data.at((f) => f.weight), "desc", { nulls: "last" }).all()).map((j) => j.id)).toEqual([2, 1, 3, 4]);
    expect(json(a.lastSelect().order)).toEqual([{ operand: pushed(["weight"], "float64"), direction: "desc", nulls: "last" }]);
    const rows = await Job.on(a)
      .where((j) => Condition.composite(j.detail.data.at((f) => f.weight), j.id).gt([5, 1]))
      .all();
    expect(rows.map((j) => j.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([{ composite: [pushed(["weight"], "float64"), { column: "id" }], op: "gt", value: [5, 1] }]);
  });

  test("a subtree or an unknown path is refused by name, naming the path", () => {
    // the types refuse both picks; the runtime refuses them by name for a caller past the types
    const at = (j: any, pick: (f: any) => unknown) => j.detail.data.at(pick) as { gt(value: unknown): unknown };
    expect(() => Job.on(jobs()).where((j) => at(j, (f) => f.meta).gt(1) as never)).toThrow(
      /at on "data" of PathDetail through "detail" on PathJob: path "meta" yields a json value/,
    );
    expect(() => Job.on(jobs()).where((j) => at(j, (f) => f.nope).gt(1) as never)).toThrow(
      /the schema says nothing about path "nope"/,
    );
  });
});

describe("Column.jsonNullAsNull keeps the wrapper's own annotations", () => {
  test("meta on the Nullable wrapper survives the rebuild", () => {
    const column = Column.Nullable(Column.Json(Schema.Json))
      .pipe(Column.meta({ label: "blob" }))
      .pipe(Column.jsonNullAsNull);
    expect(Column.info(column).jsonNull).toBe("asNull");
    expect(Column.info(column).meta).toEqual({ label: "blob" });
  });
});

describe("orm.json.contains and orm.json.has (the jsonb quirk table)", () => {
  const matcher = Matcher.create();
  const containing = (value: string): any => predicate("orm.json.contains", "data", { value });
  const having = (key: string): any => predicate("orm.json.has", "data", { key });
  const contains = (haystack: string | null, needle: string) =>
    matcher.evaluate(containing(needle), { data: haystack });
  const has = (haystack: string | null, key: string) =>
    matcher.evaluate(having(key), { data: haystack });

  test("object containment is recursive subset; keys and types are strict", () => {
    expect(contains('{"a":1,"b":{"c":2,"d":3}}', '{"b":{"c":2}}')).toBe(true);
    expect(contains('{"a":1}', "{}")).toBe(true);
    expect(contains('{"a":1}', '{"a":"1"}')).toBe(false);
    expect(contains('{"a":1}', '{"b":1}')).toBe(false);
    expect(contains('{"a":{"b":1}}', '{"a":{}}')).toBe(true);
    expect(contains('{"a":1}', '{"a":1.0}')).toBe(true);
  });

  test("array containment is every needle element in some haystack element, order-free, duplicates collapsing", () => {
    expect(contains("[1,2,3]", "[3,1]")).toBe(true);
    expect(contains("[1]", "[1,1]")).toBe(true);
    expect(contains("[1,2]", "[]")).toBe(true);
    expect(contains("[1,2]", "[4]")).toBe(false);
    expect(contains('[{"a":1,"b":2},{"c":3}]', '[{"a":1}]')).toBe(true);
    expect(contains("[1,2,[1,3]]", "[[1,3]]")).toBe(true);
    // the nested [1,3] does not make 3 a top-level element (the documented case)
    expect(contains("[1,2,[1,3]]", "[1,3]")).toBe(false);
    expect(contains("[[1,2]]", "[1]")).toBe(false);
  });

  test("a primitive needle is contained in a top-level array holding it, at the top level only", () => {
    expect(contains("[1,2]", "1")).toBe(true);
    expect(contains('["a","b"]', '"b"')).toBe(true);
    expect(contains('{"a":[1,2]}', '{"a":1}')).toBe(false);
    expect(contains("1", "1")).toBe(true);
    expect(contains("1", "[1]")).toBe(false);
    expect(contains('{"a":1}', "1")).toBe(false);
  });

  test("has: a top-level object key, a string array element, or the string scalar itself", () => {
    expect(has('{"a":1,"b":null}', "b")).toBe(true);
    expect(has('{"a":1}', "c")).toBe(false);
    expect(has('["a","b"]', "b")).toBe(true);
    expect(has('["a",1]', "1")).toBe(false);
    expect(has('"a"', "a")).toBe(true);
    expect(has('{"a":{"b":1}}', "b")).toBe(false);
    expect(has("1", "1")).toBe(false);
  });

  test("a null column is UNKNOWN for both", () => {
    // `evaluate` collapses to boolean; UNKNOWN is the row selected by
    // neither the condition nor its negation.
    expect(contains(null, "{}")).toBe(false);
    expect(matcher.evaluate({ not: containing("{}") }, { data: null })).toBe(false);
    expect(has(null, "a")).toBe(false);
    expect(matcher.evaluate({ not: having("a") }, { data: null })).toBe(false);
    expect(matcher.supports([having("a")])).toBe(true);
  });

  test("the carriers are derived booleans over a json ref", async () => {
    class Doc extends Model.define("CarrierDoc", "docs", {
      id: Column.Int32,
      data: Column.Json(Schema.Json),
    }).base() {}
    const a = new FakeAdapter({ docs: [] }, { models: [Doc] });
    await Doc.on(a)
      .select((d) => ({
        contains: Json.contains(d.data, { value: "{}" }),
        has: Json.has(d.data, { key: "a" }),
      }))
      .all();
    expect(json(a.lastSelect().projection!.entries.map((entry) => entry.value))).toEqual([
      containing("{}").predicate,
      having("a").predicate,
    ]);
  });
});

describe("contains and has on the json column ref", () => {
  class Doc extends Model.define("ContainsDoc", "docs", {
    id: Column.Int32,
    data: Column.Json(
      Schema.Struct({ tags: Schema.Array(Schema.String), meta: Schema.Struct({ at: InstantText }) }),
    ),
    blob: Column.Nullable(Column.Json(Schema.Json)),
  }).base() {}

  const adapter = () =>
    new FakeAdapter(
      {
        docs: [
          {
            id: 1,
            data: '{"tags":["a","b"],"meta":{"at":"2026-01-01T00:00:00Z"}}',
            blob: '{"k":1,"z":[1,2]}',
          },
          { id: 2, data: '{"tags":["c"],"meta":{"at":"2026-02-01T00:00:00Z"}}', blob: "[1,2,3]" },
          { id: 3, data: '{"tags":[],"meta":{"at":"2025-12-01T00:00:00Z"}}', blob: null },
        ],
      },
      { models: [Doc] },
    );

  test("contains takes a subset of the shape, each leaf encoded through its own node", async () => {
    const a = adapter();
    expect(
      (await Doc.on(a).where((d) => d.data.contains({ tags: ["b"] })).all()).map((d) => d.id),
    ).toEqual([1]);
    expect(
      (
        await Doc.on(a)
          .where((d) =>
            d.data.contains({ meta: { at: Temporal.Instant.from("2026-02-01T00:00:00+00:00") } }),
          )
          .all()
      ).map((d) => d.id),
    ).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([
      predicate("orm.json.contains", "data", { value: '{"meta":{"at":"2026-02-01T00:00:00Z"}}' }),
    ]);
    expect(
      (await Doc.on(a).where((d) => d.blob.contains({ z: [2] })).all()).map((d) => d.id),
    ).toEqual([1]);
    expect((await Doc.on(a).where((d) => d.blob.contains(2)).all()).map((d) => d.id)).toEqual([2]);
  });

  test("has asks about keys and string elements, composes, and refuses what stringify would change in the needle", async () => {
    const a = adapter();
    expect((await Doc.on(a).where((d) => d.blob.has("k")).all()).map((d) => d.id)).toEqual([1]);
    expect(
      (
        await Doc.on(a)
          .where((d) => Model.or(d.blob.has("k"), d.data.has("tags")))
          .all()
      ).map((d) => d.id),
    ).toEqual([1, 2, 3]);
    expect(json(a.lastSelect().conditions)).toEqual([
      {
        or: [
          predicate("orm.json.has", "blob", { key: "k" }),
          predicate("orm.json.has", "data", { key: "tags" }),
        ],
      },
    ]);
    expect(() => Doc.where((d) => d.blob.contains({ k: undefined } as any))).toThrow(
      /k: undefined is not JSON/,
    );
    expect(() =>
      Doc.where((d) => d.blob.contains({ t: Temporal.Duration.from("PT1H") } as any)),
    ).toThrow(/t: a value with its own toJSON is not JSON/);
  });

  test("the needle is parsed once per condition, not once per row", async () => {
    const a = adapter();
    const parse = vi.spyOn(JSON, "parse");
    try {
      await Doc.on(a).where((d) => d.data.contains({ tags: ["a"] })).all();
      await Doc.on(a).where((d) => d.data.contains({ tags: ["a"] })).all();
      const needle = parse.mock.calls.filter(([text]) => text === '{"tags":["a"]}');
      // two statements, each with its own needle text: one parse each
      expect(needle).toHaveLength(2);
    } finally {
      parse.mockRestore();
    }
  });

  test("a one-element needle on an array-shaped column encodes through the element node", async () => {
    class Log extends Model.define("ContainsLog", "logs", {
      id: Column.Int32,
      events: Column.Json(Schema.Array(Schema.Struct({ at: InstantText, n: Schema.Number }))),
      stamps: Column.Json(Schema.Array(InstantText)),
    }).base() {}
    const a = new FakeAdapter(
      {
        logs: [
          {
            id: 1,
            events: '[{"at":"2026-01-01T00:00:00Z","n":1},{"at":"2026-02-01T00:00:00Z","n":2}]',
            stamps: '["2026-01-01T00:00:00Z"]',
          },
          { id: 2, events: '[{"at":"2026-03-01T00:00:00Z","n":3}]', stamps: "[]" },
        ],
      },
      { models: [Log] },
    );
    const jan = Temporal.Instant.from("2026-01-01T00:00:00+00:00");
    expect((await Log.on(a).where((l) => l.stamps.contains(jan)).all()).map((l) => l.id)).toEqual([1]);
    expect(json(a.lastSelect().conditions)).toEqual([
      predicate("orm.json.contains", "stamps", { value: '"2026-01-01T00:00:00Z"' }),
    ]);
    const feb = Temporal.Instant.from("2026-02-01T00:00:00+00:00");
    expect(
      (await Log.on(a).where((l) => l.events.contains([{ at: feb }])).all()).map((l) => l.id),
    ).toEqual([1]);
    expect(json(a.lastSelect().conditions)).toEqual([
      predicate("orm.json.contains", "events", { value: '[{"at":"2026-02-01T00:00:00Z"}]' }),
    ]);
    // an object is not an element jsonb reads as contained in a top-level
    // array (the type refuses it; forced through, both executors say no)
    expect(
      (await Log.on(a).where((l) => l.events.contains({ at: feb } as any)).all()).map((l) => l.id),
    ).toEqual([]);
  });

  test("a needle leaf under an unknown key passes to the scan unchanged", async () => {
    const a = adapter();
    expect((await Doc.on(a).where((d) => d.data.contains({ extra: 1 } as any)).all()).map((d) => d.id)).toEqual([]);
    expect(json(a.lastSelect().conditions)).toEqual([
      predicate("orm.json.contains", "data", { value: '{"extra":1}' }),
    ]);
    expect(() =>
      Doc.where((d) => d.data.contains({ extra: Temporal.Instant.from("2026-01-01T00:00:00Z") } as any)),
    ).toThrow(/extra: a value with its own toJSON is not JSON/);
    // a codec leaf given the wrong shape is the codec's own refusal
    expect(() => Doc.where((d) => d.data.contains({ meta: { at: 5 } } as any))).toThrow();
  });

  test("a needle leaf under a union encodes through the union, whichever member it is", async () => {
    class Leveled extends Model.define("LeveledDoc", "docs", {
      id: Column.Int32,
      data: Column.Json(
        Schema.Struct({
          level: Schema.Literals(["low", "high"]),
          v: Schema.Union([Schema.String, Schema.Number]),
        }),
      ),
    }).base() {}
    const a = new FakeAdapter({ docs: [{ id: 1, data: '{"level":"high","v":5}' }] }, { models: [Leveled] });
    expect((await Leveled.on(a).where((d) => d.data.contains({ level: "high" })).all()).map((d) => d.id)).toEqual([1]);
    expect(json(a.lastSelect().conditions)).toEqual([
      predicate("orm.json.contains", "data", { value: '{"level":"high"}' }),
    ]);
    expect((await Leveled.on(a).where((d) => d.data.contains({ v: 5 })).all()).map((d) => d.id)).toEqual([1]);
    expect(json(a.lastSelect().conditions)).toEqual([
      predicate("orm.json.contains", "data", { value: '{"v":5}' }),
    ]);
  });

  test("a codec from a struct is a leaf, encoded whole", async () => {
    class Wrapped extends Model.define("WrappedDoc", "docs", {
      id: Column.Int32,
      data: Column.Json(
        Schema.Struct({
          nested: Schema.Struct({ a: Schema.String }).pipe(
            Schema.decodeTo(Schema.Struct({ upper: Schema.String }), {
              decode: SchemaGetter.transform((o: { a: string }) => ({ upper: o.a.toUpperCase() })),
              encode: SchemaGetter.transform((o: { upper: string }) => ({ a: o.upper.toLowerCase() })),
            }),
          ),
        }),
      ),
    }).base() {}
    const a = new FakeAdapter({ docs: [{ id: 1, data: '{"nested":{"a":"q"}}' }] }, { models: [Wrapped] });
    expect((await Wrapped.on(a).where((d) => d.data.contains({ nested: { upper: "Q" } })).all()).map((d) => d.id)).toEqual([1]);
    expect(json(a.lastSelect().conditions)).toEqual([
      predicate("orm.json.contains", "data", { value: '{"nested":{"a":"q"}}' }),
    ]);
  });

  test("contains serves a derived preload subset in memory (the definition carries matches)", async () => {
    class Owner extends Model.define("ContainsOwner", "owners", { id: Column.Int32 })
      .associations(
        (Base) =>
          class extends Base {
            docs = Association.hasMany(TaggedDoc, { inverse: (d) => d.owner });
          },
      )
      .base() {}
    class TaggedDoc extends Model.define("TaggedDoc", "docs", {
      id: Column.Int32,
      containsOwnerId: Column.Int32.pipe(Column.foreignKey(() => Owner)),
      data: Column.Json(Schema.Struct({ tags: Schema.Array(Schema.String) })),
    })
      .associations(
        (Base) =>
          class extends Base {
            owner = Association.belongsTo(Owner, { foreignKey: () => this.containsOwnerId });
          },
      )
      .scope({ tagged: (q) => q.where((d) => d.data.contains({ tags: ["a"] })) })
      .base() {}
    const a = new FakeAdapter(
      {
        owners: [{ id: 1 }],
        docs: [
          { id: 1, contains_owner_id: 1, data: '{"tags":["a"]}' },
          { id: 2, contains_owner_id: 1, data: '{"tags":["b"]}' },
        ],
      },
      { models: [Owner, TaggedDoc] },
    );
    const owner = (await Owner.on(a).includes({ docs: {} }).find(1))!;
    const before = a.calls.length;
    const tagged = owner.docs.tagged();
    expect((tagged as any[]).map((d) => d.id)).toEqual([1]);
    expect(a.calls.length).toBe(before);
  });
});
