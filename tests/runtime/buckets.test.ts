import { Effect, Schema, SchemaGetter } from "effect";
import * as Issue from "effect/SchemaIssue";
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Buckets from "../../src/model/Buckets.js";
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
    expect(key!.l).toBe("x");
    expect(key!.when).toBeInstanceOf(Temporal.Instant);
    expect(key!.when.toString()).toBe("2026-01-01T00:00:00Z");
    expect(object.get({ l: "y", when: Temporal.Instant.from("2026-02-01T00:00:00Z") })!.map((e) => e.id)).toEqual([2]);
  });

  test("a key of the wrong shape is a miss, as on a Map, never a refusal", async () => {
    const object = await Event.on(seeded()).groupBy((e) => ({ l: e.label, when: e.at })).all();
    expect(object.has({ l: "x" } as never)).toBe(false);
    expect(object.get("x" as never)).toBeUndefined();
    expect(object.get(null as never)).toBeUndefined();
    expect(object.delete(["x"] as never)).toBe(false);
    const tuple = await Event.on(seeded()).groupBy((e) => [e.label, e.at] as const).all();
    expect(tuple.has(["x"] as never)).toBe(false);
    expect(tuple.has(["x", Temporal.Instant.from("2026-01-01T00:00:00Z"), 1] as never)).toBe(false);
    expect(tuple.get({ l: "x" } as never)).toBeUndefined();
    expect(object.size + tuple.size).toBe(4);
  });

  test("getOrInsertComputed encodes the key once and returns the bucket it found or made", () => {
    let encodes = 0;
    class Rule {
      constructor(readonly text: string) {}
    }
    const RuleColumn = Schema.String.pipe(
      Schema.decodeTo(Schema.instanceOf(Rule), {
        decode: SchemaGetter.transform((text: string) => new Rule(text)),
        encode: SchemaGetter.transform((rule: Rule) => {
          encodes += 1;
          return rule.text;
        }),
      }),
    );
    const buckets = new Buckets<[Rule, number[]]>("bare", [{ column: RuleColumn, label: "rule", alias: undefined }], true);
    const first = buckets.getOrInsertComputed(new Rule("daily"), () => [1]);
    expect(first).toEqual([1]);
    expect(encodes).toBe(1);
    const again = buckets.getOrInsertComputed(new Rule("daily"), () => [2]);
    expect(again).toBe(first);
    expect(encodes).toBe(2);
    expect(buckets.size).toBe(1);
    expect([...buckets.keys()][0]).toBeInstanceOf(Rule);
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
        : Effect.fail(new Issue.InvalidType(ast, input)),
    );
    class Job extends Model.define("Job", "jobs", { id: Column.Int32, rule: RuleColumn }).base() {}
    const adapter = new FakeAdapter({
      jobs: [
        { id: 1, rule: "FREQ=DAILY" },
        { id: 2, rule: "FREQ=DAILY" },
      ],
    });
    // Before wire-form keys, both instances interned as empty objects and
    // shared one bucket silently. The declaration decodes text into a Rule
    // but cannot encode one back, so the key's own column refuses it, by
    // the key's name.
    await expect(Job.on(adapter).groupBy((j) => j.rule).all()).rejects.toThrow(
      /groupBy key "rule": the value does not encode through its column/,
    );
  });

  test("a Date handed to a lookup on a column with no codec", async () => {
    // Every column runs its full schema encode at the door, so a text
    // column refuses a Date as "expected string" and the lookup names the
    // key it was refused at.
    const groups = await Event.on(seeded()).groupBy((e) => e.label).all();
    expect(() => groups.get(new Date(0) as never)).toThrow(
      /groupBy key "label": the value does not encode through its column: Expected string/,
    );
    expect(() => groups.has(new Date(0) as never)).toThrow(/does not encode/);
  });
});
