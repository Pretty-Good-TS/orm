import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";
import { json, predicate } from "../helpers/ir.js";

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
      { operand: { aggregate: { agg: "max", operand: { column: "cents" }, kind: "int32" } }, op: "gt", value: 300 },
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
  Column.decodeTo(Schema.ReadonlyMap(Schema.String, Schema.Number), {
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
    expect((await Package.on(a).where((p) => p.version.at((f) => f.major).gt(1)).all()).map((p) => p.id)).toEqual([3]);
    expect(json(a.lastSelect().conditions)).toEqual([
      { operand: { derived: { of: { column: "version" }, name: "orm.json.at", args: { path: ["major"] }, kind: "float64" } }, op: "gt", value: 1 },
    ]);
    expect((await Package.on(a).where((p) => p.version.contains({ minor: 9 })).all()).map((p) => p.id)).toEqual([2]);
    expect(json(a.lastSelect().conditions)).toEqual([
      predicate("orm.json.contains", "version", { value: '{"minor":9}' }),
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
