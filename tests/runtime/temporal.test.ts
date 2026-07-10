import { describe, expect, test } from "vitest";
import Model from "../../src/Model.js";
import Column from "../../src/model/Column.js";
import TemporalValues from "../../src/query/Temporal.js";
import { FakeAdapter } from "../helpers/FakeAdapter.js";

// Time is Temporal: one column constructor per database column type, each
// decoding every spelling drivers actually hand back (the Temporal type
// itself, the driver's JS Date, or database text), and the matcher
// comparing through Temporal's own total order.

class Event extends Model.define("Event", "events", {
  id: Column.Number,
  at: Column.Instant, //          timestamptz
  onDay: Column.PlainDate, //     date
  wall: Column.PlainDateTime, //  timestamp (without time zone)
  tod: Column.PlainTime, //       time
  endedAt: Column.Nullable(Column.Instant),
}).base() {}

const iso = "2026-01-01T12:30:00.123Z";

describe("temporal column decoding", () => {
  test("each column decodes driver Dates, database text, and Temporal values", async () => {
    const utcMidnight = new Date("2026-01-01T00:00:00.000Z");
    const localWall = new Date(2026, 0, 1, 12, 30, 0, 500);
    const adapter = new FakeAdapter({
      events: [
        // the driver-Date spellings (what kysely/pg actually return)
        {
          id: 1,
          at: new Date(iso),
          on_day: utcMidnight, // PGlite convention: date → UTC midnight
          wall: localWall, //     pg convention: timestamp → local-parsed Date
          tod: "12:34:56.789",
          ended_at: null,
        },
        // the text spellings (pg wire text: space separator, bare-hour offset)
        {
          id: 2,
          at: "2026-02-01 00:00:00+00",
          on_day: "2026-02-01",
          wall: "2026-02-01 08:15:00",
          tod: "23:59:59",
          ended_at: null,
        },
        // already-Temporal (in-memory fixtures): decode is idempotent
        {
          id: 3,
          at: Temporal.Instant.from("2026-03-01T00:00:00Z"),
          on_day: Temporal.PlainDate.from("2026-03-01"),
          wall: Temporal.PlainDateTime.from("2026-03-01T01:02:03"),
          tod: Temporal.PlainTime.from("01:02:03"),
          ended_at: Temporal.Instant.from("2026-03-02T00:00:00Z"),
        },
      ],
    });
    const [a, b, c] = await Event.on(adapter).order((e) => e.id).all();
    expect(a!.at.toString()).toBe(iso);
    expect(a!.onDay.toString()).toBe("2026-01-01");
    expect(a!.wall.toString()).toBe("2026-01-01T12:30:00.5");
    expect(a!.tod.toString()).toBe("12:34:56.789");
    expect(a!.endedAt).toBeNull();
    expect(b!.at.toString()).toBe("2026-02-01T00:00:00Z");
    expect(b!.onDay.toString()).toBe("2026-02-01");
    expect(b!.wall.toString()).toBe("2026-02-01T08:15:00");
    expect(TemporalValues.kindOf(c!.at)).toBe("Temporal.Instant");
    expect(c!.endedAt!.toString()).toBe("2026-03-02T00:00:00Z");
  });

  test("a local-midnight date Date (node-postgres convention) still reads its day", async () => {
    // Local midnight only coincides with UTC midnight at offset zero, where
    // the two readings agree — so the fork in Column.PlainDate is safe.
    const localMidnight = new Date(2026, 5, 15); // June 15, local
    const adapter = new FakeAdapter({
      events: [
        {
          id: 1,
          at: new Date(iso),
          on_day: localMidnight,
          wall: new Date(iso),
          tod: "00:00:00",
          ended_at: null,
        },
      ],
    });
    const event = (await Event.on(adapter).first())!;
    expect(event.onDay.toString()).toBe("2026-06-15");
  });
});

describe("temporal values in queries", () => {
  const seeded = () =>
    new FakeAdapter({
      events: [1, 2, 3].map((id) => ({
        id,
        at: Temporal.Instant.from(`2026-0${id}-01T00:00:00Z`),
        on_day: Temporal.PlainDate.from(`2026-0${id}-01`),
        wall: Temporal.PlainDateTime.from(`2026-0${id}-01T00:00:00`),
        tod: Temporal.PlainTime.from(`0${id}:00:00`),
        ended_at: null,
      })),
    });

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

  test("an Instant condition matches raw driver-Date rows by epoch", async () => {
    // A tables-hook matcher can see UNDECODED rows; Date↔Instant is the one
    // unambiguous cross-type pairing (both absolute), so it compares.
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
    const hit = await Event.on(adapter)
      .where((e) => e.at.eq(Temporal.Instant.from(iso)))
      .all();
    expect(hit.map((e) => e.id)).toEqual([1]);
    const miss = await Event.on(adapter)
      .where((e) => e.at.gt(Temporal.Instant.from(iso)))
      .all();
    expect(miss).toEqual([]);
  });

  test("min/max decode through the column's codec to Temporal values", async () => {
    const adapter = seeded();
    const newest = await Event.on(adapter).max((e) => e.at);
    expect(newest!.toString()).toBe("2026-03-01T00:00:00Z");
    expect(TemporalValues.kindOf(newest)).toBe("Temporal.Instant");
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
