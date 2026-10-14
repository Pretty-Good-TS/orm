import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import TemporalValues from "../../src/query/Temporal.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// Time is Temporal: one column constructor per database column type, each
// a text codec whose target is the Temporal class the ORM's own global
// provides. Decoders read database text only (the wire form); the
// matcher compares through Temporal's own total order.

class Event extends Model.define("Event", "events", {
  id: Column.Int32,
  at: Column.Instant, //          timestamptz
  onDay: Column.PlainDate, //     date
  wall: Column.PlainDateTime, //  timestamp (without time zone)
  tod: Column.PlainTime, //       time
  endedAt: Column.Nullable(Column.Instant),
}).base() {}

const iso = "2026-01-01T12:30:00.123Z";

describe("temporal column decoding", () => {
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

  test("a JS Date is refused at decode (core is Date-free)", async () => {
    // Drivers pass temporal text through, or a plugin converts at the
    // boundary; a Date reaching a codec is an InvalidType error, not a
    // silent parser-convention guess (docs/designing/driver-dates.md).
    const adapter = new FakeAdapter({
      events: [
        {
          id: 1,
          at: new Date(iso),
          on_day: "2026-01-01",
          wall: "2026-01-01 00:00:00",
          tod: "00:00:00",
          ended_at: null,
        },
      ],
    });
    await expect(Event.on(adapter).all()).rejects.toThrow();
  });
});

describe("temporal values in queries", () => {
  const seeded = () =>
    new FakeAdapter(
      {
        events: [1, 2, 3].map((id) => ({
          id,
          at: Temporal.Instant.from(`2026-0${id}-01T00:00:00Z`),
          on_day: Temporal.PlainDate.from(`2026-0${id}-01`),
          wall: Temporal.PlainDateTime.from(`2026-0${id}-01T00:00:00`),
          tod: Temporal.PlainTime.from(`0${id}:00:00`),
          ended_at: null,
        })),
      },
      // `models` lets the fixture order temporal text by the column's kind.
      { models: [Event] },
    );

  test("comparisons run through Temporal's own order, and order() sorts", async () => {
    const adapter = seeded();
    const after = await Event.on(adapter)
      .where((e) => e.at.gt(Temporal.Instant.from("2026-01-15T00:00:00Z")))
      .order((e) => e.at, "desc")
      .all();
    expect(after.map((e) => e.id)).toEqual([3, 2]);
    const day = await Event.on(adapter)
      .where((e) => e.onDay.eq(Temporal.PlainDate.from("2026-02-01")))
      .all();
    expect(day.map((e) => e.id)).toEqual([2]);
  });

  test("min/max decode through the column's codec to Temporal values", async () => {
    const adapter = seeded();
    const newest = await Event.on(adapter).max((e) => e.at);
    expect(newest!.toString()).toBe("2026-03-01T00:00:00Z");
    expect(newest).toBeInstanceOf(Temporal.Instant);
    const firstDay = await Event.on(adapter).min((e) => e.onDay);
    expect(firstDay!.toString()).toBe("2026-01-01");
    // empty relation keeps SQL's null
    expect(
      await Event.on(adapter)
        .where((e) => e.id.gt(99))
        .max((e) => e.at),
    ).toBeNull();
  });
});

class Job extends Model.define("Job", "jobs", {
  id: Column.Int32,
  ran: Column.Duration, //  interval
}).base() {}

describe("Duration / interval columns", () => {
  test("decodes ISO-8601 text, but not a driver object", async () => {
    const adapter = new FakeAdapter({
      jobs: [
        { id: 1, ran: Temporal.Duration.from({ hours: 1, minutes: 30 }) },
        { id: 2, ran: "PT45M" },
      ],
    });
    const [a, b] = await Job.on(adapter).order((j) => j.id).all();
    expect(a!.ran).toBeInstanceOf(Temporal.Duration);
    expect(a!.ran.toString()).toBe("PT1H30M");
    expect(b!.ran.toString()).toBe("PT45M");
    // an interval OBJECT (postgres-interval shape) is not core's to decode —
    // it belongs to the translate plugin / driver config
    const object = new FakeAdapter({
      jobs: [{ id: 1, ran: { hours: 1, minutes: 30 } }],
    });
    await expect(Job.on(object).all()).rejects.toThrow();
  });

  test("equality is by ISO form; groups bucket by it (form, not magnitude)", async () => {
    const adapter = new FakeAdapter({
      jobs: [
        { id: 1, ran: Temporal.Duration.from({ months: 1 }) },
        { id: 2, ran: Temporal.Duration.from({ months: 1 }) },
        // Equal under Postgres's 30-day convention, distinct written form. A
        // cross-field pair on purpose: Postgres normalizes within a stored
        // field on write (PT60M reads back as PT1H), so only cross-field
        // forms ever reach a row distinct. Postgres's own `=`/GROUP BY would
        // merge these; the in-memory matcher and text backends keep them
        // apart, and the Postgres difference is a dialect matcher override.
        { id: 3, ran: Temporal.Duration.from({ days: 30 }) },
      ],
    });
    const hits = await Job.on(adapter)
      .where((j) => j.ran.eq(Temporal.Duration.from({ months: 1 })))
      .all();
    expect(hits.map((j) => j.id)).toEqual([1, 2]);
    const groups = await Job.on(adapter)
      .groupBy((j) => j.ran)
      .aggregate((g) => ({ n: g.count() }))
      .all();
    expect(groups.get(Temporal.Duration.from({ months: 1 }))).toEqual({ n: 2 });
    expect(groups.get(Temporal.Duration.from({ days: 30 }))).toEqual({ n: 1 });
  });

  test("ordering and min/max compare by magnitude (Postgres's 30d/24h convention)", async () => {
    const adapter = new FakeAdapter(
      {
        jobs: [
          { id: 1, ran: Temporal.Duration.from({ hours: 2 }) },
          { id: 2, ran: Temporal.Duration.from({ minutes: 90 }) }, // 1.5h
          { id: 3, ran: Temporal.Duration.from({ days: 1 }) }, //     24h
          { id: 4, ran: Temporal.Duration.from({ months: 1 }) }, //   30d, longest
        ],
      },
      { models: [Job] },
    );
    // ascending by magnitude: 90min < 2h < 1day < 1month
    const asc = await Job.on(adapter).order((j) => j.ran).all();
    expect(asc.map((j) => j.id)).toEqual([2, 1, 3, 4]);
    // gt compares by magnitude: strictly longer than 3 hours
    const long = await Job.on(adapter)
      .where((j) => j.ran.gt(Temporal.Duration.from({ hours: 3 })))
      .all();
    expect(long.map((j) => j.id).sort()).toEqual([3, 4]);
    // min/max by magnitude, decoded back to durations
    expect((await Job.on(adapter).max((j) => j.ran))!.toString()).toBe("P1M");
    // the shortest is 90 minutes — Temporal keeps the written form (no balancing)
    expect((await Job.on(adapter).min((j) => j.ran))!.toString()).toBe("PT90M");
    // 1 month compares equal to 30 days, matching Postgres
    expect(TemporalValues.compare(
      Temporal.Duration.from({ months: 1 }),
      Temporal.Duration.from({ days: 30 }),
    )).toBe(0);
  });

});
