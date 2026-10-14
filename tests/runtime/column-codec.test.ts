import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// Column dispatch: a column is a codec from its wire form to its decoded
// value (the temporal columns are text codecs), the builders encode
// through it at the door, and execution surfaces compare wire forms with
// the column's declared KIND. No value is ever recognized by sight.

class Event extends Model.define("Event", "events", {
  id: Column.Int32,
  at: Column.Instant,
  ran: Column.Nullable(Column.Duration),
  note: Column.String,
}).base() {}

describe("Column.encode", () => {
  test("temporal columns encode to canonical ISO text through their codec", () => {
    expect(Column.encode(Column.Instant, Temporal.Instant.from("2026-01-01T00:00:00+00:00"))).toBe(
      "2026-01-01T00:00:00Z",
    );
    expect(Column.encode(Column.Duration, Temporal.Duration.from("P30D"))).toBe("P30D");
    expect(Column.encode(Column.PlainTime, Temporal.PlainTime.from("10:00"))).toBe("10:00:00");
  });

  test("a value the codec's target refuses is refused naming the column, not passed through", () => {
    // Text is the wire form, not a decoded value: the codec's own encode
    // direction validates the target first, and the target carries the
    // column's name so the refusal reads as the column's, not effect's.
    expect(() => Column.encode(Column.Instant, "2026-01-01T00:00:00Z")).toThrow(
      /Expected Column\.Instant, got "2026-01-01T00:00:00Z"/,
    );
    expect(() => Column.encode(Column.Instant, new Date(0))).toThrow(/Expected Column\.Instant/);
    expect(() => Column.encode(Column.Nullable(Column.Duration), "PT1H")).toThrow(/Expected Column\.Duration/);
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

describe("Column.compare", () => {
  test("temporal kinds order through the type, not the text", () => {
    // "." sorts under "Z", so lexicographic order puts 01.5 before 01.
    const a = "2026-01-01T00:00:01Z";
    const b = "2026-01-01T00:00:01.5Z";
    expect(a < b).toBe(false);
    expect(Column.compare("instant", a, b)).toBe(-1);
    expect(Column.compare("instant", Temporal.Instant.from(a), b)).toBe(-1);
  });

  test("durations order by magnitude while encoding by form", () => {
    // A cross-field pair on purpose: Postgres normalizes within a stored
    // field on write (PT60M reads back as PT1H), so only cross-field forms
    // ever reach a row distinct.
    expect(Column.compare("duration", "P1M", "P30D")).toBe(0);
    expect(Column.encode(Column.Duration, Temporal.Duration.from("P1M"))).not.toBe("P30D");
    expect(Column.compare("duration", "PT90M", "PT2H")).toBe(-1);
  });

  test("numeric orders as a decimal, not as text", () => {
    expect("10" < "9").toBe(true);
    expect(Column.compare("numeric", "10", "9")).toBe(1);
    expect(Column.compare("numeric", "1.50", "1.5")).toBe(0);
    expect(Column.compare("numeric", "-1", "0.5")).toBe(-1);
    expect(Column.compare("numeric", "0.01", "1e-2")).toBe(0);
    expect(Column.compare("numeric", "-0", "0")).toBe(0);
    expect(Column.compare("numeric", 9.5, "10")).toBe(-1);
    expect(Column.compare("numeric", "abc", "1")).toBeUndefined();
  });

  test("malformed temporal text and mismatched primitives are UNKNOWN", () => {
    expect(Column.compare("plainDate", "not a date", "2026-01-01")).toBeUndefined();
    expect(Column.compare(undefined, 1, "1")).toBeUndefined();
    expect(Column.compare("text", "a", "b")).toBe(-1);
    expect(Column.compare(undefined, 2, 1)).toBe(1);
  });
});

describe("door encoding: the IR carries wire forms", () => {
  test("where values, criteria, and in-lists are encoded through the column", async () => {
    const adapter = new FakeAdapter({ events: [] }, { models: [Event] });
    await Event.on(adapter)
      .where((e) => e.at.gt(Temporal.Instant.from("2026-01-01T00:00:00Z")))
      .where({ ran: [Temporal.Duration.from("P1M"), null] })
      .all();
    const [gt, inList] = adapter.lastSelect().conditions;
    expect(gt).toEqual({ operand: { column: "at" }, op: "gt", value: "2026-01-01T00:00:00Z" });
    expect(inList).toEqual({ operand: { column: "ran" }, op: "in", value: ["P1M", null] });
  });

  test("updateAll changes are encoded through the column", async () => {
    const adapter = new FakeAdapter(
      { events: [{ id: 1, at: "2026-01-01T00:00:00Z", ran: null, note: "" }] },
      { models: [Event] },
    );
    await Event.on(adapter).updateAll({ ran: Temporal.Duration.from("P1M") });
    const update = adapter.calls.find((c) => c.method === "update")!;
    expect((update.query as { changes: unknown }).changes).toEqual({ ran: "P1M" });
    expect(adapter.tables["events"]?.[0]?.ran).toBe("P1M");
  });
});

describe("execution compares wire forms by the column's kind", () => {
  const seeded = () =>
    new FakeAdapter(
      {
        events: [
          { id: 1, at: "2026-01-01T00:00:01Z", ran: "P1M", note: "a" },
          { id: 2, at: "2026-01-01T00:00:01.5Z", ran: "P30D", note: "b" },
          { id: 3, at: "2026-01-01T00:00:00Z", ran: "PT90M", note: "c" },
        ],
      },
      { models: [Event] },
    );

  test("comparison conditions parse temporal text when the kind is known", async () => {
    const hits = await Event.on(seeded())
      .where((e) => e.at.gt(Temporal.Instant.from("2026-01-01T00:00:01Z")))
      .all();
    expect(hits.map((e) => e.id)).toEqual([2]);
  });

  test("order and min/max use the column's order, with records decoded back", async () => {
    const asc = await Event.on(seeded()).order((e) => e.at).all();
    expect(asc.map((e) => e.id)).toEqual([3, 1, 2]);
    const longest = await Event.on(seeded()).max((e) => e.ran);
    expect(longest!.toString()).toBe("P1M");
    // equality stays by form: P1M and P30D are distinct rows
    const months = await Event.on(seeded())
      .where((e) => e.ran.eq(Temporal.Duration.from("P1M")))
      .all();
    expect(months.map((e) => e.id)).toEqual([1]);
  });
});
